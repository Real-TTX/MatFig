using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Projects;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Projects;

/// <summary>The tab General of a project: name, description, address, the ceiling height of new floors; delete and copy.</summary>
public sealed class EditModel(AppDbContext db) : AppPageModel
{
    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    [BindProperty]
    public string Name { get; set; } = string.Empty;

    [BindProperty]
    public string Description { get; set; } = string.Empty;

    [BindProperty]
    public string Address { get; set; } = string.Empty;

    [BindProperty]
    public int CeilingHeight { get; set; } = 250;

    public ProjectHeader Head { get; private set; } = null!;

    public async Task<IActionResult> OnGetAsync()
    {
        var project = await ProjectService.GetAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (project is null || !await LoadHeadAsync())
        {
            return NotFound();
        }

        Name = project.Name;
        Description = project.Description ?? string.Empty;
        Address = project.Address ?? string.Empty;
        CeilingHeight = project.CeilingHeight;
        return Page();
    }

    public async Task<IActionResult> OnPostAsync()
    {
        var result = await ProjectService.UpdateAsync(db, UserId, Id, new ProjectInput(Name, Description, Address, CeilingHeight), HttpContext.RequestAborted);
        if (result.NotAllowed)
        {
            return NotFound();
        }

        if (!result.Ok)
        {
            ModelState.AddModelError(result.Field ?? string.Empty, result.Error!);
            await LoadHeadAsync();
            return Page();
        }

        Flash(Text.T("Common.Saved"));
        return LocalRedirect($"/Projects/Edit?id={Id}");
    }

    public async Task<IActionResult> OnPostDeleteAsync()
    {
        var head = await ProjectService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        var result = await ProjectService.DeleteAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (!result.Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Common.DeletedNamed", head?.Name ?? string.Empty));
        return LocalRedirect("/Projects");
    }

    public async Task<IActionResult> OnPostDuplicateAsync()
    {
        var copy = await ProjectService.DuplicateAsync(db, UserId, Id, Text.T("Projects.CopyWord"), HttpContext.RequestAborted);
        if (!copy.Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Projects.Duplicated", copy.Value!.Name));
        return LocalRedirect($"/Projects/Overview?id={copy.Value.Id}");
    }

    private async Task<bool> LoadHeadAsync()
    {
        var head = await ProjectService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (head is null)
        {
            return false;
        }

        Head = head;
        return true;
    }
}
