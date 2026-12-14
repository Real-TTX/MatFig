namespace MatFig.Data;

/// <summary>What every record has: an Id (BIGINT) and who created and changed it, and when (the columns are filled by <see cref="AppDbContext"/>).</summary>
public abstract class Entity
{
    public long Id { get; set; }

    public DateTime CreateDate { get; set; }

    public long? CreateUserId { get; set; }

    public DateTime UpdateDate { get; set; }

    public long? UpdateUserId { get; set; }
}

/// <summary>A record that supports soft delete: 0 = deleted, 1 = created, 2 = updated. A deleted record is hidden by a query filter.</summary>
public abstract class SoftEntity : Entity
{
    public const short Deleted = 0;
    public const short Created = 1;
    public const short Updated = 2;

    public short UpdateState { get; set; } = Created;
}

public enum UserRole
{
    Admin = 1,
    User = 2,
}

public sealed class User : SoftEntity
{
    /// <summary>The address to sign in with; unique, stored in lower case.</summary>
    public string Email { get; set; } = string.Empty;

    public string DisplayName { get; set; } = string.Empty;

    public string PasswordHash { get; set; } = string.Empty;

    public UserRole Role { get; set; } = UserRole.User;

    public bool IsActive { get; set; } = true;

    /// <summary>The IANA time zone dates are shown in.</summary>
    public string TimeZone { get; set; } = "Europe/Berlin";

    /// <summary>The language of the interface: en or de; empty = the language of the browser.</summary>
    public string Language { get; set; } = string.Empty;

    public int FailedLogins { get; set; }

    public DateTime? LockoutUntil { get; set; }

    public DateTime? LastLoginDate { get; set; }

    /// <summary>system, light or dark.</summary>
    public string Theme { get; set; } = "system";

    /// <summary>standard, paper, contrast or oled.</summary>
    public string Scheme { get; set; } = "standard";

    /// <summary>The person of MatIdentity (the claim <c>sub</c>) this account is linked with; null = a local account only.</summary>
    public string? ExternalSubject { get; set; }
}

/// <summary>A signed-in browser. The cookie carries the <see cref="Token"/>; the session lives in the database.</summary>
public sealed class UserSession : Entity
{
    public Guid Token { get; set; } = Guid.NewGuid();

    public long UserId { get; set; }

    public User? User { get; set; }

    public DateTime LastSeenDate { get; set; }

    public DateTime ExpiresDate { get; set; }

    public bool IsRevoked { get; set; }

    public string? UserAgent { get; set; }

    public string? IpAddress { get; set; }

    /// <summary>The ID token of a sign-in through MatIdentity (for the sign-out there); null for a local sign-in. A secret: never exported.</summary>
    public string? IdentityToken { get; set; }

    /// <summary>The session of MatIdentity (the claim <c>sid</c>) this session started with: the back-channel logout ends it by this.</summary>
    public string? IdentitySessionId { get; set; }
}

/// <summary>The few settings of the whole installation (one row, Id 1).</summary>
public sealed class SystemSetting : Entity
{
    /// <summary>Whether anyone may create an account. Closed until an administrator opens it (Administration → System): the first account of an installation can always
    /// sign up (it becomes the administrator), after it the administrators create the accounts.</summary>
    public bool RegistrationOpen { get; set; }

    /// <summary>The address the app is reached at from outside (for the links in mails); empty = the address of the request.</summary>
    public string? PublicUrl { get; set; }

    /// <summary>The settings of the AI (JSON: switched on, the instruction of the site, the limits); see <c>Services.Ai.AiSettings</c>.</summary>
    public string AiSettings { get; set; } = "{}";
}

// ---- projects and design files -------------------------------------------------------------------------------------------------

/// <summary>A folder of design files of one person (an app, a website, a campaign). Only its owner sees it (an administrator has no access).</summary>
public sealed class Project : SoftEntity
{
    public long OwnerId { get; set; }

    public User? Owner { get; set; }

    public string Name { get; set; } = string.Empty;

    public string? Description { get; set; }

    /// <summary>The tint of its tile (<c>#rrggbb</c>).</summary>
    public string Color { get; set; } = "#8f3fbf";

    public List<DesignFile> Files { get; set; } = [];
}

/// <summary>
/// One design document (docs/FIG-FORMAT.md): pages, frames, shapes, text, images, components, styles and prototype links in <see cref="Content"/> (jsonb, always checked by
/// <c>Services.Designs.FileContent.Normalize</c>). Its link for a client (<c>/s/&lt;token&gt;</c>) works only while <see cref="ShareOn"/> is set and it has not expired.
/// </summary>
public sealed class DesignFile : SoftEntity
{
    public long ProjectId { get; set; }

    public Project? Project { get; set; }

    public string Name { get; set; } = string.Empty;

    /// <summary>The document (jsonb).</summary>
    public string Content { get; set; } = "{}";

    /// <summary>Goes up with every save: a save names the revision it started from, a newer one in the database is a conflict.</summary>
    public long Revision { get; set; }

    /// <summary>The first top-level frame (or the first page) as a small SVG, made on the server at every save (<c>Services.Designs.FileSvg</c>).</summary>
    public string? ThumbnailSvg { get; set; }

    public DateTime? LastOpenedDate { get; set; }

    /// <summary>The security key of the link for a client; a new one invalidates the old link.</summary>
    public Guid Token { get; set; } = Guid.NewGuid();

    /// <summary>Whether the link works at all.</summary>
    public bool ShareOn { get; set; }

    /// <summary>Whether the link shows the inspect mode (sizes, distances, colours, typography, code).</summary>
    public bool ShareInspect { get; set; } = true;

    /// <summary>Whether guests of the link may read and write comments.</summary>
    public bool ShareComments { get; set; } = true;

    /// <summary>Whether guests of the link may download assets (PNG, JPG, SVG of layers, the images).</summary>
    public bool ShareExport { get; set; } = true;

    /// <summary>Whether the link shows the prototype (the presentation player).</summary>
    public bool SharePrototype { get; set; } = true;

    /// <summary>When the link stops working (UTC); null = never.</summary>
    public DateTime? ShareExpires { get; set; }
}

/// <summary>A picture placed in a design file (an image paint names it by its id). The bytes are in the same row but never read by a list.</summary>
public sealed class DesignImage : Entity
{
    public long FileId { get; set; }

    public DesignFile? File { get; set; }

    public string Name { get; set; } = string.Empty;

    /// <summary>image/png, image/jpeg, image/webp or image/gif (checked by the magic bytes, never SVG).</summary>
    public string ContentType { get; set; } = string.Empty;

    public int Width { get; set; }

    public int Height { get; set; }

    public byte[] Bytes { get; set; } = [];

    public int Size { get; set; }
}

/// <summary>A saved state of a design file: a named version (made by a person) or an automatic one (at most one per hour of editing, the newest 50 kept).</summary>
public sealed class DesignVersion : Entity
{
    public long FileId { get; set; }

    public DesignFile? File { get; set; }

    public string Name { get; set; } = string.Empty;

    public string? Description { get; set; }

    /// <summary>The document (jsonb).</summary>
    public string Content { get; set; } = "{}";

    /// <summary>The revision of the file this state had.</summary>
    public long Revision { get; set; }

    public bool IsAuto { get; set; }
}

/// <summary>
/// A comment on a design file: a root (<see cref="ParentId"/> null) is pinned to a place of a page – relative to a top-level frame (<see cref="NodeId"/>) or to the page –,
/// a reply belongs to its root. Written by the owner (<see cref="AuthorUserId"/>) or by a guest of the link (<see cref="GuestName"/>, with a daily hash of the address, never the address).
/// </summary>
public sealed class DesignComment : SoftEntity
{
    public long FileId { get; set; }

    public DesignFile? File { get; set; }

    public long? ParentId { get; set; }

    public string PageId { get; set; } = string.Empty;

    /// <summary>The top-level frame the pin is on; null = on the page.</summary>
    public string? NodeId { get; set; }

    public double X { get; set; }

    public double Y { get; set; }

    public string Text { get; set; } = string.Empty;

    public long? AuthorUserId { get; set; }

    /// <summary>The name a guest of the link gave.</summary>
    public string? GuestName { get; set; }

    /// <summary>A hash of the guest's address that changes every day (the brake and a way to tell guests apart), never the address.</summary>
    public string? GuestHash { get; set; }

    public DateTime? ResolvedDate { get; set; }

    public long? ResolvedUserId { get; set; }
}

/// <summary>
/// A change of a design file that can be undone as a whole: the document before and after one run of the AI. Undone the newest first (<c>Services.Designs.JournalService</c>);
/// an entry that was undone stays as a record with <see cref="UndoneDate"/>.
/// </summary>
public sealed class DesignJournal : Entity
{
    public long FileId { get; set; }

    public DesignFile? File { get; set; }

    /// <summary>The run of the AI that made the change.</summary>
    public long? RunId { get; set; }

    /// <summary>What it was ("Login screen", the request in a few words).</summary>
    public string Label { get; set; } = string.Empty;

    /// <summary>The document before (jsonb).</summary>
    public string Before { get; set; } = "{}";

    /// <summary>The document after (jsonb).</summary>
    public string After { get; set; } = "{}";

    /// <summary>The revision of the file right after the change (a later save means the person changed it since).</summary>
    public long AfterRevision { get; set; }

    public DateTime? UndoneDate { get; set; }

    public long? UndoneUserId { get; set; }
}

// ---- AI ------------------------------------------------------------------------------------------------------------------------

public enum AiProvider
{
    /// <summary>Any server with the OpenAI-compatible /chat/completions (OpenAI, OpenRouter, Mistral, DeepSeek, an own server) and an API key.</summary>
    OpenAiCompatible = 0,

    /// <summary>A ChatGPT account, signed in with a device code (like Codex); the tokens are renewed by the app.</summary>
    ChatGpt = 1,
}

/// <summary>
/// A named connection to an AI ("Mistral", "OpenRouter free", "ChatGPT"). Exactly one is active. The key or the sign-in is not in this row: it lies encrypted in the data volume
/// under <see cref="SecretToken"/>, outside the database, so it is never part of a backup and never sent to a browser.
/// </summary>
public sealed class AiProfile : SoftEntity
{
    public string Name { get; set; } = string.Empty;

    public AiProvider Provider { get; set; } = AiProvider.OpenAiCompatible;

    /// <summary>The template the address came from ("openai", "mistral" …), for the page only.</summary>
    public string? Preset { get; set; }

    public string BaseUrl { get; set; } = string.Empty;

    public string Model { get; set; } = string.Empty;

    public bool IsActive { get; set; }

    /// <summary>The name of the secret file of this profile (the key, or the ChatGPT sign-in). A copy of a profile gets a new one.</summary>
    public Guid SecretToken { get; set; } = Guid.NewGuid();

    public string? Note { get; set; }
}

public enum AiAction
{
    /// <summary>A test of a profile from the administration.</summary>
    Test = 0,

    /// <summary>A request in words becomes a new screen (a top-level frame) of the file.</summary>
    Generate = 1,

    /// <summary>A picture (a screenshot, a sketch, a photo of a whiteboard) becomes an editable screen.</summary>
    FromImage = 2,

    /// <summary>A request in words changes the selection or the page ("make the buttons rounder").</summary>
    Edit = 3,
}

public enum AiRunStatus
{
    Running = 0,
    Done = 1,
    Waiting = 2,
    LimitReached = 3,
    Stuck = 4,
    Error = 5,
    Cancelled = 6,
}

/// <summary>One call of the AI: what was asked, by whom, through which profile, what it cost and how it ended. The steps are in <see cref="AiRunStep"/>.</summary>
public sealed class AiRun : Entity
{
    public AiAction Action { get; set; }

    public AiRunStatus Status { get; set; } = AiRunStatus.Running;

    public long? ProjectId { get; set; }

    /// <summary>The design file the run worked on.</summary>
    public long? FileId { get; set; }

    public long? UserId { get; set; }

    /// <summary>The brake per address: a hash of the address that changes every day, never the address.</summary>
    public string? AddressHash { get; set; }

    public string ProfileName { get; set; } = string.Empty;

    public string Model { get; set; } = string.Empty;

    public int PromptTokens { get; set; }

    public int CompletionTokens { get; set; }

    /// <summary>The provider gave no numbers: the tokens are estimated (characters / 4).</summary>
    public bool TokensEstimated { get; set; }

    public DateTime StartDate { get; set; }

    public DateTime? EndDate { get; set; }

    public string? Error { get; set; }

    /// <summary>What the person asked.</summary>
    public string? Prompt { get; set; }

    /// <summary>The checked answer (jsonb).</summary>
    public string ResultJson { get; set; } = "{}";

    public List<AiRunStep> Steps { get; set; } = [];

    public int TotalTokens => PromptTokens + CompletionTokens;
}

public enum AiStepKind
{
    Message = 0,
    Action = 1,
    Result = 2,
    Warning = 3,
}

public sealed class AiRunStep : Entity
{
    public long AiRunId { get; set; }

    public AiRun? AiRun { get; set; }

    public int Number { get; set; }

    public AiStepKind Kind { get; set; }

    public string Text { get; set; } = string.Empty;

    public DateTime OccurredDate { get; set; }
}
