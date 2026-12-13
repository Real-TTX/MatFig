using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Ai;
using MatFig.Services.Plans;
using MatFig.Services.Projects;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Plan;

/// <summary>
/// The planner of one floor: 2D and 3D, the tools, the inspector, the AI. The page writes the plan and the catalog as JSON blocks; the scripts (wwwroot/js/plan) do the rest and
/// save through <c>/live/floors/{id}</c>. <c>?view=3d</c> opens the 3D view, <c>?ai=sketch</c> opens the AI on a sketch (a new project "from a sketch").
/// </summary>
public sealed class IndexModel(AppDbContext db) : AppPageModel
{
    [BindProperty(SupportsGet = true, Name = "project")]
    public long ProjectId { get; set; }

    [BindProperty(SupportsGet = true, Name = "floor")]
    public long? RequestedFloor { get; set; }

    public long FloorId { get; private set; }

    public string ProjectName { get; private set; } = string.Empty;

    public string FloorName { get; private set; } = string.Empty;

    public IReadOnlyList<FloorSummary> Floors { get; private set; } = [];

    public bool AiAvailable { get; private set; }

    public string StartView { get; private set; } = "2d";

    public string OpenAi { get; private set; } = string.Empty;

    public string DataJson { get; private set; } = "{}";

    public string CatalogJson { get; private set; } = "{}";

    public async Task<IActionResult> OnGetAsync(string? view, string? ai)
    {
        var floor = await FloorService.ForEditorAsync(db, UserId, ProjectId, RequestedFloor, HttpContext.RequestAborted);
        var project = floor is null ? null : await ProjectService.GetAsync(db, UserId, ProjectId, HttpContext.RequestAborted);
        if (floor is null || project is null)
        {
            return NotFound();
        }

        await ProjectService.TouchAsync(db, UserId, ProjectId, HttpContext.RequestAborted);
        FloorId = floor.Id;
        ProjectName = project.Name;
        FloorName = floor.Name;
        Floors = await FloorService.ListAsync(db, UserId, ProjectId, HttpContext.RequestAborted);
        AiAvailable = await AiService.IsAvailableAsync(db, HttpContext.RequestServices, HttpContext.RequestAborted);
        StartView = view == "3d" ? "3d" : "2d";
        OpenAi = ai is "sketch" or "furnish" or "edit" && AiAvailable ? ai : string.Empty;

        // the plan goes in as a node: the serializer escapes "<", so a room name can never close the script block
        DataJson = new JsonObject
        {
            ["project"] = new JsonObject { ["id"] = project.Id, ["name"] = project.Name },
            ["floor"] = new JsonObject
            {
                ["id"] = floor.Id,
                ["name"] = floor.Name,
                ["level"] = floor.Level,
                ["ceiling"] = floor.CeilingHeight,
                ["wallThickness"] = floor.WallThickness,
                ["revision"] = floor.Revision,
            },
            ["floors"] = new JsonArray([.. Floors.Select(f => (JsonNode)new JsonObject { ["id"] = f.Id, ["name"] = f.Name, ["level"] = f.Level })]),
            ["plan"] = PlanContent.Parse(floor.Content) ?? PlanContent.Parse(PlanContent.Empty),
            ["ai"] = AiAvailable,
            ["isAdmin"] = Me.IsAdmin,
            ["language"] = Languages.Current,
        }.ToJsonString();
        CatalogJson = Catalog.ClientJson();
        return Page();
    }
}
