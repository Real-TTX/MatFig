using MatFig.Data;
using MatFig.Localization;
using MatFig.Services.Designs;
using MatFig.Services.Mail;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging.Abstractions;

namespace MatFig.Tests;

/// <summary>The queue of mails: a quota per sender (the relay is the installation's), all or nothing, and mails already waiting are never dropped.</summary>
public sealed class MailQueueTests
{
    private static MailService Service() => new(
        new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?> { ["MATSMTP_HOST"] = "127.0.0.1", ["MATSMTP_PORT"] = "1" }).Build(),
        NullLogger<MailService>.Instance);

    private static List<OutgoingMail> Mails(int count) => [.. Enumerable.Range(0, count).Select(i => new OutgoingMail($"a{i}@example.com", "A", "S", "T"))];

    [Fact]
    public void A_sender_gets_a_quota_per_hour_and_others_are_not_affected()
    {
        var mail = Service();
        Assert.Equal(MailQueueResult.Queued, mail.TryEnqueue(1, Mails(50), ShareService.MailsPerHour, ShareService.MailsPerDay));
        Assert.Equal(MailQueueResult.Queued, mail.TryEnqueue(1, Mails(50), ShareService.MailsPerHour, ShareService.MailsPerDay));
        Assert.Equal(MailQueueResult.Quota, mail.TryEnqueue(1, Mails(1), ShareService.MailsPerHour, ShareService.MailsPerDay));
        Assert.Equal(MailQueueResult.Queued, mail.TryEnqueue(2, Mails(50), ShareService.MailsPerHour, ShareService.MailsPerDay));
    }

    [Fact]
    public void A_full_queue_refuses_new_mails_instead_of_dropping_waiting_ones()
    {
        var mail = Service();
        for (var sender = 0; sender < 5; sender++)
        {
            Assert.Equal(MailQueueResult.Queued, mail.TryEnqueue(sender, Mails(100), 1000, 1000));
        }

        Assert.Equal(MailQueueResult.Busy, mail.TryEnqueue(99, Mails(1), 1000, 1000));
    }

    [Theory]
    [InlineData(true, true, true, true)]
    [InlineData(true, false, true, false)]
    [InlineData(false, true, false, true)]
    [InlineData(false, false, false, false)]
    public void The_mail_with_the_link_promises_only_what_the_link_offers(bool prototype, bool inspect, bool mentionsPrototype, bool mentionsCode)
    {
        var file = new DesignFile { Name = "Lumio", SharePrototype = prototype, ShareInspect = inspect };
        var body = Languages.In("en", () => ShareService.BodyOf(file, "Ada", "https://fig.example.com/s/x"));
        Assert.StartsWith("Ada shares the design \"Lumio\" with you.", body, StringComparison.Ordinal);
        Assert.EndsWith("https://fig.example.com/s/x", body, StringComparison.Ordinal);
        Assert.Equal(mentionsPrototype, body.Contains("prototype", StringComparison.Ordinal));
        Assert.Equal(mentionsCode, body.Contains("code", StringComparison.Ordinal));
    }
}
