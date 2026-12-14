using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Localization;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Designs;

/// <summary>
/// One comment as the editor and the viewer show it: a root with its replies. <see cref="Author"/> is the name of the person (the owner) or the name a guest gave;
/// <see cref="Mine"/> = written by the one who asks (a guest is never sure: the link has no accounts); <see cref="CanDelete"/> / <see cref="CanResolve"/> = the owner of the file.
/// </summary>
public sealed record CommentRow(
    long Id,
    long? ParentId,
    string PageId,
    string? NodeId,
    double X,
    double Y,
    string Text,
    string Author,
    bool IsGuest,
    bool Mine,
    bool CanDelete,
    bool CanResolve,
    DateTime CreateDate,
    DateTime? ResolvedDate,
    IReadOnlyList<CommentRow> Replies);

/// <summary>A new comment: where (a page, a top-level frame or the page, the position relative to it), the text, the root it answers, and the name of a guest.</summary>
public sealed record CommentInput(string? PageId, string? NodeId, double X, double Y, string? Text, long? ParentId = null, string? Name = null);

/// <summary>
/// The comments of a design file. The owner reads and writes them in the editor and on the file's pages; a guest of the link reads and writes them only while the link is on
/// and shares the comments (<see cref="DesignFile.ShareComments"/>), with a name (≤ 80) and a daily hash of the address (never the address; the endpoint brakes 10 a minute
/// per hash). A root is pinned to a page – on a top-level frame or on the page itself –, a reply belongs to its root (a reply to a reply answers the root). Only the owner
/// resolves, reopens and deletes (a root goes with its replies).
/// </summary>
public static class CommentService
{
    public const int TextMax = 5000;
    public const int NameMax = 80;
    public const int MaxPerFile = 5000;

    /// <summary>
    /// Guests have their own, smaller share of a file: at most this many of their comments live on it, and at most <see cref="GuestPerFilePerDay"/> new ones a day
    /// (deleted ones count for that day). So guests never fill the room of the owner, and deleting spam frees its place at once.
    /// </summary>
    public const int MaxGuestPerFile = 1000;

    public const int GuestPerFilePerDay = 200;

    /// <summary>The threads of a file for its owner (open first, then resolved, each the newest first); null when the person may not see the file.</summary>
    public static async Task<IReadOnlyList<CommentRow>?> ListAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
    {
        if (!await DesignAccess.OwnsFileAsync(db, userId, fileId, ct))
        {
            return null;
        }

        return await ThreadsAsync(db, fileId, userId, owner: true, ct);
    }

    /// <summary>The threads for a guest of the link; null when the link is off, expired or does not share the comments.</summary>
    public static async Task<IReadOnlyList<CommentRow>?> SharedListAsync(AppDbContext db, Guid token, CancellationToken ct = default)
    {
        var file = await DesignAccess.FindSharedAsync(db, token, ct);
        if (file is null || !file.ShareComments)
        {
            return null;
        }

        return await ThreadsAsync(db, file.Id, null, owner: false, ct);
    }

    /// <summary>How many threads of a file are open (the tab of the comments).</summary>
    public static async Task<int> OpenCountAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
        => await DesignAccess.OwnsFileAsync(db, userId, fileId, ct)
            ? await db.Comments.CountAsync(c => c.FileId == fileId && c.ParentId == null && c.ResolvedDate == null, ct)
            : 0;

    /// <summary>A comment of the owner.</summary>
    public static async Task<Outcome<CommentRow>> AddAsync(AppDbContext db, long userId, long fileId, CommentInput input, CancellationToken ct = default)
    {
        var file = await FileService.GetAsync(db, userId, fileId, ct);
        if (file is null)
        {
            return Outcome<CommentRow>.Denied();
        }

        return await AddCoreAsync(db, file, input, userId, null, null, ct);
    }

    /// <summary>A comment of a guest of the link (only while the link is on and shares the comments).</summary>
    public static async Task<Outcome<CommentRow>> AddGuestAsync(AppDbContext db, Guid token, CommentInput input, string addressHash, CancellationToken ct = default)
    {
        var file = await DesignAccess.FindSharedAsync(db, token, ct);
        if (file is null || !file.ShareComments)
        {
            return Outcome<CommentRow>.Denied();
        }

        var name = FileContent.Clean(input.Name ?? string.Empty, NameMax + 1).Trim();
        if (name.Length == 0)
        {
            return Outcome<CommentRow>.Fail(Text.T("Comments.Name.Required"), "name");
        }

        if (name.Length > NameMax)
        {
            return Outcome<CommentRow>.Fail(Text.T("Common.TooLong", NameMax), "name");
        }

        return await AddCoreAsync(db, file, input, null, name, addressHash, ct);
    }

    private static async Task<Outcome<CommentRow>> AddCoreAsync(AppDbContext db, DesignFile file, CommentInput input, long? userId, string? guestName, string? guestHash, CancellationToken ct)
    {
        var text = (input.Text ?? string.Empty).Replace("\r\n", "\n", StringComparison.Ordinal).Trim();
        text = FileContent.Clean(text, TextMax + 1, multiline: true);
        if (text.Length == 0)
        {
            return Outcome<CommentRow>.Fail(Text.T("Comments.Text.Required"), "text");
        }

        if (text.Length > TextMax)
        {
            return Outcome<CommentRow>.Fail(Text.T("Common.TooLong", TextMax), "text");
        }

        // the limits count live comments (the query filter hides deleted ones); a guest's day counts deleted ones too
        if (await db.Comments.CountAsync(c => c.FileId == file.Id, ct) >= MaxPerFile)
        {
            return Outcome<CommentRow>.Fail(Text.T("Comments.TooMany", MaxPerFile));
        }

        if (guestName is not null)
        {
            var dayAgo = DateTime.UtcNow.AddDays(-1);
            if (await db.Comments.CountAsync(c => c.FileId == file.Id && c.GuestName != null, ct) >= MaxGuestPerFile
                || await db.Comments.IgnoreQueryFilters().CountAsync(c => c.FileId == file.Id && c.GuestName != null && c.CreateDate > dayAgo, ct) >= GuestPerFilePerDay)
            {
                return Outcome<CommentRow>.Fail(Text.T("Comments.GuestTooMany"));
            }
        }

        var comment = new DesignComment
        {
            FileId = file.Id,
            Text = text,
            AuthorUserId = userId,
            GuestName = guestName,
            GuestHash = guestHash,
            CreateUserId = userId,
        };

        if (input.ParentId is { } parentId)
        {
            // a reply answers a root of the same file (a reply to a reply answers its root) and sits where the root sits
            var parent = await db.Comments.AsNoTracking().FirstOrDefaultAsync(c => c.Id == parentId && c.FileId == file.Id, ct);
            if (parent is null)
            {
                return Outcome<CommentRow>.Fail(Text.T("Comments.Parent.Missing"));
            }

            var root = parent.ParentId is { } rootId ? await db.Comments.AsNoTracking().FirstOrDefaultAsync(c => c.Id == rootId && c.FileId == file.Id, ct) : parent;
            if (root is null)
            {
                return Outcome<CommentRow>.Fail(Text.T("Comments.Parent.Missing"));
            }

            comment.ParentId = root.Id;
            comment.PageId = root.PageId;
            comment.NodeId = root.NodeId;
            comment.X = root.X;
            comment.Y = root.Y;
        }
        else
        {
            if (!Where(file.Content, input.PageId, input.NodeId))
            {
                return Outcome<CommentRow>.Fail(Text.T("Comments.Place.Invalid"));
            }

            comment.PageId = input.PageId!;
            comment.NodeId = string.IsNullOrEmpty(input.NodeId) ? null : input.NodeId;
            comment.X = Math.Clamp(double.IsFinite(input.X) ? input.X : 0, -FileContent.MaxCoordinate, FileContent.MaxCoordinate);
            comment.Y = Math.Clamp(double.IsFinite(input.Y) ? input.Y : 0, -FileContent.MaxCoordinate, FileContent.MaxCoordinate);
        }

        db.Comments.Add(comment);
        await db.SaveChangesAsync(ct);
        var author = guestName ?? await db.Users.Where(u => u.Id == userId).Select(u => u.DisplayName).FirstOrDefaultAsync(ct) ?? string.Empty;
        var owner = userId is not null;
        return Outcome<CommentRow>.Success(new CommentRow(comment.Id, comment.ParentId, comment.PageId, comment.NodeId, comment.X, comment.Y, comment.Text, author,
            guestName is not null, true, owner, owner && comment.ParentId is null, comment.CreateDate, null, []));
    }

    /// <summary>Whether the page exists in the document and the frame (when named) is a top-level frame of it.</summary>
    private static bool Where(string content, string? pageId, string? nodeId)
    {
        if (!FileContent.IsId(pageId) || (!string.IsNullOrEmpty(nodeId) && !FileContent.IsId(nodeId)))
        {
            return false;
        }

        var page = (FileContent.Parse(content)?["pages"] as JsonArray ?? []).OfType<JsonObject>().FirstOrDefault(p => FileContent.Str(p["id"]) == pageId);
        if (page is null)
        {
            return false;
        }

        return string.IsNullOrEmpty(nodeId)
               || (page["children"] as JsonArray ?? []).OfType<JsonObject>().Any(n => FileContent.Str(n["id"]) == nodeId && FileContent.Str(n["type"]) == "frame");
    }

    /// <summary>Resolves a thread (or opens it again). Owner only, roots only.</summary>
    public static async Task<Outcome<bool>> ResolveAsync(AppDbContext db, long userId, long fileId, long commentId, bool resolved, CancellationToken ct = default)
    {
        if (!await DesignAccess.OwnsFileAsync(db, userId, fileId, ct) || await db.Comments.FirstOrDefaultAsync(c => c.Id == commentId && c.FileId == fileId, ct) is not { } comment)
        {
            return Outcome<bool>.Denied();
        }

        if (comment.ParentId is not null)
        {
            return Outcome<bool>.Fail(Text.T("Comments.ResolveRoot"));
        }

        comment.ResolvedDate = resolved ? comment.ResolvedDate ?? DateTime.UtcNow : null;
        comment.ResolvedUserId = resolved ? userId : null;
        await db.SaveChangesAsync(ct);
        return Outcome<bool>.Success(resolved);
    }

    /// <summary>Deletes a comment (softly); a root takes its replies along. The owner of the file only.</summary>
    public static async Task<Outcome<bool>> DeleteAsync(AppDbContext db, long userId, long fileId, long commentId, CancellationToken ct = default)
    {
        if (!await DesignAccess.OwnsFileAsync(db, userId, fileId, ct) || await db.Comments.FirstOrDefaultAsync(c => c.Id == commentId && c.FileId == fileId, ct) is not { } comment)
        {
            return Outcome<bool>.Denied();
        }

        db.Comments.Remove(comment);
        if (comment.ParentId is null)
        {
            foreach (var reply in await db.Comments.Where(c => c.ParentId == comment.Id).ToListAsync(ct))
            {
                db.Comments.Remove(reply);
            }
        }

        await db.SaveChangesAsync(ct);
        return Outcome<bool>.Success(true);
    }

    private static async Task<IReadOnlyList<CommentRow>> ThreadsAsync(AppDbContext db, long fileId, long? userId, bool owner, CancellationToken ct)
    {
        var rows = await db.Comments.AsNoTracking().Where(c => c.FileId == fileId).OrderBy(c => c.Id)
            .Select(c => new
            {
                c.Id, c.ParentId, c.PageId, c.NodeId, c.X, c.Y, c.Text, c.AuthorUserId, c.GuestName, c.CreateDate, c.ResolvedDate,
                UserName = db.Users.Where(u => u.Id == c.AuthorUserId).Select(u => u.DisplayName).FirstOrDefault(),
            })
            .ToListAsync(ct);

        var replies = rows.Where(r => r.ParentId is not null).GroupBy(r => r.ParentId!.Value).ToDictionary(g => g.Key, g => g.ToList());
        var result = new List<CommentRow>();
        foreach (var root in rows.Where(r => r.ParentId is null))
        {
            var answers = (replies.GetValueOrDefault(root.Id) ?? []).Select(r => new CommentRow(r.Id, r.ParentId, r.PageId, r.NodeId, r.X, r.Y, r.Text,
                r.GuestName ?? r.UserName ?? string.Empty, r.GuestName is not null, userId is not null && r.AuthorUserId == userId, owner, false, r.CreateDate, null, [])).ToList();
            result.Add(new CommentRow(root.Id, null, root.PageId, root.NodeId, root.X, root.Y, root.Text, root.GuestName ?? root.UserName ?? string.Empty, root.GuestName is not null,
                userId is not null && root.AuthorUserId == userId, owner, owner, root.CreateDate, root.ResolvedDate, answers));
        }

        return result.OrderBy(r => r.ResolvedDate is null ? 0 : 1).ThenByDescending(r => r.Id).ToList();
    }
}
