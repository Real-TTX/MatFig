using MatFig.Data;
using MatFig.Localization;
using MatFig.Services;
using MatFig.Services.Designs;
using MatFig.Services.Mail;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Files;

/// <summary>
/// The tab Share of a design file: the link for a client on or off, what it offers (inspect with sizes, distances and code; comments; the export of assets; the prototype),
/// until when it works, its address (copy, the share sheet of the device), the QR code (SVG and PNG), a mail through MatSMTP and a new link (the old one stops at once).
/// </summary>
public sealed class ShareModel(AppDbContext db, InstanceService instance, MailService mail) : AppPageModel
{
    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    [BindProperty]
    public bool On { get; set; }

    [BindProperty]
    public bool Inspect { get; set; } = true;

    [BindProperty]
    public bool Comments { get; set; } = true;

    [BindProperty]
    public bool Export { get; set; } = true;

    [BindProperty]
    public bool Prototype { get; set; } = true;

    /// <summary>The last day the link works (in the time zone of the person), empty = for good.</summary>
    [BindProperty]
    public string Expires { get; set; } = string.Empty;

    [BindProperty]
    public string Addresses { get; set; } = string.Empty;

    [BindProperty]
    public string Message { get; set; } = string.Empty;

    public FileHeader Head { get; private set; } = null!;

    public ShareState State { get; private set; } = null!;

    public string Link { get; private set; } = string.Empty;

    public bool MailAvailable => mail.IsConfigured;

    /// <summary>The form that failed (settings or mail): the page opens it with its messages.</summary>
    public string? Failed { get; private set; }

    public string Zone => Me.TimeZone;

    public async Task<IActionResult> OnGetAsync()
    {
        if (!await LoadAsync())
        {
            return NotFound();
        }

        (On, Inspect, Comments, Export, Prototype) = (State.On, State.Inspect, State.Comments, State.Export, State.Prototype);
        Expires = LastDay(State.Expires);
        return Page();
    }

    public async Task<IActionResult> OnPostSettingsAsync()
    {
        DateTime? expires = null;
        if (!string.IsNullOrWhiteSpace(Expires))
        {
            if (Dates.ParseIso(Expires) is not { } day)
            {
                return await FailAsync("settings", "Expires", Text.T("Share.Expires.Invalid"));
            }

            // the link works through the whole of the chosen day, in the zone of the person
            expires = Dates.ToUtc(day.AddDays(1), TimeOnly.MinValue, Zone);
        }

        var result = await ShareService.UpdateAsync(db, UserId, Id, new ShareSettings(On, Inspect, Comments, Export, Prototype, expires), HttpContext.RequestAborted);
        if (result.NotAllowed)
        {
            return NotFound();
        }

        if (!result.Ok)
        {
            return await FailAsync("settings", result.Field ?? string.Empty, result.Error!);
        }

        Flash(Text.T(result.Value!.Works ? "Share.SavedOn" : "Share.SavedOff"));
        return LocalRedirect($"/Files/{Id}/Share");
    }

    public async Task<IActionResult> OnPostRenewAsync()
    {
        var result = await ShareService.NewTokenAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (!result.Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Share.Renewed"));
        return LocalRedirect($"/Files/{Id}/Share");
    }

    public async Task<IActionResult> OnPostMailAsync()
    {
        if (!await LoadAsync())
        {
            return NotFound();
        }

        var result = await ShareService.SendAsync(db, mail, UserId, Id, Addresses, Message, Link, Me.DisplayName, HttpContext.RequestAborted);
        if (result.NotAllowed)
        {
            return NotFound();
        }

        if (!result.Ok)
        {
            return await FailAsync("mail", result.Field ?? string.Empty, result.Error!);
        }

        Flash(Text.T(result.Value!.Sent == 1 ? "ShareMail.SentOne" : "ShareMail.SentMany", result.Value.Sent));
        return LocalRedirect($"/Files/{Id}/Share");
    }

    /// <summary>The text of the state of the link: on, off, or past its last day.</summary>
    public string StateText => State.Works
        ? State.Expires is { } e ? Text.T("Share.State.OnUntil", Dates.Long(DateOnly.Parse(LastDay(e), System.Globalization.CultureInfo.InvariantCulture), withYear: true)) : Text.T("Share.State.On")
        : State.Expired ? Text.T("Share.State.Expired") : Text.T("Share.State.Off");

    /// <summary>The last day a link works (the day before the moment it expires), as the date field shows it.</summary>
    private string LastDay(DateTime? expires)
        => expires is { } e ? Dates.ToFields(e.AddSeconds(-1), Zone).Date : string.Empty;

    private async Task<IActionResult> FailAsync(string form, string field, string error)
    {
        if (!await LoadAsync())
        {
            return NotFound();
        }

        Failed = form;
        if (form == "mail")
        {
            // the form of the settings shows what is stored, not the defaults of its fields
            (On, Inspect, Comments, Export, Prototype) = (State.On, State.Inspect, State.Comments, State.Export, State.Prototype);
            Expires = LastDay(State.Expires);
        }

        ModelState.AddModelError(field, error);
        return Page();
    }

    private async Task<bool> LoadAsync()
    {
        var head = await FileService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        var state = await ShareService.GetAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (head is null || state is null)
        {
            return false;
        }

        (Head, State) = (head, state);
        Link = Links.Shared(await Links.BaseAsync(instance, Request), state.Token);
        return true;
    }
}
