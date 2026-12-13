using MatFig.Controls;
using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Projects;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Projects;

/// <summary>A floor: name, level, ceiling height, the thickness of new walls; a new floor may take the walls of another (an upper floor over the same outline).</summary>
public sealed class FloorModel(AppDbContext db) : AppPageModel
{
    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    [BindProperty(SupportsGet = true, Name = "floor")]
    public long? FloorId { get; set; }

    [BindProperty]
    public string Name { get; set; } = string.Empty;

    [BindProperty]
    public int Level { get; set; }

    [BindProperty]
    public int CeilingHeight { get; set; } = 250;

    [BindProperty]
    public int WallThickness { get; set; } = 12;

    [BindProperty]
    public string CopyWallsFrom { get; set; } = string.Empty;

    public bool IsNew => FloorId is null;

    public ProjectHeader Head { get; private set; } = null!;

    public List<Choice> CopyChoices { get; private set; } = [];

    public async Task<IActionResult> OnGetAsync()
    {
        if (!await LoadAsync())
        {
            return NotFound();
        }

        if (FloorId is { } fid)
        {
            var floor = await FloorService.GetAsync(db, UserId, fid, HttpContext.RequestAborted);
            if (floor is null || floor.ProjectId != Id)
            {
                return NotFound();
            }

            (Name, Level, CeilingHeight, WallThickness) = (floor.Name, floor.Level, floor.CeilingHeight, floor.WallThickness);
        }
        else
        {
            var floors = await FloorService.ListAsync(db, UserId, Id, HttpContext.RequestAborted);
            var top = floors.Count == 0 ? null : floors.MaxBy(f => f.Level);
            Level = (top?.Level ?? -1) + 1;
            Name = Level == 0 ? Text.T("Floors.GroundFloor") : Text.T("Floors.UpperFloor", Level);
            CeilingHeight = top?.CeilingHeight ?? 250;
            WallThickness = top?.WallThickness ?? 12;
            CopyWallsFrom = top?.Id.ToString(System.Globalization.CultureInfo.InvariantCulture) ?? string.Empty;
        }

        return Page();
    }

    public async Task<IActionResult> OnPostAsync()
    {
        long? copy = long.TryParse(CopyWallsFrom, out var c) ? c : null;
        var input = new FloorInput(Name, Level, CeilingHeight, WallThickness, copy);
        var result = FloorId is { } fid
            ? await FloorService.UpdateAsync(db, UserId, fid, input, HttpContext.RequestAborted)
            : await FloorService.CreateAsync(db, UserId, Id, input, HttpContext.RequestAborted);
        if (result.NotAllowed)
        {
            return NotFound();
        }

        if (!result.Ok)
        {
            ModelState.AddModelError(result.Field ?? string.Empty, result.Error!);
            await LoadAsync();
            return Page();
        }

        Flash(Text.T(IsNew ? "Common.CreatedNamed" : "Common.SavedNamed", result.Value!.Name));
        return LocalRedirect($"/Projects/Floors?id={Id}");
    }

    public async Task<IActionResult> OnPostDeleteAsync()
    {
        if (FloorId is not { } fid)
        {
            return NotFound();
        }

        var result = await FloorService.DeleteAsync(db, UserId, fid, HttpContext.RequestAborted);
        if (result.NotAllowed)
        {
            return NotFound();
        }

        if (result.Ok)
        {
            Flash(Text.T("Common.DeletedNamed", Name));
        }
        else
        {
            FlashError(result.Error!);
        }

        return LocalRedirect($"/Projects/Floors?id={Id}");
    }

    private async Task<bool> LoadAsync()
    {
        var head = await ProjectService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (head is null)
        {
            return false;
        }

        Head = head;
        var floors = await FloorService.ListAsync(db, UserId, Id, HttpContext.RequestAborted);
        CopyChoices = [new Choice(string.Empty, Text.T("Floors.Field.CopyWalls.None")), .. floors.Select(f => new Choice(f.Id.ToString(System.Globalization.CultureInfo.InvariantCulture), f.Name))];
        return true;
    }
}
