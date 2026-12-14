using MatFig.Data;
using MatFig.Services.Designs;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Files;

/// <summary>
/// The tab Export of a design file: its styles as design tokens (CSS custom properties, W3C design tokens as JSON, a JavaScript module; shown, copied, downloaded)
/// and the whole file as <c>.matfig.json</c> with its pictures (to keep, or to import into another project or installation).
/// </summary>
public sealed class ExportModel(AppDbContext db) : AppPageModel
{
    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    /// <summary>The format shown: css, json or js.</summary>
    [BindProperty(SupportsGet = true)]
    public string Format { get; set; } = TokenExport.Css;

    public FileHeader Head { get; private set; } = null!;

    public string Code { get; private set; } = string.Empty;

    public IReadOnlyList<DesignToken> Tokens { get; private set; } = [];

    public async Task<IActionResult> OnGetAsync()
    {
        var head = await FileService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        var overview = head is null ? null : await FileService.OverviewAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (head is null || overview is null)
        {
            return NotFound();
        }

        Head = head;
        Format = TokenExport.Formats.Contains(Format) ? Format : TokenExport.Css;
        Tokens = TokenExport.Tokens(overview.Doc);
        Code = TokenExport.Build(overview.Doc, Format, head.Name);
        return Page();
    }

    /// <summary>The design tokens as a file (tokens.css, tokens.json, tokens.js).</summary>
    public async Task<IActionResult> OnGetTokensAsync()
    {
        var download = await FileTransfer.TokensAsync(db, UserId, Id, Format, HttpContext.RequestAborted);
        return download is null ? NotFound() : Download(download);
    }

    /// <summary>The whole file with its pictures as <c>.matfig.json</c>.</summary>
    public async Task<IActionResult> OnGetFileAsync()
    {
        var download = await FileTransfer.ExportAsync(db, UserId, Id, HttpContext.RequestAborted);
        return download is null ? NotFound() : Download(download);
    }

    /// <summary>The picture of the first screen as SVG.</summary>
    public async Task<IActionResult> OnGetPreviewAsync()
    {
        var head = await FileService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        var svg = head is null ? null : await FileService.ThumbnailAsync(db, UserId, Id, HttpContext.RequestAborted);
        return head is null || svg is null
            ? NotFound()
            : Download(new FileDownload($"{FileTransfer.SafeFileName(head.Name)}.svg", "image/svg+xml", System.Text.Encoding.UTF8.GetBytes(svg)));
    }

    private FileContentResult Download(FileDownload download)
    {
        Response.Headers.CacheControl = "private, no-store";
        Response.Headers.ContentSecurityPolicy = "default-src 'none'";
        return File(download.Bytes, download.ContentType + (download.ContentType.StartsWith("text/", StringComparison.Ordinal) || download.ContentType.EndsWith("json", StringComparison.Ordinal) ? "; charset=utf-8" : string.Empty), download.FileName);
    }
}
