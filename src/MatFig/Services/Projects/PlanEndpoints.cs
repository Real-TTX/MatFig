using System.Text.Json;
using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Ai;
using MatFig.Services.Plans;

namespace MatFig.Services.Projects;

/// <summary>
/// The JSON and picture addresses of the editor and of the link. The owner is checked in the business layer (<see cref="FloorService"/>, <see cref="ImageService"/>,
/// <see cref="ProjectService"/>); a project you may not see answers 404. The link reaches a project only by its token and only while it is on.
/// </summary>
public static class PlanEndpoints
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public static void MapPlanEndpoints(this IEndpointRouteBuilder app)
    {
        // ---- the plan of a floor ----
        app.MapGet("/live/floors/{id:long}", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var floor = await FloorService.GetAsync(db, me.RequiredId, id, http.RequestAborted);
            return floor is null ? Results.NotFound() : Results.Text($$"""{"plan":{{floor.Content}},"revision":{{floor.Revision}}}""", "application/json");
        });

        app.MapPut("/live/floors/{id:long}", async (long id, SaveBody body, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            http.Response.Headers.CacheControl = "no-store";
            var json = body.Plan.ValueKind == JsonValueKind.Object ? body.Plan.GetRawText() : null;
            if (json is null)
            {
                return Results.Json(new { error = Text.T("Plan.Invalid") }, Json, statusCode: StatusCodes.Status422UnprocessableEntity);
            }

            var outcome = await FloorService.SavePlanAsync(db, me.RequiredId, id, json, body.Revision, http.RequestAborted);
            if (outcome.NotAllowed)
            {
                return Results.NotFound();
            }

            if (outcome.Conflict)
            {
                return Results.Text($$"""{"conflict":true,"plan":{{outcome.Value!.Json}},"revision":{{outcome.Value.Revision}}}""", "application/json", statusCode: StatusCodes.Status409Conflict);
            }

            return outcome.Ok
                ? Results.Text($$"""{"plan":{{outcome.Value!.Json}},"revision":{{outcome.Value.Revision}}}""", "application/json")
                : Results.Json(new { error = outcome.Error }, Json, statusCode: StatusCodes.Status422UnprocessableEntity);
        }).AddEndpointFilter(AiEndpoints.Antiforgery);

        // ---- pictures ----
        app.MapPost("/live/projects/{id:long}/images", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            if (!http.Request.HasFormContentType)
            {
                return Results.BadRequest();
            }

            var form = await http.Request.ReadFormAsync(http.RequestAborted);
            var file = form.Files["file"];
            if (file is null || file.Length == 0)
            {
                return Results.Json(new { error = Text.T("Images.Type") }, Json, statusCode: StatusCodes.Status422UnprocessableEntity);
            }

            if (file.Length > ImageService.MaxBytes)
            {
                return Results.Json(new { error = Text.T("Images.TooLarge", ImageService.MaxBytes / 1024 / 1024) }, Json, statusCode: StatusCodes.Status422UnprocessableEntity);
            }

            using var buffer = new MemoryStream();
            await file.CopyToAsync(buffer, http.RequestAborted);
            var kind = form["kind"].ToString() == "render" ? ProjectImageKind.Render : ProjectImageKind.Sketch;
            long? floorId = long.TryParse(form["floorId"], out var f) ? f : null;
            var outcome = await ImageService.UploadAsync(db, me.RequiredId, id, floorId, kind, form["name"].ToString() is { Length: > 0 } n ? n : Path.GetFileNameWithoutExtension(file.FileName), buffer.ToArray(), http.RequestAborted);
            if (outcome.NotAllowed)
            {
                return Results.NotFound();
            }

            return outcome.Ok
                ? Results.Json(new { outcome.Value!.Id, outcome.Value.Name, outcome.Value.Width, outcome.Value.Height, kind = outcome.Value.Kind == ProjectImageKind.Render ? "render" : "sketch", url = $"/img/{outcome.Value.Id}" }, Json)
                : Results.Json(new { error = outcome.Error }, Json, statusCode: StatusCodes.Status422UnprocessableEntity);
        }).AddEndpointFilter(AiEndpoints.Antiforgery).DisableAntiforgery();

        app.MapGet("/img/{id:long}", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var image = await ImageService.GetAsync(db, me.RequiredId, id, http.RequestAborted);
            if (image is null)
            {
                return Results.NotFound();
            }

            http.Response.Headers.CacheControl = "private, max-age=86400";
            return Results.File(image.Data, image.ContentType, lastModified: image.UpdateDate);
        });

        app.MapGet("/s/{token:guid}/img/{id:long}", async (Guid token, long id, HttpContext http, AppDbContext db) =>
        {
            var image = await ImageService.GetSharedAsync(db, token, id, http.RequestAborted);
            if (image is null)
            {
                return Results.NotFound();
            }

            http.Response.Headers.CacheControl = "public, max-age=3600";
            return Results.File(image.Data, image.ContentType, lastModified: image.UpdateDate);
        }).AllowAnonymous();

        // ---- the plan as a picture: the thumbnail of a project, a floor of the link ----
        app.MapGet("/p/{id:long}/thumb.svg", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var thumb = await ProjectService.ThumbnailAsync(db, me.RequiredId, id, http.RequestAborted);
            if (thumb is null)
            {
                return Results.NotFound();
            }

            http.Response.Headers.CacheControl = http.Request.Query.ContainsKey("v") ? "private, max-age=31536000, immutable" : "no-cache";
            return Results.Text(PlanSvg.Render(thumb.Value.Plan, new PlanSvg.Options(Labels: false), Languages.Current), "image/svg+xml");
        });

        app.MapGet("/p/floors/{id:long}/plan.svg", async (long id, HttpContext http, AppDbContext db, CurrentUser me) =>
        {
            var floor = await FloorService.GetAsync(db, me.RequiredId, id, http.RequestAborted);
            if (floor is null)
            {
                return Results.NotFound();
            }

            http.Response.Headers.CacheControl = "no-cache";
            return Results.Text(PlanSvg.Render(floor.Content, new PlanSvg.Options(Background: http.Request.Query.ContainsKey("white")), Languages.Current), "image/svg+xml");
        });

        app.MapGet("/s/{token:guid}/plan.svg", async (Guid token, long? floor, HttpContext http, AppDbContext db) =>
        {
            var plan = await ProjectService.SharedThumbnailAsync(db, token, floor, http.RequestAborted);
            if (plan is null)
            {
                return Results.NotFound();
            }

            http.Response.Headers.CacheControl = "public, max-age=300";
            return Results.Text(PlanSvg.Render(plan, new PlanSvg.Options(Labels: http.Request.Query["labels"] != "0"), Languages.Current), "image/svg+xml");
        }).AllowAnonymous();

        // ---- the sample flat on the start page (anonymous, the same for everybody) ----
        app.MapGet("/landing/plan.svg", (HttpContext http) =>
        {
            http.Response.Headers.CacheControl = "private, max-age=3600";
            return Results.Text(PlanSvg.Render(PlanTemplates.Build(PlanTemplates.Flat), new PlanSvg.Options(Padding: 40), Languages.Current), "image/svg+xml");
        }).AllowAnonymous();

        // ---- the plans of the link for the viewer (2D and 3D) ----
        app.MapGet("/s/{token:guid}/plans", async (Guid token, HttpContext http, AppDbContext db) =>
        {
            var overview = await ProjectService.SharedOverviewAsync(db, token, http.RequestAborted);
            if (overview is null)
            {
                return Results.NotFound();
            }

            var floors = new JsonArray();
            foreach (var f in overview.Floors)
            {
                // the underlay is a sketch: never on the link
                var plan = PlanContent.Parse(f.Content) ?? [];
                plan["underlay"] = null;
                floors.Add(new JsonObject { ["id"] = f.Id, ["name"] = f.Name, ["level"] = f.Level, ["ceiling"] = f.CeilingHeight, ["plan"] = plan });
            }

            http.Response.Headers.CacheControl = "no-cache";
            return Results.Text(new JsonObject { ["name"] = overview.Project.Name, ["floors"] = floors }.ToJsonString(), "application/json");
        }).AllowAnonymous();
    }

    public sealed record SaveBody(JsonElement Plan, int Revision);
}
