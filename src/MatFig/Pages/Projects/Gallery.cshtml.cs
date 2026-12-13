using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Projects;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Projects;

/// <summary>The tab Gallery: the pictures taken in the 3D view (one is the cover) and the uploaded sketches (the AI and the underlay of the planner read them).</summary>
public sealed class GalleryModel(AppDbContext db) : AppPageModel
{
    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    [BindProperty(SupportsGet = true)]
    public string Kind { get; set; } = "render";

    public ProjectHeader Head { get; private set; } = null!;

    public IReadOnlyList<ImageRow> Images { get; private set; } = [];

    public long? CoverId { get; private set; }

    public string Zone => Me.TimeZone;

    public async Task<IActionResult> OnGetAsync()
    {
        var head = await ProjectService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        var project = await ProjectService.GetAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (head is null || project is null)
        {
            return NotFound();
        }

        Kind = Kind == "sketch" ? "sketch" : "render";
        Head = head;
        CoverId = project.CoverImageId;
        Images = await ImageService.ListAsync(db, UserId, Id, Kind == "sketch" ? ProjectImageKind.Sketch : ProjectImageKind.Render, HttpContext.RequestAborted);
        return Page();
    }

    public async Task<IActionResult> OnPostCoverAsync(long image)
    {
        var result = await ImageService.SetCoverAsync(db, UserId, Id, image, HttpContext.RequestAborted);
        if (!result.Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Gallery.CoverSet"));
        return LocalRedirect($"/Projects/Gallery?id={Id}");
    }

    public async Task<IActionResult> OnPostDeleteAsync(long image)
    {
        var result = await ImageService.DeleteAsync(db, UserId, image, HttpContext.RequestAborted);
        if (!result.Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Gallery.Deleted"));
        return LocalRedirect($"/Projects/Gallery?id={Id}&kind={Kind}");
    }

    public async Task<IActionResult> OnPostUploadAsync(IFormFile? file)
    {
        if (file is null || file.Length == 0)
        {
            FlashError(Text.T("Images.Type"));
            return LocalRedirect($"/Projects/Gallery?id={Id}&kind=sketch");
        }

        using var buffer = new MemoryStream();
        await file.CopyToAsync(buffer, HttpContext.RequestAborted);
        var result = await ImageService.UploadAsync(db, UserId, Id, null, ProjectImageKind.Sketch, Path.GetFileNameWithoutExtension(file.FileName), buffer.ToArray(), HttpContext.RequestAborted);
        if (result.NotAllowed)
        {
            return NotFound();
        }

        if (result.Ok)
        {
            Flash(Text.T("Gallery.Uploaded"));
        }
        else
        {
            FlashError(result.Error!);
        }

        return LocalRedirect($"/Projects/Gallery?id={Id}&kind=sketch");
    }
}
