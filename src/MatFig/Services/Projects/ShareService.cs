using System.Net.Mail;
using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Mail;
using QRCoder;

namespace MatFig.Services.Projects;

/// <summary>The addresses of a project as they are given out: the public address of the installation (<c>MAT_PUBLIC_URL</c>, else the stored one) or the one of the request.</summary>
public static class Links
{
    /// <summary>The base address (<c>https://room.example.com</c>, no slash at the end).</summary>
    public static async Task<string> BaseAsync(InstanceService instance, HttpRequest request)
    {
        var (_, publicUrl) = await instance.SettingsAsync();
        return publicUrl ?? $"{request.Scheme}://{request.Host}{request.PathBase}";
    }

    public static string Shared(string baseUrl, Guid token) => $"{baseUrl}/s/{token:D}";
}

/// <summary>What came of sending the link: how many mails went out.</summary>
public sealed record ShareMailOutcome(int Sent);

/// <summary>
/// The read-only link of a project: its QR code (<c>/s/&lt;token&gt;/qr.svg|png</c>, only while the link is on) and sending it by mail through MatSMTP
/// (only when MatSMTP is set up; the addresses are used for this mail only and kept nowhere).
/// </summary>
public static class ShareService
{
    public const int MaxAddresses = 50;
    public const int MessageMax = 1000;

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
        => await ProjectAccess.FindSharedAsync(db, token, http.RequestAborted) is null ? null : Links.Shared(await Links.BaseAsync(instance, http.Request), token);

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

    /// <summary>Puts a mail with the link into the queue for every address. Only the owner, only while the link is on.</summary>
    public static async Task<Outcome<ShareMailOutcome>> SendAsync(AppDbContext db, MailService mail, long userId, long projectId, string addresses, string? message, string link, string senderName, CancellationToken ct = default)
    {
        if (await ProjectAccess.FindOwnedAsync(db, userId, projectId, ct) is not { } project)
        {
            return Outcome<ShareMailOutcome>.Denied();
        }

        if (!mail.IsConfigured)
        {
            return Outcome<ShareMailOutcome>.Fail(Text.T("ShareMail.NoMail"));
        }

        if (!project.ShareEnabled)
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

        var subject = Text.T("ShareMail.Subject", senderName, project.Name);
        var body = Text.T("ShareMail.Body", senderName, project.Name, link) + (words.Length > 0 ? "\n\n" + words : string.Empty) + "\n\n— MatFig";
        foreach (var address in valid)
        {
            mail.Enqueue(new OutgoingMail(address, address, subject, body));
        }

        return Outcome<ShareMailOutcome>.Success(new ShareMailOutcome(valid.Count));
    }
}
