using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Plans;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Projects;

/// <summary>One project in the list: its floors, rooms and area (read from the plans of the page only), its cover and whether its link is on.</summary>
public sealed record ProjectRow(long Id, string Name, string? Description, int Floors, int Rooms, double AreaM2, long? CoverImageId, int Revision, bool ShareEnabled, DateTime UpdateDate, DateTime CreateDate);

/// <summary>What the list is asked for: <c>Filter</c> is <c>shared</c> (null = all); <c>Sort</c> is <c>changed</c>, <c>name</c> or <c>created</c>.</summary>
public sealed record ProjectQuery(string? Search, string? Filter, string Sort, bool Descending);

public sealed record ProjectPage(IReadOnlyList<ProjectRow> Rows, int Total, int Matching);

/// <summary>The settings of a project as they come from the page (not yet checked).</summary>
public sealed record ProjectInput(string Name, string? Description, string? Address, int CeilingHeight);

/// <summary>What the head of every page of a project shows: the name, the tabs and the editor button.</summary>
public sealed record ProjectHeader(long Id, string Name, int Floors, int Renders, bool ShareEnabled, long FirstFloorId, Guid Token);

/// <summary>A floor with what its plan holds (the exposé, the list of floors).</summary>
public sealed record FloorSummary(long Id, string Name, int Level, int CeilingHeight, int WallThickness, int Revision, DateTime UpdateDate, PlanContent.Summary Plan, string Content);

/// <summary>A project with its floors in order, the totals and the renders (the exposé and the shared page).</summary>
public sealed record ProjectOverview(Project Project, IReadOnlyList<FloorSummary> Floors, IReadOnlyList<ImageRow> Renders, double TotalAreaM2, double LivingAreaM2, int Rooms);

/// <summary>
/// The projects: list, create (from a template), change, copy, delete, the link. Every function takes the id of the person and checks first that they own the project
/// (<see cref="ProjectAccess"/>); nothing here trusts the page.
/// </summary>
public static class ProjectService
{
    public const int NameMax = 120;
    public const int DescriptionMax = 2000;
    public const int AddressMax = 300;

    public static async Task<ProjectPage> ListAsync(AppDbContext db, long userId, ProjectQuery query, int page, int pageSize, CancellationToken ct = default)
    {
        var all = ProjectAccess.Owned(db, userId);
        var total = await all.CountAsync(ct);
        var q = all;
        if (!string.IsNullOrWhiteSpace(query.Search))
        {
            var pattern = $"%{Escape(query.Search.Trim())}%";
            q = q.Where(p => EF.Functions.ILike(p.Name, pattern, "\\") || (p.Description != null && EF.Functions.ILike(p.Description, pattern, "\\")));
        }

        if (query.Filter == "shared")
        {
            q = q.Where(p => p.ShareEnabled);
        }

        var matching = await q.CountAsync(ct);
        q = (query.Sort, query.Descending) switch
        {
            ("name", false) => q.OrderBy(p => p.Name).ThenBy(p => p.Id),
            ("name", true) => q.OrderByDescending(p => p.Name).ThenBy(p => p.Id),
            ("created", false) => q.OrderBy(p => p.CreateDate),
            ("created", true) => q.OrderByDescending(p => p.CreateDate),
            (_, false) => q.OrderBy(p => p.UpdateDate),
            _ => q.OrderByDescending(p => p.UpdateDate),
        };

        var rows = await q.Skip((page - 1) * pageSize).Take(pageSize)
            .Select(p => new { p.Id, p.Name, p.Description, p.CoverImageId, p.Revision, p.ShareEnabled, p.UpdateDate, p.CreateDate, Plans = p.Floors.Select(f => f.Content).ToList() })
            .ToListAsync(ct);
        return new ProjectPage(rows.Select(r =>
        {
            var summaries = r.Plans.Select(PlanContent.Summarize).ToList();
            return new ProjectRow(r.Id, r.Name, r.Description, r.Plans.Count, summaries.Sum(s => s.Rooms.Count), summaries.Sum(s => s.TotalAreaM2), r.CoverImageId, r.Revision, r.ShareEnabled, r.UpdateDate, r.CreateDate);
        }).ToList(), total, matching);
    }

    /// <summary>The projects the person changed last (the menu, the start page).</summary>
    public static async Task<IReadOnlyList<(long Id, string Name)>> RecentAsync(AppDbContext db, long userId, int count, CancellationToken ct = default)
    {
        var rows = await ProjectAccess.Owned(db, userId).OrderByDescending(p => p.UpdateDate).Take(count).Select(p => new { p.Id, p.Name }).ToListAsync(ct);
        return rows.Select(r => (r.Id, r.Name)).ToList();
    }

    public static Task<int> CountAsync(AppDbContext db, long userId, CancellationToken ct = default) => ProjectAccess.Owned(db, userId).CountAsync(ct);

    public static async Task<Project?> GetAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
        => await ProjectAccess.Owned(db, userId).AsNoTracking().FirstOrDefaultAsync(p => p.Id == projectId, ct);

    public static async Task<ProjectHeader?> HeaderAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
    {
        var p = await ProjectAccess.Owned(db, userId).Where(x => x.Id == projectId)
            .Select(x => new
            {
                x.Id,
                x.Name,
                x.ShareEnabled,
                x.Token,
                Floors = x.Floors.Count,
                First = x.Floors.OrderBy(f => f.Level).ThenBy(f => f.Id).Select(f => f.Id).FirstOrDefault(),
                Renders = db.ProjectImages.Count(i => i.ProjectId == x.Id && i.Kind == ProjectImageKind.Render),
            }).FirstOrDefaultAsync(ct);
        return p is null ? null : new ProjectHeader(p.Id, p.Name, p.Floors, p.Renders, p.ShareEnabled, p.First, p.Token);
    }

    /// <summary>The project with every floor and its summary, the totals and the renders (owner only).</summary>
    public static async Task<ProjectOverview?> OverviewAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
    {
        var project = await GetAsync(db, userId, projectId, ct);
        return project is null ? null : await OverviewOfAsync(db, project, await ImageService.ListAsync(db, userId, projectId, ProjectImageKind.Render, ct), ct);
    }

    /// <summary>The same for the read-only link: only while it is on; the renders only when the gallery is shared.</summary>
    public static async Task<ProjectOverview?> SharedOverviewAsync(AppDbContext db, Guid token, CancellationToken ct = default)
    {
        var project = await ProjectAccess.FindSharedAsync(db, token, ct);
        return project is null ? null : await OverviewOfAsync(db, project, await ImageService.SharedAsync(db, project, ct), ct);
    }

    private static async Task<ProjectOverview> OverviewOfAsync(AppDbContext db, Project project, IReadOnlyList<ImageRow> renders, CancellationToken ct)
    {
        var floors = await db.Floors.AsNoTracking().Where(f => f.ProjectId == project.Id).OrderBy(f => f.Level).ThenBy(f => f.Id).ToListAsync(ct);
        var summaries = floors.Select(f => new FloorSummary(f.Id, f.Name, f.Level, f.CeilingHeight, f.WallThickness, f.Revision, f.UpdateDate, PlanContent.Summarize(f.Content), f.Content)).ToList();
        return new ProjectOverview(project, summaries, renders, summaries.Sum(s => s.Plan.TotalAreaM2), summaries.Sum(s => s.Plan.LivingAreaM2), summaries.Sum(s => s.Plan.Rooms.Count));
    }

    public static List<(string Field, string Message)> Check(ProjectInput input)
    {
        var errors = new List<(string, string)>();
        if (string.IsNullOrWhiteSpace(input.Name))
        {
            errors.Add(("Name", Text.T("Common.Validation.Required")));
        }
        else if (input.Name.Trim().Length > NameMax)
        {
            errors.Add(("Name", Text.T("Common.TooLong", NameMax)));
        }

        if ((input.Description ?? string.Empty).Length > DescriptionMax)
        {
            errors.Add(("Description", Text.T("Common.TooLong", DescriptionMax)));
        }

        if ((input.Address ?? string.Empty).Length > AddressMax)
        {
            errors.Add(("Address", Text.T("Common.TooLong", AddressMax)));
        }

        if (input.CeilingHeight is < 180 or > 600)
        {
            errors.Add(("CeilingHeight", Text.T("Floors.Ceiling.Range")));
        }

        return errors;
    }

    /// <summary>A new project with its first floor, started from a template (<see cref="PlanTemplates"/>).</summary>
    public static async Task<Outcome<Project>> CreateAsync(AppDbContext db, long userId, ProjectInput input, string template, CancellationToken ct = default)
    {
        if (Check(input) is [var first, ..])
        {
            return Outcome<Project>.Fail(first.Message, first.Field);
        }

        var project = new Project
        {
            OwnerId = userId,
            Name = input.Name.Trim(),
            Description = Clean(input.Description),
            Address = Clean(input.Address),
            CeilingHeight = input.CeilingHeight,
            CreateUserId = userId,
            LastOpenedDate = DateTime.UtcNow,
        };
        project.Floors.Add(new Floor
        {
            Name = PlanTemplates.FirstFloorName(),
            Level = 0,
            CeilingHeight = input.CeilingHeight,
            WallThickness = 12,
            Content = PlanTemplates.Build(PlanTemplates.All.Contains(template) ? template : PlanTemplates.Empty),
            CreateUserId = userId,
        });
        db.Projects.Add(project);
        await db.SaveChangesAsync(ct);
        return Outcome<Project>.Success(project);
    }

    public static async Task<Outcome<Project>> UpdateAsync(AppDbContext db, long userId, long projectId, ProjectInput input, CancellationToken ct = default)
    {
        var project = await ProjectAccess.FindOwnedAsync(db, userId, projectId, ct);
        if (project is null)
        {
            return Outcome<Project>.Denied();
        }

        if (Check(input) is [var first, ..])
        {
            return Outcome<Project>.Fail(first.Message, first.Field);
        }

        project.Name = input.Name.Trim();
        project.Description = Clean(input.Description);
        project.Address = Clean(input.Address);
        project.CeilingHeight = input.CeilingHeight;
        await db.SaveChangesAsync(ct);
        return Outcome<Project>.Success(project);
    }

    /// <summary>A copy with every floor (the pictures stay with the original); the copy has its own link, switched off.</summary>
    public static async Task<Outcome<Project>> DuplicateAsync(AppDbContext db, long userId, long projectId, string copyWord, CancellationToken ct = default)
    {
        var source = await ProjectAccess.Owned(db, userId).AsNoTracking().Include(p => p.Floors).FirstOrDefaultAsync(p => p.Id == projectId, ct);
        if (source is null)
        {
            return Outcome<Project>.Denied();
        }

        var name = $"{source.Name} ({copyWord})";
        var copy = new Project
        {
            OwnerId = userId,
            Name = name.Length > NameMax ? name[..NameMax] : name,
            Description = source.Description,
            Address = source.Address,
            CeilingHeight = source.CeilingHeight,
            CreateUserId = userId,
        };
        foreach (var f in source.Floors.OrderBy(f => f.Level))
        {
            // an underlay points to a picture of the original: it goes
            var plan = PlanContent.Normalize(f.Content, new HashSet<long>()).Json ?? PlanContent.Empty;
            copy.Floors.Add(new Floor { Name = f.Name, Level = f.Level, CeilingHeight = f.CeilingHeight, WallThickness = f.WallThickness, Content = plan, CreateUserId = userId });
        }

        db.Projects.Add(copy);
        await db.SaveChangesAsync(ct);
        return Outcome<Project>.Success(copy);
    }

    /// <summary>Deletes softly (the housekeeping removes it for good after 30 days); its link stops at once.</summary>
    public static async Task<Outcome<bool>> DeleteAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
    {
        var project = await ProjectAccess.FindOwnedAsync(db, userId, projectId, ct);
        if (project is null)
        {
            return Outcome<bool>.Denied();
        }

        project.ShareEnabled = false;
        db.Projects.Remove(project);
        await db.SaveChangesAsync(ct);
        return Outcome<bool>.Success(true);
    }

    public static async Task<Outcome<Project>> ShareAsync(AppDbContext db, long userId, long projectId, bool enabled, bool gallery, CancellationToken ct = default)
    {
        var project = await ProjectAccess.FindOwnedAsync(db, userId, projectId, ct);
        if (project is null)
        {
            return Outcome<Project>.Denied();
        }

        project.ShareEnabled = enabled;
        project.ShareGallery = gallery;
        await db.SaveChangesAsync(ct);
        return Outcome<Project>.Success(project);
    }

    /// <summary>A new link: the old one stops working.</summary>
    public static async Task<Outcome<Project>> NewTokenAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
    {
        var project = await ProjectAccess.FindOwnedAsync(db, userId, projectId, ct);
        if (project is null)
        {
            return Outcome<Project>.Denied();
        }

        project.Token = Guid.NewGuid();
        await db.SaveChangesAsync(ct);
        return Outcome<Project>.Success(project);
    }

    /// <summary>Notes that the editor was opened (no audit change: only the date).</summary>
    public static Task TouchAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
        => ProjectAccess.Owned(db, userId).Where(p => p.Id == projectId).ExecuteUpdateAsync(s => s.SetProperty(p => p.LastOpenedDate, DateTime.UtcNow), ct);

    /// <summary>The plan of the first floor and the revision of the project (the thumbnail; owner only).</summary>
    public static async Task<(string Plan, int Revision)?> ThumbnailAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
    {
        var p = await ProjectAccess.Owned(db, userId).Where(x => x.Id == projectId)
            .Select(x => new { x.Revision, Plan = x.Floors.OrderBy(f => f.Level < 0 ? 1 : 0).ThenBy(f => f.Level).ThenBy(f => f.Id).Select(f => f.Content).FirstOrDefault() }).FirstOrDefaultAsync(ct);
        return p is null ? null : (p.Plan ?? PlanContent.Empty, p.Revision);
    }

    public static async Task<string?> SharedThumbnailAsync(AppDbContext db, Guid token, long? floorId, CancellationToken ct = default)
    {
        var project = await ProjectAccess.FindSharedAsync(db, token, ct);
        if (project is null)
        {
            return null;
        }

        return await db.Floors.Where(f => f.ProjectId == project.Id && (floorId == null || f.Id == floorId))
            .OrderBy(f => f.Level < 0 ? 1 : 0).ThenBy(f => f.Level).ThenBy(f => f.Id).Select(f => f.Content).FirstOrDefaultAsync(ct);
    }

    private static string? Clean(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim();

    private static string Escape(string s) => s.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_");
}
