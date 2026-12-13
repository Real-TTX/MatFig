using MatFig.Data;
using MatFig.Localization;
using MatFig.Services;
using MatFig.Services.Projects;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Projects;

/// <summary>The projects of the signed-in person, as a gallery (cover or plan) or a table. Search, filter and sort are in the toolbar above.</summary>
public sealed class IndexModel(AppDbContext db) : AppPageModel
{
    private const int PageSize = 24;
    private static readonly string[] Sorts = ["changed", "name", "created"];

    public ToolbarModel Toolbar { get; private set; } = null!;

    public PagerModel Pager { get; private set; } = null!;

    public ProjectPage Listing { get; private set; } = new([], 0, 0);

    public string View { get; private set; } = "gallery";

    public string Zone => Me.TimeZone;

    public async Task OnGetAsync()
    {
        var search = ListQuery.Text(Request, "q");
        var filter = ListQuery.Text(Request, "filter") == "shared" ? "shared" : null;
        var sort = ListQuery.Text(Request, "sort") is { } s && Sorts.Contains(s) ? s : "changed";
        var desc = ListQuery.Descending(Request, byDefault: sort != "name");
        var page = ListQuery.Page(Request);
        View = ListQuery.Text(Request, "view") == "list" ? "list" : "gallery";

        Listing = await ProjectService.ListAsync(db, UserId, new ProjectQuery(search, filter, sort, desc), page, PageSize, HttpContext.RequestAborted);
        Toolbar = new ToolbarModel
        {
            Id = "projects",
            Action = "/Projects",
            Label = Text.T("Projects.Title"),
            Search = search,
            SearchField = true,
            SearchPlaceholder = Text.T("Projects.Search"),
            Filters = [new FilterField("filter", Text.T("Projects.Filter"), [new("shared", Text.T("Projects.Filter.Shared"))], filter)],
            SortOptions = [new("changed", Text.T("Projects.Col.Changed")), new("name", Text.T("Common.Name")), new("created", Text.T("Projects.Created"))],
            Sort = sort,
            Descending = desc,
            DefaultSort = "changed",
            DefaultDescending = true,
            Total = Listing.Total,
            Matching = Listing.Matching,
            Noun = Text.T("Projects.Many"),
            NounOne = Text.T("Projects.One"),
            Views = [new ViewOption("gallery", Text.T("Lists.View.Gallery"), "grid"), new ViewOption("list", Text.T("Lists.View.List"), "list")],
            View = View,
        };
        Pager = new PagerModel { Page = page, PageSize = PageSize, Total = Listing.Matching, Url = Toolbar.UrlWithPage };
    }

    /// <summary>The line under the name of a tile: floors, area, last change.</summary>
    public string Meta(ProjectRow p)
        => string.Join(" · ", new[]
        {
            p.Floors == 1 ? Text.T("Projects.FloorsOne") : Text.T("Projects.FloorsMany", p.Floors),
            p.AreaM2 > 0 ? Ui.Area(p.AreaM2) : null,
            Dates.Stamp(p.UpdateDate, Zone),
        }.Where(x => x is not null));

    public async Task<IActionResult> OnPostDuplicateAsync(long id)
    {
        var copy = await ProjectService.DuplicateAsync(db, UserId, id, Text.T("Projects.CopyWord"), HttpContext.RequestAborted);
        if (!copy.Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Projects.Duplicated", copy.Value!.Name));
        return LocalRedirect($"/Projects/Overview?id={copy.Value.Id}");
    }
}
