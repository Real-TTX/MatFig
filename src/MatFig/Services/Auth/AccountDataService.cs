using System.Text.Json;
using System.Text.Json.Serialization;
using MatFig.Data;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Auth;

/// <summary>
/// The data of a person under the GDPR: the export of everything that is about them (Art. 15 and 20, a JSON file), and the erasure of the account (Art. 17).
/// <para>
/// The export holds the account and its settings, the projects the person owns (their floors with the plans, the names and sizes of the pictures), the runs of the AI
/// and the sessions (and whether the account is linked with a person of MatIdentity). No secret: no password hash, no token of a session or of a link, no ID token.
/// The pictures themselves are downloaded from the gallery of a project.
/// </para>
/// <para>
/// The erasure deletes for good (the account is not just hidden): the projects the person owns with their floors, pictures and journal, and their sessions;
/// the log of the AI keeps its runs without the name and without the request (the token budgets of the installation still count them).
/// </para>
/// </summary>
public sealed class AccountDataService(AppDbContext db)
{
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        Converters = { new JsonStringEnumConverter() },
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    /// <summary>The export as JSON (UTF-8).</summary>
    public async Task<byte[]> ExportAsync(long userId, CancellationToken ct = default)
    {
        var user = await db.Users.AsNoTracking().FirstAsync(u => u.Id == userId, ct);
        var projects = await db.Projects.IgnoreQueryFilters().AsNoTracking().Where(p => p.OwnerId == userId).Include(p => p.Floors).AsSplitQuery().OrderBy(p => p.Id).ToListAsync(ct);
        var projectIds = projects.Select(p => p.Id).ToList();
        var images = await db.ProjectImages.AsNoTracking().Where(i => projectIds.Contains(i.ProjectId))
            .Select(i => new { i.ProjectId, i.Id, i.Kind, i.Name, i.ContentType, i.Width, i.Height, i.Size, i.CreateDate }).ToListAsync(ct);
        var runs = await db.AiRuns.AsNoTracking().Where(r => r.UserId == userId).OrderBy(r => r.Id)
            .Select(r => new { r.Action, r.Status, r.ProfileName, r.Model, r.PromptTokens, r.CompletionTokens, r.StartDate, r.Prompt }).ToListAsync(ct);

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
                p.Address,
                p.ShareEnabled,
                p.CeilingHeight,
                p.CreateDate,
                p.UpdateDate,
                Deleted = p.UpdateState == SoftEntity.Deleted ? true : (bool?)null,
                Floors = p.Floors.OrderBy(f => f.Level).Select(f => new { f.Name, f.Level, f.CeilingHeight, f.WallThickness, Plan = System.Text.Json.Nodes.JsonNode.Parse(f.Content) }).ToList(),
                Pictures = images.Where(i => i.ProjectId == p.Id).Select(i => new { i.Id, i.Kind, i.Name, i.ContentType, i.Width, i.Height, i.Size, i.CreateDate }).ToList(),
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

        // the account: the database deletes its sessions and its projects (with their floors, pictures and journal) with it; its AI runs lose their name
        await db.AiRuns.Where(r => r.UserId == userId).ExecuteUpdateAsync(s => s.SetProperty(r => r.UserId, (long?)null).SetProperty(r => r.Prompt, (string?)null), ct);
        await db.Users.IgnoreQueryFilters().Where(u => u.Id == userId).ExecuteDeleteAsync(ct);
        await tx.CommitAsync(ct);
    }

    /// <summary>Is the person the last active administrator (who must not go, or nobody can run the installation)?</summary>
    public async Task<bool> IsLastAdminAsync(long userId)
        => await db.Users.AnyAsync(u => u.Id == userId && u.Role == UserRole.Admin && u.IsActive)
           && !await db.Users.AnyAsync(u => u.Id != userId && u.Role == UserRole.Admin && u.IsActive);
}
