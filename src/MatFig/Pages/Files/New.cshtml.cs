using System.Collections.Concurrent;
using System.Globalization;
using MatFig.Controls;
using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Designs;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Files;

/// <summary>
/// A new design file: the template (the starter design system, a phone, a desktop, empty – as cards with a picture of each), the name and the project it goes into
/// (preselected: the one named in the address, else the project of the file opened last). A person without a project gets one with the file. Then straight into the editor.
/// </summary>
public sealed class NewModel(AppDbContext db) : AppPageModel
{
    /// <summary>The pictures of the templates (they never change while the app runs).</summary>
    private static readonly ConcurrentDictionary<string, byte[]> Previews = new(StringComparer.Ordinal);

    [BindProperty(SupportsGet = true)]
    public string Template { get; set; } = FileTemplates.Starter;

    [BindProperty]
    public string Name { get; set; } = string.Empty;

    [BindProperty(SupportsGet = true, Name = "project")]
    public long ProjectId { get; set; }

    public IReadOnlyList<Choice> Projects { get; private set; } = [];

    public IReadOnlyList<Choice> Templates { get; } = TemplateChoices();

    /// <summary>Back to the project the file was meant for, else to the recent files.</summary>
    public string BackUrl => Request.Query.ContainsKey("project") && ProjectId > 0 ? $"/Projects/{ProjectId}/Files" : "/Files";

    /// <summary>The templates in the order they are offered (the cards of this page and of an empty project).</summary>
    public static IReadOnlyList<Choice> TemplateChoices() =>
    [
        new(FileTemplates.Starter, Text.T("Files.Template.Starter"), Text.T("Files.Template.Starter.Hint"), Icon: "sparkles"),
        new(FileTemplates.Mobile, Text.T("Files.Template.Mobile"), Text.T("Files.Template.Mobile.Hint"), Icon: "smartphone"),
        new(FileTemplates.Web, Text.T("Files.Template.Web"), Text.T("Files.Template.Web.Hint"), Icon: "monitor"),
        new(FileTemplates.Empty, Text.T("Files.Template.Empty"), Text.T("Files.Template.Empty.Hint"), Icon: "file"),
    ];

    public async Task OnGetAsync()
    {
        if (!FileTemplates.All.Contains(Template))
        {
            Template = FileTemplates.Starter;
        }

        await LoadAsync();
        if (ProjectId == 0 || Projects.All(p => p.Value != ProjectId.ToString(CultureInfo.InvariantCulture)))
        {
            ProjectId = await FileService.LastProjectAsync(db, UserId, HttpContext.RequestAborted) ?? (Projects.Count > 0 ? long.Parse(Projects[0].Value, CultureInfo.InvariantCulture) : 0);
        }
    }

    /// <summary>The picture of a template (its first screen, made on the server like a thumbnail).</summary>
    public IActionResult OnGetPreview(string template)
    {
        if (!FileTemplates.All.Contains(template ?? string.Empty))
        {
            return NotFound();
        }

        var svg = Previews.GetOrAdd(template!, t => System.Text.Encoding.UTF8.GetBytes(FileSvg.Render(FileTemplates.Build(t))));
        Response.Headers.CacheControl = "private, max-age=86400";
        Response.Headers.ContentSecurityPolicy = "default-src 'none'";
        return File(svg, "image/svg+xml");
    }

    public async Task<IActionResult> OnPostAsync()
    {
        var projectId = ProjectId;
        if (projectId == 0 || !await DesignAccess.OwnsProjectAsync(db, UserId, projectId, HttpContext.RequestAborted))
        {
            projectId = (await ProjectService.DefaultAsync(db, UserId, HttpContext.RequestAborted)).Id;
        }

        var created = await FileService.CreateAsync(db, UserId, projectId, Name, Template, HttpContext.RequestAborted);
        if (!created.Ok)
        {
            ModelState.AddModelError(created.Field ?? string.Empty, created.Error ?? Text.T("Files.Invalid"));
            await LoadAsync();
            return Page();
        }

        return LocalRedirect($"/Design/{created.Value!.Id}");
    }

    private async Task LoadAsync()
    {
        var projects = await ProjectService.ChoicesAsync(db, UserId, HttpContext.RequestAborted);
        Projects = projects.Select(p => new Choice(p.Id.ToString(CultureInfo.InvariantCulture), p.Name)).ToList();
    }
}
