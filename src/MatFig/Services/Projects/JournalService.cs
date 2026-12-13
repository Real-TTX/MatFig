using MatFig.Data;
using MatFig.Localization;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Projects;

/// <summary>One entry of the journal of a floor: what the AI changed and whether it can be undone now (only the newest entry that is not undone).</summary>
public sealed record JournalRow(long Id, string Title, long? AiRunId, DateTime CreateDate, DateTime? UndoneDate, bool CanUndo);

/// <summary>The plan after an undo, and whether changes made by hand after the AI were thrown away with it.</summary>
public sealed record UndoResult(SavedPlan Plan, bool LostLaterChanges);

/// <summary>
/// The journal of the AI: every run that changed a floor is written down with the plan before and after, and can be undone as a whole, the newest first.
/// The editor's own undo covers the hand work; this one also works after a reload and on another device.
/// </summary>
public static class JournalService
{
    public const int Keep = 50;

    /// <summary>Writes an entry (the plan is already stored); keeps the newest <see cref="Keep"/> of the floor.</summary>
    public static async Task<PlanJournal> RecordAsync(AppDbContext db, Floor floor, long? aiRunId, string title, string before, long userId, CancellationToken ct = default)
    {
        var entry = new PlanJournal
        {
            ProjectId = floor.ProjectId,
            FloorId = floor.Id,
            AiRunId = aiRunId,
            Title = title.Length > 200 ? title[..200] : title,
            Before = before,
            After = floor.Content,
            AfterRevision = floor.Revision,
            CreateUserId = userId,
        };
        db.PlanJournals.Add(entry);
        await db.SaveChangesAsync(ct);

        var old = await db.PlanJournals.Where(j => j.FloorId == floor.Id).OrderByDescending(j => j.Id).Skip(Keep).Select(j => j.Id).ToListAsync(ct);
        if (old.Count > 0)
        {
            await db.PlanJournals.Where(j => old.Contains(j.Id)).ExecuteDeleteAsync(ct);
        }

        return entry;
    }

    public static async Task<IReadOnlyList<JournalRow>> ListAsync(AppDbContext db, long userId, long floorId, CancellationToken ct = default)
    {
        if (await ProjectAccess.FindOwnedFloorAsync(db, userId, floorId, ct) is null)
        {
            return [];
        }

        var rows = await db.PlanJournals.AsNoTracking().Where(j => j.FloorId == floorId).OrderByDescending(j => j.Id).Take(Keep)
            .Select(j => new { j.Id, j.Title, j.AiRunId, j.CreateDate, j.UndoneDate }).ToListAsync(ct);
        var newest = rows.FirstOrDefault(r => r.UndoneDate is null)?.Id;
        return rows.Select(r => new JournalRow(r.Id, r.Title, r.AiRunId, r.CreateDate, r.UndoneDate, r.Id == newest)).ToList();
    }

    /// <summary>Puts the floor back to the plan before the entry; only the newest entry that is not undone yet.</summary>
    public static async Task<Outcome<UndoResult>> UndoAsync(AppDbContext db, long userId, long journalId, CancellationToken ct = default)
    {
        var entry = await db.PlanJournals.FirstOrDefaultAsync(j => j.Id == journalId, ct);
        var floor = entry is null ? null : await ProjectAccess.FindOwnedFloorAsync(db, userId, entry.FloorId, ct);
        if (entry is null || floor is null)
        {
            return Outcome<UndoResult>.Denied();
        }

        var newest = await db.PlanJournals.Where(j => j.FloorId == floor.Id && j.UndoneDate == null).OrderByDescending(j => j.Id).Select(j => j.Id).FirstOrDefaultAsync(ct);
        if (entry.UndoneDate is not null || newest != entry.Id)
        {
            return Outcome<UndoResult>.Fail(Text.T("Journal.NewestFirst"));
        }

        var lost = floor.Revision != entry.AfterRevision;
        await FloorService.StoreAsync(db, floor, entry.Before, ct);
        entry.UndoneDate = DateTime.UtcNow;
        entry.UndoneUserId = userId;
        await db.SaveChangesAsync(ct);
        return Outcome<UndoResult>.Success(new UndoResult(new SavedPlan(floor.Content, floor.Revision), lost));
    }
}
