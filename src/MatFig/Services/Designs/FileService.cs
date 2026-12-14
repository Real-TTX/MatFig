using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Localization;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Designs;

/// <summary>One design file in a list (without its document).</summary>
public sealed record FileRow(long Id, string Name, long ProjectId, string ProjectName, string ProjectColor, long Revision, bool Shared, DateTime UpdateDate, DateTime CreateDate, DateTime? LastOpenedDate)
{
    public ThumbRef Thumb => new(Id, Revision);
}

/// <summary>What a list of files is asked for: <c>Sort</c> is <c>opened</c> (last opened or changed), <c>changed</c>, <c>name</c> or <c>created</c>; <c>Filter</c> <c>shared</c> or null.</summary>
public sealed record FileQuery(string? Search, string Sort, bool Descending, string? Filter = null);

public sealed record FilePage(IReadOnlyList<FileRow> Rows, int Total, int Matching);

/// <summary>The fields of a file as they come from the page: its name and the project it is in.</summary>
public sealed record FileInput(string Name, long ProjectId);

/// <summary>A file with its project and what its document holds (the overview of a file, the heads of its pages).</summary>
public sealed record FileDetails(long Id, string Name, long ProjectId, string ProjectName, string ProjectColor, long Revision, bool Shared, Guid Token,
    DateTime UpdateDate, DateTime CreateDate, DateTime? LastOpenedDate, DocSummary Summary, int OpenComments, int Versions)
{
    public ThumbRef Thumb => new(Id, Revision);
}

/// <summary>The overview of a file: its details and its document (checked when it was stored).</summary>
public sealed record FileOverview(FileDetails Details, JsonNode? Doc)
{
    public FileHeader Header => new(Details.Id, Details.Name, Details.ProjectId, Details.ProjectName, Details.ProjectColor, Details.Revision, Details.Shared,
        Details.OpenComments, Details.Versions, Details.UpdateDate);
}

/// <summary>The head of the pages of a file (the tabs Overview, General, Versions, Comments, Share, Export): no document, only what the tabs and the bar show.</summary>
public sealed record FileHeader(long Id, string Name, long ProjectId, string ProjectName, string ProjectColor, long Revision, bool Shared, int OpenComments, int Versions, DateTime UpdateDate)
{
    public ThumbRef Thumb => new(Id, Revision);
}

/// <summary>What the editor needs to start: the file, its project, the revision and the document (jsonb as text).</summary>
public sealed record OpenedFile(long Id, string Name, long ProjectId, string ProjectName, long Revision, string Content);

/// <summary>The answer of a save: the new revision, and the document only when the check changed it (the editor then takes it without an undo step).</summary>
public sealed record SavedFile(long Revision, string? Doc);

/// <summary>
/// The design files: list (of a project, or every file of the person: "Recent"), create from a template, rename and move, duplicate (with copies of its images), delete
/// (softly), open (stamps the date) and save. A save names the revision it started from: a newer one in the database answers <see cref="OutcomeStatus.Stale"/> unless it is forced;
/// every document goes through <see cref="FileContent.Normalize(JsonNode?, IReadOnlySet{long}?)"/>, gets a new thumbnail (<see cref="FileSvg"/>), and at most once an hour the state
/// before it is kept as an automatic version (<see cref="VersionService"/>).
/// </summary>
public static class FileService
{
    public const int NameMax = 200;

    /// <summary>How long an editing session runs before the next automatic version.</summary>
    public static readonly TimeSpan AutoVersionEvery = TimeSpan.FromHours(1);

    public static async Task<FilePage> ListAsync(AppDbContext db, long userId, long? projectId, FileQuery query, int page, int pageSize, CancellationToken ct = default)
    {
        var all = DesignAccess.Files(db, userId);
        if (projectId is { } pid)
        {
            all = all.Where(f => f.ProjectId == pid);
        }

        var total = await all.CountAsync(ct);
        var q = all;
        if (!string.IsNullOrWhiteSpace(query.Search))
        {
            var pattern = $"%{ProjectService.Like(query.Search.Trim())}%";
            q = q.Where(f => EF.Functions.ILike(f.Name, pattern, "\\") || EF.Functions.ILike(f.Project!.Name, pattern, "\\"));
        }

        // shared = the link works right now (on and not past its last day), like the badge of a tile
        var now = DateTime.UtcNow;
        if (query.Filter == "shared")
        {
            q = q.Where(f => f.ShareOn && (f.ShareExpires == null || f.ShareExpires > now));
        }

        var matching = await q.CountAsync(ct);
        q = (query.Sort, query.Descending) switch
        {
            ("name", false) => q.OrderBy(f => f.Name).ThenBy(f => f.Id),
            ("name", true) => q.OrderByDescending(f => f.Name).ThenBy(f => f.Id),
            ("created", false) => q.OrderBy(f => f.CreateDate).ThenBy(f => f.Id),
            ("created", true) => q.OrderByDescending(f => f.CreateDate).ThenByDescending(f => f.Id),
            ("changed", false) => q.OrderBy(f => f.UpdateDate).ThenBy(f => f.Id),
            ("changed", true) => q.OrderByDescending(f => f.UpdateDate).ThenByDescending(f => f.Id),
            (_, false) => q.OrderBy(f => f.LastOpenedDate ?? f.UpdateDate).ThenBy(f => f.Id),
            _ => q.OrderByDescending(f => f.LastOpenedDate ?? f.UpdateDate).ThenByDescending(f => f.Id),
        };

        var rows = await q.Skip(Math.Max(0, page - 1) * pageSize).Take(pageSize)
            .Select(f => new FileRow(f.Id, f.Name, f.ProjectId, f.Project!.Name, f.Project.Color, f.Revision, f.ShareOn && (f.ShareExpires == null || f.ShareExpires > now),
                f.UpdateDate, f.CreateDate, f.LastOpenedDate))
            .ToListAsync(ct);
        return new FilePage(rows, total, matching);
    }

    /// <summary>The files the person opened or changed last (the menu).</summary>
    public static async Task<IReadOnlyList<(long Id, string Name)>> RecentAsync(AppDbContext db, long userId, int count, CancellationToken ct = default)
    {
        var rows = await DesignAccess.Files(db, userId).OrderByDescending(f => f.LastOpenedDate ?? f.UpdateDate).Take(count).Select(f => new { f.Id, f.Name }).ToListAsync(ct);
        return rows.Select(r => (r.Id, r.Name)).ToList();
    }

    public static Task<int> CountAsync(AppDbContext db, long userId, CancellationToken ct = default) => DesignAccess.Files(db, userId).CountAsync(ct);

    /// <summary>The project of the file the person opened or changed last (the project a new file goes into by default); null without files.</summary>
    public static async Task<long?> LastProjectAsync(AppDbContext db, long userId, CancellationToken ct = default)
        => await DesignAccess.Files(db, userId).OrderByDescending(f => f.LastOpenedDate ?? f.UpdateDate).Select(f => (long?)f.ProjectId).FirstOrDefaultAsync(ct);

    /// <summary>The file (not tracked), or null when the person may not see it.</summary>
    public static Task<DesignFile?> GetAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
        => DesignAccess.Files(db, userId).AsNoTracking().FirstOrDefaultAsync(f => f.Id == fileId, ct);

    /// <summary>The file with its project, what its document holds, its open comments and versions.</summary>
    public static async Task<FileDetails?> DetailsAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
        => (await LoadDetailsAsync(db, userId, fileId, ct))?.Details;

    /// <summary>The overview of a file: its details and the document (read once), for the screens and the styles the page shows.</summary>
    public static async Task<FileOverview?> OverviewAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
        => await LoadDetailsAsync(db, userId, fileId, ct) is { } loaded ? new FileOverview(loaded.Details, loaded.Doc) : null;

    private static async Task<(FileDetails Details, JsonNode? Doc)?> LoadDetailsAsync(AppDbContext db, long userId, long fileId, CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        var row = await DesignAccess.Files(db, userId).Where(f => f.Id == fileId)
            .Select(f => new
            {
                f.Id, f.Name, f.ProjectId, ProjectName = f.Project!.Name, ProjectColor = f.Project.Color, f.Revision, Shared = f.ShareOn && (f.ShareExpires == null || f.ShareExpires > now),
                f.Token, f.UpdateDate, f.CreateDate, f.LastOpenedDate, f.Content,
                OpenComments = db.Comments.Count(c => c.FileId == f.Id && c.ParentId == null && c.ResolvedDate == null),
                Versions = db.Versions.Count(v => v.FileId == f.Id),
            })
            .FirstOrDefaultAsync(ct);
        if (row is null)
        {
            return null;
        }

        var doc = FileContent.Parse(row.Content);
        return (new FileDetails(row.Id, row.Name, row.ProjectId, row.ProjectName, row.ProjectColor, row.Revision, row.Shared, row.Token, row.UpdateDate, row.CreateDate, row.LastOpenedDate,
            FileContent.Summarize(doc), row.OpenComments, row.Versions), doc);
    }

    /// <summary>A name as it is stored: one line without control characters or line and paragraph separators, trimmed.</summary>
    public static string CleanName(string? name) => FileContent.Clean(name ?? string.Empty, int.MaxValue).Trim();

    public static List<(string Field, string Message)> Check(FileInput input)
    {
        var errors = new List<(string, string)>();
        var name = CleanName(input.Name);
        if (name.Length == 0)
        {
            errors.Add(("Name", Text.T("Common.Validation.Required")));
        }
        else if (name.Length > NameMax)
        {
            errors.Add(("Name", Text.T("Common.TooLong", NameMax)));
        }

        return errors;
    }

    /// <summary>A new file in a project of the person, started from a template (<see cref="FileTemplates"/>; an empty name takes the template's).</summary>
    public static async Task<Outcome<DesignFile>> CreateAsync(AppDbContext db, long userId, long projectId, string? name, string? template, CancellationToken ct = default)
    {
        var project = await DesignAccess.FindProjectAsync(db, userId, projectId, ct);
        if (project is null)
        {
            return Outcome<DesignFile>.Denied();
        }

        template = FileTemplates.All.Contains(template ?? string.Empty) ? template : FileTemplates.Empty;
        var clean = CleanName(name) is { Length: > 0 } given ? given : FileTemplates.DefaultName(template);
        if (Check(new FileInput(clean, projectId)) is [var first, ..])
        {
            return Outcome<DesignFile>.Fail(first.Message, first.Field);
        }

        var content = FileTemplates.Build(template);
        var file = new DesignFile
        {
            ProjectId = projectId,
            Name = clean,
            Content = content,
            ThumbnailSvg = FileSvg.Render(content),
            LastOpenedDate = DateTime.UtcNow,
            CreateUserId = userId,
        };
        db.Files.Add(file);
        project.UpdateDate = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        return Outcome<DesignFile>.Success(file);
    }

    /// <summary>Renames a file and moves it to another project of the same person.</summary>
    public static async Task<Outcome<DesignFile>> UpdateAsync(AppDbContext db, long userId, long fileId, FileInput input, CancellationToken ct = default)
    {
        var file = await DesignAccess.FindFileAsync(db, userId, fileId, ct);
        if (file is null)
        {
            return Outcome<DesignFile>.Denied();
        }

        if (Check(input) is [var first, ..])
        {
            return Outcome<DesignFile>.Fail(first.Message, first.Field);
        }

        if (input.ProjectId != file.ProjectId && !await DesignAccess.OwnsProjectAsync(db, userId, input.ProjectId, ct))
        {
            return Outcome<DesignFile>.Fail(Text.T("Files.Project.Invalid"), "ProjectId");
        }

        file.Name = CleanName(input.Name);
        file.ProjectId = input.ProjectId;
        await db.SaveChangesAsync(ct);
        return Outcome<DesignFile>.Success(file);
    }

    /// <summary>A copy in the same project with copies of its images; its own link, switched off.</summary>
    public static async Task<Outcome<DesignFile>> DuplicateAsync(AppDbContext db, long userId, long fileId, string copyWord, CancellationToken ct = default)
    {
        var source = await GetAsync(db, userId, fileId, ct);
        if (source is null)
        {
            return Outcome<DesignFile>.Denied();
        }

        var name = $"{source.Name} ({copyWord})";
        var copy = new DesignFile
        {
            ProjectId = source.ProjectId,
            Name = name.Length > NameMax ? name[..NameMax] : name,
            Content = source.Content,
            ThumbnailSvg = source.ThumbnailSvg,
            CreateUserId = userId,
        };
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        db.Files.Add(copy);
        await db.SaveChangesAsync(ct);
        var map = await ImageService.CopyAsync(db, source.Id, copy.Id, userId, ct);
        if (map.Count > 0)
        {
            var doc = FileContent.Parse(source.Content);
            FileContent.RemapImages(doc, map);
            var checkedDoc = FileContent.Normalize(doc, map.Values.ToHashSet());
            if (checkedDoc.Ok)
            {
                copy.Content = checkedDoc.Json!;
                await db.SaveChangesAsync(ct);
            }
        }

        await tx.CommitAsync(ct);
        return Outcome<DesignFile>.Success(copy);
    }

    /// <summary>Deletes softly (the housekeeping removes it for good after 30 days); its link stops at once.</summary>
    public static async Task<Outcome<bool>> DeleteAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
    {
        var file = await DesignAccess.FindFileAsync(db, userId, fileId, ct);
        if (file is null)
        {
            return Outcome<bool>.Denied();
        }

        file.ShareOn = false;
        db.Files.Remove(file);
        await db.SaveChangesAsync(ct);
        return Outcome<bool>.Success(true);
    }

    /// <summary>The file for the editor; stamps the date it was opened (no audit change: only the date).</summary>
    public static async Task<OpenedFile?> OpenAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
    {
        var file = await DesignAccess.Files(db, userId).Where(f => f.Id == fileId)
            .Select(f => new OpenedFile(f.Id, f.Name, f.ProjectId, f.Project!.Name, f.Revision, f.Content)).FirstOrDefaultAsync(ct);
        if (file is not null)
        {
            await db.Files.Where(f => f.Id == fileId).ExecuteUpdateAsync(s => s.SetProperty(f => f.LastOpenedDate, DateTime.UtcNow), ct);
        }

        return file;
    }

    /// <summary>The document, its revision and the name (the editor loads it again, e.g. after a conflict).</summary>
    public static Task<OpenedFile?> ContentAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
        => DesignAccess.Files(db, userId).Where(f => f.Id == fileId)
            .Select(f => new OpenedFile(f.Id, f.Name, f.ProjectId, f.Project!.Name, f.Revision, f.Content)).FirstOrDefaultAsync(ct);

    /// <summary>The thumbnail of a file of the person (made when it is missing).</summary>
    public static async Task<string?> ThumbnailAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
    {
        var row = await DesignAccess.Files(db, userId).Where(f => f.Id == fileId).Select(f => new { f.ThumbnailSvg, f.Content }).FirstOrDefaultAsync(ct);
        return row is null ? null : row.ThumbnailSvg ?? FileSvg.Render(row.Content);
    }

    /// <summary>The head of the pages of a file (its tabs): name, project, revision, the link, open comments and versions – without the document. Null when the person may not see it.</summary>
    public static async Task<FileHeader?> HeaderAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
    {
        var now = DateTime.UtcNow;
        return await DesignAccess.Files(db, userId).AsNoTracking().Where(f => f.Id == fileId)
            .Select(f => new FileHeader(f.Id, f.Name, f.ProjectId, f.Project!.Name, f.Project.Color, f.Revision, f.ShareOn && (f.ShareExpires == null || f.ShareExpires > now),
                db.Comments.Count(c => c.FileId == f.Id && c.ParentId == null && c.ResolvedDate == null),
                db.Versions.Count(v => v.FileId == f.Id), f.UpdateDate))
            .FirstOrDefaultAsync(ct);
    }

    /// <summary>A screen (a top-level node of a page) of a file of the person as SVG (the overview of a file); null when it is not there or the person may not see it.</summary>
    public static async Task<string?> FrameSvgAsync(AppDbContext db, long userId, long fileId, string pageId, string nodeId, CancellationToken ct = default)
    {
        var content = await DesignAccess.Files(db, userId).Where(f => f.Id == fileId).Select(f => f.Content).FirstOrDefaultAsync(ct);
        return content is null ? null : FileSvg.RenderFrame(FileContent.Parse(content), pageId, nodeId);
    }

    /// <summary>A whole page of a file of the person as SVG, every screen side by side (the big preview of the overview); null when the person may not see the file.</summary>
    public static async Task<string?> PageSvgAsync(AppDbContext db, long userId, long fileId, int pageIndex, CancellationToken ct = default)
    {
        var content = await DesignAccess.Files(db, userId).Where(f => f.Id == fileId).Select(f => f.Content).FirstOrDefaultAsync(ct);
        return content is null ? null : FileSvg.RenderPage(FileContent.Parse(content), Math.Max(0, pageIndex), 48);
    }

    /// <summary>
    /// Saves the document of the editor. <paramref name="expectedRevision"/> is the revision the editor started from: a newer one in the database answers
    /// <see cref="OutcomeStatus.Stale"/> with the stored revision (nothing is written) unless <paramref name="force"/> is set (the person chose to overwrite).
    /// A document that is not one or is beyond the limits answers a failure (or <see cref="OutcomeStatus.TooLarge"/>) and writes nothing.
    /// </summary>
    public static async Task<Outcome<SavedFile>> SaveAsync(AppDbContext db, long userId, long fileId, long expectedRevision, JsonNode? doc, bool force, CancellationToken ct = default)
    {
        for (var attempt = 0; ; attempt++)
        {
            var file = await DesignAccess.Files(db, userId).AsNoTracking().Where(f => f.Id == fileId)
                .Select(f => new { f.Id, f.ProjectId, f.Revision, f.Content }).FirstOrDefaultAsync(ct);
            if (file is null)
            {
                return Outcome<SavedFile>.Denied();
            }

            if (!force && file.Revision != expectedRevision)
            {
                return Outcome<SavedFile>.Stale(new SavedFile(file.Revision, null));
            }

            var checkedDoc = FileContent.Normalize(doc, await ImageService.IdsAsync(db, fileId, ct));
            if (!checkedDoc.Ok)
            {
                return checkedDoc.TooLarge ? Outcome<SavedFile>.Large(checkedDoc.Error!) : Outcome<SavedFile>.Fail(checkedDoc.Error!);
            }

            var revision = await WriteAsync(db, userId, file.Id, file.ProjectId, file.Revision, checkedDoc.Json!, FileSvg.Render(checkedDoc.Doc), ct);
            if (revision is null)
            {
                // somebody saved between the read and the write: a forced save tries again on the new state, an ordinary one is stale
                if (force && attempt < 3)
                {
                    continue;
                }

                var current = await db.Files.AsNoTracking().Where(f => f.Id == fileId).Select(f => f.Revision).FirstOrDefaultAsync(ct);
                return Outcome<SavedFile>.Stale(new SavedFile(current, null));
            }

            await VersionService.AutoAsync(db, userId, file.Id, file.Content, file.Revision, ct);
            return Outcome<SavedFile>.Success(new SavedFile(revision.Value, checkedDoc.Changed ? checkedDoc.Json : null));
        }
    }

    /// <summary>
    /// Writes a checked document as the new state of a file (the AI, an undo of the journal, a restored version): the revision goes up by one, the thumbnail is made again.
    /// The file must be one the person may change (the caller checked it). A tracked entity takes the new values as its current and original ones. False when somebody saved
    /// in between (the revision of <paramref name="file"/> is not the stored one any more).
    /// </summary>
    public static async Task<bool> StoreAsync(AppDbContext db, long userId, DesignFile file, string checkedJson, CancellationToken ct = default)
    {
        var revision = await WriteAsync(db, userId, file.Id, file.ProjectId, file.Revision, checkedJson, FileSvg.Render(checkedJson), ct);
        if (revision is null)
        {
            return false;
        }

        var entry = db.Entry(file);
        if (entry.State == EntityState.Detached)
        {
            file.Content = checkedJson;
            file.Revision = revision.Value;
            return true;
        }

        entry.Property(f => f.Content).CurrentValue = checkedJson;
        entry.Property(f => f.Content).OriginalValue = checkedJson;
        entry.Property(f => f.Revision).CurrentValue = revision.Value;
        entry.Property(f => f.Revision).OriginalValue = revision.Value;
        return true;
    }

    /// <summary>The conditional write (revision = the one read); the new revision, or null when another save came first.</summary>
    private static async Task<long?> WriteAsync(AppDbContext db, long userId, long fileId, long projectId, long revision, string json, string thumbnail, CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        var rows = await db.Files.Where(f => f.Id == fileId && f.Revision == revision)
            .ExecuteUpdateAsync(s => s
                .SetProperty(f => f.Content, json)
                .SetProperty(f => f.Revision, revision + 1)
                .SetProperty(f => f.ThumbnailSvg, thumbnail)
                .SetProperty(f => f.UpdateDate, now)
                .SetProperty(f => f.UpdateUserId, userId)
                .SetProperty(f => f.UpdateState, SoftEntity.Updated), ct);
        if (rows == 0)
        {
            return null;
        }

        // ExecuteUpdate passes AppDbContext.SaveChanges by: the audit columns are set here as it would set them
        await db.Projects.Where(p => p.Id == projectId).ExecuteUpdateAsync(s => s
            .SetProperty(p => p.UpdateDate, now)
            .SetProperty(p => p.UpdateUserId, userId)
            .SetProperty(p => p.UpdateState, SoftEntity.Updated), ct);
        return revision + 1;
    }
}
