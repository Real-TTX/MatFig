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

// ---- projects and plans --------------------------------------------------------------------------------------------------------

/// <summary>A home, a flat or a single room being planned: one or more floors, the pictures (renders and sketches) and the read-only link.</summary>
public sealed class Project : SoftEntity
{
    public long OwnerId { get; set; }

    public User? Owner { get; set; }

    public string Name { get; set; } = string.Empty;

    public string? Description { get; set; }

    /// <summary>Where it is (street, town); personal data: it never goes to the AI unless the installation allows it (<c>AiSettings.SendProjectDetails</c>).</summary>
    public string? Address { get; set; }

    /// <summary>The security key of the read-only link <c>/s/&lt;token&gt;</c>; a new one invalidates the old link.</summary>
    public Guid Token { get; set; } = Guid.NewGuid();

    /// <summary>Whether the link works at all.</summary>
    public bool ShareEnabled { get; set; }

    /// <summary>Whether the link shows the gallery (renders only, never the uploaded sketches).</summary>
    public bool ShareGallery { get; set; } = true;

    /// <summary>The picture of the project in lists and on the link; null = the plan of the first floor.</summary>
    public long? CoverImageId { get; set; }

    /// <summary>The default ceiling height of a new floor (cm).</summary>
    public int CeilingHeight { get; set; } = 250;

    /// <summary>Goes up with every change of a floor (the list sorts by it, the thumbnail address carries it).</summary>
    public int Revision { get; set; }

    public DateTime? LastOpenedDate { get; set; }

    public List<Floor> Floors { get; set; } = [];
}

/// <summary>One level of a project (ground floor, first floor, basement …) with its plan as JSON (docs/PLAN-FORMAT.md).</summary>
public sealed class Floor : Entity
{
    public long ProjectId { get; set; }

    public Project? Project { get; set; }

    public string Name { get; set; } = string.Empty;

    /// <summary>0 = ground floor, 1 = first floor, −1 = basement: sorts the floors and stacks them in 3D.</summary>
    public int Level { get; set; }

    /// <summary>The height of the rooms (cm): the height of a wall without its own.</summary>
    public int CeilingHeight { get; set; } = 250;

    /// <summary>The thickness of a new wall drawn in the editor (cm).</summary>
    public int WallThickness { get; set; } = 12;

    /// <summary>The plan (jsonb), always checked by <c>Services.Plans.PlanContent</c>.</summary>
    public string Content { get; set; } = "{}";

    /// <summary>Goes up with every save: a save names the revision it started from, a newer one in the database is a conflict.</summary>
    public int Revision { get; set; }
}

public enum ProjectImageKind
{
    /// <summary>A picture taken in the 3D view (the gallery, the link).</summary>
    Render = 0,

    /// <summary>An uploaded sketch or plan (the underlay of the editor, the AI reads it); never shown on the link.</summary>
    Sketch = 1,
}

/// <summary>A picture of a project. The bytes are in the same row but never read by a list (the queries project the columns they need).</summary>
public sealed class ProjectImage : Entity
{
    public long ProjectId { get; set; }

    public Project? Project { get; set; }

    public long? FloorId { get; set; }

    public ProjectImageKind Kind { get; set; }

    public string Name { get; set; } = string.Empty;

    /// <summary>image/png, image/jpeg or image/webp (checked by the magic bytes, never SVG).</summary>
    public string ContentType { get; set; } = string.Empty;

    public int Width { get; set; }

    public int Height { get; set; }

    public int Size { get; set; }

    public byte[] Data { get; set; } = [];
}

/// <summary>
/// A change of a floor that can be undone as a whole: the plan before and after one run of the AI. Undone the newest first (<c>Services.Plans.JournalService</c>);
/// an entry that was undone stays as a record with <see cref="UndoneDate"/>.
/// </summary>
public sealed class PlanJournal : Entity
{
    public long ProjectId { get; set; }

    public long FloorId { get; set; }

    public long? AiRunId { get; set; }

    /// <summary>What it was ("Sketch → plan", "Furnish living room", the request in a few words).</summary>
    public string Title { get; set; } = string.Empty;

    /// <summary>The plan before (jsonb).</summary>
    public string Before { get; set; } = "{}";

    /// <summary>The plan after (jsonb).</summary>
    public string After { get; set; } = "{}";

    /// <summary>The revision of the floor right after the change (a later save means the person changed it since).</summary>
    public int AfterRevision { get; set; }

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

    /// <summary>A sketch, a photo or a scan of a plan becomes walls, openings and rooms.</summary>
    Sketch = 1,

    /// <summary>A room is furnished from the catalog.</summary>
    Furnish = 2,

    /// <summary>A request in words changes the plan ("make the bathroom 50 cm wider").</summary>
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

    public long? FloorId { get; set; }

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
