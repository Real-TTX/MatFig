using System.Net.Mail;
using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Mail;
using QRCoder;

namespace MatFig.Services.Designs;

/// <summary>The addresses as they are given out: the public address of the installation (<c>MAT_PUBLIC_URL</c>, else the stored one) or the one of the request.</summary>
public static class Links
{
    /// <summary>The base address (<c>https://fig.example.com</c>, no slash at the end).</summary>
    public static async Task<string> BaseAsync(InstanceService instance, HttpRequest request)
    {
        var (_, publicUrl) = await instance.SettingsAsync();
        return publicUrl ?? $"{request.Scheme}://{request.Host}{request.PathBase}";
    }

    /// <summary>The link of a file for a client.</summary>
    public static string Shared(string baseUrl, Guid token) => $"{baseUrl}/s/{token:D}";
}

/// <summary>The settings of the link of a file as they come from the page (not yet checked). <see cref="Expires"/> is a moment in UTC; null = never.</summary>
public sealed record ShareSettings(bool On, bool Inspect, bool Comments, bool Export, bool Prototype, DateTime? Expires);

/// <summary>The link of a file as its Share tab shows it.</summary>
public sealed record ShareState(long FileId, string FileName, Guid Token, bool On, bool Inspect, bool Comments, bool Export, bool Prototype, DateTime? Expires)
{
    /// <summary>On, but past its expiry: it does not work.</summary>
    public bool Expired => On && Expires is { } e && e <= DateTime.UtcNow;

    /// <summary>Whether the link works right now.</summary>
    public bool Works => On && !Expired;
}

/// <summary>What a guest of the link gets: the name, the document and what the owner shares.</summary>
public sealed record SharedFile(long Id, string Name, long Revision, string Content, bool Inspect, bool Comments, bool Export, bool Prototype, DateTime UpdateDate);

/// <summary>What came of sending the link: how many mails went out.</summary>
public sealed record ShareMailOutcome(int Sent);

/// <summary>
/// The link of a design file for a client (<c>/s/&lt;token&gt;</c>): switched on and off, what it shows (inspect, comments, export of assets, the prototype), when it expires,
/// a new token (the old link dies), its QR code (<c>/s/&lt;token&gt;/qr.svg|png</c>, only while it works) and sending it by mail through MatSMTP (only when MatSMTP is set up;
/// the addresses are used for this mail only and kept nowhere). Owner only, except what a guest reads through the token.
/// </summary>
public static class ShareService
{
    public const int MaxAddresses = 50;

    /// <summary>How many mails with a link one person may send: the relay is the installation's, and its reputation is everybody's.</summary>
    public const int MailsPerHour = 100;

    public const int MailsPerDay = 300;
    public const int MessageMax = 1000;

    public static async Task<ShareState?> GetAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
        => await FileService.GetAsync(db, userId, fileId, ct) is { } file ? StateOf(file) : null;

    public static async Task<Outcome<ShareState>> UpdateAsync(AppDbContext db, long userId, long fileId, ShareSettings settings, CancellationToken ct = default)
    {
        var file = await DesignAccess.FindFileAsync(db, userId, fileId, ct);
        if (file is null)
        {
            return Outcome<ShareState>.Denied();
        }

        var expires = settings.Expires is { } e ? DateTime.SpecifyKind(e, DateTimeKind.Utc) : (DateTime?)null;
        if (expires is { } when && when <= DateTime.UtcNow && (file.ShareExpires != expires))
        {
            return Outcome<ShareState>.Fail(Text.T("Share.Expires.Past"), "Expires");
        }

        file.ShareOn = settings.On;
        file.ShareInspect = settings.Inspect;
        file.ShareComments = settings.Comments;
        file.ShareExport = settings.Export;
        file.SharePrototype = settings.Prototype;
        file.ShareExpires = expires;
        await db.SaveChangesAsync(ct);
        return Outcome<ShareState>.Success(StateOf(file));
    }

    /// <summary>A new token: the old link stops working at once.</summary>
    public static async Task<Outcome<ShareState>> NewTokenAsync(AppDbContext db, long userId, long fileId, CancellationToken ct = default)
    {
        var file = await DesignAccess.FindFileAsync(db, userId, fileId, ct);
        if (file is null)
        {
            return Outcome<ShareState>.Denied();
        }

        file.Token = Guid.NewGuid();
        await db.SaveChangesAsync(ct);
        return Outcome<ShareState>.Success(StateOf(file));
    }

    /// <summary>The file of a link for a guest: only while it is on and not expired.</summary>
    public static async Task<SharedFile?> SharedAsync(AppDbContext db, Guid token, CancellationToken ct = default)
        => await DesignAccess.FindSharedAsync(db, token, ct) is { } f
            ? new SharedFile(f.Id, f.Name, f.Revision, f.Content, f.ShareInspect, f.ShareComments, f.ShareExport, f.SharePrototype, f.UpdateDate)
            : null;

    /// <summary>The thumbnail of a link (its preview in a chat or a mail).</summary>
    public static async Task<string?> SharedThumbnailAsync(AppDbContext db, Guid token, CancellationToken ct = default)
        => await DesignAccess.FindSharedAsync(db, token, ct) is { } f ? f.ThumbnailSvg ?? FileSvg.Render(f.Content) : null;

    private static ShareState StateOf(DesignFile f) => new(f.Id, f.Name, f.Token, f.ShareOn, f.ShareInspect, f.ShareComments, f.ShareExport, f.SharePrototype, f.ShareExpires);

    public static void MapShareEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/s/{token:guid}/qr.svg", async (Guid token, HttpContext http, AppDbContext db, InstanceService instance) =>
        {
            if (await LinkOfAsync(token, http, db, instance) is not { } link)
            {
                return Results.NotFound();
            }

            using var generator = new QRCodeGenerator();
            using var data = generator.CreateQrCode(link, QRCodeGenerator.ECCLevel.M);
            http.Response.Headers.CacheControl = "private,max-age=300";
            http.Response.Headers.ContentSecurityPolicy = "default-src 'none'; style-src 'none'";
            return Results.Text(new SvgQRCode(data).GetGraphic(8, "#000000", "#ffffff", drawQuietZones: true), "image/svg+xml");
        }).AllowAnonymous();

        app.MapGet("/s/{token:guid}/qr.png", async (Guid token, HttpContext http, AppDbContext db, InstanceService instance) =>
        {
            if (await LinkOfAsync(token, http, db, instance) is not { } link)
            {
                return Results.NotFound();
            }

            using var generator = new QRCodeGenerator();
            using var data = generator.CreateQrCode(link, QRCodeGenerator.ECCLevel.M);
            http.Response.Headers.CacheControl = "private,max-age=300";
            return Results.File(new PngByteQRCode(data).GetGraphic(16), "image/png", "matfig-qr.png");
        }).AllowAnonymous();
    }

    private static async Task<string?> LinkOfAsync(Guid token, HttpContext http, AppDbContext db, InstanceService instance)
        => await DesignAccess.FindSharedAsync(db, token, http.RequestAborted) is null ? null : Links.Shared(await Links.BaseAsync(instance, http.Request), token);

    /// <summary>The addresses of a text (one per line, or separated by commas, semicolons or spaces), each once.</summary>
    public static (List<string> Valid, List<string> Invalid) Parse(string text)
    {
        var valid = new List<string>();
        var invalid = new List<string>();
        foreach (var part in text.Split([',', ';', ' ', '\n', '\r', '\t'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
        {
            if (MailAddress.TryCreate(part, out var address) && address.Address.Contains('.', StringComparison.Ordinal) && address.Address == part)
            {
                if (!valid.Contains(address.Address, StringComparer.OrdinalIgnoreCase))
                {
                    valid.Add(address.Address);
                }
            }
            else
            {
                invalid.Add(part);
            }
        }

        return (valid, invalid);
    }

    /// <summary>The text of the mail with the link: it promises only what the link offers (the prototype, sizes and code: the options of the link).</summary>
    public static string BodyOf(DesignFile file, string senderName, string link) => (file.SharePrototype, file.ShareInspect) switch
    {
        (true, true) => Text.T("ShareMail.Body", senderName, file.Name, link),
        (true, false) => Text.T("ShareMail.Body.Prototype", senderName, file.Name, link),
        (false, true) => Text.T("ShareMail.Body.Inspect", senderName, file.Name, link),
        _ => Text.T("ShareMail.Body.View", senderName, file.Name, link),
    };

    /// <summary>Puts a mail with the link into the queue for every address. Only the owner, only while the link works.</summary>
    public static async Task<Outcome<ShareMailOutcome>> SendAsync(AppDbContext db, MailService mail, long userId, long fileId, string addresses, string? message, string link, string senderName, CancellationToken ct = default)
    {
        if (await FileService.GetAsync(db, userId, fileId, ct) is not { } file)
        {
            return Outcome<ShareMailOutcome>.Denied();
        }

        if (!mail.IsConfigured)
        {
            return Outcome<ShareMailOutcome>.Fail(Text.T("ShareMail.NoMail"));
        }

        if (!DesignAccess.IsShared(file))
        {
            return Outcome<ShareMailOutcome>.Fail(Text.T("ShareMail.Off"), "Addresses");
        }

        var (valid, invalid) = Parse(addresses);
        if (invalid.Count > 0)
        {
            return Outcome<ShareMailOutcome>.Fail(Text.T("ShareMail.Invalid", string.Join(", ", invalid.Take(5))), "Addresses");
        }

        if (valid.Count == 0)
        {
            return Outcome<ShareMailOutcome>.Fail(Text.T("ShareMail.None"), "Addresses");
        }

        if (valid.Count > MaxAddresses)
        {
            return Outcome<ShareMailOutcome>.Fail(Text.T("ShareMail.TooMany", MaxAddresses), "Addresses");
        }

        var words = (message ?? string.Empty).Trim();
        if (words.Length > MessageMax)
        {
            return Outcome<ShareMailOutcome>.Fail(Text.T("Common.TooLong", MessageMax), "Message");
        }

        var subject = Text.T("ShareMail.Subject", senderName, file.Name);
        var body = BodyOf(file, senderName, link) + (words.Length > 0 ? "\n\n" + words : string.Empty) + "\n\n— MatFig";
        var mails = valid.Select(address => new OutgoingMail(address, address, subject, body)).ToList();
        return mail.TryEnqueue(userId, mails, MailsPerHour, MailsPerDay) switch
        {
            MailQueueResult.Quota => Outcome<ShareMailOutcome>.Fail(Text.T("ShareMail.Quota", MailsPerHour, MailsPerDay), "Addresses"),
            MailQueueResult.Busy => Outcome<ShareMailOutcome>.Fail(Text.T("ShareMail.Busy"), "Addresses"),
            _ => Outcome<ShareMailOutcome>.Success(new ShareMailOutcome(valid.Count)),
        };
    }
}
