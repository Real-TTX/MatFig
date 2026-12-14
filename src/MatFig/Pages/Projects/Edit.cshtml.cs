using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Designs;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Projects;

/// <summary>A new project, or the tab General of one: name, description and the tint of its tile; delete (with its files).</summary>
public sealed class EditModel(AppDbContext db) : AppPageModel
{
    [BindProperty(SupportsGet = true)]
    public long? Id { get; set; }

    [BindProperty]
    public string Name { get; set; } = string.Empty;

    [BindProperty]
    public string Description { get; set; } = string.Empty;

    [BindProperty]
    public string Color { get; set; } = ProjectService.Colors[0];

    /// <summary>The head with the tabs; null for a new project.</summary>
    public ProjectHeader? Head { get; private set; }

    /// <summary>The tints offered by the colour field.</summary>
    public string Swatches => "swatches=" + string.Join(',', ProjectService.Colors);

    public async Task<IActionResult> OnGetAsync()
    {
        if (Id is not { } id)
        {
            return Page();
        }

        var project = await ProjectService.GetAsync(db, UserId, id, HttpContext.RequestAborted);
        if (project is null || !await LoadHeadAsync())
        {
            return NotFound();
        }

        Name = project.Name;
        Description = project.Description ?? string.Empty;
        Color = project.Color;
        return Page();
    }

    public async Task<IActionResult> OnPostAsync()
    {
        var input = new ProjectInput(Name, Description, Color);
        if (Id is not { } id)
        {
            var created = await ProjectService.CreateAsync(db, UserId, input, HttpContext.RequestAborted);
            if (!created.Ok)
            {
                ModelState.AddModelError(created.Field ?? string.Empty, created.Error!);
                return Page();
            }

            Flash(Text.T("Projects.Created.Flash", created.Value!.Name));
            return LocalRedirect($"/Projects/{created.Value.Id}/Files");
        }

        var result = await ProjectService.UpdateAsync(db, UserId, id, input, HttpContext.RequestAborted);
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
        return LocalRedirect($"/Projects/Edit/{id}");
    }

    public async Task<IActionResult> OnPostDeleteAsync()
    {
        if (Id is not { } id)
        {
            return NotFound();
        }

        var head = await ProjectService.HeaderAsync(db, UserId, id, HttpContext.RequestAborted);
        var result = await ProjectService.DeleteAsync(db, UserId, id, HttpContext.RequestAborted);
        if (!result.Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Common.DeletedNamed", head?.Name ?? string.Empty));
        return LocalRedirect("/Projects");
    }

    private async Task<bool> LoadHeadAsync()
    {
        Head = Id is { } id ? await ProjectService.HeaderAsync(db, UserId, id, HttpContext.RequestAborted) : null;
        return Head is not null;
    }
}
