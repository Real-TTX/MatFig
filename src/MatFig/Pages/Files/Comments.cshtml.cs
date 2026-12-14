using MatFig.Data;
using MatFig.Localization;
using MatFig.Services;
using MatFig.Services.Designs;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Files;

/// <summary>
/// The tab Comments of a design file: the threads (of the owner in the editor and of the guests of the link) with their replies, where they are pinned (the page and
/// the screen), open first. Reply, resolve or reopen, delete (a thread with its replies). New threads are pinned on the canvas, in the editor.
/// </summary>
public sealed class CommentsModel(AppDbContext db) : AppPageModel
{
    private const int PageSize = 20;

    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    [BindProperty]
    public string Reply { get; set; } = string.Empty;

    public FileHeader Head { get; private set; } = null!;

    public IReadOnlyList<CommentRow> Threads { get; private set; } = [];

    public ToolbarModel Toolbar { get; private set; } = null!;

    public PagerModel Pager { get; private set; } = null!;

    /// <summary>The names of the pages and screens of the document: where a thread is pinned.</summary>
    public IReadOnlyDictionary<string, PageSummary> Pages { get; private set; } = new Dictionary<string, PageSummary>();

    /// <summary>Nothing is open and nothing is searched: every thread is resolved (the empty state offers to show them).</summary>
    public bool AllResolved { get; private set; }

    /// <summary>The thread whose reply failed (its form shows the message).</summary>
    public long? ReplyTo { get; private set; }

    public string Zone => Me.TimeZone;

    public Task<IActionResult> OnGetAsync() => ShowAsync();

    public async Task<IActionResult> OnPostReplyAsync(long comment)
    {
        var result = await CommentService.AddAsync(db, UserId, Id, new CommentInput(null, null, 0, 0, Reply, comment), HttpContext.RequestAborted);
        if (result.NotAllowed)
        {
            return NotFound();
        }

        if (!result.Ok)
        {
            ReplyTo = comment;
            ModelState.AddModelError($"Reply-{comment}", result.Error!);
            return await ShowAsync();
        }

        Flash(Text.T("Comments.Replied"));
        return LocalRedirect(Back($"#comment-{comment}"));
    }

    public async Task<IActionResult> OnPostResolveAsync(long comment, bool resolved)
    {
        var result = await CommentService.ResolveAsync(db, UserId, Id, comment, resolved, HttpContext.RequestAborted);
        if (result.NotAllowed)
        {
            return NotFound();
        }

        if (result.Ok)
        {
            Flash(Text.T(resolved ? "Comments.ResolvedDone" : "Comments.Reopened"));
        }
        else
        {
            FlashError(result.Error!);
        }

        return LocalRedirect(Back(string.Empty));
    }

    /// <summary>Deletes a thread with its replies, or one reply (<paramref name="reply"/> = the thread it belongs to: the list comes back at that thread).</summary>
    public async Task<IActionResult> OnPostDeleteAsync(long comment, long? reply)
    {
        var result = await CommentService.DeleteAsync(db, UserId, Id, comment, HttpContext.RequestAborted);
        if (!result.Ok)
        {
            return NotFound();
        }

        Flash(Text.T(reply is null ? "Comments.Deleted" : "Comments.ReplyDeleted"));
        return LocalRedirect(Back(reply is { } thread ? $"#comment-{thread}" : string.Empty));
    }

    /// <summary>Where a thread is pinned: "Screens › Login" or the page.</summary>
    public string Place(CommentRow c)
    {
        if (!Pages.TryGetValue(c.PageId, out var page))
        {
            return Text.T("Comments.PlaceGone");
        }

        var frame = c.NodeId is null ? null : page.Frames.FirstOrDefault(f => f.Id == c.NodeId);
        return frame is null ? page.Name : $"{page.Name} › {frame.Name}";
    }

    /// <summary>The query of the list as it is (search, filter, sort, page): the forms of a thread send it along, so the list comes back the same.</summary>
    public Dictionary<string, string> RouteKeep(long comment, bool? resolved = null, long? reply = null)
    {
        var values = Request.Query.Where(q => q.Key is "q" or "state" or "sort" or "dir" or "page").ToDictionary(q => q.Key, q => q.Value.ToString());
        values["comment"] = comment.ToString(System.Globalization.CultureInfo.InvariantCulture);
        if (resolved is { } r)
        {
            values["resolved"] = r ? "true" : "false";
        }

        if (reply is { } thread)
        {
            values["reply"] = thread.ToString(System.Globalization.CultureInfo.InvariantCulture);
        }

        return values;
    }

    /// <summary>Back to the list as it was (search, filter, page), with an anchor.</summary>
    private string Back(string anchor)
    {
        var query = Request.Query.Where(q => q.Key is "q" or "state" or "sort" or "dir" or "page")
            .SelectMany(q => q.Value.Select(v => $"{Uri.EscapeDataString(q.Key)}={Uri.EscapeDataString(v ?? string.Empty)}"));
        var qs = string.Join('&', query);
        return $"/Files/{Id}/Comments{(qs.Length > 0 ? "?" + qs : string.Empty)}{anchor}";
    }

    private async Task<IActionResult> ShowAsync()
    {
        var overview = await FileService.DetailsAsync(db, UserId, Id, HttpContext.RequestAborted);
        var all = await CommentService.ListAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (overview is null || all is null)
        {
            return NotFound();
        }

        Head = new FileHeader(overview.Id, overview.Name, overview.ProjectId, overview.ProjectName, overview.ProjectColor, overview.Revision, overview.Shared,
            overview.OpenComments, overview.Versions, overview.UpdateDate);
        Pages = overview.Summary.PageList.GroupBy(p => p.Id).ToDictionary(g => g.Key, g => g.First());

        var search = ListQuery.Text(Request, "q");
        var state = ListQuery.Text(Request, "state") switch
        {
            "resolved" => "resolved",
            "all" => "all",
            _ => null,
        };
        var desc = ListQuery.Descending(Request, byDefault: true);
        var page = ListQuery.Page(Request);

        IEnumerable<CommentRow> rows = all;
        rows = state switch
        {
            "resolved" => rows.Where(c => c.ResolvedDate is not null),
            "all" => rows,
            _ => rows.Where(c => c.ResolvedDate is null),
        };
        if (!string.IsNullOrWhiteSpace(search))
        {
            rows = rows.Where(c => Matches(c, search) || c.Replies.Any(r => Matches(r, search)));
        }

        var matching = rows.ToList();
        AllResolved = matching.Count == 0 && state is null && string.IsNullOrWhiteSpace(search) && all.Count > 0;
        var ordered = desc ? matching.OrderByDescending(c => c.Id) : matching.OrderBy(c => c.Id);
        Threads = ListQuery.Slice(ordered, page, PageSize).ToList();

        Toolbar = new ToolbarModel
        {
            Id = "comments",
            Action = $"/Files/{Id}/Comments",
            Label = Text.T("FileTabs.Comments"),
            Search = search,
            SearchField = true,
            SearchPlaceholder = Text.T("Comments.Search"),
            Filters = [new FilterField("state", Text.T("Comments.State"), [new("resolved", Text.T("Comments.Resolved")), new("all", Text.T("Comments.All"))], state)],
            SortOptions = [new("date", Text.T("Comments.Col.Date"))],
            Sort = "date",
            Descending = desc,
            DefaultSort = "date",
            DefaultDescending = true,
            Total = all.Count,
            Matching = matching.Count,
            Noun = Text.T("Comments.Many"),
            NounOne = Text.T("Comments.One"),
        };
        Pager = new PagerModel { Page = page, PageSize = PageSize, Total = matching.Count, Url = Toolbar.UrlWithPage };
        return Page();
    }

    private static bool Matches(CommentRow c, string search)
        => c.Text.Contains(search, StringComparison.CurrentCultureIgnoreCase) || c.Author.Contains(search, StringComparison.CurrentCultureIgnoreCase);
}
