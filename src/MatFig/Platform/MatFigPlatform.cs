using System.Text.Json;
using MatFig.Services;
using MatPlatform;

namespace MatFig.Platform;

/// <summary>
/// MatFig as an app of the platform contract (MatDesign docs/PLATFORM.md, contract 2) on the shared package MatPlatform (the folder <c>MatPlatform/</c>, a copy):
/// how a consumer such as Mattiverse shows MatFig (<see cref="Describe"/>: tiles, the few settings, buttons), what it consumes (the sign-in, the mail and the AI relay
/// that their variables set), what it adds to a shell (the launcher MatFig with New file, Recent files and All projects; the widgets Files and Active users for administrators),
/// its values and what its buttons do.
/// The settings are the two of the admin page System (registration, public address), kept in the same place (<see cref="InstanceService"/>).
/// The values come from the services (no DbContext here: this is the web layer).
/// </summary>
public sealed class MatFigPlatform(InstanceService instance, MatPlatformSettings settings, ILogger<MatFigPlatform> log)
    : IMatPlatformState, IMatPlatformConfiguration, IMatPlatformActions, IMatPlatformHealth
{
    /// <summary>The id of MatFig in the platform (and the default client id at MatIdentity), as in MatDesign <c>AppRegistry.cs</c>.</summary>
    public const string AppId = "matfig";

    /// <summary>The accent of MatFig (orchid, see <c>wwwroot/css/app.css</c>).</summary>
    public const string Accent = Ui.Accent;

    /// <summary>The picture of MatFig (the mark of its logo), for the app and its launcher.</summary>
    public const string Mark = "/img/logo/matfig-mark.svg";

    /// <summary>The MatApiDefinition of MatFig (<c>GET /api</c>) without <c>MAT_PUBLIC_URL</c>.</summary>
    public static void Describe(MatPlatformBuilder o) => Describe(o, null);

    /// <summary>
    /// The MatApiDefinition of MatFig (<c>GET /api</c>); <c>auth</c> and <c>endpoints</c> are set by MatPlatform. <paramref name="publicUrl"/> is the value of
    /// <c>MAT_PUBLIC_URL</c>: while it is set, the field <c>publicUrl</c> is fixed.
    /// </summary>
    public static void Describe(MatPlatformBuilder o, string? publicUrl)
    {
        var T = o.T;

        o.App(AppId, "MatFig", T("Interface-Design im Browser – Frames, Komponenten, Prototypen; Übergabe mit Inspect, Code und Kommentaren", "Interface design in the browser – frames, components, prototypes; hand-off with inspect, code and comments"), AppInfo.Version, Mark, Accent, "/Files");

        // What MatFig uses from other apps: the sign-in, the mail and the AI gateway, all optional and set by their variables (a design needs none of them;
        // the AI works with an own profile as well, the relay is only the fallback).
        o.Consumes(MatCapabilities.IdentityOidc, optional: true);
        o.Consumes(MatCapabilities.MailSmtp, optional: true);
        o.Consumes(MatCapabilities.AiOpenAi, optional: true);

        // What MatFig adds to the home screen of a shell (Mattiverse): the files, and two widgets for administrators.
        o.Launcher("files", "MatFig", Mark, "/Files");
        o.QuickAction("files", T("Neue Datei", "New file"), "plus", url: "/Files/New");
        o.QuickAction("files", T("Zuletzt geöffnet", "Recent files"), "clock", url: "/Files");
        o.QuickAction("files", T("Alle Projekte", "All projects"), "folder", url: "/Projects");
        o.Widget(new MatWidget("files", T("Dateien", "Files"), MatWidgetKinds.Tiles, "medium")
        {
            Items = ["files", "filesLast7Days", "projects", "sharedFiles"],
            Icon = "palette",
            Url = "/Admin/System",
            Audience = MatAudience.Admin,
        });
        o.Widget(new MatWidget("users", T("Aktive Benutzer", "Active users"), MatWidgetKinds.Stat)
        {
            Items = ["users"],
            Icon = "users",
            Url = "/Admin/Users",
            Audience = MatAudience.Admin,
        });

        o.Page("overview", T("Übersicht", "Overview"), "dashboard",
            MatSection.Tiles("users", "projects", "files", "filesLast7Days", "sharedFiles", "images", "aiRuns", "registration", "lastActivity"),
            MatSection.Actions("openApp", "openUsers", "openConnections", "openSystem", "cleanUp"));
        o.Page("settings", T("Einstellungen", "Settings"), "settings",
            MatSection.Form(T("Allgemein", "General"), "registrationOpen", "publicUrl"));

        o.Tile("users", T("Aktive Benutzer", "Active users"), icon: "users");
        o.Tile("projects", T("Projekte", "Projects"), icon: "folder");
        o.Tile("files", T("Dateien", "Files"), icon: "file");
        o.Tile("filesLast7Days", T("Bearbeitet in 7 Tagen", "Edited in 7 days"), icon: "activity");
        o.Tile("sharedFiles", T("Geteilte Dateien", "Shared files"), icon: "share");
        o.Tile("images", T("Bilder", "Images"), icon: "image");
        o.Tile("aiRuns", T("KI-Läufe im Monat", "AI runs this month"), icon: "sparkles");
        o.Tile("registration", T("Registrierung", "Sign-up"), "status", icon: "user");
        o.Tile("lastActivity", T("Letzte Änderung", "Last change"), "time", icon: "activity");

        o.Field(new MatField("registrationOpen", T("Registrierung offen", "Open sign-up"), "bool")
        {
            Hint = T("Aus: nur Administratoren legen Konten an.", "Off: only administrators create accounts."),
        });
        var address = new MatField("publicUrl", T("Öffentliche Adresse", "Public address"), "url")
        {
            Max = 300,
            Placeholder = "https://fig.example.com",
            Hint = T("Für geteilte Links und die Adressen in E-Mails; leer: die Adresse des Aufrufs.", "For shared links and the addresses in mails; empty: the address of the request."),
        };
        o.Field(publicUrl is null ? address : address with
        {
            Fixed = true,
            Hint = T("Festgelegt durch MAT_PUBLIC_URL (Mattiverse); hier lässt sie sich nicht ändern.", "Set by MAT_PUBLIC_URL (Mattiverse); it cannot be changed here."),
        });

        o.LinkAction("openApp", T("Öffnen", "Open"), "external", "/Files");
        o.LinkAction("openUsers", T("Benutzer", "Users"), "users", "/Admin/Users");
        o.LinkAction("openConnections", T("Verbindungen", "Connections"), "plug", "/Admin/Connections");
        o.LinkAction("openSystem", T("System", "System"), "settings", "/Admin/System");
        o.PostAction(
            "cleanUp",
            T("Aufräumen", "Clean up"),
            "broom",
            T("Beendete Sitzungen, vor mehr als 30 Tagen gelöschte Projekte und Dateien, ungenutzte Bilder und alte automatische Versionen jetzt endgültig entfernen?",
              "Remove ended sessions, projects and files deleted more than 30 days ago, unused images and old automatic versions for good now?"));

        o.Role("admin", T("Administrator", "Administrator"));
        o.Role("user", T("Benutzer", "User"));
    }

    public async Task<IReadOnlyList<MatHealthCheck>> CheckHealthAsync(MatPlatformCall call, CancellationToken ct)
    {
        if (!await instance.CanConnectAsync(ct))
        {
            return [new MatHealthCheck("database", "down", call.T("Die Datenbank ist nicht erreichbar.", "The database cannot be reached."))];
        }

        var checks = new List<MatHealthCheck> { new("database", "ok") };
        if (await instance.AnyUserAsync() && (await instance.SnapshotAsync(ct)).Admins == 0)
        {
            checks.Add(new MatHealthCheck("administrators", "degraded", call.T("Kein aktiver Administrator.", "No active administrator.")));
        }

        return checks;
    }

    public async Task<IReadOnlyDictionary<string, MatStateValue>> GetStateAsync(MatPlatformCall call, CancellationToken ct)
    {
        var s = await instance.SnapshotAsync(ct);
        var (open, _) = await instance.SettingsAsync();
        return new Dictionary<string, MatStateValue>
        {
            ["users"] = new(s.Users),
            ["projects"] = new(s.Projects),
            ["files"] = new(s.Files),
            ["filesLast7Days"] = new(s.FilesEditedLast7Days),
            ["sharedFiles"] = new(s.SharedFiles),
            ["images"] = new(s.Images),
            ["aiRuns"] = new(s.AiRunsThisMonth),
            ["registration"] = open
                ? new MatStateValue("info", Text: call.T("Offen", "Open"))
                : new MatStateValue("ok", Text: call.T("Geschlossen", "Closed")),
            ["lastActivity"] = new(s.LastActivityUtc is { } last ? new DateTimeOffset(DateTime.SpecifyKind(last, DateTimeKind.Utc)) : null),
        };
    }

    public async Task<IReadOnlyDictionary<string, object?>> GetConfigurationAsync(MatPlatformCall call, CancellationToken ct)
    {
        var (open, url) = await instance.SettingsAsync();
        return new Dictionary<string, object?>
        {
            ["registrationOpen"] = open,
            ["publicUrl"] = url ?? string.Empty,
        };
    }

    /// <summary>The values are checked against the definition already (MatPlatform, <c>CheckValues</c>); the address is checked once more like on the admin page.</summary>
    public async Task<IReadOnlyDictionary<string, string>> ConfigureAsync(IReadOnlyDictionary<string, JsonElement> values, MatPlatformCall call, CancellationToken ct)
    {
        var errors = new Dictionary<string, string>();
        bool? open = null;
        string? url = null;
        foreach (var (key, value) in values)
        {
            switch (key)
            {
                case "registrationOpen" when value.ValueKind is JsonValueKind.True or JsonValueKind.False:
                    open = value.GetBoolean();
                    break;
                case "publicUrl" when settings.AppPublicUrl is not null:
                    errors[key] = call.T("Festgelegt durch MAT_PUBLIC_URL.", "Set by MAT_PUBLIC_URL.");
                    break;
                case "publicUrl" when value.ValueKind is JsonValueKind.String:
                    url = value.GetString()!;
                    break;
                case "publicUrl" when value.ValueKind is JsonValueKind.Null:
                    url = string.Empty;
                    break;
                default:
                    errors[key] = call.T("Dieser Wert passt nicht.", "This value does not fit.");
                    break;
            }
        }

        if (url is not null && InstanceService.NormalizePublicUrl(url) is { } normalized && !InstanceService.IsPublicUrl(normalized))
        {
            errors["publicUrl"] = call.T("Eine vollständige Adresse mit http:// oder https://.", "A complete address with http:// or https://.");
        }

        if (errors.Count > 0)
        {
            return errors;
        }

        await instance.SaveSettingsAsync(open, url);

        // MatFig has no activity log of its own: the change (the keys, no values) goes to the log of the app.
        log.LogInformation("Settings changed through the platform API by {Caller}: {Keys}", call.Caller, string.Join(", ", values.Keys));
        return errors;
    }

    public async Task<MatActionResult?> RunActionAsync(string id, MatPlatformCall call, CancellationToken ct)
    {
        if (id != "cleanUp")
        {
            return null;
        }

        var result = await instance.CleanUpAsync(ct);
        log.LogInformation("Clean-up through the platform API by {Caller}: {Sessions} sessions, {Projects} projects, {Files} files, {Images} images", call.Caller, result.Sessions, result.Projects, result.Files, result.Images);
        return new MatActionResult(true, call.T(
            $"Aufgeräumt: {result.Sessions} Sitzungen, {result.Projects} Projekte, {result.Files} Dateien, {result.Images} Bilder, {result.Versions} Versionen.",
            $"Cleaned up: {result.Sessions} sessions, {result.Projects} projects, {result.Files} files, {result.Images} images, {result.Versions} versions."));
    }
}
