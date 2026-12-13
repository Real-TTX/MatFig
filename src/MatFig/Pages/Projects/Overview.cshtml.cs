using MatFig.Data;
using MatFig.Services.Projects;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Projects;

/// <summary>
/// The overview of a project, like an exposé: the cover (a picture from the 3D view, else the plan), the key figures, the pictures, and per floor its plan with the room schedule.
/// It prints well (Print: the menu and the buttons stay off the paper).
/// </summary>
public sealed class OverviewModel(AppDbContext db) : AppPageModel
{
    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    public ProjectOverview Data { get; private set; } = null!;

    public ProjectHeader Head { get; private set; } = null!;

    /// <summary>The cover: the chosen render, else the newest render, else none (the plan).</summary>
    public long? Cover { get; private set; }

    public async Task<IActionResult> OnGetAsync()
    {
        var data = await ProjectService.OverviewAsync(db, UserId, Id, HttpContext.RequestAborted);
        var head = await ProjectService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (data is null || head is null)
        {
            return NotFound();
        }

        (Data, Head) = (data, head);
        Cover = data.Project.CoverImageId ?? data.Renders.FirstOrDefault()?.Id;
        return Page();
    }
}
