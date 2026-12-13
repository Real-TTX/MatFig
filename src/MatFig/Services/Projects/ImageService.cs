using System.Buffers.Binary;
using MatFig.Data;
using MatFig.Localization;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Projects;

/// <summary>One picture in the gallery of a project (without its bytes).</summary>
public sealed record ImageRow(long Id, ProjectImageKind Kind, string Name, string ContentType, int Width, int Height, int Size, long? FloorId, DateTime CreateDate);

/// <summary>The bytes of a picture and how to send them.</summary>
public sealed record ImageData(byte[] Data, string ContentType, DateTime UpdateDate);

/// <summary>
/// The pictures of a project: renders of the 3D view and uploaded sketches. The type is decided by the magic bytes (PNG, JPEG, WebP; never SVG, which could carry script),
/// the size is read from the header, at most 15 MB and 8 000 px a side. The owner sees all of them; the link sees only renders, and only when the project shares its gallery.
/// </summary>
public static class ImageService
{
    public const int MaxBytes = 15 * 1024 * 1024;
    public const int MaxSide = 8000;
    public const int MaxPerProject = 200;

    public static async Task<IReadOnlyList<ImageRow>> ListAsync(AppDbContext db, long userId, long projectId, ProjectImageKind? kind = null, CancellationToken ct = default)
    {
        if (!await ProjectAccess.OwnsAsync(db, userId, projectId, ct))
        {
            return [];
        }

        return await Rows(db.ProjectImages.Where(i => i.ProjectId == projectId && (kind == null || i.Kind == kind))).ToListAsync(ct);
    }

    /// <summary>The renders a link may show (newest first); empty when the link is off or the gallery is not shared.</summary>
    public static async Task<IReadOnlyList<ImageRow>> SharedAsync(AppDbContext db, Project shared, CancellationToken ct = default)
        => shared.ShareGallery
            ? await Rows(db.ProjectImages.Where(i => i.ProjectId == shared.Id && i.Kind == ProjectImageKind.Render)).ToListAsync(ct)
            : [];

    private static IQueryable<ImageRow> Rows(IQueryable<ProjectImage> q)
        => q.OrderByDescending(i => i.Id).Select(i => new ImageRow(i.Id, i.Kind, i.Name, i.ContentType, i.Width, i.Height, i.Size, i.FloorId, i.CreateDate));

    /// <summary>The ids of the pictures of a project (the check of an underlay).</summary>
    public static async Task<IReadOnlySet<long>> IdsAsync(AppDbContext db, long projectId, CancellationToken ct = default)
        => (await db.ProjectImages.Where(i => i.ProjectId == projectId).Select(i => i.Id).ToListAsync(ct)).ToHashSet();

    public static async Task<Outcome<ImageRow>> UploadAsync(AppDbContext db, long userId, long projectId, long? floorId, ProjectImageKind kind, string? name, byte[] data, CancellationToken ct = default)
    {
        var project = await ProjectAccess.FindOwnedAsync(db, userId, projectId, ct);
        if (project is null || (floorId is { } f && !await db.Floors.AnyAsync(x => x.Id == f && x.ProjectId == projectId, ct)))
        {
            return Outcome<ImageRow>.Denied();
        }

        if (data.Length == 0 || data.Length > MaxBytes)
        {
            return Outcome<ImageRow>.Fail(Text.T("Images.TooLarge", MaxBytes / 1024 / 1024));
        }

        if (Inspect(data) is not { } info)
        {
            return Outcome<ImageRow>.Fail(Text.T("Images.Type"));
        }

        if (info.Width > MaxSide || info.Height > MaxSide || info.Width < 1 || info.Height < 1)
        {
            return Outcome<ImageRow>.Fail(Text.T("Images.TooBig", MaxSide));
        }

        if (await db.ProjectImages.CountAsync(i => i.ProjectId == projectId, ct) >= MaxPerProject)
        {
            return Outcome<ImageRow>.Fail(Text.T("Images.TooMany", MaxPerProject));
        }

        var clean = new string((name ?? string.Empty).Where(c => !char.IsControl(c)).ToArray()).Trim();
        if (clean.Length == 0)
        {
            clean = Text.T(kind == ProjectImageKind.Render ? "Images.RenderName" : "Images.SketchName", DateTime.UtcNow.ToString("yyyy-MM-dd HH:mm"));
        }

        var image = new ProjectImage
        {
            ProjectId = projectId,
            FloorId = floorId,
            Kind = kind,
            Name = clean.Length > 120 ? clean[..120] : clean,
            ContentType = info.ContentType,
            Width = info.Width,
            Height = info.Height,
            Size = data.Length,
            Data = data,
            CreateUserId = userId,
        };
        db.ProjectImages.Add(image);
        project.UpdateDate = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        return Outcome<ImageRow>.Success(new ImageRow(image.Id, image.Kind, image.Name, image.ContentType, image.Width, image.Height, image.Size, image.FloorId, image.CreateDate));
    }

    /// <summary>The bytes for the owner.</summary>
    public static async Task<ImageData?> GetAsync(AppDbContext db, long userId, long imageId, CancellationToken ct = default)
        => await db.ProjectImages.Where(i => i.Id == imageId && i.Project!.OwnerId == userId && i.Project.UpdateState != SoftEntity.Deleted)
            .Select(i => new ImageData(i.Data, i.ContentType, i.UpdateDate)).FirstOrDefaultAsync(ct);

    /// <summary>The bytes for a link: a render of this project, or its cover, only while the link is on and the gallery shared (the cover always).</summary>
    public static async Task<ImageData?> GetSharedAsync(AppDbContext db, Guid token, long imageId, CancellationToken ct = default)
    {
        var project = await ProjectAccess.FindSharedAsync(db, token, ct);
        if (project is null || (!project.ShareGallery && project.CoverImageId != imageId))
        {
            return null;
        }

        return await db.ProjectImages.Where(i => i.Id == imageId && i.ProjectId == project.Id && i.Kind == ProjectImageKind.Render)
            .Select(i => new ImageData(i.Data, i.ContentType, i.UpdateDate)).FirstOrDefaultAsync(ct);
    }

    public static async Task<Outcome<bool>> RenameAsync(AppDbContext db, long userId, long imageId, string name, CancellationToken ct = default)
    {
        var image = await db.ProjectImages.FirstOrDefaultAsync(i => i.Id == imageId && i.Project!.OwnerId == userId, ct);
        if (image is null)
        {
            return Outcome<bool>.Denied();
        }

        var clean = new string(name.Where(c => !char.IsControl(c)).ToArray()).Trim();
        if (clean.Length == 0)
        {
            return Outcome<bool>.Fail(Text.T("Common.Validation.Required"), "Name");
        }

        image.Name = clean.Length > 120 ? clean[..120] : clean;
        await db.SaveChangesAsync(ct);
        return Outcome<bool>.Success(true);
    }

    /// <summary>Removes a picture; an underlay that showed it stays in the plan and draws nothing (the next save drops it).</summary>
    public static async Task<Outcome<bool>> DeleteAsync(AppDbContext db, long userId, long imageId, CancellationToken ct = default)
    {
        var image = await db.ProjectImages.Include(i => i.Project).FirstOrDefaultAsync(i => i.Id == imageId && i.Project!.OwnerId == userId, ct);
        if (image is null)
        {
            return Outcome<bool>.Denied();
        }

        if (image.Project!.CoverImageId == imageId)
        {
            image.Project.CoverImageId = null;
        }

        db.ProjectImages.Remove(image);
        await db.SaveChangesAsync(ct);
        return Outcome<bool>.Success(true);
    }

    /// <summary>Makes a render the cover of its project (null: the plan of the first floor again).</summary>
    public static async Task<Outcome<bool>> SetCoverAsync(AppDbContext db, long userId, long projectId, long? imageId, CancellationToken ct = default)
    {
        var project = await ProjectAccess.FindOwnedAsync(db, userId, projectId, ct);
        if (project is null || (imageId is { } id && !await db.ProjectImages.AnyAsync(i => i.Id == id && i.ProjectId == projectId && i.Kind == ProjectImageKind.Render, ct)))
        {
            return Outcome<bool>.Denied();
        }

        project.CoverImageId = imageId;
        await db.SaveChangesAsync(ct);
        return Outcome<bool>.Success(true);
    }

    // ---- the header of a picture ------------------------------------------------------------------------------------------------

    public sealed record Info(string ContentType, int Width, int Height);

    /// <summary>The type and size of a PNG, JPEG or WebP from its first bytes; null for anything else.</summary>
    public static Info? Inspect(ReadOnlySpan<byte> d)
    {
        // PNG: signature, then the IHDR chunk with width and height (big endian)
        if (d.Length >= 24 && d[..8].SequenceEqual(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }))
        {
            return new Info("image/png", (int)BinaryPrimitives.ReadUInt32BigEndian(d[16..]), (int)BinaryPrimitives.ReadUInt32BigEndian(d[20..]));
        }

        // JPEG: walk the segments to the first start of frame
        if (d.Length >= 4 && d[0] == 0xFF && d[1] == 0xD8)
        {
            var i = 2;
            while (i + 9 < d.Length)
            {
                if (d[i] != 0xFF)
                {
                    i++;
                    continue;
                }

                var marker = d[i + 1];
                if (marker is 0xD8 or 0x01 || marker is >= 0xD0 and <= 0xD7)
                {
                    i += 2;
                    continue;
                }

                var length = BinaryPrimitives.ReadUInt16BigEndian(d[(i + 2)..]);
                if (marker is >= 0xC0 and <= 0xCF and not 0xC4 and not 0xC8 and not 0xCC)
                {
                    return new Info("image/jpeg", BinaryPrimitives.ReadUInt16BigEndian(d[(i + 7)..]), BinaryPrimitives.ReadUInt16BigEndian(d[(i + 5)..]));
                }

                i += 2 + length;
            }

            return null;
        }

        // WebP: RIFF....WEBP, then VP8 (lossy), VP8L (lossless) or VP8X (extended)
        if (d.Length >= 30 && d[..4].SequenceEqual("RIFF"u8) && d[8..12].SequenceEqual("WEBP"u8))
        {
            var chunk = d[12..16];
            if (chunk.SequenceEqual("VP8 "u8))
            {
                return new Info("image/webp", BinaryPrimitives.ReadUInt16LittleEndian(d[26..]) & 0x3FFF, BinaryPrimitives.ReadUInt16LittleEndian(d[28..]) & 0x3FFF);
            }

            if (chunk.SequenceEqual("VP8L"u8) && d.Length >= 25)
            {
                var bits = BinaryPrimitives.ReadUInt32LittleEndian(d[21..]);
                return new Info("image/webp", (int)(bits & 0x3FFF) + 1, (int)((bits >> 14) & 0x3FFF) + 1);
            }

            if (chunk.SequenceEqual("VP8X"u8))
            {
                return new Info("image/webp", (d[24] | d[25] << 8 | d[26] << 16) + 1, (d[27] | d[28] << 8 | d[29] << 16) + 1);
            }
        }

        return null;
    }
}
