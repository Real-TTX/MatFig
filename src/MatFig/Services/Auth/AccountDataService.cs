using System.Text.Json;
using System.Text.Json.Serialization;
using MatFig.Data;
using MatFig.Services.Designs;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Auth;

/// <summary>
/// The data of a person under the GDPR: the export of everything that is about them (Art. 15 and 20, a JSON file), and the erasure of the account (Art. 17).
/// <para>
/// The export holds the account and its settings, the projects the person owns with their design files (the documents, the settings of their links without the token,
/// the names and sizes of the images, the versions with their documents, the comments with the names guests gave – never their address hash –, the journal of the AI),
/// the runs of the AI and the sessions (and whether the account is linked with a person of MatIdentity). No secret: no password hash, no token of a session or of a link,
/// no ID token. The images themselves are in the editor (Assets) and can be exported there.
/// </para>
/// <para>
/// The erasure deletes for good (the account is not just hidden): the projects the person owns with their files, images, versions, comments and journal, and their
/// sessions; the log of the AI keeps its runs without the name and without the request (the token budgets of the installation still count them).
/// </para>
/// </summary>
public sealed class AccountDataService(AppDbContext db)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        Converters = { new JsonStringEnumConverter() },
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        MaxDepth = 1024,
    };

    /// <summary>The export as JSON (UTF-8).</summary>
    public async Task<byte[]> ExportAsync(long userId, CancellationToken ct = default)
    {
        var user = await db.Users.AsNoTracking().FirstAsync(u => u.Id == userId, ct);
        var projects = await db.Projects.IgnoreQueryFilters().AsNoTracking().Where(p => p.OwnerId == userId).OrderBy(p => p.Id).ToListAsync(ct);
        var projectIds = projects.Select(p => p.Id).ToList();
        var files = await db.Files.IgnoreQueryFilters().AsNoTracking().Where(f => projectIds.Contains(f.ProjectId)).OrderBy(f => f.Id).ToListAsync(ct);
        var fileIds = files.Select(f => f.Id).ToList();
        var images = await db.Images.AsNoTracking().Where(i => fileIds.Contains(i.FileId)).OrderBy(i => i.Id)
            .Select(i => new { i.FileId, i.Id, i.Name, i.ContentType, i.Width, i.Height, i.Size, i.CreateDate }).ToListAsync(ct);
        var versions = await db.Versions.AsNoTracking().Where(v => fileIds.Contains(v.FileId)).OrderBy(v => v.Id)
            .Select(v => new { v.FileId, v.Id, v.Name, v.Description, v.IsAuto, v.Revision, v.CreateDate, v.Content }).ToListAsync(ct);
        var comments = await db.Comments.IgnoreQueryFilters().AsNoTracking().Where(c => fileIds.Contains(c.FileId)).OrderBy(c => c.Id)
            .Select(c => new
            {
                c.FileId, c.Id, c.ParentId, c.PageId, c.NodeId, c.X, c.Y, c.Text, ByYou = c.AuthorUserId == userId, c.GuestName, c.CreateDate, c.ResolvedDate,
                Deleted = c.UpdateState == SoftEntity.Deleted,
            })
            .ToListAsync(ct);
        var journal = await db.Journals.AsNoTracking().Where(j => fileIds.Contains(j.FileId)).OrderBy(j => j.Id)
            .Select(j => new { j.FileId, j.Id, j.Label, j.RunId, j.CreateDate, j.UndoneDate }).ToListAsync(ct);
        var runs = await db.AiRuns.AsNoTracking().Where(r => r.UserId == userId).OrderBy(r => r.Id)
            .Select(r => new { r.Action, r.Status, r.FileId, r.ProfileName, r.Model, r.PromptTokens, r.CompletionTokens, r.StartDate, r.Prompt }).ToListAsync(ct);

        var export = new
        {
            Format = "MatFig export 1",
            ExportedAt = DateTime.UtcNow,
            Account = new
            {
                user.Email,
                user.DisplayName,
                user.Role,
                user.TimeZone,
                user.Language,
                user.Theme,
                user.Scheme,
                user.CreateDate,
                user.LastLoginDate,
                LinkedWithMatIdentity = user.ExternalSubject != null,
            },
            Projects = projects.Select(p => new
            {
                p.Id,
                p.Name,
                p.Description,
                p.Color,
                p.CreateDate,
                p.UpdateDate,
                Deleted = p.UpdateState == SoftEntity.Deleted ? true : (bool?)null,
                Files = files.Where(f => f.ProjectId == p.Id).Select(f => new
                {
                    f.Id,
                    f.Name,
                    f.Revision,
                    f.CreateDate,
                    f.UpdateDate,
                    f.LastOpenedDate,
                    Deleted = f.UpdateState == SoftEntity.Deleted ? true : (bool?)null,
                    Link = new { On = f.ShareOn, Inspect = f.ShareInspect, Comments = f.ShareComments, Export = f.ShareExport, Prototype = f.SharePrototype, Expires = f.ShareExpires },
                    Document = FileContent.Parse(f.Content),
                    Images = images.Where(i => i.FileId == f.Id).Select(i => new { i.Id, i.Name, i.ContentType, i.Width, i.Height, i.Size, i.CreateDate }).ToList(),
                    Versions = versions.Where(v => v.FileId == f.Id)
                        .Select(v => new { v.Id, v.Name, v.Description, Automatic = v.IsAuto, v.Revision, v.CreateDate, Document = FileContent.Parse(v.Content) }).ToList(),
                    Comments = comments.Where(c => c.FileId == f.Id)
                        .Select(c => new { c.Id, c.ParentId, c.PageId, c.NodeId, c.X, c.Y, c.Text, c.ByYou, c.GuestName, c.CreateDate, c.ResolvedDate, Deleted = c.Deleted ? true : (bool?)null }).ToList(),
                    AiJournal = journal.Where(j => j.FileId == f.Id).Select(j => new { j.Id, j.Label, j.RunId, j.CreateDate, j.UndoneDate }).ToList(),
                }).ToList(),
            }).ToList(),
            AiRuns = runs,
            Sessions = await db.Sessions.AsNoTracking().Where(s => s.UserId == userId)
                .Select(s => new { s.CreateDate, s.LastSeenDate, s.ExpiresDate, s.IsRevoked, s.UserAgent, s.IpAddress }).ToListAsync(ct),
        };

        return JsonSerializer.SerializeToUtf8Bytes(export, Json);
    }

    /// <summary>Erases the account for good (see the class). The caller checks the password and that it is not the last administrator.</summary>
    public async Task EraseAsync(long userId, CancellationToken ct = default)
    {
        await using var tx = await db.Database.BeginTransactionAsync(ct);

        // the account: the database deletes its sessions and its projects (with their files, images, versions, comments and journal) with it; its AI runs keep
        // only their numbers (tokens, status, times), without name, request, steps or answer
        await db.AiRunSteps.Where(s => s.AiRun!.UserId == userId).ExecuteDeleteAsync(ct);
        await db.AiRuns.Where(r => r.UserId == userId).ExecuteUpdateAsync(s => s
            .SetProperty(r => r.UserId, (long?)null)
            .SetProperty(r => r.Prompt, (string?)null)
            .SetProperty(r => r.ResultJson, "{}")
            .SetProperty(r => r.Error, (string?)null), ct);
        await db.Users.IgnoreQueryFilters().Where(u => u.Id == userId).ExecuteDeleteAsync(ct);
        await tx.CommitAsync(ct);
    }

    /// <summary>Is the person the last active administrator (who must not go, or nobody can run the installation)?</summary>
    public async Task<bool> IsLastAdminAsync(long userId)
        => await db.Users.AnyAsync(u => u.Id == userId && u.Role == UserRole.Admin && u.IsActive)
           && !await db.Users.AnyAsync(u => u.Id != userId && u.Role == UserRole.Admin && u.IsActive);
}
