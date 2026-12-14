using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Services.Ai;
using Microsoft.AspNetCore.Antiforgery;

namespace MatFig.Services.Designs;

/// <summary>
/// The JSON, image and thumbnail addresses of the editor (<c>/live/…</c>, <c>/img/…</c>, <c>/thumb/…</c>, owner only) and of the link (<c>/s/{token}/…</c>, anonymous, only
/// while the link works). The access is checked in the business layer (<see cref="DesignAccess"/>); something a person may not see answers 404. A JSON request that changes
/// something carries the antiforgery token in the header <c>RequestVerificationToken</c>. A document beyond the limits answers 413, a stale save 409 with the stored revision.
/// </summary>
public static class DesignEndpoints
{
    /// <summary>The rate limit of the comments of guests of a link: 10 a minute per (daily hash of the) address.</summary>
    public const string GuestCommentPolicy = "guest-comments";

    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    /// <summary>The screens of the starter design side by side: the picture of the start page (the same for everybody).</summary>
    private static readonly Lazy<string> Sample = new(() => FileSvg.RenderPage(FileContent.Parse(FileTemplates.Build(FileTemplates.Starter)), 0, 60));

    /// <summary>A body of a save may carry a document of 16 MB and the few fields around it.</summary>
    private const long MaxSaveBody = FileContent.MaxBytes + 64 * 1024;

    public static void MapDesignEndpoints(this IEndpointRouteBuilder app)
    {
        // ---- the document ----
        app.MapGet("/live/files/{id:long}", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var file = await FileService.ContentAsync(db, me.RequiredId, id, http.RequestAborted);
            return file is null
                ? Results.NotFound()
                : Results.Text($$"""{"revision":{{file.Revision}},"name":{{JsonSerializer.Serialize(file.Name)}},"doc":{{file.Content}}}""", "application/json");
        });

        app.MapPut("/live/files/{id:long}", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var (body, tooLarge) = await ReadBodyAsync(http, MaxSaveBody);
            if (tooLarge)
            {
                return Error(StatusCodes.Status413PayloadTooLarge, Localization.Text.T("Files.Limit.Size", FileContent.MaxBytes / 1024 / 1024));
            }

            if (body is not JsonObject o || FileContent.Num(o["revision"]) is not { } revision || o["doc"] is not JsonObject doc)
            {
                return Error(StatusCodes.Status400BadRequest, Localization.Text.T("Files.Invalid"));
            }

            var force = FileContent.Bool(o["force"]) == true;
            var outcome = await FileService.SaveAsync(db, me.RequiredId, id, (long)revision, doc, force, http.RequestAborted);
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
        }).AddEndpointFilter(Antiforgery);

        // ---- images ----
        app.MapGet("/live/files/{id:long}/images", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var images = await ImageService.ListAsync(db, me.RequiredId, id, http.RequestAborted);
            return images is null ? Results.NotFound() : Results.Json(new { images }, Json);
        });

        app.MapPost("/live/files/{id:long}/images", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            if (!http.Request.HasFormContentType)
            {
                return Error(StatusCodes.Status400BadRequest, Localization.Text.T("Images.Type"));
            }

            if (http.Request.ContentLength > ImageService.MaxBytes + 64 * 1024)
            {
                return Error(StatusCodes.Status413PayloadTooLarge, Localization.Text.T("Images.TooLarge", ImageService.MaxBytes / 1024 / 1024));
            }

            var form = await http.Request.ReadFormAsync(http.RequestAborted);
            var upload = form.Files["file"];
            if (upload is null || upload.Length == 0)
            {
                return Error(StatusCodes.Status422UnprocessableEntity, Localization.Text.T("Images.Type"));
            }

            if (upload.Length > ImageService.MaxBytes)
            {
                return Error(StatusCodes.Status413PayloadTooLarge, Localization.Text.T("Images.TooLarge", ImageService.MaxBytes / 1024 / 1024));
            }

            using var buffer = new MemoryStream();
            await upload.CopyToAsync(buffer, http.RequestAborted);
            var name = form["name"].ToString() is { Length: > 0 } n ? n : Path.GetFileNameWithoutExtension(upload.FileName);
            var outcome = await ImageService.UploadAsync(db, me.RequiredId, id, name, buffer.ToArray(), http.RequestAborted);
            return outcome.Status switch
            {
                OutcomeStatus.Ok => Results.Json(new { outcome.Value!.Id, outcome.Value.Width, outcome.Value.Height, outcome.Value.Name, outcome.Value.ContentType, outcome.Value.Size }, Json),
                OutcomeStatus.Denied => Results.NotFound(),
                OutcomeStatus.TooLarge => Error(StatusCodes.Status413PayloadTooLarge, outcome.Error),
                _ => Error(StatusCodes.Status422UnprocessableEntity, outcome.Error),
            };
        }).AddEndpointFilter(Antiforgery).DisableAntiforgery();

        // layers pasted from another file of the person: copies of their images in this file ({ ids } → { map: { old: new } })
        app.MapPost("/live/files/{id:long}/images/import", async (long id, ImageImportBody body, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var outcome = await ImageService.ImportAsync(db, me.RequiredId, id, body.Ids ?? [], http.RequestAborted);
            return outcome.Status == OutcomeStatus.Ok
                ? Results.Json(new { map = outcome.Value!.ToDictionary(p => p.Key.ToString(CultureInfo.InvariantCulture), p => p.Value) }, Json)
                : Results.NotFound();
        }).AddEndpointFilter(Antiforgery);

        app.MapGet("/img/{id:long}", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var image = await ImageService.GetAsync(db, me.RequiredId, id, http.RequestAborted);
            if (image is null)
            {
                return Results.NotFound();
            }

            // an image never changes under its id
            http.Response.Headers.CacheControl = "private, max-age=31536000, immutable";
            return Results.File(image.Bytes, image.ContentType);
        });

        // ---- versions ----
        app.MapGet("/live/files/{id:long}/versions", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var versions = await VersionService.ListAsync(db, me.RequiredId, id, http.RequestAborted);
            return versions is null
                ? Results.NotFound()
                : Results.Json(new { versions = versions.Select(v => new { v.Id, name = v.Title, v.Description, v.Revision, v.IsAuto, v.CreateDate }) }, Json);
        });

        app.MapPost("/live/files/{id:long}/versions", async (long id, VersionBody body, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var outcome = await VersionService.CreateAsync(db, me.RequiredId, id, body.Name, body.Description, http.RequestAborted);
            return outcome.Status switch
            {
                OutcomeStatus.Ok => Results.Json(new { outcome.Value!.Id, name = outcome.Value.Title, outcome.Value.Description, outcome.Value.Revision, outcome.Value.IsAuto, outcome.Value.CreateDate }, Json),
                OutcomeStatus.Denied => Results.NotFound(),
                _ => Error(StatusCodes.Status422UnprocessableEntity, outcome.Error, outcome.Field),
            };
        }).AddEndpointFilter(Antiforgery);

        app.MapPost("/live/files/{id:long}/versions/{vid:long}/restore", async (long id, long vid, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var outcome = await VersionService.RestoreAsync(db, me.RequiredId, id, vid, http.RequestAborted);
            return outcome.Status switch
            {
                OutcomeStatus.Ok => Results.Text($$"""{"revision":{{outcome.Value!.Revision}},"doc":{{outcome.Value.Doc}}}""", "application/json"),
                OutcomeStatus.Denied => Results.NotFound(),
                OutcomeStatus.Stale => Results.Json(new { revision = outcome.Value!.Revision }, Json, statusCode: StatusCodes.Status409Conflict),
                OutcomeStatus.TooLarge => Error(StatusCodes.Status413PayloadTooLarge, outcome.Error),
                _ => Error(StatusCodes.Status422UnprocessableEntity, outcome.Error),
            };
        }).AddEndpointFilter(Antiforgery);

        app.MapDelete("/live/files/{id:long}/versions/{vid:long}", async (long id, long vid, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var outcome = await VersionService.DeleteAsync(db, me.RequiredId, id, vid, http.RequestAborted);
            return outcome.Ok ? Results.NoContent() : Results.NotFound();
        }).AddEndpointFilter(Antiforgery);

        app.MapGet("/thumb/versions/{vid:long}.svg", async (long vid, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var svg = await VersionService.ThumbnailAsync(db, me.RequiredId, vid, http.RequestAborted);
            return svg is null ? Results.NotFound() : Svg(http, svg, "private, max-age=31536000, immutable");
        });

        // ---- comments of the owner ----
        app.MapGet("/live/files/{id:long}/comments", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var comments = await CommentService.ListAsync(db, me.RequiredId, id, http.RequestAborted);
            return comments is null ? Results.NotFound() : Results.Json(new { comments }, Json);
        });

        app.MapPost("/live/files/{id:long}/comments", async (long id, CommentBody body, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var outcome = await CommentService.AddAsync(db, me.RequiredId, id, body.ToInput(), http.RequestAborted);
            return CommentResult(outcome);
        }).AddEndpointFilter(Antiforgery);

        app.MapPost("/live/files/{id:long}/comments/{cid:long}/resolve", async (long id, long cid, ResolveBody body, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var outcome = await CommentService.ResolveAsync(db, me.RequiredId, id, cid, body.Resolved, http.RequestAborted);
            return outcome.Status switch
            {
                OutcomeStatus.Ok => Results.Json(new { resolved = outcome.Value }, Json),
                OutcomeStatus.Denied => Results.NotFound(),
                _ => Error(StatusCodes.Status422UnprocessableEntity, outcome.Error),
            };
        }).AddEndpointFilter(Antiforgery);

        app.MapDelete("/live/files/{id:long}/comments/{cid:long}", async (long id, long cid, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var outcome = await CommentService.DeleteAsync(db, me.RequiredId, id, cid, http.RequestAborted);
            return outcome.Ok ? Results.NoContent() : Results.NotFound();
        }).AddEndpointFilter(Antiforgery);

        // ---- the journal of the AI ----
        app.MapGet("/live/files/{id:long}/journal", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var entries = await JournalService.ListAsync(db, me.RequiredId, id, http.RequestAborted);
            return entries is null ? Results.NotFound() : Results.Json(new { entries }, Json);
        });

        app.MapPost("/live/journal/{id:long}/undo", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var outcome = await JournalService.UndoAsync(db, me.RequiredId, id, http.RequestAborted);
            return outcome.Status switch
            {
                OutcomeStatus.Ok => Results.Text(
                    $$"""{"revision":{{outcome.Value!.File.Revision}},"doc":{{outcome.Value.File.Doc}},"lostLaterChanges":{{(outcome.Value.LostLaterChanges ? "true" : "false")}}}""",
                    "application/json"),
                OutcomeStatus.Denied => Results.NotFound(),
                _ => Error(StatusCodes.Status409Conflict, outcome.Error),
            };
        }).AddEndpointFilter(Antiforgery);

        // ---- thumbnails ----
        app.MapGet("/thumb/{id:long}.svg", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var svg = await FileService.ThumbnailAsync(db, me.RequiredId, id, http.RequestAborted);
            return svg is null
                ? Results.NotFound()
                : Svg(http, svg, http.Request.Query.ContainsKey("v") ? "private, max-age=31536000, immutable" : "private, no-cache");
        });

        app.MapGet("/landing/sample.svg", (HttpContext http) => Svg(http, Sample.Value, "public, max-age=3600")).AllowAnonymous();

        // ---- the link (anonymous: the token is the key) ----
        app.MapGet("/s/{token:guid}/file", async (Guid token, HttpContext http, AppDbContext db) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var file = await ShareService.SharedAsync(db, token, http.RequestAborted);
            return file is null
                ? Results.NotFound()
                : Results.Text(
                    $$"""{"name":{{JsonSerializer.Serialize(file.Name)}},"revision":{{file.Revision}},"inspect":{{B(file.Inspect)}},"comments":{{B(file.Comments)}},"export":{{B(file.Export)}},"prototype":{{B(file.Prototype)}},"doc":{{file.Content}}}""",
                    "application/json");
        }).AllowAnonymous();

        app.MapGet("/s/{token:guid}/img/{id:long}", async (Guid token, long id, HttpContext http, AppDbContext db) =>
        {
            var image = await ImageService.GetSharedAsync(db, token, id, http.RequestAborted);
            if (image is null)
            {
                return Results.NotFound();
            }

            // the link may be switched off at any time: kept for a short while only
            http.Response.Headers.CacheControl = "private, max-age=3600";
            return Results.File(image.Bytes, image.ContentType);
        }).AllowAnonymous();

        app.MapGet("/s/{token:guid}/thumb.svg", async (Guid token, HttpContext http, AppDbContext db) =>
        {
            var svg = await ShareService.SharedThumbnailAsync(db, token, http.RequestAborted);
            return svg is null ? Results.NotFound() : Svg(http, svg, "public, max-age=300");
        }).AllowAnonymous();

        app.MapGet("/s/{token:guid}/comments", async (Guid token, HttpContext http, AppDbContext db) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var comments = await CommentService.SharedListAsync(db, token, http.RequestAborted);
            return comments is null ? Results.NotFound() : Results.Json(new { comments }, Json);
        }).AllowAnonymous();

        app.MapPost("/s/{token:guid}/comments", async (Guid token, GuestCommentBody body, HttpContext http, AppDbContext db, AiRateLimiter hashes) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var hash = hashes.Hash(http.Connection.RemoteIpAddress?.ToString() ?? "unknown");
            var outcome = await CommentService.AddGuestAsync(db, token, body.ToInput(), hash, http.RequestAborted);
            return CommentResult(outcome);
        }).AllowAnonymous().AddEndpointFilter(Antiforgery).RequireRateLimiting(GuestCommentPolicy);
    }

    /// <summary>A POST of a script: the antiforgery token travels in the header <c>RequestVerificationToken</c> (the page writes it).</summary>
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

    /// <summary>
    /// Reads a JSON body of at most <paramref name="max"/> bytes (deep enough for a document: the binding of minimal APIs stops at a depth of 64).
    /// <c>TooLarge</c> when the body is longer; a node of null when it is not JSON.
    /// </summary>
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
            // nested deeper than any document may be: too large, not broken
            return (null, FileContent.TooDeep(bytes));
        }
    }

    private static IResult CommentResult(Outcome<CommentRow> outcome) => outcome.Status switch
    {
        OutcomeStatus.Ok => Results.Json(outcome.Value, Json),
        OutcomeStatus.Denied => Results.NotFound(),
        _ => Error(StatusCodes.Status422UnprocessableEntity, outcome.Error, outcome.Field),
    };

    private static IResult Error(int status, string? message, string? field = null)
        => Results.Json(new { error = message, field }, Json, statusCode: status);

    private static IResult Svg(HttpContext http, string svg, string cache)
    {
        http.Response.Headers.CacheControl = cache;
        http.Response.Headers.ContentSecurityPolicy = "default-src 'none'";
        return Results.Text(svg, "image/svg+xml");
    }

    private static string B(bool value) => value ? "true" : "false";

    public sealed record VersionBody(string? Name, string? Description);

    public sealed record ResolveBody(bool Resolved);

    public sealed record ImageImportBody(long[]? Ids);

    public sealed record CommentBody(string? PageId, string? NodeId, double X, double Y, string? Text, long? ParentId)
    {
        public CommentInput ToInput() => new(PageId, NodeId, X, Y, Text, ParentId);
    }

    public sealed record GuestCommentBody(string? Name, string? PageId, string? NodeId, double X, double Y, string? Text, long? ParentId)
    {
        public CommentInput ToInput() => new(PageId, NodeId, X, Y, Text, ParentId, Name);
    }
}
