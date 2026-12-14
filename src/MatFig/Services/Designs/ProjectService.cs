using System.Text.RegularExpressions;
using MatFig.Data;
using MatFig.Localization;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Designs;

/// <summary>A small picture of a file: its id and revision (the address <c>/thumb/{id}.svg?v={revision}</c> stays cacheable until it changes).</summary>
public sealed record ThumbRef(long FileId, long Revision)
{
    public string Url => $"/thumb/{FileId}.svg?v={Revision}";
}

/// <summary>One project in the list: its files (how many, the newest thumbnails) and when it changed.</summary>
public sealed record ProjectRow(long Id, string Name, string? Description, string Color, int Files, IReadOnlyList<ThumbRef> Thumbs, DateTime UpdateDate, DateTime CreateDate);

/// <summary>What the list of projects is asked for: <c>Sort</c> is <c>changed</c>, <c>name</c> or <c>created</c>.</summary>
public sealed record ProjectQuery(string? Search, string Sort, bool Descending);

public sealed record ProjectPage(IReadOnlyList<ProjectRow> Rows, int Total, int Matching);

/// <summary>The fields of a project as they come from the page (not yet checked).</summary>
public sealed record ProjectInput(string Name, string? Description, string? Color);

/// <summary>What the head of every page of a project shows: the name, the colour and the number of files.</summary>
public sealed record ProjectHeader(long Id, string Name, string Color, int Files);

/// <summary>
/// The projects of a person: list, create, change, delete (softly, with its files), the overview with the files. Every function takes the id of the person and checks first that
/// they own the project (<see cref="DesignAccess"/>); nothing here trusts the page.
/// </summary>
public static partial class ProjectService
{
    public const int NameMax = 200;
    public const int DescriptionMax = 2000;

    /// <summary>The tints a project can have (the first is the accent of MatFig).</summary>
    public static readonly IReadOnlyList<string> Colors = ["#8f3fbf", "#5b47e0", "#2563eb", "#0e7490", "#15803d", "#ca8a04", "#ea580c", "#dc2626", "#db2777", "#475569"];

    [GeneratedRegex("^#[0-9a-f]{6}$")]
    private static partial Regex ColorRegex();

    public static async Task<ProjectPage> ListAsync(AppDbContext db, long userId, ProjectQuery query, int page, int pageSize, CancellationToken ct = default)
    {
        var all = DesignAccess.Projects(db, userId);
        var total = await all.CountAsync(ct);
        var q = all;
        if (!string.IsNullOrWhiteSpace(query.Search))
        {
            var pattern = $"%{Like(query.Search.Trim())}%";
            q = q.Where(p => EF.Functions.ILike(p.Name, pattern, "\\") || (p.Description != null && EF.Functions.ILike(p.Description, pattern, "\\")));
        }

        var matching = await q.CountAsync(ct);
        q = (query.Sort, query.Descending) switch
        {
            ("name", false) => q.OrderBy(p => p.Name).ThenBy(p => p.Id),
            ("name", true) => q.OrderByDescending(p => p.Name).ThenBy(p => p.Id),
            ("created", false) => q.OrderBy(p => p.CreateDate).ThenBy(p => p.Id),
            ("created", true) => q.OrderByDescending(p => p.CreateDate).ThenByDescending(p => p.Id),
            (_, false) => q.OrderBy(p => p.UpdateDate).ThenBy(p => p.Id),
            _ => q.OrderByDescending(p => p.UpdateDate).ThenByDescending(p => p.Id),
        };

        var rows = await q.Skip(Math.Max(0, page - 1) * pageSize).Take(pageSize)
            .Select(p => new
            {
                p.Id,
                p.Name,
                p.Description,
                p.Color,
                p.UpdateDate,
                p.CreateDate,
                Files = p.Files.Count(),
                Thumbs = p.Files.OrderByDescending(f => f.UpdateDate).Take(4).Select(f => new { f.Id, f.Revision }).ToList(),
            })
            .ToListAsync(ct);
        return new ProjectPage(
            rows.Select(r => new ProjectRow(r.Id, r.Name, r.Description, r.Color, r.Files, r.Thumbs.Select(t => new ThumbRef(t.Id, t.Revision)).ToList(), r.UpdateDate, r.CreateDate)).ToList(),
            total,
            matching);
    }

    /// <summary>The projects the person changed last (the menu, the choice of a project for a new file).</summary>
    public static async Task<IReadOnlyList<(long Id, string Name)>> RecentAsync(AppDbContext db, long userId, int count, CancellationToken ct = default)
    {
        var rows = await DesignAccess.Projects(db, userId).OrderByDescending(p => p.UpdateDate).Take(count).Select(p => new { p.Id, p.Name }).ToListAsync(ct);
        return rows.Select(r => (r.Id, r.Name)).ToList();
    }

    /// <summary>Every project of the person by name (the choice of a project, e.g. to move a file).</summary>
    public static async Task<IReadOnlyList<(long Id, string Name)>> ChoicesAsync(AppDbContext db, long userId, CancellationToken ct = default)
    {
        var rows = await DesignAccess.Projects(db, userId).OrderBy(p => p.Name).ThenBy(p => p.Id).Select(p => new { p.Id, p.Name }).ToListAsync(ct);
        return rows.Select(r => (r.Id, r.Name)).ToList();
    }

    public static Task<int> CountAsync(AppDbContext db, long userId, CancellationToken ct = default) => DesignAccess.Projects(db, userId).CountAsync(ct);

    public static Task<Project?> GetAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
        => DesignAccess.Projects(db, userId).AsNoTracking().FirstOrDefaultAsync(p => p.Id == projectId, ct);

    public static Task<ProjectHeader?> HeaderAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
        => DesignAccess.Projects(db, userId).Where(p => p.Id == projectId)
            .Select(p => new ProjectHeader(p.Id, p.Name, p.Color, p.Files.Count()))
            .FirstOrDefaultAsync(ct);

    public static List<(string Field, string Message)> Check(ProjectInput input)
    {
        var errors = new List<(string, string)>();
        var name = FileService.CleanName(input.Name);
        if (name.Length == 0)
        {
            errors.Add(("Name", Text.T("Common.Validation.Required")));
        }
        else if (name.Length > NameMax)
        {
            errors.Add(("Name", Text.T("Common.TooLong", NameMax)));
        }

        if ((input.Description ?? string.Empty).Trim().Length > DescriptionMax)
        {
            errors.Add(("Description", Text.T("Common.TooLong", DescriptionMax)));
        }

        if (!string.IsNullOrEmpty(input.Color) && !ColorRegex().IsMatch(input.Color.Trim().ToLowerInvariant()))
        {
            errors.Add(("Color", Text.T("Projects.Color.Invalid")));
        }

        return errors;
    }

    public static async Task<Outcome<Project>> CreateAsync(AppDbContext db, long userId, ProjectInput input, CancellationToken ct = default)
    {
        if (Check(input) is [var first, ..])
        {
            return Outcome<Project>.Fail(first.Message, first.Field);
        }

        var project = new Project
        {
            OwnerId = userId,
            Name = FileService.CleanName(input.Name),
            Description = Clean(input.Description),
            Color = ColorOf(input.Color),
            CreateUserId = userId,
        };
        db.Projects.Add(project);
        await db.SaveChangesAsync(ct);
        return Outcome<Project>.Success(project);
    }

    public static async Task<Outcome<Project>> UpdateAsync(AppDbContext db, long userId, long projectId, ProjectInput input, CancellationToken ct = default)
    {
        var project = await DesignAccess.FindProjectAsync(db, userId, projectId, ct);
        if (project is null)
        {
            return Outcome<Project>.Denied();
        }

        if (Check(input) is [var first, ..])
        {
            return Outcome<Project>.Fail(first.Message, first.Field);
        }

        project.Name = FileService.CleanName(input.Name);
        project.Description = Clean(input.Description);
        project.Color = ColorOf(input.Color);
        await db.SaveChangesAsync(ct);
        return Outcome<Project>.Success(project);
    }

    /// <summary>Deletes softly with all its files (their links stop at once); the housekeeping removes it for good after 30 days.</summary>
    public static async Task<Outcome<bool>> DeleteAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
    {
        var project = await DesignAccess.FindProjectAsync(db, userId, projectId, ct);
        if (project is null)
        {
            return Outcome<bool>.Denied();
        }

        var now = DateTime.UtcNow;
        await db.Files.Where(f => f.ProjectId == projectId)
            .ExecuteUpdateAsync(s => s.SetProperty(f => f.UpdateState, SoftEntity.Deleted).SetProperty(f => f.ShareOn, false)
                .SetProperty(f => f.UpdateDate, now).SetProperty(f => f.UpdateUserId, userId), ct);
        db.Projects.Remove(project);
        await db.SaveChangesAsync(ct);
        return Outcome<bool>.Success(true);
    }

    /// <summary>The project for its first file: the one the person changed last, else a new one named "My designs".</summary>
    public static async Task<Project> DefaultAsync(AppDbContext db, long userId, CancellationToken ct = default)
    {
        var project = await DesignAccess.Projects(db, userId).OrderByDescending(p => p.UpdateDate).FirstOrDefaultAsync(ct);
        if (project is not null)
        {
            return project;
        }

        project = new Project { OwnerId = userId, Name = Text.T("Projects.DefaultName"), Color = Colors[0], CreateUserId = userId };
        db.Projects.Add(project);
        await db.SaveChangesAsync(ct);
        return project;
    }

    /// <summary>A colour of a project: <c>#rrggbb</c> in lower case, else the accent.</summary>
    public static string ColorOf(string? value)
    {
        var colour = (value ?? string.Empty).Trim().ToLowerInvariant();
        return ColorRegex().IsMatch(colour) ? colour : Colors[0];
    }

    private static string? Clean(string? s) => string.IsNullOrWhiteSpace(s) ? null : s.Trim();

    internal static string Like(string s) => s.Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_");
}
