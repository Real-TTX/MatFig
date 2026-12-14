using MatFig.Data;
using MatFig.Localization;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Designs;

/// <summary>One entry of the journal of a file: what the AI changed and whether it can be undone now (only the newest entry that is not undone).</summary>
public sealed record JournalRow(long Id, string Label, long? RunId, DateTime CreateDate, DateTime? UndoneDate, bool CanUndo);

/// <summary>The file after an undo, and whether changes made by hand after the AI were thrown away with it.</summary>
public sealed record UndoResult(SavedFile File, bool LostLaterChanges);

/// <summary>
/// The journal of the AI: every run that changed a file is written down with the document before and after, and can be undone as a whole, the newest first. The editor's own
/// undo covers the hand work; this one also works after a reload and on another device. Owner only.
/// </summary>
public static class JournalService
{
    public const int Keep = 50;

    /// <summary>
    /// Writes an entry after the AI stored its document (<paramref name="file"/> holds the new state and revision); keeps the newest <see cref="Keep"/> of the file.
    /// The caller checked the access.
    /// </summary>
    public static async Task<DesignJournal> RecordAsync(AppDbContext db, DesignFile file, long? runId, string label, string before, long userId, CancellationToken ct = default)
    {
        var clean = FileContent.Clean(label, 200).Trim();
        var entry = new DesignJournal
        {
            FileId = file.Id,
            RunId = runId,
            Label = clean.Length == 0 ? Text.T("Journal.Untitled") : clean,
            Before = before,
            After = file.Content,
            AfterRevision = file.Revision,
            CreateUserId = userId,
        };
        db.Journals.Add(entry);
        await db.SaveChangesAsync(ct);

        var old = await db.Journals.Where(j => j.FileId == file.Id).OrderByDescending(j => j.Id).Skip(Keep).Select(j => j.Id).ToListAsync(ct);
        if (old.Count > 0)
        {
            await db.Journals.Where(j => old.Contains(j.Id)).ExecuteDeleteAsync(ct);
        }

        return entry;
    }

    /// <summary>The entries of a file, the newest first; null when the person may not see the file.</summary>
    public static async Task<IReadOnlyList<JournalRow>?> ListAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
    {
        if (!await DesignAccess.OwnsFileAsync(db, userId, fileId, ct))
        {
            return null;
        }

        var rows = await db.Journals.AsNoTracking().Where(j => j.FileId == fileId).OrderByDescending(j => j.Id).Take(Keep)
            .Select(j => new { j.Id, j.Label, j.RunId, j.CreateDate, j.UndoneDate }).ToListAsync(ct);
        var newest = rows.FirstOrDefault(r => r.UndoneDate is null)?.Id;
        return rows.Select(r => new JournalRow(r.Id, r.Label, r.RunId, r.CreateDate, r.UndoneDate, r.Id == newest)).ToList();
    }

    /// <summary>Puts the file back to the document before the entry; only the newest entry that is not undone yet.</summary>
    public static async Task<Outcome<UndoResult>> UndoAsync(AppDbContext db, long userId, long journalId, CancellationToken ct = default)
    {
        var entry = await db.Journals.FirstOrDefaultAsync(j => j.Id == journalId, ct);
        var file = entry is null ? null : await FileService.GetAsync(db, userId, entry.FileId, ct);
        if (entry is null || file is null)
        {
            return Outcome<UndoResult>.Denied();
        }

        var newest = await db.Journals.Where(j => j.FileId == file.Id && j.UndoneDate == null).OrderByDescending(j => j.Id).Select(j => j.Id).FirstOrDefaultAsync(ct);
        if (entry.UndoneDate is not null || newest != entry.Id)
        {
            return Outcome<UndoResult>.Fail(Text.T("Journal.NewestFirst"));
        }

        // the document before is checked again: an image may have gone since
        var checkedDoc = FileContent.Normalize(entry.Before, await ImageService.IdsAsync(db, file.Id, ct));
        if (!checkedDoc.Ok)
        {
            return Outcome<UndoResult>.Fail(checkedDoc.Error!);
        }

        var lost = file.Revision != entry.AfterRevision;
        if (!await FileService.StoreAsync(db, userId, file, checkedDoc.Json!, ct))
        {
            return Outcome<UndoResult>.Fail(Text.T("Journal.Changed"));
        }

        entry.UndoneDate = DateTime.UtcNow;
        entry.UndoneUserId = userId;
        await db.SaveChangesAsync(ct);
        return Outcome<UndoResult>.Success(new UndoResult(new SavedFile(file.Revision, file.Content), lost));
    }
}
