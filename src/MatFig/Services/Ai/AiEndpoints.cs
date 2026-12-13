using System.Text.Json;
using MatFig.Data;
using MatFig.Services.Projects;
using Microsoft.AspNetCore.Antiforgery;

namespace MatFig.Services.Ai;

/// <summary>
/// The JSON addresses of the AI: the assistant of the editor (<c>POST /live/floors/{id}/ai</c>, the preview of the full instruction, the journal and its undo; the owner is checked in
/// <see cref="PlanAssistant"/> and <see cref="JournalService"/>) and the helpers of the profile page for administrators (the models of a provider, the state of a ChatGPT sign-in;
/// checked in <see cref="AiAdmin"/>). A key typed into the page goes as a header, never in the address.
/// </summary>
public static class AiEndpoints
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static void MapAiEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/live/floors/{id:long}/ai", async (long id, AssistBody body, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var (result, failure) = await PlanAssistant.AssistAsync(db, http.RequestServices, me.RequiredId, id, body.ToRequest(), http.Connection.RemoteIpAddress?.ToString(), me.IsAdmin, http.RequestAborted);
            http.Response.Headers.CacheControl = "no-store";
            if (failure is not null)
            {
                return failure.Code == "denied"
                    ? Results.NotFound()
                    : Results.Json(new { error = failure.Message, code = failure.Code, settingsUrl = failure.SettingsUrl }, Json, statusCode: failure.Code == "stale" ? StatusCodes.Status409Conflict : StatusCodes.Status422UnprocessableEntity);
            }

            return Results.Text($$"""{"message":{{JsonSerializer.Serialize(result!.Message)}},"plan":{{result.Plan}},"revision":{{result.Revision}},"journalId":{{result.JournalId}},"runId":{{result.RunId}},"tokens":{{result.Tokens}},"dropped":{{result.Dropped}}}""", "application/json");
        }).AddEndpointFilter(Antiforgery);

        app.MapPost("/live/floors/{id:long}/ai/preview", async (long id, AssistBody body, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var (text, failure) = await PlanAssistant.PreviewAsync(db, http.RequestServices, me.RequiredId, id, body.ToRequest(), http.RequestAborted);
            http.Response.Headers.CacheControl = "no-store";
            return failure is null ? Results.Json(new { instruction = text }, Json)
                : failure.Code == "denied" ? Results.NotFound() : Results.Json(new { error = failure.Message }, Json, statusCode: StatusCodes.Status422UnprocessableEntity);
        }).AddEndpointFilter(Antiforgery);

        app.MapGet("/live/ai/available", async (HttpContext http, AppDbContext db) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            return Results.Json(new { available = await AiService.IsAvailableAsync(db, http.RequestServices, http.RequestAborted) }, Json);
        });

        app.MapGet("/live/floors/{id:long}/journal", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var rows = await JournalService.ListAsync(db, me.RequiredId, id, http.RequestAborted);
            return Results.Json(new { entries = rows }, Json);
        });

        app.MapPost("/live/journal/{id:long}/undo", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var outcome = await JournalService.UndoAsync(db, me.RequiredId, id, http.RequestAborted);
            http.Response.Headers.CacheControl = "no-store";
            if (outcome.NotAllowed)
            {
                return Results.NotFound();
            }

            return outcome.Ok
                ? Results.Text($$"""{"plan":{{outcome.Value!.Plan.Json}},"revision":{{outcome.Value.Plan.Revision}},"lostLaterChanges":{{(outcome.Value.LostLaterChanges ? "true" : "false")}}}""", "application/json")
                : Results.Json(new { error = outcome.Error }, Json, statusCode: StatusCodes.Status409Conflict);
        }).AddEndpointFilter(Antiforgery);

        app.MapGet("/live/ai/models", async (AiProvider provider, long? id, string? baseUrl, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var (models, error) = await AiAdmin.ModelsAsync(new AiContext(db, http.RequestServices, me.RequiredId), id, provider, baseUrl, http.Request.Headers["X-Ai-Key"].ToString(), http.RequestAborted);
            http.Response.Headers.CacheControl = "no-store";
            return Results.Json(new { models = models?.Select(m => new { m.Id, m.Name, m.Free }), error }, Json);
        });

        app.MapGet("/live/ai/profiles/{id:long}/chatgpt", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var status = await AiAdmin.ChatGptStatusAsync(new AiContext(db, http.RequestServices, me.RequiredId), id, poll: true, http.RequestAborted);
            http.Response.Headers.CacheControl = "no-store";
            return status is null ? Results.NotFound() : Results.Json(ChatGptAccount.StatusJson(status), Json);
        });
    }

    /// <summary>A POST of a script: the antiforgery token travels in the header <c>RequestVerificationToken</c> (the editor reads it from the page).</summary>
    public static async ValueTask<object?> Antiforgery(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        var http = context.HttpContext;
        try
        {
            await http.RequestServices.GetRequiredService<IAntiforgery>().ValidateRequestAsync(http);
        }
        catch (AntiforgeryValidationException)
        {
            return Results.BadRequest();
        }

        return await next(context);
    }

    public sealed record AssistBody(string? Action, string? Prompt, long? ImageId, string? RoomId, bool KeepItems, string? Language, int Revision)
    {
        public AssistRequest ToRequest() => new(
            Action switch { "sketch" => AiAction.Sketch, "furnish" => AiAction.Furnish, _ => AiAction.Edit },
            Prompt, ImageId, RoomId, KeepItems, Language, Revision);
    }
}
