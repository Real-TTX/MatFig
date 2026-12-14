using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Designs;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Ai;

/// <summary>
/// What the editor asks: the action, the request in words, the page the person looks at and the layers they selected, the picture (an image of the same file) for
/// <see cref="AiAction.FromImage"/> and whether it stays in the design as a reference, the language of the page, and the revision of the file the editor has.
/// </summary>
public sealed record AssistRequest(AiAction Action, string? Prompt, string? PageId, IReadOnlyList<string> Selection, long? ImageId, bool KeepImage, string? Language, long Revision);

/// <summary>
/// What comes back: the words of the AI, the document as stored now and its revision, the journal entry that undoes it, the run and what it cost, how many layers the check
/// or the scope left out, the page that changed and the layers to show (the new screens, or what was changed).
/// </summary>
public sealed record AssistResult(string Message, string Doc, long Revision, long JournalId, long RunId, int Tokens, int Dropped, string PageId, IReadOnlyList<string> Focus);

/// <summary>An assist that did not deliver: the reason for the person, a code (<see cref="DesignAssistant.Codes"/>) and, for an administrator, the page that fixes it.</summary>
public sealed record AssistFailure(string Message, string Code, string? SettingsUrl = null);

/// <summary>A picture of the file the AI reads and that may stay next to the new screen as a reference.</summary>
public sealed record ReferenceImage(long Id, string Name, int Width, int Height);

/// <summary>An answer of the AI merged into a document: the new document (not checked yet), the layers to show, how many changes were outside the scope, or why it is unusable.</summary>
public sealed record MergeResult(JsonObject? Doc, IReadOnlyList<string> Focus, int Dropped, string? Problem)
{
    public static MergeResult Fail(string problem) => new(null, [], 0, problem);
}

/// <summary>
/// The AI of the editor. Three actions on one design file of the person (never another: <see cref="DesignAccess"/>):
/// <list type="bullet">
/// <item><b>Generate</b>: a request in words becomes a new screen (a top-level frame, or a few) placed to the right of the content of the page.</item>
/// <item><b>FromImage</b>: a picture of the file (a screenshot, a sketch) becomes an editable screen; the picture may stay beside it as a locked reference.</item>
/// <item><b>Edit</b>: a request changes the selected layers (or the page): changes of fields, new layers, removed layers – only inside that scope.</item>
/// </list>
/// The code decides what the model sees (the page, the selection, styles and components, size-limited; the names of the project and the file only with
/// <see cref="AiSettings.SendProjectDetails"/>) and what of its answer is used: new layers get fresh ids, changes outside the scope are dropped, linked styles are resolved,
/// and the whole document passes <see cref="FileContent.Normalize(JsonNode?, IReadOnlySet{long}?)"/> before it is stored with a new revision
/// (<see cref="FileService.StoreAsync"/>) and written to the journal (<see cref="JournalService"/>), so it can be undone, the newest first.
/// </summary>
public static class DesignAssistant
{
    public const int MaxPromptLength = 4000;
    public const int MaxSelection = 500;
    public const int MaxNewNodes = 5000;
    public const int MaxNewScreens = 12;
    public const int MaxScopeChars = 60_000;
    public const int MaxSampleChars = 16_000;
    public const int MaxStylesShown = 150;
    public const int MaxComponentsShown = 40;
    public const int MaxScreensShown = 60;

    /// <summary>The space between the content of a page and a new screen, and between a reference picture and its screen.</summary>
    public const double Gap = 160;

    public const double ReferenceGap = 80;

    public static class Codes
    {
        public const string Denied = "denied";
        public const string Invalid = "invalid";
        public const string Stale = "stale";
        public const string Limit = AiService.Codes.Limit;
        public const string Failed = AiService.Codes.Failed;
    }

    /// <summary>Fields a change cannot set (layers are added and removed instead; the editor's own markers of virtual layers never come from outside).</summary>
    private static readonly HashSet<string> Unsettable = new(StringComparer.Ordinal) { "id", "type", "children", "virtual", "sourceId", "instanceId", "parentId" };

    /// <summary>Objects a change merges field by field.</summary>
    private static readonly HashSet<string> MergedObjects = new(StringComparer.Ordinal) { "text", "layout", "constraints", "sizing" };

    /// <summary>The fields a layer shown by an instance may differ in (docs/FIG-FORMAT.md, <c>overrides</c>).</summary>
    private static readonly string[] OverrideFields = ["characters", "fills", "strokes", "visible", "text", "opacity"];

    /// <summary>The look an instance carries itself, copied from its component when it is made (<c>model.js: INSTANCE_ROOT_FIELDS</c>, <c>newInstance</c>).</summary>
    private static readonly string[] InstanceRootFields =
        ["fills", "strokes", "strokeWidth", "strokeAlign", "strokeDash", "cornerRadius", "effects", "opacity", "blendMode", "clipContent", "fillStyleId", "strokeStyleId", "effectStyleId", "exports"];

    private static readonly HashSet<string> Containers = new(StringComparer.Ordinal) { "frame", "group", "component" };

    // ---- the run ------------------------------------------------------------------------------------------------------------

    public static async Task<(AssistResult? Result, AssistFailure? Failure)> AssistAsync(AppDbContext db, IServiceProvider services, long userId, long fileId, AssistRequest request,
        string? address, bool isAdmin, CancellationToken ct = default)
    {
        var prepared = await PrepareAsync(db, services, userId, fileId, request, ct);
        if (prepared.Failure is not null)
        {
            return (null, prepared.Failure);
        }

        var file = prepared.File!;
        if (file.Revision != request.Revision)
        {
            return (null, new AssistFailure(Text.T("Ai.Design.Stale"), Codes.Stale));
        }

        var outcome = await AiService.RunAsync(db, services,
            new AiService.Call(request.Action, prepared.Messages!, AiInstructions.RequiredField(request.Action), file.ProjectId, file.Id, userId, address, RunPrompt(request, prepared.Image),
                NeedsAttachments: prepared.Image is not null), ct);
        if (!outcome.Ok)
        {
            var url = !isAdmin ? null : outcome.Code switch
            {
                AiService.Codes.NotConfigured or AiService.Codes.NoVision => "/Admin/Ai/Profiles",
                AiService.Codes.Disabled or AiService.Codes.Limit => "/Admin/Ai",
                _ => null,
            };
            var code = outcome.Code == AiService.Codes.Limit ? Codes.Limit : Codes.Failed;
            return (null, new AssistFailure(outcome.Error ?? Text.T("Ai.NoAnswer"), code, url));
        }

        var answer = ParseAnswer(outcome.Result!.Value);
        return await CommitAsync(db, userId, file.Id, request, answer, outcome.Run, prepared.Image, ct);
    }

    /// <summary>
    /// Merges an answer into the file as it is stored now, checks it, stores it (a new revision) and writes the journal. A save that comes in between is merged again
    /// (three times at most). The run (when there is one) gets a step that says what was stored, or the reason the answer was unusable.
    /// <paramref name="ct"/> is the person's Stop: once it fires nothing is stored any more; after the document is stored the journal is written in any case (a stored
    /// change without its entry could not be undone from the history).
    /// </summary>
    public static async Task<(AssistResult? Result, AssistFailure? Failure)> CommitAsync(AppDbContext db, long userId, long fileId, AssistRequest request, JsonObject answer,
        AiRun? run, ReferenceImage? image, CancellationToken ct = default)
    {
        var none = CancellationToken.None;

        async Task<(AssistResult?, AssistFailure?)> NotStored(AiRunStatus status, string problem, AssistFailure failure)
        {
            if (run is not null)
            {
                run.Status = status;
                run.Error = problem.Length > 2000 ? problem[..2000] : problem;
                Step(run, AiStepKind.Warning, "Not stored: " + problem, userId);
                await db.SaveChangesAsync(none);
            }

            return (null, failure);
        }

        Task<(AssistResult?, AssistFailure?)> Unusable(string problem)
            => NotStored(AiRunStatus.Error, problem, new AssistFailure(Text.T("Ai.Design.Invalid", problem), Codes.Invalid));

        for (var attempt = 0; attempt < 3; attempt++)
        {
            var file = await FileService.GetAsync(db, userId, fileId, none);
            if (file is null)
            {
                return (null, new AssistFailure(Text.T("Errors.NotFound.Text"), Codes.Denied));
            }

            if (FileContent.Parse(file.Content) is not JsonObject current)
            {
                return await Unusable(Text.T("Files.Invalid"));
            }

            var pageId = PageOf(current, request.PageId);
            var merged = Merge(current, pageId, request.Action, answer, request.Selection, request.Action == AiAction.FromImage && request.KeepImage ? image : null);
            if (merged.Problem is not null)
            {
                return await Unusable(merged.Problem);
            }

            var checkedDoc = FileContent.Normalize(merged.Doc, await ImageService.IdsAsync(db, file.Id, none));
            if (!checkedDoc.Ok)
            {
                return await Unusable(checkedDoc.Error ?? Text.T("Files.Invalid"));
            }

            if (FileContent.Same(checkedDoc.Doc, current))
            {
                return await Unusable(Text.T("Ai.Design.Problem.Nothing"));
            }

            if (ct.IsCancellationRequested)
            {
                // stopped while the answer was merged: the person was told that nothing changes
                return await NotStored(AiRunStatus.Cancelled, Text.T("Ai.Cancelled"), new AssistFailure(Text.T("Ai.Cancelled"), Codes.Failed));
            }

            var before = file.Content;
            if (!await FileService.StoreAsync(db, userId, file, checkedDoc.Json!, none))
            {
                // somebody saved between reading and writing: merge again into the newer state
                continue;
            }

            var dropped = merged.Dropped + Math.Max(0, CountNodes(merged.Doc) - CountNodes(checkedDoc.Doc));
            var journal = await JournalService.RecordAsync(db, file, run?.Id, JournalLabel(request, image), before, userId, none);
            var message = run is null ? Text.T("Ai.Design.Done") : MessageOf(answer);
            if (run is not null)
            {
                Step(run, AiStepKind.Action, $"File {file.Id} stored (revision {file.Revision}, journal {journal.Id}); {dropped} layers or changes left out by the scope or the check.", userId);
                await db.SaveChangesAsync(none);
            }

            var stored = Tree.Of(checkedDoc.Doc!).ById;
            var focus = merged.Focus.Where(stored.ContainsKey).ToList();
            return (new AssistResult(message, checkedDoc.Json!, file.Revision, journal.Id, run?.Id ?? 0, run?.TotalTokens ?? 0, dropped, pageId, focus), null);
        }

        return await NotStored(AiRunStatus.Error, "the file kept changing", new AssistFailure(Text.T("Ai.Design.Stale"), Codes.Stale));
    }

    /// <summary>The exact text that would go to the model for this request ("Show the full instruction"); pictures as a line with their name and size.</summary>
    public static async Task<(string? Text, AssistFailure? Failure)> PreviewAsync(AppDbContext db, IServiceProvider services, long userId, long fileId, AssistRequest request, CancellationToken ct = default)
    {
        var prepared = await PrepareAsync(db, services, userId, fileId, request, ct, forPreview: true);
        if (prepared.Failure is not null)
        {
            return (null, prepared.Failure);
        }

        var sb = new StringBuilder();
        foreach (var m in prepared.Messages!)
        {
            sb.Append('[').Append(m.Role).Append("]\n").Append(m.Content).Append("\n\n");
        }

        if (prepared.Image is { } image)
        {
            // the picture rides along with the situation; it is named here, never shown
            sb.Append("[image: ").Append(image.Name).Append(", ").Append(prepared.ImageType).Append(", ").Append(image.Width).Append(" x ").Append(image.Height)
              .Append(" px, ").Append(Math.Max(1, (prepared.ImageSize + 1023) / 1024)).Append(" KB]\n\n");
        }

        return (sb.ToString().TrimEnd(), null);
    }

    /// <summary>
    /// The editor laid the stored result out (auto layout, measured texts) and saves that once: it becomes part of the change of the AI (the "after" of the journal entry and
    /// its revision), so an undo does not report it as work done by hand. Only for the newest entry that is not undone, only when nothing was saved since.
    /// </summary>
    public static async Task<Outcome<SavedFile>> SettleAsync(AppDbContext db, long userId, long journalId, long revision, JsonNode? doc, CancellationToken ct = default)
    {
        var entry = await db.Journals.FirstOrDefaultAsync(j => j.Id == journalId, ct);
        var file = entry is null ? null : await FileService.GetAsync(db, userId, entry.FileId, ct);
        if (entry is null || file is null)
        {
            return Outcome<SavedFile>.Denied();
        }

        var newest = await db.Journals.Where(j => j.FileId == file.Id && j.UndoneDate == null).OrderByDescending(j => j.Id).Select(j => j.Id).FirstOrDefaultAsync(ct);
        if (entry.UndoneDate is not null || newest != entry.Id || entry.AfterRevision != revision || file.Revision != revision)
        {
            return Outcome<SavedFile>.Stale(new SavedFile(file.Revision, null));
        }

        var saved = await FileService.SaveAsync(db, userId, file.Id, revision, doc, force: false, ct);
        if (!saved.Ok)
        {
            return saved;
        }

        entry.After = await db.Files.AsNoTracking().Where(f => f.Id == file.Id).Select(f => f.Content).FirstAsync(ct);
        entry.AfterRevision = saved.Value!.Revision;
        await db.SaveChangesAsync(ct);
        return saved;
    }

    private sealed record Prepared(DesignFile? File, List<AiMessage>? Messages, ReferenceImage? Image, AssistFailure? Failure, string? ImageType = null, int ImageSize = 0);

    /// <summary>A picture of the file without its bytes (they are read only when they go to the model).</summary>
    private sealed record PictureInfo(long Id, string Name, string ContentType, int Width, int Height, int Size);

    /// <summary>
    /// Checks the request and builds the messages: the file must be the person's, the picture one of the same file, a request in words where the action needs one.
    /// For the preview the bytes of the picture are not read (the instruction names the picture, it does not show it).
    /// </summary>
    private static async Task<Prepared> PrepareAsync(AppDbContext db, IServiceProvider services, long userId, long fileId, AssistRequest request, CancellationToken ct, bool forPreview = false)
    {
        Prepared Fail(string message, string code = Codes.Invalid) => new(null, null, null, new AssistFailure(message, code));

        var file = await FileService.GetAsync(db, userId, fileId, ct);
        if (file is null)
        {
            return Fail(Text.T("Errors.NotFound.Text"), Codes.Denied);
        }

        var prompt = CleanPrompt(request.Prompt);
        var hasPrompt = prompt.Length > 0;
        PictureInfo? image = null;
        switch (request.Action)
        {
            case AiAction.Generate when !hasPrompt && !forPreview:
                return Fail(Text.T("Ai.Design.NeedPrompt"));
            case AiAction.Edit when !hasPrompt && !forPreview:
                return Fail(Text.T("Ai.Design.NeedRequest"));
            case AiAction.FromImage:
                image = request.ImageId is { } imageId
                    ? await db.Images.AsNoTracking().Where(i => i.Id == imageId && i.FileId == file.Id)
                        .Select(i => new PictureInfo(i.Id, i.Name, i.ContentType, i.Width, i.Height, i.Size)).FirstOrDefaultAsync(ct)
                    : null;
                if (image is null && !forPreview)
                {
                    return Fail(Text.T("Ai.Design.NeedImage"));
                }

                break;
            case AiAction.Generate or AiAction.Edit:
                break;
            default:
                return Fail(Text.T("Ai.Design.NeedRequest"));
        }

        if (FileContent.Parse(file.Content) is not JsonObject doc)
        {
            return Fail(Text.T("Files.Invalid"));
        }

        var project = await db.Projects.AsNoTracking().Where(p => p.Id == file.ProjectId).Select(p => new { p.Name, p.Description }).FirstOrDefaultAsync(ct);
        var settings = await AiSettings.LoadAsync(db, ct);
        var language = Languages.Normalize(request.Language ?? Languages.Current);
        var operatorText = services.GetRequiredService<IConfiguration>()[AiInstructions.OperatorVariable];
        var reference = image is null ? null : new ReferenceImage(image.Id, image.Name, image.Width, image.Height);
        var details = settings.SendProjectDetails ? new ProjectDetails(project?.Name ?? string.Empty, project?.Description, file.Name) : null;
        var messages = new List<AiMessage>
        {
            AiMessage.System(AiInstructions.System(settings, operatorText, request.Action, language)),
            AiMessage.User(Situation(doc, request with { Prompt = prompt }, details, reference)),
        };
        if (image is not null && !forPreview)
        {
            var bytes = await db.Images.AsNoTracking().Where(i => i.Id == image.Id).Select(i => i.Bytes).FirstAsync(ct);
            messages[^1].Attachments.Add(new AiAttachment { Kind = "image", MediaType = image.ContentType, Name = image.Name, Data = Convert.ToBase64String(bytes) });
        }

        return new Prepared(file, messages, reference, null, image?.ContentType, image?.Size ?? 0);
    }

    private static string CleanPrompt(string? prompt)
    {
        var clean = FileContent.Clean(prompt ?? string.Empty, MaxPromptLength, multiline: true).Trim();
        return clean;
    }

    /// <summary>The answer as a tree deep enough for a design (the default reader stops at 64 levels).</summary>
    private static JsonObject ParseAnswer(JsonElement result)
        => JsonNode.Parse(result.GetRawText(), documentOptions: FileContent.ReadOptions) as JsonObject ?? [];

    private static void Step(AiRun run, AiStepKind kind, string text, long userId)
        => run.Steps.Add(new AiRunStep { Kind = kind, Number = run.Steps.Count + 1, Text = text, OccurredDate = DateTime.UtcNow, CreateUserId = userId });

    private static string MessageOf(JsonObject answer)
    {
        var text = FileContent.Clean(FileContent.Str(answer["message"]) ?? string.Empty, 2000, multiline: true).Trim();
        return text.Length > 0 ? text : Text.T("Ai.Design.Done");
    }

    private static string RunPrompt(AssistRequest r, ReferenceImage? image) => r.Action switch
    {
        AiAction.FromImage => $"[picture {image?.Name}] " + (r.Prompt ?? string.Empty),
        AiAction.Edit => $"[{(r.Selection.Count == 0 ? "page" : $"{r.Selection.Count} selected")}] " + (r.Prompt ?? string.Empty),
        _ => r.Prompt ?? string.Empty,
    };

    private static string JournalLabel(AssistRequest r, ReferenceImage? image)
    {
        var words = CleanPrompt(r.Prompt).ReplaceLineEndings(" ");
        if (words.Length > 80)
        {
            words = words[..80].TrimEnd() + "…";
        }

        return r.Action switch
        {
            AiAction.FromImage => Text.T("Ai.Design.Journal.FromImage", image?.Name ?? string.Empty),
            AiAction.Edit => Text.T("Ai.Design.Journal.Edit", words),
            _ => Text.T("Ai.Design.Journal.Generate", words),
        };
    }

    // ---- the situation (the innermost layer) ----------------------------------------------------------------------------------

    /// <summary>The names the model may see when the installation allows it (<see cref="AiSettings.SendProjectDetails"/>).</summary>
    public sealed record ProjectDetails(string ProjectName, string? ProjectDescription, string FileName);

    /// <summary>
    /// The situation: the action, the page and its screens, the styles and components of the file, then by action a screen of the file as an example of its look (generate),
    /// the picture (from a picture) or the layers to change (edit), and the request. Everything is size-limited; the project and the file are named only with <paramref name="details"/>.
    /// </summary>
    public static string Situation(JsonObject doc, AssistRequest request, ProjectDetails? details, ReferenceImage? image)
    {
        var tree = Tree.Of(doc);
        var pageId = PageOf(doc, request.PageId);
        var page = tree.Pages.FirstOrDefault(p => FileContent.Str(p["id"]) == pageId) ?? new JsonObject { ["id"] = pageId, ["name"] = string.Empty, ["children"] = new JsonArray() };
        var sb = new StringBuilder("## Situation\n");
        sb.Append("Action: ").Append(request.Action switch { AiAction.FromImage => "fromImage", AiAction.Edit => "edit", _ => "generate" }).Append('\n');
        if (details is not null)
        {
            sb.Append("Project: ").Append(details.ProjectName).Append('\n');
            if (!string.IsNullOrWhiteSpace(details.ProjectDescription))
            {
                sb.Append("About the project: ").Append(details.ProjectDescription!.Trim()).Append('\n');
            }

            sb.Append("File: ").Append(details.FileName).Append('\n');
        }

        sb.Append("Page: \"").Append(FileContent.Str(page["name"])).Append("\" (id ").Append(pageId).Append("), background ").Append(FileContent.Str(page["background"]) ?? FileContent.DefaultPageBackground).Append('\n');
        var screens = Children(page).Where(n => FileContent.Str(n["type"]) == "frame").ToList();
        if (screens.Count == 0)
        {
            sb.Append("The page has no screens yet.\n");
        }
        else
        {
            sb.Append("Screens on this page (top-level frames):\n");
            foreach (var s in screens.Take(MaxScreensShown))
            {
                sb.Append("- ").Append(FileContent.Str(s["id"])).Append(" \"").Append(FileContent.Str(s["name"])).Append("\" ")
                  .Append(N(s["width"])).Append(" x ").Append(N(s["height"])).Append(" at ").Append(N(s["x"])).Append(", ").Append(N(s["y"])).Append('\n');
            }

            if (screens.Count > MaxScreensShown)
            {
                sb.Append("- … ").Append(screens.Count - MaxScreensShown).Append(" more\n");
            }
        }

        var others = tree.Pages.Where(p => p != page).Select(p => $"\"{FileContent.Str(p["name"])}\"").ToList();
        if (others.Count > 0)
        {
            sb.Append("Other pages: ").Append(string.Join(", ", others.Take(20))).Append(others.Count > 20 ? ", …" : string.Empty).Append('\n');
        }

        AppendStyles(sb, doc);
        AppendComponents(sb, tree);

        switch (request.Action)
        {
            case AiAction.Generate:
                if (Sample(tree, page, request.Selection) is { } sample)
                {
                    sb.Append("\nAn existing screen of the file, as an example of its look (match it; JSON, shortened):\n").Append(sample).Append('\n');
                }

                sb.Append("\nYour new screen is placed to the right of the existing content of this page.\n");
                break;
            case AiAction.FromImage:
                sb.Append("\nThe attached picture");
                if (image is not null)
                {
                    sb.Append(" (\"").Append(image.Name).Append("\", ").Append(image.Width).Append(" x ").Append(image.Height).Append(" px)");
                }

                sb.Append(" is the screen to rebuild. Your new screen is placed to the right of the existing content of this page.\n");
                break;
            case AiAction.Edit:
                AppendScope(sb, tree, page, request.Selection);
                break;
        }

        var prompt = (request.Prompt ?? string.Empty).Trim();
        sb.Append("\nThe request of the person:\n").Append(prompt.Length > 0 ? prompt : request.Action switch
        {
            AiAction.FromImage => "Rebuild the screen of the picture.",
            AiAction.Edit => "Improve the selected layers.",
            _ => "Design a screen that fits this file.",
        });
        return sb.ToString();
    }

    private static void AppendStyles(StringBuilder sb, JsonObject doc)
    {
        var styles = doc["styles"] as JsonObject;
        var colors = (styles?["colors"] as JsonArray ?? []).OfType<JsonObject>().ToList();
        var texts = (styles?["texts"] as JsonArray ?? []).OfType<JsonObject>().ToList();
        var effects = (styles?["effects"] as JsonArray ?? []).OfType<JsonObject>().ToList();
        if (colors.Count + texts.Count + effects.Count == 0)
        {
            sb.Append("The file has no styles yet: choose a small palette and type scale yourself.\n");
            return;
        }

        if (colors.Count > 0)
        {
            sb.Append("Colour styles (\"fillStyleId\" / \"strokeStyleId\" with the id, and the same paint in \"fills\" / \"strokes\"):\n");
            foreach (var s in colors.Take(MaxStylesShown))
            {
                sb.Append("- ").Append(FileContent.Str(s["id"])).Append(" \"").Append(FileContent.Str(s["name"])).Append("\": ").Append(PaintText(s["paint"] as JsonObject)).Append('\n');
            }
        }

        if (texts.Count > 0)
        {
            sb.Append("Text styles (\"textStyleId\" with the id, and the same values in \"text\"):\n");
            foreach (var s in texts.Take(MaxStylesShown))
            {
                sb.Append("- ").Append(FileContent.Str(s["id"])).Append(" \"").Append(FileContent.Str(s["name"])).Append("\": ").Append(Compact(TextStyleShown(s["text"] as JsonObject))).Append('\n');
            }
        }

        if (effects.Count > 0)
        {
            sb.Append("Effect styles (\"effectStyleId\" with the id, and the same list in \"effects\"):\n");
            foreach (var s in effects.Take(MaxStylesShown))
            {
                sb.Append("- ").Append(FileContent.Str(s["id"])).Append(" \"").Append(FileContent.Str(s["name"])).Append("\": ").Append(Compact(s["effects"])).Append('\n');
            }
        }

        if (Math.Max(colors.Count, Math.Max(texts.Count, effects.Count)) > MaxStylesShown)
        {
            sb.Append("(more styles exist; only the first ").Append(MaxStylesShown).Append(" of each kind are listed)\n");
        }
    }

    /// <summary>A text style without the values at their defaults (upright, no decoration, no case, left, no letter spacing): fewer tokens, the same meaning.</summary>
    private static JsonObject? TextStyleShown(JsonObject? text)
    {
        if (text is null)
        {
            return null;
        }

        var o = (JsonObject)text.DeepClone();
        if (FileContent.Bool(o["italic"]) == false)
        {
            o.Remove("italic");
        }

        foreach (var (key, plain) in new[] { ("decoration", "none"), ("case", "none"), ("align", "left") })
        {
            if (FileContent.Str(o[key]) == plain)
            {
                o.Remove(key);
            }
        }

        if (FileContent.Num(o["letterSpacing"]) == 0)
        {
            o.Remove("letterSpacing");
        }

        return o;
    }

    private static string PaintText(JsonObject? paint)
    {
        if (paint is null)
        {
            return "–";
        }

        var opacity = FileContent.Num(paint["opacity"]) is { } o && o < 1 ? $" at {Math.Round(o * 100)} %" : string.Empty;
        return FileContent.Str(paint["type"]) switch
        {
            "solid" => FileContent.Str(paint["color"]) + opacity,
            "linear" or "radial" => Compact(paint),
            _ => "an image",
        };
    }

    private static void AppendComponents(StringBuilder sb, Tree tree)
    {
        var components = tree.Nodes.Where(n => FileContent.Str(n["type"]) == "component").ToList();
        if (components.Count == 0)
        {
            sb.Append("The file has no components.\n");
            return;
        }

        sb.Append("Components (place one as {\"type\": \"instance\", \"componentId\": \"<id>\", \"width\", \"height\"}; change its texts through \"overrides\" by the ids of its layers):\n");
        foreach (var c in components.Take(MaxComponentsShown))
        {
            sb.Append("- ").Append(FileContent.Str(c["id"])).Append(" \"").Append(FileContent.Str(c["name"])).Append("\" ").Append(N(c["width"])).Append(" x ").Append(N(c["height"]));
            if (FileContent.Str(c["layout"]?["mode"]) is "horizontal" or "vertical")
            {
                sb.Append(", auto layout ").Append(FileContent.Str(c["layout"]?["mode"]));
            }

            var layers = new List<string>();
            Walk(c, (n, depth) =>
            {
                if (n == c || layers.Count >= 25)
                {
                    return;
                }

                var type = FileContent.Str(n["type"]);
                var line = $"{FileContent.Str(n["id"])} ({type}{(type == "text" ? $" \"{Short(FileContent.Str(n["characters"]), 40)}\"" : string.Empty)})";
                layers.Add(line);
            });
            if (layers.Count > 0)
            {
                sb.Append("; layers: ").Append(string.Join(", ", layers));
            }

            sb.Append('\n');
        }

        if (components.Count > MaxComponentsShown)
        {
            sb.Append("- … ").Append(components.Count - MaxComponentsShown).Append(" more\n");
        }
    }

    /// <summary>A screen of the file as an example of its look: the selected screen, else the first of the page, else the first of the file.</summary>
    private static string? Sample(Tree tree, JsonObject page, IReadOnlyList<string> selection)
    {
        JsonObject? screen = null;
        foreach (var id in selection)
        {
            if (tree.ById.TryGetValue(id, out var at) && at.Page == page)
            {
                var top = at.Node;
                while (tree.ById.TryGetValue(FileContent.Str(top["id"]) ?? string.Empty, out var up) && up.Owner != page)
                {
                    top = up.Owner;
                }

                if (FileContent.Str(top["type"]) == "frame")
                {
                    screen = top;
                    break;
                }
            }
        }

        screen ??= Children(page).FirstOrDefault(n => FileContent.Str(n["type"]) == "frame")
                   ?? tree.Pages.SelectMany(Children).FirstOrDefault(n => FileContent.Str(n["type"]) == "frame");
        return screen is null ? null : Fit([screen], tree, MaxSampleChars);
    }

    /// <summary>The scope of a change: the selected layers with everything inside them, or the whole page; as compact JSON within the size limit.</summary>
    private static void AppendScope(StringBuilder sb, Tree tree, JsonObject page, IReadOnlyList<string> selection)
    {
        var roots = ScopeRoots(tree, page, selection);
        if (roots.Selected)
        {
            sb.Append("\nSelected ids: ").Append(string.Join(", ", roots.Ids)).Append('\n');
            sb.Append("The selected layers (JSON; change only these and what is inside them; you may add layers to them or next to them):\n");
        }
        else
        {
            sb.Append("\nNothing is selected: the scope is the whole page. Its layers (JSON):\n");
        }

        sb.Append(roots.Nodes.Count == 0 ? "[]" : Fit(roots.Nodes, tree, MaxScopeChars)).Append('\n');
    }

    private sealed record Roots(bool Selected, List<JsonObject> Nodes, List<string> Ids);

    /// <summary>The top-most selected layers of the page (a layer an instance shows counts as its instance), or the layers of the page when nothing of it is selected.</summary>
    private static Roots ScopeRoots(Tree tree, JsonObject page, IReadOnlyList<string> selection)
    {
        var ids = new List<string>();
        var nodes = new List<JsonObject>();
        foreach (var raw in selection.Take(MaxSelection))
        {
            var id = raw.Split('/')[0];
            if (!tree.ById.TryGetValue(id, out var at) || at.Page != page || ids.Contains(id))
            {
                continue;
            }

            ids.Add(raw);
            nodes.Add(at.Node);
        }

        // a selected layer inside another selected one is shown with it
        var top = nodes.Where(n => !nodes.Any(o => o != n && IsInside(tree, n, o))).Distinct().ToList();
        return top.Count > 0 ? new Roots(true, top, ids) : new Roots(false, Children(page).ToList(), []);
    }

    private static bool IsInside(Tree tree, JsonObject node, JsonObject ancestor)
    {
        var at = node;
        while (tree.ById.TryGetValue(FileContent.Str(at["id"]) ?? string.Empty, out var up))
        {
            if (up.Owner == ancestor)
            {
                return true;
            }

            at = up.Owner;
        }

        return false;
    }

    /// <summary>Compact JSON of nodes within a character budget: deeper levels are left out (with their number of layers) until it fits.</summary>
    private static string Fit(IReadOnlyList<JsonObject> nodes, Tree tree, int budget)
    {
        string text = string.Empty;
        for (var depth = 64; depth >= 0; depth = depth > 8 ? 8 : depth - 1)
        {
            var list = new JsonArray(nodes.Select(n => (JsonNode)CompactNode(n, tree, 0, depth)).ToArray());
            text = list.ToJsonString(FileContent.WriteOptions);
            if (text.Length <= budget)
            {
                return text;
            }
        }

        return text[..budget] + " … (cut: too large)";
    }

    /// <summary>A node with the fields that say something (defaults left out); instances list the layers they show with their virtual ids.</summary>
    private static JsonObject CompactNode(JsonObject node, Tree tree, int depth, int maxDepth)
    {
        var type = FileContent.Str(node["type"]) ?? "rect";
        var o = new JsonObject
        {
            ["id"] = FileContent.Str(node["id"]),
            ["type"] = type,
            ["name"] = FileContent.Str(node["name"]),
            ["x"] = R(node["x"]),
            ["y"] = R(node["y"]),
            ["width"] = R(node["width"]),
            ["height"] = R(node["height"]),
        };
        if (FileContent.Num(node["rotation"]) is { } rotation && rotation != 0)
        {
            o["rotation"] = Math.Round(rotation, 1);
        }

        if (FileContent.Bool(node["visible"]) == false)
        {
            o["visible"] = false;
        }

        if (FileContent.Num(node["opacity"]) is { } opacity && opacity < 1)
        {
            o["opacity"] = Math.Round(opacity, 2);
        }

        CopyList(node, o, "fills");
        if (CopyList(node, o, "strokes"))
        {
            Copy(node, o, "strokeWidth");
            Copy(node, o, "strokeAlign");
        }

        if (node["cornerRadius"] is JsonArray || FileContent.Num(node["cornerRadius"]) is > 0)
        {
            Copy(node, o, "cornerRadius");
        }

        CopyList(node, o, "effects");
        foreach (var key in new[] { "fillStyleId", "strokeStyleId", "textStyleId", "effectStyleId" })
        {
            if (FileContent.Str(node[key]) is not null)
            {
                Copy(node, o, key);
            }
        }

        if (FileContent.Str(node["layout"]?["mode"]) is "horizontal" or "vertical")
        {
            Copy(node, o, "layout");
        }

        if (node["sizing"] is JsonObject sizing && (FileContent.Str(sizing["horizontal"]) is "hug" or "fill" || FileContent.Str(sizing["vertical"]) is "hug" or "fill"))
        {
            Copy(node, o, "sizing");
        }

        if (node["constraints"] is JsonObject constraints && (FileContent.Str(constraints["horizontal"]) is not (null or "left") || FileContent.Str(constraints["vertical"]) is not (null or "top")))
        {
            Copy(node, o, "constraints");
        }

        if (node["prototype"]?["interactions"] is JsonArray { Count: > 0 })
        {
            Copy(node, o, "prototype");
        }

        switch (type)
        {
            case "text":
                o["characters"] = FileContent.Str(node["characters"]);
                if (TextStyleShown(node["text"] as JsonObject) is { } textStyle)
                {
                    o["text"] = textStyle;
                }

                Copy(node, o, "autoResize");
                break;
            case "polygon":
                Copy(node, o, "sides");
                break;
            case "star":
                Copy(node, o, "points");
                Copy(node, o, "innerRatio");
                break;
            case "line":
                Copy(node, o, "startCap");
                Copy(node, o, "endCap");
                break;
            case "path":
                var d = FileContent.Str(node["path"]?["d"]) ?? string.Empty;
                o["path"] = d.Length <= 400
                    ? node["path"]?.DeepClone()
                    : new JsonObject { ["d"] = $"({d.Length} characters, not shown)", ["w"] = node["path"]?["w"]?.DeepClone(), ["h"] = node["path"]?["h"]?.DeepClone() };
                break;
            case "instance":
                Copy(node, o, "componentId");
                if (node["overrides"] is JsonObject { Count: > 0 })
                {
                    Copy(node, o, "overrides");
                }

                var shows = new JsonArray();
                Shows(tree, node, FileContent.Str(node["id"]) ?? string.Empty, string.Empty, node["overrides"] as JsonObject, shows, 0);
                if (shows.Count > 0)
                {
                    o["shows"] = shows;
                }

                break;
        }

        if (node["children"] is JsonArray children && children.Count > 0)
        {
            if (depth < maxDepth)
            {
                o["children"] = new JsonArray(children.OfType<JsonObject>().Select(c => (JsonNode)CompactNode(c, tree, depth + 1, maxDepth)).ToArray());
            }
            else
            {
                o["layersNotShown"] = CountNodes(node) - 1;
            }
        }

        return o;
    }

    /// <summary>The layers an instance shows (texts and named layers of its component, through nested instances), with their virtual ids and the overridden texts.</summary>
    private static void Shows(Tree tree, JsonObject instance, string prefix, string keyPrefix, JsonObject? overrides, JsonArray into, int level)
    {
        if (level > 3 || into.Count >= 30 || FileContent.Str(instance["componentId"]) is not { } componentId
            || !tree.ById.TryGetValue(componentId, out var at) || FileContent.Str(at.Node["type"]) != "component")
        {
            return;
        }

        Walk(at.Node, (n, _) =>
        {
            if (n == at.Node || into.Count >= 30)
            {
                return;
            }

            var id = FileContent.Str(n["id"]) ?? string.Empty;
            var key = keyPrefix + id;
            var type = FileContent.Str(n["type"]);
            var patch = overrides?[key] as JsonObject;
            var layer = new JsonObject { ["id"] = $"{prefix}/{key}", ["type"] = type, ["name"] = FileContent.Str(n["name"]) };
            if (type == "text")
            {
                layer["characters"] = FileContent.Str(patch?["characters"]) ?? FileContent.Str(n["characters"]);
            }

            if ((FileContent.Bool(patch?["visible"]) ?? FileContent.Bool(n["visible"])) == false)
            {
                layer["visible"] = false;
            }

            into.Add(layer);
            if (type == "instance")
            {
                Shows(tree, n, prefix, key + "/", overrides, into, level + 1);
            }
        }, enterInstances: false);
    }

    // ---- merging the answer -------------------------------------------------------------------------------------------------

    /// <summary>Merges an answer into a copy of <paramref name="current"/> (which stays as it is). Pure: no database, no check (the caller normalizes the result).</summary>
    public static MergeResult Merge(JsonObject current, string pageId, AiAction action, JsonObject answer, IReadOnlyList<string> selection, ReferenceImage? reference = null)
    {
        var doc = (JsonObject)current.DeepClone();
        return action == AiAction.Edit ? MergeEdit(doc, pageId, answer, selection) : MergeScreens(doc, pageId, answer, reference);
    }

    /// <summary>
    /// New screens: the top-level nodes of the answer (wrapped into one frame when none is a frame) with fresh ids, their linked styles resolved, placed to the right of the
    /// content of the page (a reference picture first when there is one), on top of the page.
    /// </summary>
    public static MergeResult MergeScreens(JsonObject doc, string pageId, JsonObject answer, ReferenceImage? reference)
    {
        var tree = Tree.Of(doc);
        var page = tree.Pages.FirstOrDefault(p => FileContent.Str(p["id"]) == pageId) ?? tree.Pages.FirstOrDefault();
        if (page is null)
        {
            return MergeResult.Fail(Text.T("Files.Invalid"));
        }

        var given = answer["nodes"] switch
        {
            JsonArray list => list.OfType<JsonObject>().ToList(),
            JsonObject one => [one],
            _ => (answer["frame"] ?? answer["node"]) is JsonObject single ? [single] : [],
        };
        var nodes = given.Where(n => FileContent.Str(n["type"]) is { } type && FileContent.NodeTypes.Contains(type)).Take(MaxNewScreens).Select(n => (JsonObject)n.DeepClone()).ToList();
        if (nodes.Count == 0)
        {
            return MergeResult.Fail(Text.T("Ai.Design.Problem.NoLayers"));
        }

        var dropped = given.Count - nodes.Count;
        if (nodes.Sum(CountNodes) > MaxNewNodes)
        {
            return MergeResult.Fail(Text.T("Ai.Design.Problem.TooMany", MaxNewNodes));
        }

        if (!nodes.Any(n => FileContent.Str(n["type"]) == "frame"))
        {
            nodes = [Wrap(nodes)];
        }

        // several screens on top of each other (each at 0, 0): side by side in the order given
        if (nodes.Count > 1 && Overlap(nodes))
        {
            var x = 0.0;
            foreach (var n in nodes)
            {
                n["x"] = x;
                n["y"] = 0;
                x += (FileContent.Num(n["width"]) ?? 0) + ReferenceGap;
            }
        }

        var map = FreshIds(nodes, tree);
        RemapReferences(nodes, map, tree);
        CompleteInstances(nodes, tree);
        foreach (var n in nodes)
        {
            ResolveStyles(n, doc, deep: true);
        }

        // placement: to the right of what is on the page, top-aligned with it
        var content = Bounds(Children(page));
        var added = Bounds(nodes)!.Value;
        var left = content is { } c ? c.Right + Gap : 0;
        var top = content?.Top ?? 0;
        var pageChildren = page["children"] as JsonArray ?? [];
        page["children"] = pageChildren;
        var focus = new List<string>();
        if (reference is { Width: > 0, Height: > 0 })
        {
            var first = nodes.First(n => FileContent.Str(n["type"]) == "frame");
            var height = Math.Max(1, FileContent.Num(first["height"]) ?? added.Height);
            var width = Math.Round(height * reference.Width / reference.Height, 2);
            var rect = new JsonObject
            {
                ["id"] = NewId(tree),
                ["type"] = "rect",
                ["name"] = Text.T("Ai.Design.ReferenceName", reference.Name),
                ["x"] = left,
                ["y"] = top,
                ["width"] = width,
                ["height"] = height,
                ["locked"] = true,
                ["fills"] = new JsonArray(new JsonObject { ["type"] = "image", ["imageId"] = reference.Id, ["scaleMode"] = "fit", ["opacity"] = 1, ["visible"] = true }),
            };
            pageChildren.Add(rect);
            left += width + ReferenceGap;
        }

        var dx = left - added.Left;
        var dy = top - added.Top;
        foreach (var n in nodes)
        {
            n["x"] = Math.Round((FileContent.Num(n["x"]) ?? 0) + dx, 2);
            n["y"] = Math.Round((FileContent.Num(n["y"]) ?? 0) + dy, 2);
            pageChildren.Add(n);
            focus.Add(FileContent.Str(n["id"])!);
        }

        return new MergeResult(doc, focus, dropped, null);
    }

    /// <summary>A frame around nodes the answer gave without one (they keep their places inside it).</summary>
    private static JsonObject Wrap(List<JsonObject> nodes)
    {
        var box = Bounds(nodes)!.Value;
        var children = new JsonArray();
        foreach (var n in nodes)
        {
            n["x"] = Math.Round((FileContent.Num(n["x"]) ?? 0) - box.Left, 2);
            n["y"] = Math.Round((FileContent.Num(n["y"]) ?? 0) - box.Top, 2);
            children.Add(n);
        }

        return new JsonObject
        {
            ["id"] = "screen",
            ["type"] = "frame",
            ["name"] = Text.T("Ai.Design.ScreenName"),
            ["x"] = 0,
            ["y"] = 0,
            ["width"] = Math.Max(1, Math.Round(box.Width, 2)),
            ["height"] = Math.Max(1, Math.Round(box.Height, 2)),
            ["fills"] = new JsonArray(new JsonObject { ["type"] = "solid", ["color"] = "#ffffff", ["opacity"] = 1, ["visible"] = true }),
            ["clipContent"] = true,
            ["children"] = children,
        };
    }

    /// <summary>
    /// A change: "changes" set fields of layers of the scope (a layer an instance shows becomes an override of the instance), "add" puts new layers into a container of the
    /// scope (or next to a selected layer), "remove" takes layers of the scope away. Everything outside the scope is counted as dropped.
    /// </summary>
    public static MergeResult MergeEdit(JsonObject doc, string pageId, JsonObject answer, IReadOnlyList<string> selection)
    {
        var tree = Tree.Of(doc);
        var page = tree.Pages.FirstOrDefault(p => FileContent.Str(p["id"]) == pageId) ?? tree.Pages.FirstOrDefault();
        if (page is null)
        {
            return MergeResult.Fail(Text.T("Files.Invalid"));
        }

        var realPageId = FileContent.Str(page["id"])!;
        var roots = ScopeRoots(tree, page, selection);
        var scope = new HashSet<JsonObject>(ReferenceEqualityComparer.Instance);
        var parents = new HashSet<JsonObject>(ReferenceEqualityComparer.Instance);
        foreach (var root in roots.Nodes)
        {
            Walk(root, (n, _) => scope.Add(n));
            if (roots.Selected && tree.ById.TryGetValue(FileContent.Str(root["id"])!, out var at))
            {
                parents.Add(at.Owner);
            }
        }

        if (!roots.Selected)
        {
            parents.Add(page);
        }

        bool InScope(string? id, out JsonObject node)
        {
            node = null!;
            if (id is null || !tree.ById.TryGetValue(id, out var at) || !scope.Contains(at.Node))
            {
                return false;
            }

            node = at.Node;
            return true;
        }

        var dropped = 0;
        var touched = new List<string>();

        // changes
        foreach (var item in (answer["changes"] as JsonArray ?? []).OfType<JsonObject>())
        {
            var id = FileContent.Str(item["id"]);
            if (item["set"] is not JsonObject set || id is null)
            {
                dropped++;
                continue;
            }

            if (id.Contains('/'))
            {
                var cut = id.IndexOf('/');
                if (InScope(id[..cut], out var instance) && FileContent.Str(instance["type"]) == "instance" && id.Length > cut + 1)
                {
                    if (SetOverride(instance, id[(cut + 1)..], set))
                    {
                        touched.Add(id[..cut]);
                    }
                }
                else
                {
                    dropped++;
                }

                continue;
            }

            if (!InScope(id, out var node))
            {
                dropped++;
                continue;
            }

            var componentBefore = FileContent.Str(node["type"]) == "instance" ? FileContent.Str(node["componentId"]) : null;
            if (ApplySet(node, set))
            {
                if (componentBefore is not null && FileContent.Str(node["componentId"]) is { } swapped && swapped != componentBefore
                    && tree.ById.TryGetValue(swapped, out var target) && FileContent.Str(target.Node["type"]) == "component")
                {
                    Swap(node, target.Node, set);
                }

                ResolveStyles(node, doc, deep: false);
                touched.Add(id);
            }
        }

        // new layers
        var newNodes = new List<(JsonObject Node, JsonObject Parent, int? Index)>();
        foreach (var item in (answer["add"] as JsonArray ?? []).OfType<JsonObject>())
        {
            var node = item["node"] as JsonObject ?? (FileContent.Str(item["type"]) is not null ? item : null);
            if (node is null || FileContent.Str(node["type"]) is not { } type || !FileContent.NodeTypes.Contains(type))
            {
                dropped++;
                continue;
            }

            var parentId = FileContent.Str(item["parentId"]) ?? FileContent.Str(node["parentId"]);
            JsonObject? parent = null;
            if (parentId is null)
            {
                // no parent named: into the first selected container, else next to the first selected layer, else onto the page
                parent = roots.Selected
                    ? roots.Nodes.FirstOrDefault(n => Containers.Contains(FileContent.Str(n["type"]) ?? string.Empty))
                      ?? (tree.ById.TryGetValue(FileContent.Str(roots.Nodes[0]["id"])!, out var first) ? first.Owner : null)
                    : page;
            }
            else if (parentId == realPageId)
            {
                parent = parents.Contains(page) ? page : null;
            }
            else if (tree.ById.TryGetValue(parentId, out var at) && at.Page == page && Containers.Contains(FileContent.Str(at.Node["type"]) ?? string.Empty)
                     && (scope.Contains(at.Node) || parents.Contains(at.Node)))
            {
                parent = at.Node;
            }

            if (parent is null)
            {
                dropped++;
                continue;
            }

            var index = FileContent.Num(item["index"]) is { } i ? (int?)Math.Max(0, (int)Math.Round(i)) : null;
            var copy = (JsonObject)node.DeepClone();
            copy.Remove("parentId");
            newNodes.Add((copy, parent, index));
        }

        if (newNodes.Sum(n => CountNodes(n.Node)) > MaxNewNodes)
        {
            return MergeResult.Fail(Text.T("Ai.Design.Problem.TooMany", MaxNewNodes));
        }

        if (newNodes.Count > 0)
        {
            var list = newNodes.Select(n => n.Node).ToList();
            var map = FreshIds(list, tree);
            RemapReferences(list, map, tree);
            CompleteInstances(list, tree);
            foreach (var (node, parent, index) in newNodes)
            {
                ResolveStyles(node, doc, deep: true);
                var children = parent["children"] as JsonArray;
                if (children is null)
                {
                    children = [];
                    parent["children"] = children;
                }

                children.Insert(index is { } at && at < children.Count ? at : children.Count, node);
                touched.Add(FileContent.Str(node["id"])!);
            }
        }

        // removed layers (a component that instances outside the removal still show stays)
        var removals = new List<(JsonObject Node, JsonObject Owner)>();
        foreach (var value in answer["remove"] as JsonArray ?? [])
        {
            var id = FileContent.Str(value);
            if (!InScope(id, out var node) || removals.Any(r => r.Node == node))
            {
                dropped++;
                continue;
            }

            removals.Add((node, tree.ById[id!].Owner));
        }

        var removed = new HashSet<JsonObject>(ReferenceEqualityComparer.Instance);
        foreach (var (node, _) in removals)
        {
            Walk(node, (n, _) => removed.Add(n));
        }

        foreach (var (node, owner) in removals)
        {
            if (FileContent.Str(node["type"]) == "component" && tree.Nodes.Any(n => !removed.Contains(n) && FileContent.Str(n["type"]) == "instance" && FileContent.Str(n["componentId"]) == FileContent.Str(node["id"])))
            {
                dropped++;
                continue;
            }

            if (owner["children"] is JsonArray siblings && siblings.Remove(node))
            {
                touched.Add(FileContent.Str(node["id"])!);
            }
        }

        if (touched.Count == 0)
        {
            return MergeResult.Fail(Text.T(dropped > 0 ? "Ai.Design.Problem.Scope" : "Ai.Design.Problem.Nothing"));
        }

        var present = Tree.Of(doc).ById;
        var focus = touched.Distinct().Where(present.ContainsKey).ToList();
        return new MergeResult(doc, focus, dropped, null);
    }

    /// <summary>Sets the fields of a change on a node; the objects text/layout/constraints/sizing and the overrides are merged. A paint set without its style detaches the style.</summary>
    public static bool ApplySet(JsonObject node, JsonObject set)
    {
        var changed = false;
        foreach (var (key, value) in set)
        {
            if (Unsettable.Contains(key))
            {
                continue;
            }

            if (MergedObjects.Contains(key) && value is JsonObject patch && node[key] is JsonObject existing)
            {
                foreach (var (field, fieldValue) in patch)
                {
                    existing[field] = fieldValue?.DeepClone();
                }
            }
            else if (key == "overrides" && value is JsonObject overrides)
            {
                foreach (var (overrideKey, overrideValue) in overrides)
                {
                    if (overrideValue is JsonObject o)
                    {
                        SetOverride(node, overrideKey, o);
                    }
                }
            }
            else
            {
                node[key] = value?.DeepClone();
            }

            changed = true;
        }

        // a value set by hand is no longer the style's (as in the editor)
        Detach(node, set, "fills", "fillStyleId");
        Detach(node, set, "strokes", "strokeStyleId");
        Detach(node, set, "effects", "effectStyleId");
        Detach(node, set, "text", "textStyleId");
        return changed;
    }

    private static void Detach(JsonObject node, JsonObject set, string field, string styleKey)
    {
        if (set.ContainsKey(field) && !set.ContainsKey(styleKey) && FileContent.Str(node[styleKey]) is not null)
        {
            node[styleKey] = null;
        }
    }

    /// <summary>
    /// Gives the instances inside new layers the look of their component where the answer left it out (an instance carries the fills, strokes, corners and effects of its
    /// component itself, as <c>model.js: newInstance</c> makes it; without them it would show no background), and the size of the component when it gave none.
    /// </summary>
    private static void CompleteInstances(IReadOnlyList<JsonObject> roots, Tree tree)
    {
        var components = new Dictionary<string, JsonObject>(StringComparer.Ordinal);
        foreach (var n in tree.Nodes.Where(n => FileContent.Str(n["type"]) == "component"))
        {
            components.TryAdd(FileContent.Str(n["id"]) ?? string.Empty, n);
        }

        foreach (var root in roots)
        {
            Walk(root, (n, _) =>
            {
                if (FileContent.Str(n["type"]) == "component" && FileContent.Str(n["id"]) is { } id)
                {
                    components[id] = n;
                }
            });
        }

        foreach (var root in roots)
        {
            Walk(root, (n, _) =>
            {
                if (FileContent.Str(n["type"]) != "instance" || !components.TryGetValue(FileContent.Str(n["componentId"]) ?? string.Empty, out var component))
                {
                    return;
                }

                TakeLook(n, component, n.Select(p => p.Key).ToHashSet(StringComparer.Ordinal));
                foreach (var size in new[] { "width", "height" })
                {
                    if (FileContent.Num(n[size]) is not > 0 && FileContent.Num(component[size]) is { } value)
                    {
                        n[size] = value;
                    }
                }

                if (!n.ContainsKey("sizing") && component["sizing"] is JsonObject sizing)
                {
                    n["sizing"] = sizing.DeepClone();
                }
            });
        }
    }

    /// <summary>
    /// An instance given another component by a change: it takes the look and the size of the new component (what the change set itself stays), and overrides that named
    /// the layers of the old component go unless the change gave new ones.
    /// </summary>
    private static void Swap(JsonObject instance, JsonObject component, JsonObject set)
    {
        TakeLook(instance, component, set.Select(p => p.Key).ToHashSet(StringComparer.Ordinal));
        foreach (var field in new[] { "width", "height", "sizing" })
        {
            if (!set.ContainsKey(field) && component[field] is { } value)
            {
                instance[field] = value.DeepClone();
            }
        }

        if (!set.ContainsKey("overrides"))
        {
            instance["overrides"] = new JsonObject();
        }
    }

    /// <summary>
    /// Copies the look of a component into an instance (<see cref="InstanceRootFields"/>), except the fields <paramref name="given"/> names: those stay the instance's own,
    /// and a paint or effect list given without its style keeps the style of the component away (it would paint over the given list).
    /// </summary>
    private static void TakeLook(JsonObject instance, JsonObject component, IReadOnlySet<string> given)
    {
        bool Keep(string field) => given.Contains(field) || field switch
        {
            "fillStyleId" => given.Contains("fills"),
            "strokeStyleId" => given.Contains("strokes"),
            "effectStyleId" => given.Contains("effects"),
            _ => false,
        };

        foreach (var field in InstanceRootFields)
        {
            if (Keep(field))
            {
                continue;
            }

            if (component[field] is { } value)
            {
                instance[field] = value.DeepClone();
            }
            else
            {
                instance.Remove(field);
            }
        }
    }

    /// <summary>Writes the fields a shown layer may differ in into the overrides of the instance (<c>key</c> = the id inside the component, or a path through nested instances).</summary>
    public static bool SetOverride(JsonObject instance, string key, JsonObject set)
    {
        var overrides = instance["overrides"] as JsonObject;
        if (overrides is null)
        {
            overrides = [];
            instance["overrides"] = overrides;
        }

        var entry = overrides[key] as JsonObject;
        if (entry is null)
        {
            entry = [];
            overrides[key] = entry;
        }

        var changed = false;
        foreach (var field in OverrideFields)
        {
            if (!set.TryGetPropertyValue(field, out var value))
            {
                continue;
            }

            if (field == "text" && value is JsonObject text && entry["text"] is JsonObject existing)
            {
                foreach (var (k, v) in text)
                {
                    existing[k] = v?.DeepClone();
                }
            }
            else
            {
                entry[field] = value?.DeepClone();
            }

            changed = true;
        }

        if (entry.Count == 0)
        {
            overrides.Remove(key);
        }

        return changed;
    }

    /// <summary>Copies the values of linked styles into a node (and with <paramref name="deep"/> into everything inside it), like <c>model.js: linkStyle</c>.</summary>
    public static void ResolveStyles(JsonObject root, JsonObject doc, bool deep)
    {
        var styles = doc["styles"] as JsonObject;
        JsonObject? Find(string kind, string? id) => id is null ? null : (styles?[kind] as JsonArray ?? []).OfType<JsonObject>().FirstOrDefault(s => FileContent.Str(s["id"]) == id);

        void One(JsonObject node)
        {
            if (Find("colors", FileContent.Str(node["fillStyleId"]))?["paint"] is JsonObject fill)
            {
                node["fills"] = new JsonArray(fill.DeepClone());
            }

            if (Find("colors", FileContent.Str(node["strokeStyleId"]))?["paint"] is JsonObject stroke)
            {
                node["strokes"] = new JsonArray(stroke.DeepClone());
            }

            if (FileContent.Str(node["type"]) == "text" && Find("texts", FileContent.Str(node["textStyleId"]))?["text"] is JsonObject text)
            {
                var merged = node["text"] as JsonObject ?? [];
                foreach (var (k, v) in text)
                {
                    merged[k] = v?.DeepClone();
                }

                node["text"] = merged;
            }

            if (Find("effects", FileContent.Str(node["effectStyleId"]))?["effects"] is JsonArray effects)
            {
                node["effects"] = effects.DeepClone();
            }
        }

        if (deep)
        {
            Walk(root, (n, _) => One(n));
        }
        else
        {
            One(root);
        }
    }

    /// <summary>Gives every node of new subtrees an id no node, page or style of the document has (nor another new node); the map from the ids the model wrote to the new ones.</summary>
    private static Dictionary<string, string> FreshIds(IEnumerable<JsonObject> roots, Tree tree)
    {
        var map = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var root in roots)
        {
            Walk(root, (n, _) =>
            {
                var fresh = NewId(tree);
                if (FileContent.Str(n["id"]) is { } old && !map.ContainsKey(old))
                {
                    map[old] = fresh;
                }

                n["id"] = fresh;
            });
        }

        return map;
    }

    /// <summary>
    /// The references inside new subtrees follow their new ids: an instance of a new component, a prototype link to a new screen, the overrides of an instance of a new
    /// component. A reference to something that existed before (a component, a screen, a style) stays as it is.
    /// </summary>
    private static void RemapReferences(IEnumerable<JsonObject> roots, Dictionary<string, string> map, Tree tree)
    {
        var fresh = new Dictionary<string, JsonObject>(StringComparer.Ordinal);
        var list = roots.ToList();
        foreach (var root in list)
        {
            Walk(root, (n, _) => fresh[FileContent.Str(n["id"])!] = n);
        }

        string? Mapped(string? id, Func<JsonObject, bool> fits)
            => id is not null && !tree.ById.ContainsKey(id) && map.TryGetValue(id, out var to) && fresh.TryGetValue(to, out var target) && fits(target) ? to : id;

        foreach (var root in list)
        {
            Walk(root, (n, _) =>
            {
                if (FileContent.Str(n["type"]) == "instance")
                {
                    var before = FileContent.Str(n["componentId"]);
                    var after = Mapped(before, t => FileContent.Str(t["type"]) == "component");
                    n["componentId"] = after;
                    if (after != before && n["overrides"] is JsonObject overrides)
                    {
                        var next = new JsonObject();
                        foreach (var (key, value) in overrides)
                        {
                            var path = string.Join('/', key.Split('/').Select(segment => map.TryGetValue(segment, out var to) ? to : segment));
                            next[path] = value?.DeepClone();
                        }

                        n["overrides"] = next;
                    }
                }

                foreach (var interaction in (n["prototype"]?["interactions"] as JsonArray ?? []).OfType<JsonObject>())
                {
                    if (FileContent.Str(interaction["targetId"]) is { } target)
                    {
                        interaction["targetId"] = Mapped(target, t => FileContent.Str(t["type"]) == "frame" && list.Contains(t));
                    }
                }
            });
        }
    }

    // ---- helpers ------------------------------------------------------------------------------------------------------------

    /// <summary>The id of the page the request names, else the first page.</summary>
    public static string PageOf(JsonObject doc, string? pageId)
    {
        var pages = (doc["pages"] as JsonArray ?? []).OfType<JsonObject>().ToList();
        return pages.FirstOrDefault(p => FileContent.Str(p["id"]) == pageId) is { } page
            ? pageId!
            : FileContent.Str(pages.FirstOrDefault()?["id"]) ?? string.Empty;
    }

    /// <summary>The nodes and pages of a document by id, with the page and the owner (the parent node or the page) of each node.</summary>
    private sealed class Tree
    {
        public List<JsonObject> Pages { get; } = [];

        public List<JsonObject> Nodes { get; } = [];

        public Dictionary<string, (JsonObject Node, JsonObject Owner, JsonObject Page)> ById { get; } = new(StringComparer.Ordinal);

        public HashSet<string> Taken { get; } = new(StringComparer.Ordinal);

        public static Tree Of(JsonObject doc)
        {
            var tree = new Tree();
            foreach (var page in (doc["pages"] as JsonArray ?? []).OfType<JsonObject>())
            {
                tree.Pages.Add(page);
                if (FileContent.Str(page["id"]) is { } pid)
                {
                    tree.Taken.Add(pid);
                }

                var stack = new Stack<(JsonObject Node, JsonObject Owner)>(Children(page).Reverse().Select(n => (n, page)));
                while (stack.Count > 0)
                {
                    var (node, owner) = stack.Pop();
                    tree.Nodes.Add(node);
                    if (FileContent.Str(node["id"]) is { } id)
                    {
                        tree.Taken.Add(id);
                        tree.ById.TryAdd(id, (node, owner, page));
                    }

                    foreach (var child in Children(node).Reverse())
                    {
                        stack.Push((child, node));
                    }
                }
            }

            foreach (var kind in new[] { "colors", "texts", "effects" })
            {
                foreach (var style in (doc["styles"]?[kind] as JsonArray ?? []).OfType<JsonObject>())
                {
                    if (FileContent.Str(style["id"]) is { } sid)
                    {
                        tree.Taken.Add(sid);
                    }
                }
            }

            return tree;
        }
    }

    private static string NewId(Tree tree)
    {
        string id;
        do
        {
            id = "ai" + FileContent.NewId()[..10];
        }
        while (!tree.Taken.Add(id));

        return id;
    }

    private static IEnumerable<JsonObject> Children(JsonObject node) => (node["children"] as JsonArray ?? []).OfType<JsonObject>();

    /// <summary>Visits a node and everything inside it (depth first, in order); an instance has no children of its own.</summary>
    private static void Walk(JsonObject root, Action<JsonObject, int> visit, bool enterInstances = true)
    {
        var stack = new Stack<(JsonObject Node, int Depth)>();
        stack.Push((root, 0));
        while (stack.Count > 0)
        {
            var (node, depth) = stack.Pop();
            visit(node, depth);
            if (!enterInstances && node != root && FileContent.Str(node["type"]) == "instance")
            {
                continue;
            }

            foreach (var child in Children(node).Reverse())
            {
                stack.Push((child, depth + 1));
            }
        }
    }

    private static int CountNodes(JsonNode? root)
    {
        if (root is not JsonObject o)
        {
            return 0;
        }

        if (o["pages"] is JsonArray pages)
        {
            return pages.OfType<JsonObject>().SelectMany(Children).Sum(CountNodes);
        }

        var count = 0;
        Walk(o, (_, _) => count++);
        return count;
    }

    private readonly record struct Box(double Left, double Top, double Right, double Bottom)
    {
        public double Width => Right - Left;

        public double Height => Bottom - Top;
    }

    /// <summary>The box around nodes in their parent (a rotated node: the box around its rotated corners).</summary>
    private static Box? Bounds(IEnumerable<JsonObject> nodes)
    {
        Box? result = null;
        foreach (var n in nodes)
        {
            double x = FileContent.Num(n["x"]) ?? 0, y = FileContent.Num(n["y"]) ?? 0, w = FileContent.Num(n["width"]) ?? 0, h = FileContent.Num(n["height"]) ?? 0;
            var box = new Box(x, y, x + w, y + h);
            if (FileContent.Num(n["rotation"]) is { } deg && deg != 0)
            {
                var (cx, cy) = (x + w / 2, y + h / 2);
                var (sin, cos) = Math.SinCos(deg * Math.PI / 180);
                var xs = new List<double>();
                var ys = new List<double>();
                foreach (var (px, py) in new[] { (x, y), (x + w, y), (x + w, y + h), (x, y + h) })
                {
                    xs.Add(cx + (px - cx) * cos - (py - cy) * sin);
                    ys.Add(cy + (px - cx) * sin + (py - cy) * cos);
                }

                box = new Box(xs.Min(), ys.Min(), xs.Max(), ys.Max());
            }

            result = result is { } r ? new Box(Math.Min(r.Left, box.Left), Math.Min(r.Top, box.Top), Math.Max(r.Right, box.Right), Math.Max(r.Bottom, box.Bottom)) : box;
        }

        return result;
    }

    private static bool Overlap(List<JsonObject> nodes)
    {
        var boxes = nodes.Select(n => Bounds([n])!.Value).ToList();
        for (var i = 0; i < boxes.Count; i++)
        {
            for (var j = i + 1; j < boxes.Count; j++)
            {
                if (boxes[i].Left < boxes[j].Right && boxes[j].Left < boxes[i].Right && boxes[i].Top < boxes[j].Bottom && boxes[j].Top < boxes[i].Bottom)
                {
                    return true;
                }
            }
        }

        return false;
    }

    private static double R(JsonNode? value) => Math.Round(FileContent.Num(value) ?? 0, 1);

    private static string N(JsonNode? value) => R(value).ToString("0.#", CultureInfo.InvariantCulture);

    private static string Short(string? text, int max)
    {
        var s = (text ?? string.Empty).ReplaceLineEndings(" ");
        return s.Length > max ? s[..max] + "…" : s;
    }

    private static string Compact(JsonNode? value) => value?.ToJsonString(FileContent.WriteOptions) ?? "null";

    private static void Copy(JsonObject from, JsonObject to, string key)
    {
        if (from.TryGetPropertyValue(key, out var value) && value is not null)
        {
            to[key] = value.DeepClone();
        }
    }

    /// <summary>Copies a list that is not empty; true when it did.</summary>
    private static bool CopyList(JsonObject from, JsonObject to, string key)
    {
        if (from[key] is JsonArray { Count: > 0 } list)
        {
            to[key] = new JsonArray(list.Select(p => p is JsonObject o ? (JsonNode)Trim(o) : p?.DeepClone()).ToArray());
            return true;
        }

        return false;
    }

    /// <summary>A paint or effect without the fields at their defaults (visible, opacity 1).</summary>
    private static JsonObject Trim(JsonObject paint)
    {
        var o = (JsonObject)paint.DeepClone();
        if (FileContent.Bool(o["visible"]) == true)
        {
            o.Remove("visible");
        }

        if (FileContent.Num(o["opacity"]) == 1 && FileContent.Str(o["type"]) is "solid" or "linear" or "radial" or "image")
        {
            o.Remove("opacity");
        }

        return o;
    }
}
