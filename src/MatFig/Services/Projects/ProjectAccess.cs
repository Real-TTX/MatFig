using MatFig.Data;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Projects;

/// <summary>The answer of a change: what came out of it, or what is wrong (already worded for the person, and the field it belongs to).</summary>
public sealed record Outcome<T>(T? Value, string? Error, bool NotAllowed = false, string? Field = null, bool Conflict = false)
{
    public bool Ok => Error is null && !NotAllowed && !Conflict;

    public static Outcome<T> Success(T value) => new(value, null);

    public static Outcome<T> Fail(string error, string? field = null) => new(default, error, Field: field);

    /// <summary>The project does not exist or the person may not do this: the page answers 404, like for a project that is not there.</summary>
    public static Outcome<T> Denied() => new(default, null, true);

    /// <summary>Somebody saved in between (another tab, another device): the value is what is stored now.</summary>
    public static Outcome<T> Stale(T current) => new(current, null, Conflict: true);
}

/// <summary>
/// Who may reach a project. A project belongs to the person who created it: only they see and change it, its floors, pictures and journal (an administrator of the
/// installation has no access to the projects of others). Everybody else reaches it only through its link, by the token, read-only, and only while the link is on.
/// </summary>
public static class ProjectAccess
{
    /// <summary>The projects a person owns.</summary>
    public static IQueryable<Project> Owned(AppDbContext db, long userId) => db.Projects.Where(p => p.OwnerId == userId);

    public static Task<bool> OwnsAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
        => db.Projects.AnyAsync(p => p.Id == projectId && p.OwnerId == userId, ct);

    /// <summary>The project if the person owns it; <c>null</c> otherwise (the page then answers 404).</summary>
    public static Task<Project?> FindOwnedAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
        => db.Projects.FirstOrDefaultAsync(p => p.Id == projectId && p.OwnerId == userId, ct);

    /// <summary>The floor if the person owns its project; <c>null</c> otherwise.</summary>
    public static Task<Floor?> FindOwnedFloorAsync(AppDbContext db, long userId, long floorId, CancellationToken ct = default)
        => db.Floors.FirstOrDefaultAsync(f => f.Id == floorId && f.Project!.OwnerId == userId && f.Project.UpdateState != SoftEntity.Deleted, ct);

    /// <summary>The project of a link, only while its link is on.</summary>
    public static Task<Project?> FindSharedAsync(AppDbContext db, Guid token, CancellationToken ct = default)
        => db.Projects.AsNoTracking().FirstOrDefaultAsync(p => p.Token == token && p.ShareEnabled, ct);
}
