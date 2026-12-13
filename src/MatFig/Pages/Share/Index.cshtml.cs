using MatFig.Data;
using MatFig.Services.Plans;
using MatFig.Services.Projects;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace MatFig.Pages.Share;

/// <summary>
/// The read-only page of a shared project (<c>/s/{token}</c>, anonymous): the plans in 2D and 3D, the room schedules and – when the owner shares it – the pictures.
/// Never the address of the project, never the uploaded sketches. A link that was switched off or renewed answers 404.
/// </summary>
public sealed class IndexModel(AppDbContext db) : PageModel
{
    [BindProperty(SupportsGet = true)]
    public Guid Token { get; set; }

    public ProjectOverview Data { get; private set; } = null!;

    public long? Cover { get; private set; }

    public string CatalogJson { get; private set; } = "{}";

    public async Task<IActionResult> OnGetAsync()
    {
        var data = await ProjectService.SharedOverviewAsync(db, Token, HttpContext.RequestAborted);
        if (data is null)
        {
            return NotFound();
        }

        Data = data;
        Cover = data.Project.ShareGallery ? data.Project.CoverImageId ?? data.Renders.FirstOrDefault()?.Id : data.Project.CoverImageId;
        CatalogJson = Catalog.ClientJson();
        Response.Headers.CacheControl = "no-cache";
        return Page();
    }
}
