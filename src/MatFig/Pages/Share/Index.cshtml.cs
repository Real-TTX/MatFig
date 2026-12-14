using System.Globalization;
using System.Text;
using System.Text.Json;
using MatFig.Data;
using MatFig.Services.Designs;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;

namespace MatFig.Pages.Share;

/// <summary>
/// The page of the link of a design file for a client (<c>/s/{token}</c>, anonymous, docs/EDITOR.md "viewer.js"): the file read-only on a canvas, and – as far as the owner
/// shares it – Inspect (sizes, distances, colours, typography, code), the prototype, the comments and the assets. The page writes the file into <c>#fig-view</c>; everything
/// else is the script. A link that is off, expired, renewed or unknown gets a friendly page with the status 404. The access is checked in the business layer
/// (<see cref="ShareService.SharedAsync"/>).
/// </summary>
public sealed class IndexModel(AppDbContext db) : PageModel
{
    [BindProperty(SupportsGet = true)]
    public Guid Token { get; set; }

    /// <summary>The shared file; null when the link does not work.</summary>
    public SharedFile? Shared { get; private set; }

    /// <summary>What the file holds (pages, frames …) for the link preview and the head of the page.</summary>
    public DocSummary? Summary { get; private set; }

    /// <summary>The JSON block <c>#fig-view</c> (never executed; "&lt;" written as an escape so the block cannot end early).</summary>
    public string ViewJson { get; private set; } = "null";

    public async Task<IActionResult> OnGetAsync()
    {
        // the owner may switch the link off at any moment: never kept
        Response.Headers.CacheControl = "no-store";
        Shared = await ShareService.SharedAsync(db, Token, HttpContext.RequestAborted);
        if (Shared is null)
        {
            // the page itself tells the guest what happened (not the general error page)
            if (HttpContext.Features.Get<IStatusCodePagesFeature>() is { } pages)
            {
                pages.Enabled = false;
            }

            Response.StatusCode = StatusCodes.Status404NotFound;
            return Page();
        }

        Summary = FileContent.Summarize(Shared.Content);
        ViewJson = BuildViewJson(Shared, Token);
        return Page();
    }

    /// <summary>The block the viewer reads: <c>{ token, name, revision, updated, inspect, comments, export, prototype, imageUrl, doc }</c> (docs/EDITOR.md).</summary>
    internal static string BuildViewJson(SharedFile file, Guid token)
    {
        var json = new StringBuilder(file.Content.Length + 512);
        json.Append("{\"token\":").Append(JsonSerializer.Serialize(token.ToString("D")))
            .Append(",\"name\":").Append(JsonSerializer.Serialize(file.Name))
            .Append(",\"revision\":").Append(file.Revision.ToString(CultureInfo.InvariantCulture))
            .Append(",\"updated\":").Append(JsonSerializer.Serialize(DateTime.SpecifyKind(file.UpdateDate, DateTimeKind.Utc)))
            .Append(",\"inspect\":").Append(file.Inspect ? "true" : "false")
            .Append(",\"comments\":").Append(file.Comments ? "true" : "false")
            .Append(",\"export\":").Append(file.Export ? "true" : "false")
            .Append(",\"prototype\":").Append(file.Prototype ? "true" : "false")
            .Append(",\"imageUrl\":").Append(JsonSerializer.Serialize($"/s/{token:D}/img/{{id}}"))
            .Append(",\"doc\":");

        // the document is JSON already (checked when it was stored); "<" only occurs inside its strings, where < means the same
        json.Append(file.Content.Replace("<", "\\u003c", StringComparison.Ordinal));
        json.Append('}');
        return json.ToString();
    }
}
