using MatFig.Data;
using MatFig.Localization;
using MatFig.Services;
using MatFig.Services.Designs;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Files;

/// <summary>
/// The tab Versions of a design file: the named versions and the automatic ones (the state before an editing session), newest first, with a picture each.
/// Restore (asks first: the current state is kept as an automatic version), edit (name, description), delete; a new named version of the current state.
/// </summary>
public sealed class VersionsModel(AppDbContext db) : AppPageModel
{
    private const int PageSize = 20;
    private static readonly string[] Kinds = ["named", "auto"];

    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    public FileHeader Head { get; private set; } = null!;

    public IReadOnlyList<VersionRow> Rows { get; private set; } = [];

    public ToolbarModel Toolbar { get; private set; } = null!;

    public PagerModel Pager { get; private set; } = null!;

    public string Zone => Me.TimeZone;

    public async Task<IActionResult> OnGetAsync()
    {
        var head = await FileService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        var all = await VersionService.ListAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (head is null || all is null)
        {
            return NotFound();
        }

        Head = head;
        var search = ListQuery.Text(Request, "q");
        var kind = ListQuery.Text(Request, "kind") is { } k && Kinds.Contains(k) ? k : null;
        var desc = ListQuery.Descending(Request, byDefault: true);
        var page = ListQuery.Page(Request);

        IEnumerable<VersionRow> rows = all;
        if (!string.IsNullOrWhiteSpace(search))
        {
            rows = rows.Where(v => v.Title.Contains(search, StringComparison.CurrentCultureIgnoreCase)
                                   || (v.Description ?? string.Empty).Contains(search, StringComparison.CurrentCultureIgnoreCase));
        }

        rows = kind switch
        {
            "named" => rows.Where(v => !v.IsAuto),
            "auto" => rows.Where(v => v.IsAuto),
            _ => rows,
        };
        var matching = rows.ToList();
        var ordered = desc ? matching.OrderByDescending(v => v.Id) : matching.OrderBy(v => v.Id);
        Rows = ListQuery.Slice(ordered, page, PageSize).ToList();

        Toolbar = new ToolbarModel
        {
            Id = "versions",
            Action = $"/Files/{Id}/Versions",
            Label = Text.T("FileTabs.Versions"),
            Search = search,
            SearchField = true,
            SearchPlaceholder = Text.T("Versions.Search"),
            Filters = [new FilterField("kind", Text.T("Versions.Kind"), [new("named", Text.T("Versions.Named")), new("auto", Text.T("Versions.Automatic"))], kind)],
            SortOptions = [new("date", Text.T("Versions.Col.Date"))],
            Sort = "date",
            Descending = desc,
            DefaultSort = "date",
            DefaultDescending = true,
            Total = all.Count,
            Matching = matching.Count,
            Noun = Text.T("Versions.Many"),
            NounOne = Text.T("Versions.One"),
        };
        Pager = new PagerModel { Page = page, PageSize = PageSize, Total = matching.Count, Url = Toolbar.UrlWithPage };
        return Page();
    }

    public async Task<IActionResult> OnPostRestoreAsync(long version)
    {
        var result = await VersionService.RestoreAsync(db, UserId, Id, version, HttpContext.RequestAborted);
        switch (result.Status)
        {
            case OutcomeStatus.Denied:
                return NotFound();
            case OutcomeStatus.Ok:
                Flash(Text.T("Versions.Restored"));
                return LocalRedirect($"/Files/{Id}/Versions");
            case OutcomeStatus.Stale:
                FlashError(Text.T("Versions.Stale"));
                return LocalRedirect($"/Files/{Id}/Versions");
            default:
                FlashError(result.Error ?? Text.T("Files.Invalid"));
                return LocalRedirect($"/Files/{Id}/Versions");
        }
    }

    public async Task<IActionResult> OnPostDeleteAsync(long version)
    {
        var result = await VersionService.DeleteAsync(db, UserId, Id, version, HttpContext.RequestAborted);
        if (!result.Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Versions.Deleted"));
        return LocalRedirect($"/Files/{Id}/Versions");
    }

    /// <summary>The picture of a version (its thumbnail, made from its document).</summary>
    public static string Thumb(VersionRow v) => $"/thumb/versions/{v.Id}.svg";
}
