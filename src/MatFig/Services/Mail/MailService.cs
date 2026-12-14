using System.Threading.Channels;
using MailKit.Net.Smtp;
using MailKit.Security;
using MatPlatform;
using MimeKit;

namespace MatFig.Services.Mail;

/// <summary>One mail waiting to be sent.</summary>
public sealed record OutgoingMail(string To, string ToName, string Subject, string Text);

/// <summary>What became of mails handed to the queue.</summary>
public enum MailQueueResult
{
    Queued,

    /// <summary>The sender has sent as many as allowed in the last hour or day: nothing was queued.</summary>
    Quota,

    /// <summary>The queue has no room for all of them: nothing was queued (mails already waiting are never dropped).</summary>
    Busy,
}

/// <summary>
/// Mail goes through MatSMTP (the relay of the Mattiverse family) and only when the environment names it (<c>MATSMTP_HOST</c> and friends, <see cref="MatSmtpSettings"/>;
/// Mattiverse sets them). Without it MatFig sends nothing and everything that needs mail is hidden. Mail is queued and sent in the background, so a page never waits for
/// the mail server and a mail server that is down never breaks a page.
/// </summary>
public sealed class MailService(IConfiguration configuration, ILogger<MailService> logger) : BackgroundService
{
    private readonly MatSmtpSettings _smtp = MatSmtpSettings.From(configuration);
    private const int Capacity = 500;
    private readonly Channel<OutgoingMail> _queue = Channel.CreateBounded<OutgoingMail>(new BoundedChannelOptions(Capacity) { FullMode = BoundedChannelFullMode.Wait });
    private readonly Lock _gate = new();

    /// <summary>The mails each sender handed in recently (when, how many): the quota per hour and per day.</summary>
    private readonly Dictionary<long, Queue<(DateTime When, int Count)>> _sent = [];

    /// <summary>Is there a mail server (MatSMTP)?</summary>
    public bool IsConfigured => _smtp.IsConfigured;

    /// <summary>One sentence that says where the mail goes (never the password), or <c>null</c> without MatSMTP.</summary>
    public string? Describe(string language) => _smtp.Describe(language);

    /// <summary>
    /// Puts the mails of one sender into the queue, all or none: none when the sender would exceed <paramref name="perHour"/> or <paramref name="perDay"/> mails
    /// (the limits are the caller's, the business layer), none when the queue has no room for all of them. Without a mail server nothing happens.
    /// </summary>
    public MailQueueResult TryEnqueue(long senderId, IReadOnlyList<OutgoingMail> mails, int perHour, int perDay)
    {
        if (!IsConfigured || mails.Count == 0)
        {
            return MailQueueResult.Queued;
        }

        lock (_gate)
        {
            var now = DateTime.UtcNow;
            ForgetOld(now);
            var history = _sent.GetValueOrDefault(senderId);
            var lastDay = history?.Sum(h => h.Count) ?? 0;
            var lastHour = history?.Where(h => h.When > now.AddHours(-1)).Sum(h => h.Count) ?? 0;
            if (lastHour + mails.Count > perHour || lastDay + mails.Count > perDay)
            {
                return MailQueueResult.Quota;
            }

            if (_queue.Reader.Count + mails.Count > Capacity)
            {
                return MailQueueResult.Busy;
            }

            foreach (var mail in mails)
            {
                _queue.Writer.TryWrite(mail);
            }

            if (history is null)
            {
                _sent[senderId] = history = new Queue<(DateTime, int)>();
            }

            history.Enqueue((now, mails.Count));
            return MailQueueResult.Queued;
        }
    }

    /// <summary>Drops what is older than a day (the longest window), and senders with nothing left.</summary>
    private void ForgetOld(DateTime now)
    {
        var dayAgo = now.AddDays(-1);
        foreach (var (sender, history) in _sent.ToList())
        {
            while (history.Count > 0 && history.Peek().When <= dayAgo)
            {
                history.Dequeue();
            }

            if (history.Count == 0)
            {
                _sent.Remove(sender);
            }
        }
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await foreach (var mail in _queue.Reader.ReadAllAsync(stoppingToken))
        {
            try
            {
                await SendAsync(mail, stoppingToken);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogWarning(ex, "A mail to {To} could not be sent.", Redact(mail.To));
            }
        }
    }

    private async Task SendAsync(OutgoingMail mail, CancellationToken ct)
    {
        var message = new MimeMessage();
        message.From.Add(MailboxAddress.Parse(_smtp.FromAddress ?? $"matfig@{_smtp.Host}"));
        message.To.Add(new MailboxAddress(mail.ToName, mail.To));
        message.Subject = mail.Subject;
        message.Body = new TextPart("plain") { Text = mail.Text };

        using var client = new SmtpClient { Timeout = 15000 };
        var security = _smtp.UseTls ? SecureSocketOptions.SslOnConnect : _smtp.UseStartTls ? SecureSocketOptions.StartTls : SecureSocketOptions.None;
        await client.ConnectAsync(_smtp.Host!, _smtp.Port, security, ct);
        if (_smtp.HasCredentials)
        {
            await client.AuthenticateAsync(_smtp.Username!, _smtp.Password ?? string.Empty, ct);
        }

        await client.SendAsync(message, ct);
        await client.DisconnectAsync(true, ct);
    }

    private static string Redact(string address)
    {
        var at = address.IndexOf('@', StringComparison.Ordinal);
        return at > 1 ? $"{address[0]}***{address[at..]}" : "***";
    }
}
