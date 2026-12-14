using System.Buffers.Binary;
using MatFig.Data;
using MatFig.Localization;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Designs;

/// <summary>One image of a file (without its bytes).</summary>
public sealed record ImageRow(long Id, string Name, string ContentType, int Width, int Height, int Size, DateTime CreateDate);

/// <summary>The bytes of an image and how to send them.</summary>
public sealed record ImageData(byte[] Bytes, string ContentType, string Name);

/// <summary>
/// The images placed in a design file (an image paint names one by its id). The type is decided by the magic bytes (PNG, JPEG, WebP, GIF; never SVG, which could carry
/// script), the size is read from the header: at most 15 MB and 8 000 px a side. The owner of the file reads them; a guest of the link only while the link is on, and only
/// the images of that file. Images no version and no current state uses any more are removed by the housekeeping.
/// </summary>
public static class ImageService
{
    public const int MaxBytes = 15 * 1024 * 1024;
    public const int MaxSide = 8000;
    public const int MaxPerFile = 500;

    public static async Task<IReadOnlyList<ImageRow>?> ListAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
    {
        if (!await DesignAccess.OwnsFileAsync(db, userId, fileId, ct))
        {
            return null;
        }

        return await db.Images.Where(i => i.FileId == fileId).OrderByDescending(i => i.Id)
            .Select(i => new ImageRow(i.Id, i.Name, i.ContentType, i.Width, i.Height, i.Size, i.CreateDate)).ToListAsync(ct);
    }

    /// <summary>The ids of the images of a file (the check of image paints). The caller has checked the access.</summary>
    public static async Task<IReadOnlySet<long>> IdsAsync(AppDbContext db, long fileId, CancellationToken ct = default)
        => (await db.Images.Where(i => i.FileId == fileId).Select(i => i.Id).ToListAsync(ct)).ToHashSet();

    public static async Task<Outcome<ImageRow>> UploadAsync(AppDbContext db, long userId, long fileId, string? name, byte[] bytes, CancellationToken ct = default)
    {
        if (!await DesignAccess.OwnsFileAsync(db, userId, fileId, ct))
        {
            return Outcome<ImageRow>.Denied();
        }

        if (bytes.Length == 0)
        {
            return Outcome<ImageRow>.Fail(Text.T("Images.Type"));
        }

        if (bytes.Length > MaxBytes)
        {
            return Outcome<ImageRow>.Large(Text.T("Images.TooLarge", MaxBytes / 1024 / 1024));
        }

        if (Inspect(bytes) is not { } info)
        {
            return Outcome<ImageRow>.Fail(Text.T("Images.Type"));
        }

        if (info.Width < 1 || info.Height < 1 || info.Width > MaxSide || info.Height > MaxSide)
        {
            return Outcome<ImageRow>.Fail(Text.T("Images.TooBig", MaxSide));
        }

        if (await db.Images.CountAsync(i => i.FileId == fileId, ct) >= MaxPerFile)
        {
            return Outcome<ImageRow>.Fail(Text.T("Images.TooMany", MaxPerFile));
        }

        var clean = FileContent.Clean(name ?? string.Empty, 200).Trim();
        var image = new DesignImage
        {
            FileId = fileId,
            Name = clean.Length > 0 ? clean : Text.T("Images.DefaultName"),
            ContentType = info.ContentType,
            Width = info.Width,
            Height = info.Height,
            Bytes = bytes,
            Size = bytes.Length,
            CreateUserId = userId,
        };
        db.Images.Add(image);
        await db.SaveChangesAsync(ct);
        return Outcome<ImageRow>.Success(new ImageRow(image.Id, image.Name, image.ContentType, image.Width, image.Height, image.Size, image.CreateDate));
    }

    /// <summary>The bytes for the owner of the file.</summary>
    public static Task<ImageData?> GetAsync(AppDbContext db, long userId, long imageId, CancellationToken ct = default)
    {
        var files = DesignAccess.Files(db, userId);
        return db.Images.Where(i => i.Id == imageId && files.Any(f => f.Id == i.FileId))
            .Select(i => new ImageData(i.Bytes, i.ContentType, i.Name)).FirstOrDefaultAsync(ct);
    }

    /// <summary>The bytes for a guest of the link: an image of that file, only while the link is on and not expired.</summary>
    public static async Task<ImageData?> GetSharedAsync(AppDbContext db, Guid token, long imageId, CancellationToken ct = default)
    {
        var file = await DesignAccess.FindSharedAsync(db, token, ct);
        if (file is null)
        {
            return null;
        }

        return await db.Images.Where(i => i.Id == imageId && i.FileId == file.Id).Select(i => new ImageData(i.Bytes, i.ContentType, i.Name)).FirstOrDefaultAsync(ct);
    }

    /// <summary>At most this many images are brought along by one paste from another file.</summary>
    public const int MaxImport = 100;

    /// <summary>
    /// Layers pasted from another file of the person bring their images along: copies of the named images (of files the person owns) in the target file.
    /// The map from the old ids to the new ones; an image that is not the person's, or that would exceed the limit of the file, is left out.
    /// </summary>
    public static async Task<Outcome<Dictionary<long, long>>> ImportAsync(AppDbContext db, long userId, long toFileId, IReadOnlyCollection<long> imageIds, CancellationToken ct = default)
    {
        if (!await DesignAccess.OwnsFileAsync(db, userId, toFileId, ct))
        {
            return Outcome<Dictionary<long, long>>.Denied();
        }

        var wanted = imageIds.Distinct().Take(MaxImport).ToList();
        var files = DesignAccess.Files(db, userId);
        var images = await db.Images.AsNoTracking().Where(i => wanted.Contains(i.Id) && files.Any(f => f.Id == i.FileId)).OrderBy(i => i.Id).ToListAsync(ct);
        var map = new Dictionary<long, long>();
        var room = MaxPerFile - await db.Images.CountAsync(i => i.FileId == toFileId, ct);
        var copies = new List<(long Old, DesignImage New)>();
        foreach (var image in images)
        {
            if (image.FileId == toFileId)
            {
                // already an image of this file
                map[image.Id] = image.Id;
                continue;
            }

            if (copies.Count >= room)
            {
                break;
            }

            copies.Add((image.Id, new DesignImage
            {
                FileId = toFileId,
                Name = image.Name,
                ContentType = image.ContentType,
                Width = image.Width,
                Height = image.Height,
                Bytes = image.Bytes,
                Size = image.Size,
                CreateUserId = userId,
            }));
        }

        db.Images.AddRange(copies.Select(c => c.New));
        await db.SaveChangesAsync(ct);
        foreach (var (old, copy) in copies)
        {
            map[old] = copy.Id;
        }

        return Outcome<Dictionary<long, long>>.Success(map);
    }

    /// <summary>Copies every image of a file to another file (a duplicate); the map from the old ids to the new ones.</summary>
    internal static async Task<Dictionary<long, long>> CopyAsync(AppDbContext db, long fromFileId, long toFileId, long userId, CancellationToken ct)
    {
        var map = new Dictionary<long, long>();
        var images = await db.Images.AsNoTracking().Where(i => i.FileId == fromFileId).OrderBy(i => i.Id).ToListAsync(ct);
        var copies = images.Select(i => (Old: i.Id, New: new DesignImage
        {
            FileId = toFileId,
            Name = i.Name,
            ContentType = i.ContentType,
            Width = i.Width,
            Height = i.Height,
            Bytes = i.Bytes,
            Size = i.Size,
            CreateUserId = userId,
        })).ToList();
        db.Images.AddRange(copies.Select(c => c.New));
        await db.SaveChangesAsync(ct);
        foreach (var (old, copy) in copies)
        {
            map[old] = copy.Id;
        }

        return map;
    }

    /// <summary>
    /// The housekeeping: removes the images no state of their file uses any more – neither the current document nor a version nor an entry of the journal –
    /// once they are older than a day (an image just uploaded may not be saved yet). Answers how many went.
    /// </summary>
    public static async Task<int> DeleteUnusedAsync(AppDbContext db, CancellationToken ct = default)
    {
        var limit = DateTime.UtcNow.AddDays(-1);
        var candidates = await db.Images.Where(i => i.CreateDate < limit).Select(i => new { i.Id, i.FileId }).ToListAsync(ct);
        var removed = 0;
        foreach (var group in candidates.GroupBy(c => c.FileId))
        {
            var used = new HashSet<long>();
            var file = await db.Files.IgnoreQueryFilters().Where(f => f.Id == group.Key).Select(f => f.Content).FirstOrDefaultAsync(ct);
            used.UnionWith(FileContent.ImageIds(FileContent.Parse(file)));
            foreach (var version in await db.Versions.Where(v => v.FileId == group.Key).Select(v => v.Content).ToListAsync(ct))
            {
                used.UnionWith(FileContent.ImageIds(FileContent.Parse(version)));
            }

            foreach (var entry in await db.Journals.Where(j => j.FileId == group.Key && j.UndoneDate == null).Select(j => j.Before).ToListAsync(ct))
            {
                used.UnionWith(FileContent.ImageIds(FileContent.Parse(entry)));
            }

            var unused = group.Select(g => g.Id).Where(id => !used.Contains(id)).ToList();
            if (unused.Count > 0)
            {
                removed += await db.Images.Where(i => unused.Contains(i.Id)).ExecuteDeleteAsync(ct);
            }
        }

        return removed;
    }

    // ---- the header of an image ------------------------------------------------------------------------------------------------

    public sealed record Info(string ContentType, int Width, int Height);

    /// <summary>The type and size of a PNG, JPEG, WebP or GIF from its first bytes; null for anything else (SVG included).</summary>
    public static Info? Inspect(ReadOnlySpan<byte> d)
    {
        // PNG: the signature, then the IHDR chunk with width and height (big endian)
        if (d.Length >= 24 && d[..8].SequenceEqual(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }) && d[12..16].SequenceEqual("IHDR"u8))
        {
            return new Info("image/png", (int)Math.Min(int.MaxValue, BinaryPrimitives.ReadUInt32BigEndian(d[16..])), (int)Math.Min(int.MaxValue, BinaryPrimitives.ReadUInt32BigEndian(d[20..])));
        }

        // GIF: GIF87a or GIF89a, then the logical screen size (little endian)
        if (d.Length >= 10 && (d[..6].SequenceEqual("GIF87a"u8) || d[..6].SequenceEqual("GIF89a"u8)))
        {
            return new Info("image/gif", BinaryPrimitives.ReadUInt16LittleEndian(d[6..]), BinaryPrimitives.ReadUInt16LittleEndian(d[8..]));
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
                if (marker is 0xD8 or 0x01 or 0xFF || marker is >= 0xD0 and <= 0xD7)
                {
                    i += marker == 0xFF ? 1 : 2;
                    continue;
                }

                var length = BinaryPrimitives.ReadUInt16BigEndian(d[(i + 2)..]);
                if (marker is >= 0xC0 and <= 0xCF and not 0xC4 and not 0xC8 and not 0xCC)
                {
                    return new Info("image/jpeg", BinaryPrimitives.ReadUInt16BigEndian(d[(i + 7)..]), BinaryPrimitives.ReadUInt16BigEndian(d[(i + 5)..]));
                }

                if (length < 2)
                {
                    return null;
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

            if (chunk.SequenceEqual("VP8L"u8))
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
