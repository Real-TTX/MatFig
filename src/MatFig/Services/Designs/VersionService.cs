using MatFig.Data;
using MatFig.Localization;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Designs;

/// <summary>One version of a file in the list: named (by a person) or automatic; <see cref="Title"/> is what the page shows.</summary>
public sealed record VersionRow(long Id, string Name, string? Description, long Revision, bool IsAuto, DateTime CreateDate)
{
    public string Title => IsAuto && Name.Length == 0 ? Text.T("Versions.Auto") : Name;
}

/// <summary>
/// The versions of a design file: named ones (a person saves the state with a name and a description) and automatic ones (the state before an editing session, at most
/// one an hour; the newest <see cref="KeepAuto"/> stay). A restore keeps the current state as an automatic version first, then puts the version's document back
/// (checked again against the images of the file) as a new revision. Owner only.
/// </summary>
public static class VersionService
{
    public const int KeepAuto = 50;
    public const int MaxNamed = 500;
    public const int NameMax = 200;
    public const int DescriptionMax = 2000;

    public static async Task<IReadOnlyList<VersionRow>?> ListAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
    {
        if (!await DesignAccess.OwnsFileAsync(db, userId, fileId, ct))
        {
            return null;
        }

        return await db.Versions.AsNoTracking().Where(v => v.FileId == fileId).OrderByDescending(v => v.Id)
            .Select(v => new VersionRow(v.Id, v.Name, v.Description, v.Revision, v.IsAuto, v.CreateDate)).ToListAsync(ct);
    }

    /// <summary>Keeps the current state of the file under a name.</summary>
    public static async Task<Outcome<VersionRow>> CreateAsync(AppDbContext db, long userId, long fileId, string? name, string? description, CancellationToken ct = default)
    {
        var file = await FileService.GetAsync(db, userId, fileId, ct);
        if (file is null)
        {
            return Outcome<VersionRow>.Denied();
        }

        var clean = FileContent.Clean(name ?? string.Empty, NameMax + 1).Trim();
        var words = (description ?? string.Empty).Trim();
        if (clean.Length == 0)
        {
            return Outcome<VersionRow>.Fail(Text.T("Common.Validation.Required"), "Name");
        }

        if (clean.Length > NameMax)
        {
            return Outcome<VersionRow>.Fail(Text.T("Common.TooLong", NameMax), "Name");
        }

        if (words.Length > DescriptionMax)
        {
            return Outcome<VersionRow>.Fail(Text.T("Common.TooLong", DescriptionMax), "Description");
        }

        if (await db.Versions.CountAsync(v => v.FileId == fileId && !v.IsAuto, ct) >= MaxNamed)
        {
            return Outcome<VersionRow>.Fail(Text.T("Versions.TooMany", MaxNamed));
        }

        var version = new DesignVersion
        {
            FileId = fileId,
            Name = clean,
            Description = words.Length == 0 ? null : words,
            Content = file.Content,
            Revision = file.Revision,
            CreateUserId = userId,
        };
        db.Versions.Add(version);
        await db.SaveChangesAsync(ct);
        return Outcome<VersionRow>.Success(new VersionRow(version.Id, version.Name, version.Description, version.Revision, false, version.CreateDate));
    }

    /// <summary>Renames a version (an automatic one becomes a named one: it is then kept like one).</summary>
    public static async Task<Outcome<VersionRow>> RenameAsync(AppDbContext db, long userId, long fileId, long versionId, string? name, string? description, CancellationToken ct = default)
    {
        if (!await DesignAccess.OwnsFileAsync(db, userId, fileId, ct) || await db.Versions.FirstOrDefaultAsync(v => v.Id == versionId && v.FileId == fileId, ct) is not { } version)
        {
            return Outcome<VersionRow>.Denied();
        }

        var clean = FileContent.Clean(name ?? string.Empty, NameMax + 1).Trim();
        var words = (description ?? string.Empty).Trim();
        if (clean.Length == 0)
        {
            return Outcome<VersionRow>.Fail(Text.T("Common.Validation.Required"), "Name");
        }

        if (clean.Length > NameMax)
        {
            return Outcome<VersionRow>.Fail(Text.T("Common.TooLong", NameMax), "Name");
        }

        if (words.Length > DescriptionMax)
        {
            return Outcome<VersionRow>.Fail(Text.T("Common.TooLong", DescriptionMax), "Description");
        }

        version.Name = clean;
        version.Description = words.Length == 0 ? null : words;
        version.IsAuto = false;
        await db.SaveChangesAsync(ct);
        return Outcome<VersionRow>.Success(new VersionRow(version.Id, version.Name, version.Description, version.Revision, version.IsAuto, version.CreateDate));
    }

    /// <summary>
    /// Puts a version back: the current state becomes an automatic version ("before restoring …"), then the version's document is the new state of the file. The answer
    /// carries the new revision and the document.
    /// </summary>
    public static async Task<Outcome<SavedFile>> RestoreAsync(AppDbContext db, long userId, long fileId, long versionId, CancellationToken ct = default)
    {
        // read fresh (not a tracked copy an earlier change of this context left behind): the write is conditional on the revision read here
        var file = await FileService.GetAsync(db, userId, fileId, ct);
        var version = file is null ? null : await db.Versions.AsNoTracking().FirstOrDefaultAsync(v => v.Id == versionId && v.FileId == fileId, ct);
        if (file is null || version is null)
        {
            return Outcome<SavedFile>.Denied();
        }

        var checkedDoc = FileContent.Normalize(version.Content, await ImageService.IdsAsync(db, fileId, ct));
        if (!checkedDoc.Ok)
        {
            return checkedDoc.TooLarge ? Outcome<SavedFile>.Large(checkedDoc.Error!) : Outcome<SavedFile>.Fail(checkedDoc.Error!);
        }

        await using var tx = await db.Database.BeginTransactionAsync(ct);
        db.Versions.Add(new DesignVersion
        {
            FileId = fileId,
            Name = string.Empty,
            Description = Text.T("Versions.BeforeRestore", version.IsAuto && version.Name.Length == 0 ? Text.T("Versions.Auto") : version.Name),
            Content = file.Content,
            Revision = file.Revision,
            IsAuto = true,
            CreateUserId = userId,
        });
        await db.SaveChangesAsync(ct);
        if (!await FileService.StoreAsync(db, userId, file, checkedDoc.Json!, ct))
        {
            await tx.RollbackAsync(ct);
            return Outcome<SavedFile>.Stale(new SavedFile(await db.Files.AsNoTracking().Where(f => f.Id == fileId).Select(f => f.Revision).FirstAsync(ct), null));
        }

        await tx.CommitAsync(ct);
        await TrimAsync(db, fileId, ct);
        return Outcome<SavedFile>.Success(new SavedFile(file.Revision, file.Content));
    }

    public static async Task<Outcome<bool>> DeleteAsync(AppDbContext db, long userId, long fileId, long versionId, CancellationToken ct = default)
    {
        if (!await DesignAccess.OwnsFileAsync(db, userId, fileId, ct))
        {
            return Outcome<bool>.Denied();
        }

        var rows = await db.Versions.Where(v => v.Id == versionId && v.FileId == fileId).ExecuteDeleteAsync(ct);
        return rows == 0 ? Outcome<bool>.Denied() : Outcome<bool>.Success(true);
    }

    /// <summary>The thumbnail of a version (owner only).</summary>
    public static async Task<string?> ThumbnailAsync(AppDbContext db, long userId, long versionId, CancellationToken ct = default)
    {
        var files = DesignAccess.Files(db, userId);
        var content = await db.Versions.Where(v => v.Id == versionId && files.Any(f => f.Id == v.FileId)).Select(v => v.Content).FirstOrDefaultAsync(ct);
        return content is null ? null : FileSvg.Render(content);
    }

    /// <summary>
    /// After a save: keeps the state before it as an automatic version when the newest automatic version is older than an hour (one per editing session); a file that
    /// was never saved (revision 0, the template) gets none. The caller checked the access.
    /// </summary>
    internal static async Task AutoAsync(AppDbContext db, long userId, long fileId, string before, long beforeRevision, CancellationToken ct)
    {
        if (beforeRevision == 0)
        {
            return;
        }

        var since = DateTime.UtcNow - FileService.AutoVersionEvery;
        if (await db.Versions.AnyAsync(v => v.FileId == fileId && v.IsAuto && v.CreateDate > since, ct))
        {
            return;
        }

        db.Versions.Add(new DesignVersion { FileId = fileId, Name = string.Empty, Content = before, Revision = beforeRevision, IsAuto = true, CreateUserId = userId });
        await db.SaveChangesAsync(ct);
        await TrimAsync(db, fileId, ct);
    }

    /// <summary>Keeps the newest <see cref="KeepAuto"/> automatic versions of a file.</summary>
    internal static async Task<int> TrimAsync(AppDbContext db, long fileId, CancellationToken ct)
    {
        var old = await db.Versions.Where(v => v.FileId == fileId && v.IsAuto).OrderByDescending(v => v.Id).Skip(KeepAuto).Select(v => v.Id).ToListAsync(ct);
        return old.Count == 0 ? 0 : await db.Versions.Where(v => old.Contains(v.Id)).ExecuteDeleteAsync(ct);
    }

    /// <summary>The housekeeping: the automatic versions beyond the newest <see cref="KeepAuto"/> of every file.</summary>
    public static async Task<int> TrimAllAsync(AppDbContext db, CancellationToken ct = default)
    {
        var files = await db.Versions.Where(v => v.IsAuto).GroupBy(v => v.FileId).Where(g => g.Count() > KeepAuto).Select(g => g.Key).ToListAsync(ct);
        var removed = 0;
        foreach (var fileId in files)
        {
            removed += await TrimAsync(db, fileId, ct);
        }

        return removed;
    }
}
