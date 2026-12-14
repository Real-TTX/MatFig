using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Designs;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Files;

/// <summary>
/// A new named version of a design file (the state it has now), or one of its versions: its name and description (an automatic version given a name is kept like a
/// named one), restore it, delete it.
/// </summary>
public sealed class VersionEditModel(AppDbContext db) : AppPageModel
{
    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    [BindProperty(SupportsGet = true)]
    public long? Version { get; set; }

    [BindProperty]
    public string Name { get; set; } = string.Empty;

    [BindProperty]
    public string Description { get; set; } = string.Empty;

    public FileHeader Head { get; private set; } = null!;

    /// <summary>The version edited; null for a new one.</summary>
    public VersionRow? Row { get; private set; }

    public string Zone => Me.TimeZone;

    public async Task<IActionResult> OnGetAsync()
    {
        if (!await LoadAsync())
        {
            return NotFound();
        }

        if (Row is not null)
        {
            Name = Row.IsAuto && Row.Name.Length == 0 ? string.Empty : Row.Name;
            Description = Row.Description ?? string.Empty;
        }

        return Page();
    }

    public async Task<IActionResult> OnPostAsync()
    {
        var result = Version is { } version
            ? await VersionService.RenameAsync(db, UserId, Id, version, Name, Description, HttpContext.RequestAborted)
            : await VersionService.CreateAsync(db, UserId, Id, Name, Description, HttpContext.RequestAborted);
        if (result.NotAllowed)
        {
            return NotFound();
        }

        if (!result.Ok)
        {
            ModelState.AddModelError(result.Field ?? string.Empty, result.Error!);
            return await LoadAsync() ? Page() : NotFound();
        }

        Flash(Version is null ? Text.T("Versions.Created", result.Value!.Title) : Text.T("Common.Saved"));
        return LocalRedirect($"/Files/{Id}/Versions");
    }

    public async Task<IActionResult> OnPostRestoreAsync()
    {
        if (Version is not { } version)
        {
            return NotFound();
        }

        var result = await VersionService.RestoreAsync(db, UserId, Id, version, HttpContext.RequestAborted);
        if (result.NotAllowed)
        {
            return NotFound();
        }

        if (result.Ok)
        {
            Flash(Text.T("Versions.Restored"));
        }
        else
        {
            FlashError(result.Conflict ? Text.T("Versions.Stale") : result.Error ?? Text.T("Files.Invalid"));
        }

        return LocalRedirect($"/Files/{Id}/Versions");
    }

    public async Task<IActionResult> OnPostDeleteAsync()
    {
        if (Version is not { } version || !(await VersionService.DeleteAsync(db, UserId, Id, version, HttpContext.RequestAborted)).Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Versions.Deleted"));
        return LocalRedirect($"/Files/{Id}/Versions");
    }

    private async Task<bool> LoadAsync()
    {
        var head = await FileService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (head is null)
        {
            return false;
        }

        Head = head;
        if (Version is { } version)
        {
            var rows = await VersionService.ListAsync(db, UserId, Id, HttpContext.RequestAborted);
            Row = rows?.FirstOrDefault(v => v.Id == version);
            return Row is not null;
        }

        return true;
    }
}
