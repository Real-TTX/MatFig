using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Plans;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Projects;

/// <summary>The settings of a floor as they come from the page (not yet checked). <c>CopyWallsFrom</c>: a new floor takes the walls of that floor (an upper floor over the same outline).</summary>
public sealed record FloorInput(string Name, int Level, int CeilingHeight, int WallThickness, long? CopyWallsFrom = null);

/// <summary>A saved plan: what is stored now and its revision.</summary>
public sealed record SavedPlan(string Json, int Revision);

/// <summary>
/// The floors of a project and their plans. A save names the revision it started from: when the floor has a newer one (another tab, another device), nothing is written and
/// the caller gets the stored plan to merge or reload. Every plan goes through <see cref="PlanContent.Normalize(string?, IReadOnlySet{long}?)"/>.
/// </summary>
public static class FloorService
{
    public const int MaxFloors = 20;

    public static async Task<IReadOnlyList<FloorSummary>> ListAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
    {
        if (!await ProjectAccess.OwnsAsync(db, userId, projectId, ct))
        {
            return [];
        }

        var floors = await db.Floors.AsNoTracking().Where(f => f.ProjectId == projectId).OrderBy(f => f.Level).ThenBy(f => f.Id).ToListAsync(ct);
        return floors.Select(f => new FloorSummary(f.Id, f.Name, f.Level, f.CeilingHeight, f.WallThickness, f.Revision, f.UpdateDate, PlanContent.Summarize(f.Content), f.Content)).ToList();
    }

    public static Task<Floor?> GetAsync(AppDbContext db, long userId, long floorId, CancellationToken ct = default)
        => db.Floors.AsNoTracking().FirstOrDefaultAsync(f => f.Id == floorId && f.Project!.OwnerId == userId && f.Project.UpdateState != SoftEntity.Deleted, ct);

    public static List<(string Field, string Message)> Check(FloorInput input)
    {
        var errors = new List<(string, string)>();
        if (string.IsNullOrWhiteSpace(input.Name))
        {
            errors.Add(("Name", Text.T("Common.Validation.Required")));
        }
        else if (input.Name.Trim().Length > 80)
        {
            errors.Add(("Name", Text.T("Common.TooLong", 80)));
        }

        if (input.Level is < -5 or > 50)
        {
            errors.Add(("Level", Text.T("Floors.Level.Range")));
        }

        if (input.CeilingHeight is < 180 or > 600)
        {
            errors.Add(("CeilingHeight", Text.T("Floors.Ceiling.Range")));
        }

        if (input.WallThickness is < 5 or > 60)
        {
            errors.Add(("WallThickness", Text.T("Floors.Thickness.Range")));
        }

        return errors;
    }

    public static async Task<Outcome<Floor>> CreateAsync(AppDbContext db, long userId, long projectId, FloorInput input, CancellationToken ct = default)
    {
        var project = await ProjectAccess.FindOwnedAsync(db, userId, projectId, ct);
        if (project is null)
        {
            return Outcome<Floor>.Denied();
        }

        if (Check(input) is [var first, ..])
        {
            return Outcome<Floor>.Fail(first.Message, first.Field);
        }

        if (await db.Floors.CountAsync(f => f.ProjectId == projectId, ct) >= MaxFloors)
        {
            return Outcome<Floor>.Fail(Text.T("Floors.TooMany", MaxFloors));
        }

        var content = PlanContent.Empty;
        if (input.CopyWallsFrom is { } from && await db.Floors.AsNoTracking().FirstOrDefaultAsync(f => f.Id == from && f.ProjectId == projectId, ct) is { } source
            && PlanContent.Parse(source.Content) is { } plan)
        {
            plan["openings"] = new System.Text.Json.Nodes.JsonArray();
            plan["rooms"] = new System.Text.Json.Nodes.JsonArray();
            plan["items"] = new System.Text.Json.Nodes.JsonArray();
            plan["underlay"] = null;
            content = PlanContent.Normalize(plan).Json ?? PlanContent.Empty;
        }

        var floor = new Floor
        {
            ProjectId = projectId,
            Name = input.Name.Trim(),
            Level = input.Level,
            CeilingHeight = input.CeilingHeight,
            WallThickness = input.WallThickness,
            Content = content,
            CreateUserId = userId,
        };
        db.Floors.Add(floor);
        project.Revision++;
        await db.SaveChangesAsync(ct);
        return Outcome<Floor>.Success(floor);
    }

    public static async Task<Outcome<Floor>> UpdateAsync(AppDbContext db, long userId, long floorId, FloorInput input, CancellationToken ct = default)
    {
        var floor = await ProjectAccess.FindOwnedFloorAsync(db, userId, floorId, ct);
        if (floor is null)
        {
            return Outcome<Floor>.Denied();
        }

        if (Check(input) is [var first, ..])
        {
            return Outcome<Floor>.Fail(first.Message, first.Field);
        }

        floor.Name = input.Name.Trim();
        floor.Level = input.Level;
        floor.CeilingHeight = input.CeilingHeight;
        floor.WallThickness = input.WallThickness;
        await db.SaveChangesAsync(ct);
        return Outcome<Floor>.Success(floor);
    }

    /// <summary>Removes a floor with its plan and journal; the last floor of a project stays.</summary>
    public static async Task<Outcome<bool>> DeleteAsync(AppDbContext db, long userId, long floorId, CancellationToken ct = default)
    {
        var floor = await ProjectAccess.FindOwnedFloorAsync(db, userId, floorId, ct);
        if (floor is null)
        {
            return Outcome<bool>.Denied();
        }

        if (await db.Floors.CountAsync(f => f.ProjectId == floor.ProjectId, ct) <= 1)
        {
            return Outcome<bool>.Fail(Text.T("Floors.LastOne"));
        }

        db.Floors.Remove(floor);
        await db.Projects.Where(p => p.Id == floor.ProjectId).ExecuteUpdateAsync(s => s.SetProperty(p => p.Revision, p => p.Revision + 1), ct);
        await db.SaveChangesAsync(ct);
        return Outcome<bool>.Success(true);
    }

    public static async Task<Outcome<Floor>> DuplicateAsync(AppDbContext db, long userId, long floorId, string copyWord, CancellationToken ct = default)
    {
        var floor = await GetAsync(db, userId, floorId, ct);
        if (floor is null)
        {
            return Outcome<Floor>.Denied();
        }

        if (await db.Floors.CountAsync(f => f.ProjectId == floor.ProjectId, ct) >= MaxFloors)
        {
            return Outcome<Floor>.Fail(Text.T("Floors.TooMany", MaxFloors));
        }

        var name = $"{floor.Name} ({copyWord})";
        var copy = new Floor
        {
            ProjectId = floor.ProjectId,
            Name = name.Length > 80 ? name[..80] : name,
            Level = floor.Level + 1,
            CeilingHeight = floor.CeilingHeight,
            WallThickness = floor.WallThickness,
            Content = floor.Content,
            CreateUserId = userId,
        };
        db.Floors.Add(copy);
        await db.SaveChangesAsync(ct);
        return Outcome<Floor>.Success(copy);
    }

    /// <summary>
    /// Saves the plan of the editor. <paramref name="baseRevision"/> is the revision the editor started from: a newer one in the database answers
    /// <see cref="Outcome{T}.Stale"/> with the stored plan; an invalid plan answers a failure and writes nothing.
    /// </summary>
    public static async Task<Outcome<SavedPlan>> SavePlanAsync(AppDbContext db, long userId, long floorId, string json, int baseRevision, CancellationToken ct = default)
    {
        var floor = await ProjectAccess.FindOwnedFloorAsync(db, userId, floorId, ct);
        if (floor is null)
        {
            return Outcome<SavedPlan>.Denied();
        }

        if (floor.Revision != baseRevision)
        {
            return Outcome<SavedPlan>.Stale(new SavedPlan(floor.Content, floor.Revision));
        }

        var checkedPlan = PlanContent.Normalize(json, await ImageService.IdsAsync(db, floor.ProjectId, ct));
        if (!checkedPlan.Ok)
        {
            return Outcome<SavedPlan>.Fail(Text.T("Plan.Invalid"));
        }

        await StoreAsync(db, floor, checkedPlan.Json!, ct);
        return Outcome<SavedPlan>.Success(new SavedPlan(floor.Content, floor.Revision));
    }

    /// <summary>Writes a checked plan, raises the revision of the floor and of the project (one transaction: a concurrent save of the same revision loses).</summary>
    internal static async Task StoreAsync(AppDbContext db, Floor floor, string checkedJson, CancellationToken ct)
    {
        var revision = floor.Revision;
        var rows = await db.Floors.Where(f => f.Id == floor.Id && f.Revision == revision)
            .ExecuteUpdateAsync(s => s.SetProperty(f => f.Content, checkedJson).SetProperty(f => f.Revision, revision + 1).SetProperty(f => f.UpdateDate, DateTime.UtcNow), ct);
        if (rows == 0)
        {
            throw new DbUpdateConcurrencyException("The floor was saved in between.");
        }

        await db.Projects.Where(p => p.Id == floor.ProjectId)
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.Revision, p => p.Revision + 1).SetProperty(p => p.UpdateDate, DateTime.UtcNow), ct);
        // the row was written by the statement above: a tracked entity takes the new values as its original ones (it stays unchanged, nothing is written twice)
        var entry = db.Entry(floor);
        if (entry.State == EntityState.Detached)
        {
            floor.Content = checkedJson;
            floor.Revision = revision + 1;
            return;
        }

        entry.Property(f => f.Content).CurrentValue = checkedJson;
        entry.Property(f => f.Content).OriginalValue = checkedJson;
        entry.Property(f => f.Revision).CurrentValue = revision + 1;
        entry.Property(f => f.Revision).OriginalValue = revision + 1;
    }

    /// <summary>The floor of the editor: the one named, else the lowest floor at or above ground; null when the project is not theirs.</summary>
    public static async Task<Floor?> ForEditorAsync(AppDbContext db, long userId, long projectId, long? floorId, CancellationToken ct = default)
    {
        if (!await ProjectAccess.OwnsAsync(db, userId, projectId, ct))
        {
            return null;
        }

        var floors = db.Floors.AsNoTracking().Where(f => f.ProjectId == projectId);
        if (floorId is { } id && await floors.FirstOrDefaultAsync(f => f.Id == id, ct) is { } named)
        {
            return named;
        }

        return await floors.OrderBy(f => f.Level < 0 ? 1 : 0).ThenBy(f => f.Level).ThenBy(f => f.Id).FirstOrDefaultAsync(ct);
    }
}
