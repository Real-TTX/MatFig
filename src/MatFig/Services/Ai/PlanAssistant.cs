using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Plans;
using MatFig.Services.Projects;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Ai;

/// <summary>What the editor asks: the action, the request in words, the sketch (a picture of the project) or the room, and the revision of the floor it sees.</summary>
public sealed record AssistRequest(AiAction Action, string? Prompt, long? ImageId, string? RoomId, bool KeepItems, string? Language, int BaseRevision);

/// <summary>What comes back: the words of the AI, the plan as stored now, its revision, the journal entry that undoes it, the run and what it cost.</summary>
public sealed record AssistResult(string Message, string Plan, int Revision, long JournalId, long RunId, int Tokens, int Dropped);

/// <summary>An assist that did not deliver: the reason for the person, a code, and for an administrator the page that fixes it.</summary>
public sealed record AssistFailure(string Message, string Code, string? SettingsUrl = null);

/// <summary>
/// The AI of the editor. Three actions on one floor:
/// <list type="bullet">
/// <item><b>Sketch</b>: a picture of a plan (uploaded to the project) becomes walls, openings, rooms; the picture stays under the plan as the underlay.</item>
/// <item><b>Furnish</b>: one room gets furniture of the catalog (inside its outline; what stood there goes unless <c>KeepItems</c>).</item>
/// <item><b>Edit</b>: a request in words changes the whole plan.</item>
/// </list>
/// The code decides what the model sees (the floor of the person, never another; the details of the project only with <see cref="AiSettings.SendProjectDetails"/>) and checks
/// what it answers (<see cref="PlanContent"/>: allow-lists, ranges, references). Each change is stored at once and written to the journal, so it can be undone, the newest first.
/// </summary>
public static class PlanAssistant
{
    public const int MaxPromptLength = 2000;

    public static async Task<(AssistResult? Result, AssistFailure? Failure)> AssistAsync(AppDbContext db, IServiceProvider services, long userId, long floorId, AssistRequest request, string? address, bool isAdmin, CancellationToken ct = default)
    {
        var prepared = await PrepareAsync(db, services, userId, floorId, request, ct);
        if (prepared.Failure is not null)
        {
            return (null, prepared.Failure);
        }

        var (floor, project, messages, image) = (prepared.Floor!, prepared.Project!, prepared.Messages!, prepared.Image);
        if (floor.Revision != request.BaseRevision)
        {
            return (null, new AssistFailure(Text.T("Ai.Assist.Stale"), "stale"));
        }

        var settings = await AiSettings.LoadAsync(db, ct);
        var field = request.Action switch { AiAction.Furnish => "items", AiAction.Edit => "plan", _ => "walls" };
        var outcome = await AiService.RunAsync(db, services, new AiService.Call(request.Action, messages, field, project.Id, floor.Id, userId, address, Prompt(request)), ct);
        if (!outcome.Ok)
        {
            var url = !isAdmin ? null : outcome.Code switch
            {
                AiService.Codes.NotConfigured => "/Admin/Ai/Profiles",
                AiService.Codes.Disabled or AiService.Codes.Limit => "/Admin/Ai",
                _ => null,
            };
            return (null, new AssistFailure(outcome.Error ?? Text.T("Ai.NoAnswer"), outcome.Code ?? AiService.Codes.Failed, url));
        }

        var answer = JsonNode.Parse(outcome.Result!.Value.GetRawText()) as JsonObject ?? [];
        var current = PlanContent.Parse(floor.Content) ?? [];
        var (merged, problem) = request.Action switch
        {
            AiAction.Sketch => MergeSketch(current, answer, image),
            AiAction.Furnish => MergeFurnish(current, answer, request.RoomId!, request.KeepItems),
            _ => MergeEdit(current, answer),
        };
        var checkedPlan = merged is null ? null : PlanContent.Normalize(merged, await ImageService.IdsAsync(db, project.Id, ct));
        if (checkedPlan is not { Ok: true })
        {
            outcome.Run.Status = AiRunStatus.Error;
            outcome.Run.Error = problem ?? checkedPlan?.Problem ?? "invalid plan";
            await db.SaveChangesAsync(CancellationToken.None);
            return (null, new AssistFailure(Text.T("Ai.Assist.Invalid", outcome.Run.Error), AiService.Codes.Failed));
        }

        // a stored plan, one entry of the journal, and a line in the log of the run
        var before = floor.Content;
        var tracked = await db.Floors.FirstAsync(f => f.Id == floor.Id, ct);
        try
        {
            await FloorService.StoreAsync(db, tracked, checkedPlan.Json!, ct);
        }
        catch (DbUpdateConcurrencyException)
        {
            return (null, new AssistFailure(Text.T("Ai.Assist.Stale"), "stale"));
        }

        var message = StringOf(answer["message"]) is { Length: > 0 } m ? (m.Length > 2000 ? m[..2000] : m) : Text.T("Ai.Assist.Done");
        var journal = await JournalService.RecordAsync(db, tracked, outcome.Run.Id, JournalTitle(request, current), before, userId, ct);
        outcome.Run.Steps.Add(new AiRunStep
        {
            Kind = AiStepKind.Action,
            Number = outcome.Run.Steps.Count + 1,
            Text = $"Plan of floor {floor.Id} stored (revision {tracked.Revision}, journal {journal.Id}); {checkedPlan.Dropped} objects dropped by the check.",
            OccurredDate = DateTime.UtcNow,
            CreateUserId = userId,
        });
        await db.SaveChangesAsync(CancellationToken.None);
        return (new AssistResult(message, tracked.Content, tracked.Revision, journal.Id, outcome.Run.Id, outcome.Run.TotalTokens, checkedPlan.Dropped), null);
    }

    /// <summary>The exact text that would go to the model for this request ("Show the full instruction"), pictures as a line with their name and size.</summary>
    public static async Task<(string? Text, AssistFailure? Failure)> PreviewAsync(AppDbContext db, IServiceProvider services, long userId, long floorId, AssistRequest request, CancellationToken ct = default)
    {
        var prepared = await PrepareAsync(db, services, userId, floorId, request, ct);
        if (prepared.Failure is not null)
        {
            return (null, prepared.Failure);
        }

        var sb = new StringBuilder();
        foreach (var m in prepared.Messages!)
        {
            sb.Append("[").Append(m.Role).Append("]\n").Append(m.Content).Append("\n\n");
            foreach (var a in m.Attachments)
            {
                sb.Append("[").Append(a.Kind).Append(": ").Append(a.Name).Append(", ").Append(a.MediaType).Append(", ").Append(a.Data.Length * 3 / 4 / 1024).Append(" KB]\n\n");
            }
        }

        return (sb.ToString().TrimEnd(), null);
    }

    private sealed record Prepared(Floor? Floor, Project? Project, List<AiMessage>? Messages, ProjectImage? Image, AssistFailure? Failure);

    /// <summary>Checks the request and builds the messages: the floor must be the person's, the picture of the same project, the room on this floor.</summary>
    private static async Task<Prepared> PrepareAsync(AppDbContext db, IServiceProvider services, long userId, long floorId, AssistRequest request, CancellationToken ct)
    {
        Prepared Fail(string message, string code = "invalid") => new(null, null, null, null, new AssistFailure(message, code));

        var floor = await FloorService.GetAsync(db, userId, floorId, ct);
        var project = floor is null ? null : await ProjectService.GetAsync(db, userId, floor.ProjectId, ct);
        if (floor is null || project is null)
        {
            return Fail(Text.T("Errors.NotFound.Text"), "denied");
        }

        var prompt = (request.Prompt ?? string.Empty).Trim();
        if (prompt.Length > MaxPromptLength)
        {
            prompt = prompt[..MaxPromptLength];
        }

        ProjectImage? image = null;
        JsonObject? room = null;
        var plan = PlanContent.Parse(floor.Content) ?? [];
        switch (request.Action)
        {
            case AiAction.Sketch:
                image = request.ImageId is { } id ? await db.ProjectImages.AsNoTracking().FirstOrDefaultAsync(i => i.Id == id && i.ProjectId == project.Id, ct) : null;
                if (image is null)
                {
                    return Fail(Text.T("Ai.Assist.NoSketch"));
                }

                break;
            case AiAction.Furnish:
                room = PlanContent.Objects(plan, "rooms").FirstOrDefault(r => PlanContent.Str(r["id"]) == request.RoomId);
                if (room is null)
                {
                    return Fail(Text.T("Ai.Assist.NoRoom"));
                }

                break;
            case AiAction.Edit:
                if (prompt.Length == 0)
                {
                    return Fail(Text.T("Ai.Assist.Empty"));
                }

                break;
            default:
                return Fail(Text.T("Ai.Assist.Empty"));
        }

        var settings = await AiSettings.LoadAsync(db, ct);
        var language = Languages.Normalize(request.Language);
        var operatorText = services.GetRequiredService<IConfiguration>()[AiInstructions.OperatorVariable];
        var messages = new List<AiMessage>
        {
            AiMessage.System(AiInstructions.System(settings, operatorText, request.Action, language)),
            AiMessage.User(Situation(settings, project, floor, plan, room, request.Action, prompt, request.KeepItems)),
        };
        if (image is not null)
        {
            messages[^1].Attachments.Add(new AiAttachment { Kind = "image", MediaType = image.ContentType, Name = image.Name, Data = Convert.ToBase64String(image.Data) });
        }

        return new Prepared(floor, project, messages, image, null);
    }

    /// <summary>The situation (the innermost layer): the floor, the plan as JSON, the room, the request. The project's name and address only when the installation allows it.</summary>
    public static string Situation(AiSettings settings, Project project, Floor floor, JsonObject plan, JsonObject? room, AiAction action, string prompt, bool keepItems)
    {
        var sb = new StringBuilder("## Situation\n");
        if (settings.SendProjectDetails)
        {
            sb.Append("Project: ").Append(project.Name).Append('\n');
            if (!string.IsNullOrWhiteSpace(project.Description))
            {
                sb.Append("Description: ").Append(project.Description).Append('\n');
            }

            if (!string.IsNullOrWhiteSpace(project.Address))
            {
                sb.Append("Address: ").Append(project.Address).Append('\n');
            }
        }

        sb.Append("Floor: ").Append(floor.Name).Append(" (level ").Append(floor.Level).Append("), ceiling height ").Append(floor.CeilingHeight)
          .Append(" cm, usual inner wall ").Append(floor.WallThickness).Append(" cm\n");
        var shown = plan.DeepClone().AsObject();
        shown.Remove("underlay");
        shown.Remove("v");
        sb.Append("The plan now (JSON):\n").Append(shown.ToJsonString()).Append("\n\n");
        switch (action)
        {
            case AiAction.Sketch:
                sb.Append(PlanContent.Objects(plan, "walls").Any()
                    ? "The floor has a plan already; your answer REPLACES it (the person can undo).\n"
                    : "The floor is empty.\n");
                sb.Append("The attached picture is the sketch.\n");
                break;
            case AiAction.Furnish:
                sb.Append("The room to furnish: id ").Append(PlanContent.Str(room!["id"])).Append(", \"").Append(PlanContent.Str(room["name"])).Append("\" (")
                  .Append(PlanContent.Str(room["type"])).Append("), outline ").Append(room["pts"]!.ToJsonString()).Append('\n');
                sb.Append(keepItems ? "Keep the furniture that stands in the room and add to it (do not repeat it in your answer).\n" : "The furniture that stands in the room now is replaced by your answer.\n");
                break;
        }

        sb.Append("\nThe request of the person:\n").Append(prompt.Length > 0 ? prompt : action == AiAction.Sketch ? "Turn the sketch into a floor plan." : "Furnish the room nicely.");
        return sb.ToString();
    }

    // ---- merging the answer -----------------------------------------------------------------------------------------------------

    /// <summary>The sketch replaces the plan; the picture lies under it, placed by the outline the model saw (else stretched over the plan).</summary>
    public static (JsonObject? Plan, string? Problem) MergeSketch(JsonObject current, JsonObject answer, ProjectImage? image)
    {
        if (answer["walls"] is not JsonArray walls || walls.Count == 0)
        {
            return (null, "the answer has no walls");
        }

        var plan = new JsonObject
        {
            ["v"] = 1,
            ["walls"] = walls.DeepClone(),
            ["openings"] = (answer["openings"] as JsonArray)?.DeepClone() ?? new JsonArray(),
            ["rooms"] = (answer["rooms"] as JsonArray)?.DeepClone() ?? new JsonArray(),
            ["items"] = (answer["items"] as JsonArray)?.DeepClone() ?? new JsonArray(),
            ["underlay"] = null,
        };
        if (image is not null && image.Width > 0 && image.Height > 0)
        {
            plan["underlay"] = Underlay(plan, answer["outline"] as JsonArray, image);
        }

        return (plan, null);
    }

    /// <summary>Where the picture goes: the outline (fractions of the picture) is laid over the bounds of the walls.</summary>
    private static JsonObject? Underlay(JsonObject plan, JsonArray? outline, ProjectImage image)
    {
        var points = PlanContent.Objects(plan, "walls").SelectMany(w => new[] { PlanContent.Point(w["a"]), PlanContent.Point(w["b"]) }).Where(p => p is not null).Select(p => p!.Value).ToList();
        if (points.Count == 0)
        {
            return null;
        }

        double minX = points.Min(p => p.X), maxX = points.Max(p => p.X), minY = points.Min(p => p.Y);
        double left = 0, top = 0, right = 1;
        if (outline is { Count: 4 } && PlanContent.Number(outline[0]) is { } l && PlanContent.Number(outline[1]) is { } t && PlanContent.Number(outline[2]) is { } r
            && l is >= 0 and < 1 && r is > 0 and <= 1 && r - l > 0.1 && t is >= 0 and < 1)
        {
            (left, top, right) = (l, t, r);
        }

        var scale = (maxX - minX) / Math.Max(1, (right - left) * image.Width);
        return new JsonObject
        {
            ["image"] = image.Id,
            ["x"] = minX - left * image.Width * scale,
            ["y"] = minY - top * image.Height * scale,
            ["scale"] = scale,
            ["opacity"] = 0.35,
            ["visible"] = true,
        };
    }

    /// <summary>The furniture of the answer goes into the room (an item whose centre is outside the outline is dropped); the old furniture of the room goes unless kept.</summary>
    public static (JsonObject? Plan, string? Problem) MergeFurnish(JsonObject current, JsonObject answer, string roomId, bool keepItems)
    {
        if (answer["items"] is not JsonArray items)
        {
            return (null, "the answer has no items");
        }

        var plan = current.DeepClone().AsObject();
        var room = PlanContent.Objects(plan, "rooms").FirstOrDefault(r => PlanContent.Str(r["id"]) == roomId);
        if (room is null)
        {
            return (null, "the room is gone");
        }

        var outline = (room["pts"] as JsonArray ?? []).Select(PlanContent.Point).Where(p => p is not null).Select(p => p!.Value).ToList();
        bool Inside(JsonObject i) => PlanContent.Number(i["x"]) is { } x && PlanContent.Number(i["y"]) is { } y && Contains(outline, (x, y));

        var list = plan["items"] as JsonArray ?? [];
        var kept = new JsonArray();
        foreach (var i in list.OfType<JsonObject>())
        {
            if (keepItems || !Inside(i))
            {
                kept.Add(i.DeepClone());
            }
        }

        foreach (var i in items.OfType<JsonObject>().Take(60))
        {
            if (Inside(i))
            {
                kept.Add(i.DeepClone());
            }
        }

        plan["items"] = kept;
        if (PlanContent.Color(answer["wall"]) is { } wall)
        {
            room["wall"] = wall;
        }

        if (PlanContent.Str(answer["finish"]) is { } finish && Catalog.IsWallFinish(finish))
        {
            room["finish"] = finish;
        }

        if (PlanContent.Str(answer["floor"]) is { } floor && Catalog.IsFlooring(floor))
        {
            room["floor"] = floor;
        }

        return (plan, null);
    }

    /// <summary>The whole new plan of the answer; the underlay stays as it was.</summary>
    public static (JsonObject? Plan, string? Problem) MergeEdit(JsonObject current, JsonObject answer)
    {
        if (answer["plan"] is not JsonObject next)
        {
            return (null, "the answer has no plan");
        }

        var plan = next.DeepClone().AsObject();
        plan["v"] = 1;
        plan["underlay"] = current["underlay"]?.DeepClone();
        return (plan, null);
    }

    public static bool Contains(IReadOnlyList<(double X, double Y)> pts, (double X, double Y) p)
    {
        var inside = false;
        for (int i = 0, j = pts.Count - 1; i < pts.Count; j = i++)
        {
            var (a, b) = (pts[i], pts[j]);
            if ((a.Y > p.Y) != (b.Y > p.Y) && p.X < (b.X - a.X) * (p.Y - a.Y) / (b.Y - a.Y) + a.X)
            {
                inside = !inside;
            }
        }

        return inside;
    }

    private static string? StringOf(JsonNode? node) => PlanContent.Str(node)?.Trim();

    private static string Prompt(AssistRequest r) => r.Action switch
    {
        AiAction.Sketch => "[sketch] " + (r.Prompt ?? string.Empty),
        AiAction.Furnish => $"[furnish {r.RoomId}] " + (r.Prompt ?? string.Empty),
        _ => r.Prompt ?? string.Empty,
    };

    private static string JournalTitle(AssistRequest r, JsonObject plan)
    {
        var words = (r.Prompt ?? string.Empty).Trim();
        if (words.Length > 80)
        {
            words = words[..80] + "…";
        }

        return r.Action switch
        {
            AiAction.Sketch => Text.T("Journal.Sketch"),
            AiAction.Furnish => Text.T("Journal.Furnish", PlanContent.Objects(plan, "rooms").Where(x => PlanContent.Str(x["id"]) == r.RoomId).Select(x => PlanContent.Str(x["name"])).FirstOrDefault() ?? string.Empty)
                + (words.Length > 0 ? $": {words}" : string.Empty),
            _ => words.Length > 0 ? words : Text.T("Journal.Edit"),
        };
    }
}
