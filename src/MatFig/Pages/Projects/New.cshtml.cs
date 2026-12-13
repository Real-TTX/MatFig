using MatFig.Controls;
using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Plans;
using MatFig.Services.Projects;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Projects;

/// <summary>A new project: how it starts (empty, a room, the sample flat, a sketch for the AI) and its name. It opens in the planner right away.</summary>
public sealed class NewModel(AppDbContext db) : AppPageModel
{
    [BindProperty(SupportsGet = true)]
    public string Template { get; set; } = PlanTemplates.Empty;

    [BindProperty]
    public string Name { get; set; } = string.Empty;

    [BindProperty]
    public string Description { get; set; } = string.Empty;

    [BindProperty]
    public int CeilingHeight { get; set; } = 250;

    public IReadOnlyList<Choice> TemplateChoices =>
    [
        new(PlanTemplates.Empty, Text.T("Projects.Template.Empty"), Text.T("Projects.Template.Empty.Hint"), Icon: "compass"),
        new(PlanTemplates.Room, Text.T("Projects.Template.Room"), Text.T("Projects.Template.Room.Hint"), Icon: "room-rect"),
        new(PlanTemplates.Flat, Text.T("Projects.Template.Flat"), Text.T("Projects.Template.Flat.Hint"), Icon: "house"),
        new(PlanTemplates.Sketch, Text.T("Projects.Template.Sketch"), Text.T("Projects.Template.Sketch.Hint"), Icon: "sparkles"),
    ];

    public void OnGet()
    {
        if (!PlanTemplates.All.Contains(Template))
        {
            Template = PlanTemplates.Empty;
        }

        Name = Template == PlanTemplates.Flat ? Text.T("Projects.Template.Flat") : string.Empty;
    }

    public async Task<IActionResult> OnPostAsync()
    {
        var result = await ProjectService.CreateAsync(db, UserId, new ProjectInput(Name, Description, null, CeilingHeight), Template, HttpContext.RequestAborted);
        if (!result.Ok)
        {
            ModelState.AddModelError(result.Field ?? string.Empty, result.Error!);
            return Page();
        }

        return LocalRedirect(Template == PlanTemplates.Sketch ? $"/Plan/{result.Value!.Id}?ai=sketch" : $"/Plan/{result.Value!.Id}");
    }
}
