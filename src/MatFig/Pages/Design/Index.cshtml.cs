using System.Text.Json;
using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Localization;
using MatFig.Services;
using MatFig.Services.Ai;
using MatFig.Services.Designs;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Design;

/// <summary>
/// The editor of one design file (<c>/Design/{id}</c>, docs/EDITOR.md): the whole window. The page writes <c>#fig-data</c> (the file, its document, whether the AI is there)
/// and the layout writes <c>#mf-texts</c>; the scripts of <c>wwwroot/js/fig</c> do the rest and save through <c>/live/files/{id}</c>. Its own small handlers serve the
/// top bar: renaming the file inline, duplicating it, and the switch of the client link in the Share popover (the full settings are on the Share tab of the file).
/// Every handler goes through the business layer, which checks the owner.
/// </summary>
public sealed class IndexModel(AppDbContext db, InstanceService instance) : AppPageModel
{
    // the document is written as it is stored; it may nest deeper than the default of the serializer (64), and "<" is escaped so it never closes the script block
    private static readonly JsonSerializerOptions DataOptions = new() { MaxDepth = 1024 };

    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    public string FileName { get; private set; } = string.Empty;

    public long ProjectId { get; private set; }

    public string ProjectName { get; private set; } = string.Empty;

    public bool AiAvailable { get; private set; }

    public string UserName { get; private set; } = string.Empty;

    public string UserInitials { get; private set; } = string.Empty;

    public string DataJson { get; private set; } = "{}";

    public async Task<IActionResult> OnGetAsync()
    {
        var ct = HttpContext.RequestAborted;
        var file = await FileService.OpenAsync(db, UserId, Id, ct);
        if (file is null)
        {
            return NotFound();
        }

        FileName = file.Name;
        ProjectId = file.ProjectId;
        ProjectName = file.ProjectName;
        AiAvailable = await AiService.IsAvailableAsync(db, HttpContext.RequestServices, ct);
        UserName = Me.DisplayName;
        UserInitials = Ui.Initials(Me.DisplayName);
        DataJson = new JsonObject
        {
            ["file"] = new JsonObject
            {
                ["id"] = file.Id,
                ["name"] = file.Name,
                ["projectId"] = file.ProjectId,
                ["projectName"] = file.ProjectName,
                ["revision"] = file.Revision,
            },
            ["doc"] = FileContent.Parse(file.Content),
            ["ai"] = AiAvailable,
            ["readonly"] = false,
            ["canShare"] = true,
            ["me"] = new JsonObject { ["id"] = UserId, ["name"] = Me.DisplayName },
            ["imageUrl"] = "/img/{id}",
            ["language"] = Languages.Current,
        }.ToJsonString(DataOptions);
        return Page();
    }

    /// <summary>The inline rename of the top bar: <c>{ name }</c>, or 422 <c>{ error }</c>.</summary>
    public async Task<IActionResult> OnPostRenameAsync(string? name)
    {
        var ct = HttpContext.RequestAborted;
        var file = await FileService.GetAsync(db, UserId, Id, ct);
        if (file is null)
        {
            return NotFound();
        }

        var outcome = await FileService.UpdateAsync(db, UserId, Id, new FileInput(name ?? string.Empty, file.ProjectId), ct);
        return outcome.Status switch
        {
            OutcomeStatus.Ok => new JsonResult(new { name = outcome.Value!.Name }),
            OutcomeStatus.Denied => NotFound(),
            _ => new JsonResult(new { error = outcome.Error, field = outcome.Field }) { StatusCode = StatusCodes.Status422UnprocessableEntity },
        };
    }

    /// <summary>File › Duplicate: a copy in the same project; answers the address of its editor.</summary>
    public async Task<IActionResult> OnPostDuplicateAsync()
    {
        var outcome = await FileService.DuplicateAsync(db, UserId, Id, Text.T("Editor.CopyWord"), HttpContext.RequestAborted);
        return outcome.Status switch
        {
            OutcomeStatus.Ok => new JsonResult(new { id = outcome.Value!.Id, name = outcome.Value.Name, url = $"/Design/{outcome.Value.Id}" }),
            OutcomeStatus.Denied => NotFound(),
            _ => new JsonResult(new { error = outcome.Error }) { StatusCode = StatusCodes.Status422UnprocessableEntity },
        };
    }

    /// <summary>The state of the client link for the Share popover.</summary>
    public async Task<IActionResult> OnGetShareAsync()
    {
        var state = await ShareService.GetAsync(db, UserId, Id, HttpContext.RequestAborted);
        return state is null ? NotFound() : new JsonResult(await ShareJsonAsync(state));
    }

    /// <summary>Switches the client link on or off (the other settings stay as they are on the Share tab).</summary>
    public async Task<IActionResult> OnPostShareAsync(bool on)
    {
        var ct = HttpContext.RequestAborted;
        var state = await ShareService.GetAsync(db, UserId, Id, ct);
        if (state is null)
        {
            return NotFound();
        }

        // an expired link that is switched on again starts without its old expiry: the person wants it to work now
        var expires = on && state.Expired ? null : state.Expires;
        var outcome = await ShareService.UpdateAsync(db, UserId, Id, new ShareSettings(on, state.Inspect, state.Comments, state.Export, state.Prototype, expires), ct);
        return outcome.Status switch
        {
            OutcomeStatus.Ok => new JsonResult(await ShareJsonAsync(outcome.Value!)),
            OutcomeStatus.Denied => NotFound(),
            _ => new JsonResult(new { error = outcome.Error }) { StatusCode = StatusCodes.Status422UnprocessableEntity },
        };
    }

    private async Task<object> ShareJsonAsync(ShareState state)
    {
        var link = Links.Shared(await Links.BaseAsync(instance, Request), state.Token);
        return new
        {
            on = state.On,
            works = state.Works,
            expired = state.Expired,
            link,
            inspect = state.Inspect,
            comments = state.Comments,
            export = state.Export,
            prototype = state.Prototype,
            expires = state.Expires,
            settings = $"/Files/{Id}/Share",
        };
    }
}
