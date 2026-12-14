using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Localization;
using Microsoft.EntityFrameworkCore;

namespace MatFig.Services.Designs;

/// <summary>A file as it is downloaded: the name of the download and its bytes.</summary>
public sealed record FileDownload(string FileName, string ContentType, byte[] Bytes);

/// <summary>What an import brought: the new file, and how many pictures came along or were left out (not a picture, too large, too many).</summary>
public sealed record ImportOutcome(DesignFile File, int Images, int SkippedImages);

/// <summary>
/// A design file as one JSON file and back (docs/SERVER.md "Export and import"): <c>&lt;name&gt;.matfig.json</c> holds the document and the pictures it uses
/// (<c>{ format: "matfig", version: 1, name, exported, doc, images: [{ id, name, contentType, data (base64) }] }</c>). An import takes that file or a bare document
/// (an object with <c>pages</c>), makes a new file in a project of the person, adds the pictures (checked like an upload) and puts the document through
/// <see cref="FileContent.Normalize(JsonNode?, IReadOnlySet{long}?)"/> with the new ids of the pictures. The design tokens of the styles are <see cref="TokenExport"/>.
/// Owner only.
/// </summary>
public static class FileTransfer
{
    public const string Format = "matfig";
    public const int Version = 1;

    /// <summary>The largest import (the document of 16 MB and its pictures in base64).</summary>
    public const long MaxImportBytes = 100L * 1024 * 1024;

    /// <summary>The file as <c>.matfig.json</c> with the pictures it uses; null when the person may not see it.</summary>
    public static async Task<FileDownload?> ExportAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
    {
        var file = await FileService.GetAsync(db, userId, fileId, ct);
        if (file is null)
        {
            return null;
        }

        var doc = FileContent.Parse(file.Content);
        var used = FileContent.ImageIds(doc);
        var images = used.Count == 0
            ? []
            : await db.Images.AsNoTracking().Where(i => i.FileId == fileId && used.Contains(i.Id)).OrderBy(i => i.Id)
                .Select(i => new { i.Id, i.Name, i.ContentType, i.Bytes }).ToListAsync(ct);

        using var stream = new MemoryStream();
        await using (var w = new Utf8JsonWriter(stream, new JsonWriterOptions { Indented = false, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping }))
        {
            w.WriteStartObject();
            w.WriteString("format", Format);
            w.WriteNumber("version", Version);
            w.WriteString("name", file.Name);
            w.WriteString("exported", DateTime.UtcNow);
            w.WriteString("app", $"MatFig {AppInfo.Version}");
            w.WritePropertyName("doc");
            w.WriteRawValue(file.Content, skipInputValidation: true);
            w.WriteStartArray("images");
            foreach (var i in images)
            {
                w.WriteStartObject();
                w.WriteNumber("id", i.Id);
                w.WriteString("name", i.Name);
                w.WriteString("contentType", i.ContentType);
                w.WriteBase64String("data", i.Bytes);
                w.WriteEndObject();
            }

            w.WriteEndArray();
            w.WriteEndObject();
        }

        return new FileDownload($"{SafeFileName(file.Name)}.matfig.json", "application/json", stream.ToArray());
    }

    /// <summary>The design tokens of the styles of a file (<see cref="TokenExport.Formats"/>); null when the person may not see it.</summary>
    public static async Task<FileDownload?> TokensAsync(AppDbContext db, long userId, long fileId, string format, CancellationToken ct = default)
    {
        var file = await FileService.GetAsync(db, userId, fileId, ct);
        if (file is null)
        {
            return null;
        }

        format = TokenExport.Formats.Contains(format) ? format : TokenExport.Css;
        var text = TokenExport.Build(FileContent.Parse(file.Content), format, file.Name);
        return new FileDownload(TokenExport.FileName(format), TokenExport.ContentType(format), Encoding.UTF8.GetBytes(text));
    }

    /// <summary>
    /// A new file in a project of the person from an exported file (or a bare document). <paramref name="fileName"/> is the name of the upload (the name of the file
    /// when the JSON names none). Refused as a whole when the JSON is not a design or beyond the limits; a picture that is not one (or too large) is left out.
    /// </summary>
    public static async Task<Outcome<ImportOutcome>> ImportAsync(AppDbContext db, long userId, long projectId, Stream json, string? fileName, CancellationToken ct = default)
    {
        var project = await DesignAccess.FindProjectAsync(db, userId, projectId, ct);
        if (project is null)
        {
            return Outcome<ImportOutcome>.Denied();
        }

        JsonNode? root;
        try
        {
            root = await JsonNode.ParseAsync(json, documentOptions: FileContent.ReadOptions, cancellationToken: ct);
        }
        catch (JsonException)
        {
            return Outcome<ImportOutcome>.Fail(Text.T("Import.NotJson"), "Upload");
        }

        if (root is not JsonObject top)
        {
            return Outcome<ImportOutcome>.Fail(Text.T("Import.NotDesign"), "Upload");
        }

        // the exported file, or a bare document
        var wrapped = top["doc"] is JsonObject;
        var doc = wrapped ? (JsonObject)top["doc"]! : top;
        if (doc["pages"] is not JsonArray)
        {
            return Outcome<ImportOutcome>.Fail(Text.T("Import.NotDesign"), "Upload");
        }

        if (wrapped && FileContent.Str(top["format"]) is { } format && format != Format)
        {
            return Outcome<ImportOutcome>.Fail(Text.T("Import.NotDesign"), "Upload");
        }

        var pictures = wrapped ? (top["images"] as JsonArray ?? []).OfType<JsonObject>().ToList() : [];
        var oldIds = pictures.Select(p => FileContent.Long(p["id"])).OfType<long>().ToHashSet();

        // the document is checked before anything is written (with the pictures it brings), so a refused one leaves nothing behind
        var first = FileContent.Normalize(doc, oldIds);
        if (!first.Ok)
        {
            return first.TooLarge ? Outcome<ImportOutcome>.Large(first.Error!) : Outcome<ImportOutcome>.Fail(first.Error!, "Upload");
        }

        var name = FileContent.Clean(FileContent.Str(top["name"]) ?? NameOf(fileName), FileService.NameMax).Trim();
        if (name.Length == 0)
        {
            name = Text.T("Import.DefaultName");
        }

        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var file = new DesignFile
        {
            ProjectId = projectId,
            Name = name,
            Content = first.Json!,
            ThumbnailSvg = FileSvg.Render(first.Doc),
            CreateUserId = userId,
        };
        db.Files.Add(file);
        project.UpdateDate = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);

        var map = new Dictionary<long, long>();
        var skipped = 0;
        foreach (var picture in pictures)
        {
            if (FileContent.Long(picture["id"]) is not { } oldId || map.ContainsKey(oldId))
            {
                skipped++;
                continue;
            }

            byte[] bytes;
            try
            {
                bytes = Convert.FromBase64String(FileContent.Str(picture["data"]) ?? string.Empty);
            }
            catch (FormatException)
            {
                skipped++;
                continue;
            }

            var uploaded = await ImageService.UploadAsync(db, userId, file.Id, FileContent.Str(picture["name"]), bytes, ct);
            if (uploaded.Ok)
            {
                map[oldId] = uploaded.Value!.Id;
            }
            else
            {
                skipped++;
            }
        }

        // the document with the ids of the new pictures; a paint of a picture that did not come along goes
        var final = first.Doc!.DeepClone();
        FileContent.RemapImages(final, map);
        var checkedDoc = FileContent.Normalize(final, map.Values.ToHashSet());
        if (!checkedDoc.Ok)
        {
            await tx.RollbackAsync(ct);
            return checkedDoc.TooLarge ? Outcome<ImportOutcome>.Large(checkedDoc.Error!) : Outcome<ImportOutcome>.Fail(checkedDoc.Error!, "Upload");
        }

        file.Content = checkedDoc.Json!;
        file.ThumbnailSvg = FileSvg.Render(checkedDoc.Doc);
        await db.SaveChangesAsync(ct);
        await tx.CommitAsync(ct);
        return Outcome<ImportOutcome>.Success(new ImportOutcome(file, map.Count, skipped));
    }

    /// <summary>The name of a file without the endings of an export (<c>Orbit.matfig.json</c> → <c>Orbit</c>).</summary>
    private static string NameOf(string? fileName)
    {
        var name = Path.GetFileName(fileName ?? string.Empty);
        foreach (var ending in new[] { ".json", ".matfig" })
        {
            if (name.EndsWith(ending, StringComparison.OrdinalIgnoreCase))
            {
                name = name[..^ending.Length];
            }
        }

        return name;
    }

    /// <summary>A name that works as the name of a downloaded file on every system.</summary>
    public static string SafeFileName(string name)
    {
        var invalid = Path.GetInvalidFileNameChars().Concat(['/', '\\', ':', '*', '?', '"', '<', '>', '|']).ToHashSet();
        var clean = new string(name.Select(c => invalid.Contains(c) || char.IsControl(c) ? '-' : c).ToArray()).Trim(' ', '.', '-');
        if (clean.Length > 80)
        {
            clean = clean[..80].Trim();
        }

        return clean.Length == 0 ? "design" : clean;
    }
}
