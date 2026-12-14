using System.Globalization;
using MatFig.Controls;
using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Designs;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Files;

/// <summary>The tab General of a design file: its name and the project it is in (Save, Back, Duplicate, a space, Delete).</summary>
public sealed class EditModel(AppDbContext db) : AppPageModel
{
    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    [BindProperty]
    public string Name { get; set; } = string.Empty;

    [BindProperty]
    public long ProjectId { get; set; }

    public FileHeader Head { get; private set; } = null!;

    public IReadOnlyList<Choice> Projects { get; private set; } = [];

    public async Task<IActionResult> OnGetAsync()
    {
        if (!await LoadAsync())
        {
            return NotFound();
        }

        Name = Head.Name;
        ProjectId = Head.ProjectId;
        return Page();
    }

    public async Task<IActionResult> OnPostAsync()
    {
        var result = await FileService.UpdateAsync(db, UserId, Id, new FileInput(Name, ProjectId), HttpContext.RequestAborted);
        if (result.NotAllowed)
        {
            return NotFound();
        }

        if (!result.Ok)
        {
            ModelState.AddModelError(result.Field ?? string.Empty, result.Error!);
            return await LoadAsync() ? Page() : NotFound();
        }

        Flash(Text.T("Common.Saved"));
        return LocalRedirect($"/Files/Edit/{Id}");
    }

    public async Task<IActionResult> OnPostDuplicateAsync()
    {
        var copy = await FileService.DuplicateAsync(db, UserId, Id, Text.T("Files.CopyWord"), HttpContext.RequestAborted);
        if (!copy.Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Files.Duplicated", copy.Value!.Name));
        return LocalRedirect($"/Files/{copy.Value.Id}");
    }

    public async Task<IActionResult> OnPostDeleteAsync()
    {
        var head = await FileService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        var result = await FileService.DeleteAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (head is null || !result.Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Common.DeletedNamed", head.Name));
        return LocalRedirect($"/Projects/{head.ProjectId}/Files");
    }

    private async Task<bool> LoadAsync()
    {
        var head = await FileService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (head is null)
        {
            return false;
        }

        Head = head;
        var projects = await ProjectService.ChoicesAsync(db, UserId, HttpContext.RequestAborted);
        Projects = projects.Select(p => new Choice(p.Id.ToString(CultureInfo.InvariantCulture), p.Name)).ToList();
        return true;
    }
}
