using MatFig.Data;
using MatFig.Localization;
using MatFig.Services;
using MatFig.Services.Designs;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Files;

/// <summary>
/// The tab Overview of a design file: a big preview of its first page, the figures (pages, screens, layers, components, styles), every screen of every page,
/// and its design system at a glance (colour, text and effect styles). The pictures are SVG made on the server (<see cref="FileSvg"/>) from the stored document.
/// </summary>
public sealed class OverviewModel(AppDbContext db) : AppPageModel
{
    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    public FileDetails Details { get; private set; } = null!;

    public FileHeader Head { get; private set; } = null!;

    public IReadOnlyList<ColorSample> Colors { get; private set; } = [];

    public IReadOnlyList<TextSample> Texts { get; private set; } = [];

    public IReadOnlyList<EffectSample> Effects { get; private set; } = [];

    public string Zone => Me.TimeZone;

    /// <summary>The index of the page shown big: the first page with a screen (else the first page).</summary>
    public int HeroPage { get; private set; }

    public async Task<IActionResult> OnGetAsync()
    {
        var overview = await FileService.OverviewAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (overview is null)
        {
            return NotFound();
        }

        Details = overview.Details;
        Head = overview.Header;
        Colors = StylePreview.Colors(overview.Doc);
        Texts = StylePreview.Texts(overview.Doc, Text.T("Overview.TypeSample"));
        Effects = StylePreview.Effects(overview.Doc);
        var withScreens = Details.Summary.PageList.ToList().FindIndex(p => p.Frames.Count > 0);
        HeroPage = Math.Max(0, withScreens);
        Filled = (overview.Doc?["pages"] as System.Text.Json.Nodes.JsonArray ?? [])
            .OfType<System.Text.Json.Nodes.JsonObject>()
            .Where(p => (p["children"] as System.Text.Json.Nodes.JsonArray)?.Count > 0)
            .Select(p => FileContent.Str(p["id"]) ?? string.Empty)
            .ToHashSet(StringComparer.Ordinal);
        return Page();
    }

    /// <summary>The pages that hold anything (a page without screens but with layers – the components – is shown as one picture).</summary>
    public IReadOnlySet<string> Filled { get; private set; } = new HashSet<string>();

    /// <summary>A page of the file with all its screens side by side (the big preview).</summary>
    public async Task<IActionResult> OnGetPageAsync(int index)
    {
        var svg = await FileService.PageSvgAsync(db, UserId, Id, index, HttpContext.RequestAborted);
        return svg is null ? NotFound() : Svg(svg);
    }

    /// <summary>One screen of the file.</summary>
    public async Task<IActionResult> OnGetFrameAsync(string screenPage, string frame)
    {
        var svg = await FileService.FrameSvgAsync(db, UserId, Id, screenPage ?? string.Empty, frame ?? string.Empty, HttpContext.RequestAborted);
        return svg is null ? NotFound() : Svg(svg);
    }

    /// <summary>A size as the page shows it: 393 × 852.</summary>
    public static string Size(FrameSummary f) => $"{Ui.Number(f.Width, 0)} × {Ui.Number(f.Height, 0)}";

    /// <summary>The address of the picture of a screen; the revision makes it cacheable (a new save is a new address).</summary>
    public string FrameUrl(PageSummary p, FrameSummary f)
        => $"/Files/{Id}?handler=Frame&screenPage={Uri.EscapeDataString(p.Id)}&frame={Uri.EscapeDataString(f.Id)}&v={Details.Revision}";

    private FileContentResult Svg(string svg)
    {
        // the address carries the revision (?v=): the picture of one revision never changes
        Response.Headers.CacheControl = Request.Query.ContainsKey("v") ? "private, max-age=31536000, immutable" : "private, no-cache";
        Response.Headers.ContentSecurityPolicy = "default-src 'none'";
        return File(System.Text.Encoding.UTF8.GetBytes(svg), "image/svg+xml");
    }
}
