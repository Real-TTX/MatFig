using MatFig.Data;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Designs;

/// <summary>How a change ended (see <see cref="Outcome{T}"/>).</summary>
public enum OutcomeStatus
{
    Ok,

    /// <summary>The input is wrong: <see cref="Outcome{T}.Error"/> says why (worded for the person), <see cref="Outcome{T}.Field"/> where.</summary>
    Failed,

    /// <summary>The thing does not exist or the person may not do this: the page answers 404, like for something that is not there.</summary>
    Denied,

    /// <summary>Somebody saved in between (another tab, another device): the value is what is stored now.</summary>
    Stale,

    /// <summary>The document is beyond the limits of docs/FIG-FORMAT.md (size, pages, nodes, nesting): HTTP 413.</summary>
    TooLarge,

    /// <summary>Too many requests from the same address in a short time: HTTP 429.</summary>
    Limited,
}

/// <summary>The answer of a function of the business layer: what came out of it, or what is wrong (already worded for the person, and the field it belongs to).</summary>
public sealed record Outcome<T>(T? Value, OutcomeStatus Status, string? Error = null, string? Field = null)
{
    public bool Ok => Status == OutcomeStatus.Ok;

    public bool NotAllowed => Status == OutcomeStatus.Denied;

    public bool Conflict => Status == OutcomeStatus.Stale;

    public bool TooLarge => Status == OutcomeStatus.TooLarge;

    public static Outcome<T> Success(T value) => new(value, OutcomeStatus.Ok);

    public static Outcome<T> Fail(string error, string? field = null) => new(default, OutcomeStatus.Failed, error, field);

    public static Outcome<T> Denied() => new(default, OutcomeStatus.Denied);

    public static Outcome<T> Stale(T current) => new(current, OutcomeStatus.Stale);

    public static Outcome<T> Large(string error) => new(default, OutcomeStatus.TooLarge, error);

    public static Outcome<T> Limit(string error) => new(default, OutcomeStatus.Limited, error);

    /// <summary>The same failure for another type of value (a function that calls another one passes its failure on).</summary>
    public Outcome<TOther> As<TOther>() => new(default, Status, Error, Field);
}

/// <summary>
/// Who may reach a project and its design files. A project belongs to the person who created it: only they see and change it, its files, images, versions, comments and journal
/// (an administrator of the installation has NO access to the projects of others). Everybody else reaches one file only through its link, by the token, only while the link is
/// on and not expired – and there only what the owner shares. Something a person may not see answers 404.
/// </summary>
public static class DesignAccess
{
    /// <summary>The projects a person owns.</summary>
    public static IQueryable<Project> Projects(AppDbContext db, long userId) => db.Projects.Where(p => p.OwnerId == userId);

    /// <summary>The design files of the projects a person owns (a deleted project hides its files).</summary>
    public static IQueryable<DesignFile> Files(AppDbContext db, long userId)
        => db.Files.Where(f => f.Project!.OwnerId == userId && f.Project.UpdateState != SoftEntity.Deleted);

    public static Task<bool> OwnsProjectAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
        => Projects(db, userId).AnyAsync(p => p.Id == projectId, ct);

    public static Task<bool> OwnsFileAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
        => Files(db, userId).AnyAsync(f => f.Id == fileId, ct);

    /// <summary>The project if the person owns it (tracked); <c>null</c> otherwise.</summary>
    public static Task<Project?> FindProjectAsync(AppDbContext db, long userId, long projectId, CancellationToken ct = default)
        => Projects(db, userId).FirstOrDefaultAsync(p => p.Id == projectId, ct);

    /// <summary>The file if the person owns its project (tracked); <c>null</c> otherwise.</summary>
    public static Task<DesignFile?> FindFileAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
        => Files(db, userId).FirstOrDefaultAsync(f => f.Id == fileId, ct);

    /// <summary>The file of a link (not tracked): only while the link is on, not expired, and the file and its project are not deleted.</summary>
    public static Task<DesignFile?> FindSharedAsync(AppDbContext db, Guid token, CancellationToken ct = default)
    {
        var now = DateTime.UtcNow;
        return db.Files.AsNoTracking()
            .FirstOrDefaultAsync(f => f.Token == token && f.ShareOn && (f.ShareExpires == null || f.ShareExpires > now) && f.Project!.UpdateState != SoftEntity.Deleted, ct);
    }

    /// <summary>Whether a link is usable right now (the same test as <see cref="FindSharedAsync"/> for a file that is already loaded).</summary>
    public static bool IsShared(DesignFile file) => file.ShareOn && (file.ShareExpires is null || file.ShareExpires > DateTime.UtcNow);
}
