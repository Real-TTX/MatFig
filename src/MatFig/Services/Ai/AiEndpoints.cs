using System.Text.Json;
using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Services.Designs;

namespace MatFig.Services.Ai;

/// <summary>
/// The JSON addresses of the AI: the design assistant of the editor (<c>POST /live/files/{id}/ai</c>, the preview of the full instruction, the settling of a result the editor
/// laid out; the owner is checked in <see cref="DesignAssistant"/>), whether the AI can be offered at all (the editor shows its button then), and the helpers of the profile
/// page for administrators (the models of a provider, the state of a ChatGPT sign-in; checked in <see cref="AiAdmin"/>). A key typed into the page goes as a header, never in
/// the address. The journal and its undo are <c>Services.Designs.DesignEndpoints</c> (<c>/live/files/{id}/journal</c>, <c>/live/journal/{id}/undo</c>).
/// </summary>
public static class AiEndpoints
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>A settled document may be as large as any document, plus the few fields around it.</summary>
    private const long MaxSettleBody = FileContent.MaxBytes + 64 * 1024;

    public static void MapAiEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/live/files/{id:long}/ai", async (long id, AssistBody body, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var (result, failure) = await DesignAssistant.AssistAsync(db, http.RequestServices, me.RequiredId, id, body.ToRequest(), http.Connection.RemoteIpAddress?.ToString(), me.IsAdmin, http.RequestAborted);
            if (failure is not null)
            {
                return Failure(failure);
            }

            return Results.Text(
                $$"""{"message":{{JsonSerializer.Serialize(result!.Message)}},"doc":{{result.Doc}},"revision":{{result.Revision}},"journalId":{{result.JournalId}},"runId":{{result.RunId}},"tokens":{{result.Tokens}},"dropped":{{result.Dropped}},"pageId":{{JsonSerializer.Serialize(result.PageId)}},"focus":{{JsonSerializer.Serialize(result.Focus)}}}""",
                "application/json");
        }).AddEndpointFilter(DesignEndpoints.Antiforgery);

        app.MapPost("/live/files/{id:long}/ai/preview", async (long id, AssistBody body, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var (text, failure) = await DesignAssistant.PreviewAsync(db, http.RequestServices, me.RequiredId, id, body.ToRequest(), http.RequestAborted);
            return failure is null ? Results.Json(new { instruction = text }, Json) : Failure(failure);
        }).AddEndpointFilter(DesignEndpoints.Antiforgery);

        app.MapPost("/live/journal/{id:long}/settle", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var (body, tooLarge) = await ReadBodyAsync(http, MaxSettleBody);
            if (tooLarge)
            {
                return Error(StatusCodes.Status413PayloadTooLarge, Localization.Text.T("Files.Limit.Size", FileContent.MaxBytes / 1024 / 1024));
            }

            if (body is not JsonObject o || FileContent.Num(o["revision"]) is not { } revision || o["doc"] is not JsonObject doc)
            {
                return Error(StatusCodes.Status400BadRequest, Localization.Text.T("Files.Invalid"));
            }

            var outcome = await DesignAssistant.SettleAsync(db, me.RequiredId, id, (long)revision, doc, http.RequestAborted);
            return outcome.Status switch
            {
                OutcomeStatus.Ok => outcome.Value!.Doc is { } changed
                    ? Results.Text($$"""{"revision":{{outcome.Value.Revision}},"doc":{{changed}}}""", "application/json")
                    : Results.Json(new { revision = outcome.Value.Revision }, Json),
                OutcomeStatus.Denied => Results.NotFound(),
                OutcomeStatus.Stale => Results.Json(new { revision = outcome.Value!.Revision }, Json, statusCode: StatusCodes.Status409Conflict),
                OutcomeStatus.TooLarge => Error(StatusCodes.Status413PayloadTooLarge, outcome.Error),
                _ => Error(StatusCodes.Status422UnprocessableEntity, outcome.Error),
            };
        }).AddEndpointFilter(DesignEndpoints.Antiforgery);

        app.MapGet("/live/ai/available", async (HttpContext http, AppDbContext db) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            return Results.Json(new { available = await AiService.IsAvailableAsync(db, http.RequestServices, http.RequestAborted) }, Json);
        });

        // a POST with the antiforgery header: it calls the provider with a saved key, so no link and no foreign page may start it
        app.MapPost("/live/ai/models", async (AiProvider provider, long? id, string? baseUrl, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var (models, error) = await AiAdmin.ModelsAsync(new AiContext(db, http.RequestServices, me.RequiredId), id, provider, baseUrl, http.Request.Headers["X-Ai-Key"].ToString(), http.RequestAborted);
            http.Response.Headers.CacheControl = "no-store";
            return Results.Json(new { models = models?.Select(m => new { m.Id, m.Name, m.Free }), error }, Json);
        }).AddEndpointFilter(DesignEndpoints.Antiforgery);

        app.MapGet("/live/ai/profiles/{id:long}/chatgpt", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var status = await AiAdmin.ChatGptStatusAsync(new AiContext(db, http.RequestServices, me.RequiredId), id, poll: true, http.RequestAborted);
            http.Response.Headers.CacheControl = "no-store";
            return status is null ? Results.NotFound() : Results.Json(ChatGptAccount.StatusJson(status), Json);
        });
    }

    /// <summary>A failed assist: 404 for a file the person may not see, 409 when the file changed, 429 for a limit, else 422 with the reason and (for an administrator) the page that fixes it.</summary>
    private static IResult Failure(AssistFailure failure) => failure.Code switch
    {
        DesignAssistant.Codes.Denied => Results.NotFound(),
        _ => Results.Json(new { error = failure.Message, code = failure.Code, settingsUrl = failure.SettingsUrl }, Json, statusCode: failure.Code switch
        {
            DesignAssistant.Codes.Stale => StatusCodes.Status409Conflict,
            DesignAssistant.Codes.Limit => StatusCodes.Status429TooManyRequests,
            _ => StatusCodes.Status422UnprocessableEntity,
        }),
    };

    private static IResult Error(int status, string? message) => Results.Json(new { error = message }, Json, statusCode: status);

    /// <summary>Reads a JSON body of at most <paramref name="max"/> bytes, deep enough for a document; <c>TooLarge</c> when it is longer or nests deeper than any document may.</summary>
    private static async Task<(JsonNode? Body, bool TooLarge)> ReadBodyAsync(HttpContext http, long max)
    {
        if (http.Request.ContentLength > max)
        {
            return (null, true);
        }

        using var buffer = new MemoryStream();
        var chunk = new byte[81920];
        int read;
        while ((read = await http.Request.Body.ReadAsync(chunk, http.RequestAborted)) > 0)
        {
            if (buffer.Length + read > max)
            {
                return (null, true);
            }

            buffer.Write(chunk, 0, read);
        }

        if (buffer.Length == 0)
        {
            return (null, false);
        }

        var bytes = buffer.ToArray();
        try
        {
            return (JsonNode.Parse(bytes, documentOptions: FileContent.ReadOptions), false);
        }
        catch (JsonException)
        {
            return (null, FileContent.TooDeep(bytes));
        }
    }

    /// <summary>The body of an assist: <c>action</c> is <c>generate</c>, <c>fromImage</c> or <c>edit</c>.</summary>
    public sealed record AssistBody(string? Action, string? Prompt, string? PageId, string[]? Selection, long? ImageId, bool? KeepImage, string? Language, long Revision)
    {
        public AssistRequest ToRequest() => new(
            Action switch { "generate" => AiAction.Generate, "fromImage" => AiAction.FromImage, "edit" => AiAction.Edit, _ => AiAction.Test },
            Prompt,
            PageId,
            (Selection ?? []).Where(s => !string.IsNullOrWhiteSpace(s) && s.Length <= 400).Take(DesignAssistant.MaxSelection).ToList(),
            ImageId,
            KeepImage ?? true,
            Language,
            Revision);
    }
}
