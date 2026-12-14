using MatFig.Controls;
using MatFig.Data;
using MatFig.Localization;
using MatFig.Services;
using MatFig.Services.Designs;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Projects;

/// <summary>
/// The tab Files of a project: its design files as a gallery of thumbnails (open, overview, link, duplicate, delete), a new file from a template (the template cards
/// when the project is empty), and the import of a <c>.matfig.json</c> (an exported file with its pictures, or a bare document) as a new file.
/// </summary>
[RequestSizeLimit(FileTransfer.MaxImportBytes + 1024 * 1024)]
[RequestFormLimits(MultipartBodyLengthLimit = FileTransfer.MaxImportBytes + 1024 * 1024)]
public sealed class FilesModel(AppDbContext db) : AppPageModel
{
    private const int PageSize = 24;
    private static readonly string[] Sorts = ["changed", "opened", "name", "created"];

    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    [BindProperty]
    public IFormFile? Upload { get; set; }

    public ProjectHeader Head { get; private set; } = null!;

    public ToolbarModel Toolbar { get; private set; } = null!;

    public PagerModel Pager { get; private set; } = null!;

    public FilePage Listing { get; private set; } = new([], 0, 0);

    /// <summary>The templates of a new file (the cards of an empty project).</summary>
    public IReadOnlyList<Choice> Templates => Files.NewModel.TemplateChoices();

    /// <summary>The import failed: the dialog opens again with the message.</summary>
    public bool ImportFailed { get; private set; }

    public string Zone => Me.TimeZone;

    public Task<IActionResult> OnGetAsync() => ShowAsync();

    /// <summary>The line under the name of a tile: when it changed.</summary>
    public string Meta(FileRow f) => Text.T("Files.ChangedAt", Dates.Stamp(f.UpdateDate, Zone));

    public async Task<IActionResult> OnPostDuplicateAsync(long file)
    {
        var copy = await FileService.DuplicateAsync(db, UserId, file, Text.T("Files.CopyWord"), HttpContext.RequestAborted);
        if (!copy.Ok || copy.Value!.ProjectId != Id)
        {
            return NotFound();
        }

        Flash(Text.T("Files.Duplicated", copy.Value.Name));
        return LocalRedirect($"/Projects/{Id}/Files");
    }

    public async Task<IActionResult> OnPostDeleteAsync(long file)
    {
        var head = await FileService.HeaderAsync(db, UserId, file, HttpContext.RequestAborted);
        if (head is null || head.ProjectId != Id || !(await FileService.DeleteAsync(db, UserId, file, HttpContext.RequestAborted)).Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Common.DeletedNamed", head.Name));
        return LocalRedirect($"/Projects/{Id}/Files");
    }

    public async Task<IActionResult> OnPostImportAsync()
    {
        if (Upload is null || Upload.Length == 0)
        {
            return await ImportFailedAsync(Text.T("Import.Choose"));
        }

        if (Upload.Length > FileTransfer.MaxImportBytes)
        {
            return await ImportFailedAsync(Text.T("Import.TooLarge", FileTransfer.MaxImportBytes / 1024 / 1024));
        }

        await using var stream = Upload.OpenReadStream();
        var result = await FileTransfer.ImportAsync(db, UserId, Id, stream, Upload.FileName, HttpContext.RequestAborted);
        if (result.NotAllowed)
        {
            return NotFound();
        }

        if (!result.Ok)
        {
            return await ImportFailedAsync(result.Error ?? Text.T("Import.NotDesign"));
        }

        var done = result.Value!;
        Flash(done.SkippedImages > 0
            ? Text.T("Import.DoneSkipped", done.File.Name, done.Images, done.SkippedImages)
            : Text.T("Import.Done", done.File.Name, done.Images));
        return LocalRedirect($"/Files/{done.File.Id}");
    }

    private async Task<IActionResult> ImportFailedAsync(string error)
    {
        ImportFailed = true;
        ModelState.AddModelError("Upload", error);
        return await ShowAsync();
    }

    private async Task<IActionResult> ShowAsync()
    {
        var head = await ProjectService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (head is null)
        {
            return NotFound();
        }

        Head = head;
        var search = ListQuery.Text(Request, "q");
        var sort = ListQuery.Text(Request, "sort") is { } s && Sorts.Contains(s) ? s : "changed";
        var desc = ListQuery.Descending(Request, byDefault: sort != "name");
        var page = ListQuery.Page(Request);
        Listing = await FileService.ListAsync(db, UserId, Id, new FileQuery(search, sort, desc), page, PageSize, HttpContext.RequestAborted);
        Toolbar = new ToolbarModel
        {
            Id = "project-files",
            Action = $"/Projects/{Id}/Files",
            Label = Text.T("Projects.Tab.Files"),
            Search = search,
            SearchField = true,
            SearchPlaceholder = Text.T("Files.Search"),
            SortOptions =
            [
                new("changed", Text.T("Files.Col.Changed")), new("opened", Text.T("Files.Col.Opened")), new("name", Text.T("Common.Name")), new("created", Text.T("Files.Created")),
            ],
            Sort = sort,
            Descending = desc,
            DefaultSort = "changed",
            DefaultDescending = true,
            Total = Listing.Total,
            Matching = Listing.Matching,
            Noun = Text.T("Files.Many"),
            NounOne = Text.T("Files.One"),
        };
        Pager = new PagerModel { Page = page, PageSize = PageSize, Total = Listing.Matching, Url = Toolbar.UrlWithPage };
        return Page();
    }
}
