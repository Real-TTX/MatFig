using MatFig.Data;
using MatFig.Localization;
using MatFig.Services;
using MatFig.Services.Mail;
using MatFig.Services.Projects;
using Microsoft.AspNetCore.Mvc;

namespace MatFig.Pages.Projects;

/// <summary>The tab Link: the read-only link on or off (with or without the gallery), its address, QR code, the share sheet, a mail through MatSMTP, a new link.</summary>
public sealed class ShareModel(AppDbContext db, InstanceService instance, MailService mail) : AppPageModel
{
    [BindProperty(SupportsGet = true)]
    public long Id { get; set; }

    [BindProperty]
    public bool Enabled { get; set; }

    [BindProperty]
    public bool Gallery { get; set; } = true;

    [BindProperty]
    public string Addresses { get; set; } = string.Empty;

    [BindProperty]
    public string Message { get; set; } = string.Empty;

    public ProjectHeader Head { get; private set; } = null!;

    public string Link { get; private set; } = string.Empty;

    public bool MailAvailable => mail.IsConfigured;

    public async Task<IActionResult> OnGetAsync() => await LoadAsync() ? Page() : NotFound();

    public async Task<IActionResult> OnPostSettingsAsync()
    {
        var result = await ProjectService.ShareAsync(db, UserId, Id, Enabled, Gallery, HttpContext.RequestAborted);
        if (!result.Ok)
        {
            return NotFound();
        }

        Flash(Text.T(Enabled ? "Share.On" : "Share.OffDone"));
        return LocalRedirect($"/Projects/Share?id={Id}");
    }

    public async Task<IActionResult> OnPostRenewAsync()
    {
        var result = await ProjectService.NewTokenAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (!result.Ok)
        {
            return NotFound();
        }

        Flash(Text.T("Share.Renewed"));
        return LocalRedirect($"/Projects/Share?id={Id}");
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
            ModelState.AddModelError(result.Field ?? string.Empty, result.Error!);
            return Page();
        }

        Flash(Text.T("ShareMail.Sent", result.Value!.Sent));
        return LocalRedirect($"/Projects/Share?id={Id}");
    }

    private async Task<bool> LoadAsync()
    {
        var head = await ProjectService.HeaderAsync(db, UserId, Id, HttpContext.RequestAborted);
        var project = await ProjectService.GetAsync(db, UserId, Id, HttpContext.RequestAborted);
        if (head is null || project is null)
        {
            return false;
        }

        Head = head;
        Gallery = project.ShareGallery;
        Link = Links.Shared(await Links.BaseAsync(instance, Request), head.Token);
        return true;
    }
}
