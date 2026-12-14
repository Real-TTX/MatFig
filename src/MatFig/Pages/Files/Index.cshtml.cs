using MatFig.Data;
using MatFig.Localization;
using MatFig.Services;
using MatFig.Services.Designs;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Files;

/// <summary>Recent: every design file of the signed-in person, the ones opened last first, as a gallery of thumbnails or a table. Search, filter and sort in the toolbar above.</summary>
public sealed class IndexModel(AppDbContext db) : AppPageModel
{
    private const int PageSize = 24;
    private static readonly string[] Sorts = ["opened", "changed", "name", "created"];

    public ToolbarModel Toolbar { get; private set; } = null!;

    public PagerModel Pager { get; private set; } = null!;

    public FilePage Listing { get; private set; } = new([], 0, 0);

    public string View { get; private set; } = "gallery";

    /// <summary>Only the files whose link works (the menu item Shared).</summary>
    public bool SharedOnly { get; private set; }

    public string Zone => Me.TimeZone;

    public async Task OnGetAsync()
    {
        var search = ListQuery.Text(Request, "q");
        var filter = ListQuery.Text(Request, "filter") == "shared" ? "shared" : null;
        SharedOnly = filter is not null;
        var sort = ListQuery.Text(Request, "sort") is { } s && Sorts.Contains(s) ? s : "opened";
        var desc = ListQuery.Descending(Request, byDefault: sort != "name");
        var page = ListQuery.Page(Request);
        View = ListQuery.Text(Request, "view") == "list" ? "list" : "gallery";

        Listing = await FileService.ListAsync(db, UserId, null, new FileQuery(search, sort, desc, filter), page, PageSize, HttpContext.RequestAborted);
        Toolbar = new ToolbarModel
        {
            Id = "files",
            Action = "/Files",
            Label = Text.T("Files.Recent"),
            Search = search,
            SearchField = true,
            SearchPlaceholder = Text.T("Files.Search"),
            Filters = [new FilterField("filter", Text.T("Files.Filter"), [new("shared", Text.T("Files.Filter.Shared"))], filter)],
            SortOptions =
            [
                new("opened", Text.T("Files.Col.Opened")), new("changed", Text.T("Files.Col.Changed")), new("name", Text.T("Common.Name")), new("created", Text.T("Files.Created")),
            ],
            Sort = sort,
            Descending = desc,
            DefaultSort = "opened",
            DefaultDescending = true,
            Total = Listing.Total,
            Matching = Listing.Matching,
            Noun = Text.T("Files.Many"),
            NounOne = Text.T("Files.One"),
            Views = [new ViewOption("gallery", Text.T("Lists.View.Gallery"), "grid"), new ViewOption("list", Text.T("Lists.View.List"), "list")],
            View = View,
        };
        Pager = new PagerModel { Page = page, PageSize = PageSize, Total = Listing.Matching, Url = Toolbar.UrlWithPage };
    }

    /// <summary>The line under the name of a tile: when it changed.</summary>
    public string Meta(FileRow f) => Text.T("Files.ChangedAt", Dates.Stamp(f.UpdateDate, Zone));

    public async Task<IActionResult> OnPostDuplicateAsync(long file)
    {
        var copy = await FileService.DuplicateAsync(db, UserId, file, Text.T("Files.CopyWord"), HttpContext.RequestAborted);
        if (!copy.Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Files.Duplicated", copy.Value!.Name));
        return LocalRedirect("/Files");
    }

    public async Task<IActionResult> OnPostDeleteAsync(long file)
    {
        var head = await FileService.HeaderAsync(db, UserId, file, HttpContext.RequestAborted);
        var result = await FileService.DeleteAsync(db, UserId, file, HttpContext.RequestAborted);
        if (head is null || !result.Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Common.DeletedNamed", head.Name));
        return LocalRedirect("/Files");
    }
}
