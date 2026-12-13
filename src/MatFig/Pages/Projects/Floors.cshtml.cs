using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Projects;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Projects;

/// <summary>The tab Floors: the levels of a project with their rooms and areas, sorted from the bottom up. A few floors at most: no toolbar, no pages.</summary>
public sealed class FloorsModel(AppDbContext db) : AppPageModel
{
    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    public ProjectHeader Head { get; private set; } = null!;

    public IReadOnlyList<FloorSummary> Floors { get; private set; } = [];

    public string Zone => Me.TimeZone;

    public async Task<IActionResult> OnGetAsync()
    {
        var head = await ProjectService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (head is null)
        {
            return NotFound();
        }

        Head = head;
        Floors = await FloorService.ListAsync(db, UserId, Id, HttpContext.RequestAborted);
        return Page();
    }

    public async Task<IActionResult> OnPostDuplicateAsync(long floor)
    {
        var copy = await FloorService.DuplicateAsync(db, UserId, floor, Text.T("Projects.CopyWord"), HttpContext.RequestAborted);
        if (copy.NotAllowed)
        {
            return NotFound();
        }

        if (copy.Ok)
        {
            Flash(Text.T("Common.CreatedNamed", copy.Value!.Name));
        }
        else
        {
            FlashError(copy.Error!);
        }

        return LocalRedirect($"/Projects/Floors?id={Id}");
    }
}
