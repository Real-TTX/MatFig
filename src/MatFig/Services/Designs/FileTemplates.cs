using System.Text.Json.Nodes;
using MatFig.Localization;

namespace MatFig.Services.Designs;

/// <summary>
/// The documents a new file starts from (docs/FIG-FORMAT.md "Templates"): <see cref="Empty"/> (one page), <see cref="Mobile"/> (an iPhone 15 frame with a status bar),
/// <see cref="Web"/> (a desktop frame with a 12-column grid) and <see cref="Starter"/> – a small design system of a fictional habit app, "Orbit": colour, text and effect
/// styles, components (buttons, a text field, a habit card) with instances, a login and a home screen linked as a prototype. Auto-layout frames carry the coordinates their
/// layout gives (the editor resolves auto layout, the server only stores). Every template goes through <see cref="FileContent.Normalize(JsonNode?, IReadOnlySet{long}?)"/>.
/// </summary>
public static class FileTemplates
{
    public const string Empty = "empty";
    public const string Mobile = "mobile";
    public const string Web = "web";
    public const string Starter = "starter";

    public static readonly IReadOnlyList<string> All = [Empty, Mobile, Web, Starter];

    /// <summary>The document of a template (checked); an unknown name gives the empty one.</summary>
    public static string Build(string? template) => FileContent.Normalize(Raw(template), null).Json!;

    /// <summary>The document of a template as it is built, before the check (the tests make sure the check finds nothing to correct).</summary>
    internal static JsonObject Raw(string? template) => template switch
    {
        Mobile => BuildMobile(),
        Web => BuildWeb(),
        Starter => BuildStarter(),
        _ => BuildEmpty(),
    };

    /// <summary>The template's name for a new file ("Untitled", "Mobile app" …), in the language of the request.</summary>
    public static string DefaultName(string? template) => template switch
    {
        Mobile => Text.T("Files.Template.Mobile"),
        Web => Text.T("Files.Template.Web"),
        Starter => Text.T("Files.Template.Starter"),
        _ => Text.T("Files.Untitled"),
    };

    // ---- the colours, type and effects of the starter ----------------------------------------------------------------------

    private const string Primary = "#5b47e0";
    private const string PrimaryLight = "#8a6cff";
    private const string PrimarySoft = "#ece9fd";
    private const string Coral = "#ff7a59";
    private const string CoralSoft = "#ffe9e2";
    private const string Mint = "#22b07d";
    private const string MintSoft = "#def5ec";
    private const string Ink = "#17161c";
    private const string Muted = "#6e6b7b";
    private const string Faint = "#a19eae";
    private const string Border = "#e3e1ea";
    private const string Surface = "#ffffff";
    private const string Canvas = "#f6f5fa";

    private static JsonObject BuildEmpty() => Document([Page("page-1", Text.T("Files.PageName", 1), "#f5f5f5", [], null)], null);

    private static JsonObject BuildMobile()
    {
        var frame = Frame("iphone", "iPhone 15", 0, 0, 393, 852, Surface);
        Children(frame).Add(StatusBar("iphone", Ink));
        Children(frame).Add(Rect("iphone-home", "Home indicator", 130, 838, 133, 5, Ink, radius: 3));
        return Document([Page("page-1", Text.T("Files.PageName", 1), "#f5f5f5", [frame], "iphone")], null);
    }

    private static JsonObject BuildWeb()
    {
        var frame = Frame("desktop", "Desktop", 0, 0, 1440, 1024, Surface);
        frame["grid"] = new JsonArray(new JsonObject
        {
            ["type"] = "columns", ["count"] = 12, ["gutter"] = 24, ["margin"] = 120, ["size"] = 8, ["color"] = "#ff4d6d", ["opacity"] = 0.08,
        });
        return Document([Page("page-1", Text.T("Files.PageName", 1), "#f5f5f5", [frame], "desktop")], null);
    }

    private static JsonObject BuildStarter()
    {
        var styles = new JsonObject
        {
            ["colors"] = new JsonArray(
                ColorStyle("c-primary", "Brand/Primary", Primary),
                ColorStyle("c-primary-soft", "Brand/Primary Soft", PrimarySoft),
                ColorStyle("c-coral", "Accent/Coral", Coral),
                ColorStyle("c-mint", "Accent/Mint", Mint),
                ColorStyle("c-ink", "Neutral/Ink", Ink),
                ColorStyle("c-muted", "Neutral/Muted", Muted),
                ColorStyle("c-border", "Neutral/Border", Border),
                ColorStyle("c-surface", "Neutral/Surface", Surface),
                ColorStyle("c-canvas", "Neutral/Canvas", Canvas)),
            ["texts"] = new JsonArray(
                TextStyleEntry("t-display", "Display/Title", Type(30, 700, 36, -0.5)),
                TextStyleEntry("t-heading", "Heading/Section", Type(20, 600, 28, -0.2)),
                TextStyleEntry("t-body", "Body/Regular", Type(16, 400, 24)),
                TextStyleEntry("t-small", "Body/Small", Type(14, 400, 20)),
                TextStyleEntry("t-button", "Label/Button", Type(16, 600, 24)),
                TextStyleEntry("t-caption", "Caption", Type(12, 500, 16, 0.2))),
            ["effects"] = new JsonArray(
                new JsonObject { ["id"] = "e-card", ["name"] = "Shadow/Card", ["effects"] = new JsonArray(Shadow("#1d1640", 0.08, 8, 24, -6)) },
                new JsonObject { ["id"] = "e-button", ["name"] = "Shadow/Button", ["effects"] = new JsonArray(Shadow(Primary, 0.28, 6, 16, -4)) }),
        };

        var buttonPrimary = Button("btn-primary", "Button/Primary", 0, 0, filled: true);
        var buttonSecondary = Button("btn-secondary", "Button/Secondary", 0, 92, filled: false);
        var textField = TextField(0, 184);
        var habitCard = HabitCard(0, 300);
        var title = Label("components-title", "Title", 0, -64, 345, 36, "Components", Type(30, 700, 36, -0.5), Ink, "t-display");

        var login = Login(buttonPrimary, buttonSecondary, textField);
        var home = Home(buttonSecondary, habitCard);

        var screens = Page("page-screens", Text.T("Files.Starter.Screens"), "#efedf5", [login, home], "login");
        var components = Page("page-components", Text.T("Files.Starter.Components"), "#efedf5", [title, buttonPrimary, buttonSecondary, textField, habitCard], null);
        return Document([screens, components], styles);
    }

    // ---- the components ----------------------------------------------------------------------------------------------------

    /// <summary>A button: horizontal auto layout, the label fills the width (so the stored coordinates need no measuring of the text).</summary>
    private static JsonObject Button(string id, string name, double x, double y, bool filled)
    {
        var button = Node("component", id, name, x, y, 345, 52);
        button["fills"] = new JsonArray(Solid(filled ? Primary : Surface));
        if (!filled)
        {
            button["strokes"] = new JsonArray(Solid(Border));
            button["strokeWidth"] = 1.5;
            button["strokeAlign"] = "inside";
        }
        else
        {
            button["fillStyleId"] = "c-primary";
            button["effects"] = new JsonArray(Shadow(Primary, 0.28, 6, 16, -4));
            button["effectStyleId"] = "e-button";
        }

        button["cornerRadius"] = 14;
        button["clipContent"] = true;
        button["layout"] = Layout("horizontal", 8, [14, 24, 14, 24], "center", "center");
        button["sizing"] = Sizing("fixed", "fixed");
        var label = Label(id + "-label", "Label", 24, 14, 297, 24, filled ? "Continue" : "Secondary action", Type(16, 600, 24, align: "center"), filled ? Surface : Ink, "t-button");
        label["sizing"] = Sizing("fill", "hug");
        label["constraints"] = Constraints("stretch", "center");
        Children(button).Add(label);
        return button;
    }

    /// <summary>A text field: a label over the field (vertical auto layout, stretched), the value inside the field.</summary>
    private static JsonObject TextField(double x, double y)
    {
        var field = Node("component", "field", "Text field", x, y, 345, 76);
        field["clipContent"] = false;
        field["layout"] = Layout("vertical", 6, [0, 0, 0, 0], "start", "stretch");
        field["sizing"] = Sizing("fixed", "hug");
        var label = Label("field-label", "Label", 0, 0, 345, 20, "Label", Type(14, 600, 20), Ink, null);
        label["sizing"] = Sizing("fill", "hug");
        label["constraints"] = Constraints("stretch", "top");

        var box = Frame("field-box", "Field", 0, 26, 345, 50, Surface);
        box["strokes"] = new JsonArray(Solid(Border));
        box["strokeWidth"] = 1;
        box["strokeAlign"] = "inside";
        box["cornerRadius"] = 12;
        box["layout"] = Layout("horizontal", 8, [13, 16, 13, 16], "start", "center");
        box["sizing"] = Sizing("fill", "fixed");
        box["constraints"] = Constraints("stretch", "top");
        var value = Label("field-value", "Value", 16, 13, 313, 24, "you@example.com", Type(16, 400, 24), Muted, "t-body");
        value["sizing"] = Sizing("fill", "hug");
        value["constraints"] = Constraints("stretch", "center");
        Children(box).Add(value);

        Children(field).Add(label);
        Children(field).Add(box);
        return field;
    }

    /// <summary>A habit in the list: an icon, the name and a detail, and the check (the tick shows through an override).</summary>
    private static JsonObject HabitCard(double x, double y)
    {
        var card = Node("component", "habit", "Habit card", x, y, 345, 72);
        card["fills"] = new JsonArray(Solid(Surface));
        card["fillStyleId"] = "c-surface";
        card["cornerRadius"] = 18;
        card["effects"] = new JsonArray(Shadow("#1d1640", 0.08, 8, 24, -6));
        card["effectStyleId"] = "e-card";
        card["clipContent"] = false;
        card["layout"] = Layout("horizontal", 14, [14, 16, 14, 16], "start", "center");
        card["sizing"] = Sizing("fixed", "fixed");

        var icon = Frame("habit-icon", "Icon", 16, 14, 44, 44, PrimarySoft);
        icon["cornerRadius"] = 14;
        var star = Node("star", "habit-star", "Glyph", 12, 12, 20, 20);
        star["points"] = 5;
        star["innerRatio"] = 0.45;
        star["fills"] = new JsonArray(Solid(Primary));
        Children(icon).Add(star);

        var text = Frame("habit-text", "Text", 74, 15, 213, 42, null);
        text["layout"] = Layout("vertical", 2, [0, 0, 0, 0], "start", "stretch");
        text["sizing"] = Sizing("fill", "hug");
        text["clipContent"] = false;
        var name = Label("habit-name", "Name", 0, 0, 213, 22, "Morning walk", Type(16, 600, 22), Ink, null);
        name["sizing"] = Sizing("fill", "hug");
        var detail = Label("habit-detail", "Detail", 0, 24, 213, 18, "20 min · every day", Type(13, 400, 18), Muted, null);
        detail["sizing"] = Sizing("fill", "hug");
        Children(text).Add(name);
        Children(text).Add(detail);

        var check = Frame("habit-check", "Check", 301, 22, 28, 28, null);
        check["cornerRadius"] = 14;
        check["strokes"] = new JsonArray(Solid(Border));
        check["strokeWidth"] = 2;
        check["strokeAlign"] = "inside";
        var tick = Node("path", "habit-tick", "Tick", 7, 9, 14, 10);
        tick["path"] = new JsonObject { ["d"] = "M1 5.5L5 9L13 1", ["w"] = 14, ["h"] = 10 };
        tick["strokes"] = new JsonArray(Solid(Surface));
        tick["strokeWidth"] = 2.5;
        tick["visible"] = false;
        Children(check).Add(tick);

        Children(card).Add(icon);
        Children(card).Add(text);
        Children(card).Add(check);
        return card;
    }

    // ---- the screens -------------------------------------------------------------------------------------------------------

    private static JsonObject Login(JsonObject primary, JsonObject secondary, JsonObject field)
    {
        var screen = Frame("login", "Login", 0, 0, 393, 852, Surface);
        var items = Children(screen);

        var glow = Node("ellipse", "login-glow", "Glow", -90, -170, 573, 440);
        glow["fills"] = new JsonArray(new JsonObject
        {
            ["type"] = "radial",
            ["stops"] = new JsonArray(Stop(0, PrimarySoft, 1), Stop(1, Surface, 0)),
        });
        items.Add(glow);
        items.Add(StatusBar("login", Ink));

        var logo = Frame("login-logo", "Logo", 24, 120, 56, 56, null);
        logo["fills"] = new JsonArray(new JsonObject
        {
            ["type"] = "linear", ["angle"] = 135,
            ["stops"] = new JsonArray(Stop(0, Primary, 1), Stop(1, PrimaryLight, 1)),
        });
        logo["cornerRadius"] = 18;
        logo["effects"] = new JsonArray(Shadow(Primary, 0.28, 6, 16, -4));
        logo["effectStyleId"] = "e-button";
        var ring = Node("ellipse", "login-logo-ring", "Ring", 14, 14, 28, 28);
        ring["strokes"] = new JsonArray(Solid(Surface));
        ring["strokeWidth"] = 3;
        var moon = Node("ellipse", "login-logo-moon", "Moon", 34, 10, 11, 11);
        moon["fills"] = new JsonArray(Solid(Coral));
        Children(logo).Add(ring);
        Children(logo).Add(moon);
        items.Add(logo);

        items.Add(Label("login-title", "Title", 24, 204, 345, 36, "Welcome back", Type(30, 700, 36, -0.5), Ink, "t-display"));
        items.Add(Label("login-subtitle", "Subtitle", 24, 246, 345, 24, "Sign in to keep your streak going.", Type(16, 400, 24), Muted, "t-body"));

        var form = Frame("login-form", "Form", 24, 302, 345, 212, null);
        form["clipContent"] = false;
        form["layout"] = Layout("vertical", 20, [0, 0, 0, 0], "start", "stretch");
        form["sizing"] = Sizing("fixed", "hug");
        var email = Instance(field, "login-email", "Email", 0, 0, new JsonObject
        {
            ["field-label"] = new JsonObject { ["characters"] = "Email" },
            ["field-value"] = new JsonObject { ["characters"] = "mia@orbit.app", ["fills"] = new JsonArray(Solid(Ink)) },
        });
        email["sizing"] = Sizing("fill", "fixed");
        var password = Instance(field, "login-password", "Password", 0, 96, new JsonObject
        {
            ["field-label"] = new JsonObject { ["characters"] = "Password" },
            ["field-value"] = new JsonObject { ["characters"] = "••••••••••", ["fills"] = new JsonArray(Solid(Ink)) },
        });
        password["sizing"] = Sizing("fill", "fixed");
        var forgot = Label("login-forgot", "Forgot password", 0, 192, 345, 20, "Forgot password?", Type(14, 600, 20, align: "right"), Primary, null);
        forgot["sizing"] = Sizing("fill", "hug");
        Children(form).Add(email);
        Children(form).Add(password);
        Children(form).Add(forgot);
        items.Add(form);

        var signIn = Instance(primary, "login-signin", "Sign in", 24, 546, new JsonObject { ["btn-primary-label"] = new JsonObject { ["characters"] = "Sign in" } });
        signIn["prototype"] = new JsonObject
        {
            ["interactions"] = new JsonArray(new JsonObject
            {
                ["trigger"] = "click", ["action"] = "navigate", ["targetId"] = "home", ["transition"] = "slideLeft", ["duration"] = 300,
            }),
        };
        items.Add(signIn);

        items.Add(Rect("login-or-left", "Line", 24, 631, 150, 1, Border));
        items.Add(Label("login-or", "Or", 174, 622, 45, 18, "or", Type(13, 500, 18, align: "center"), Faint, null));
        items.Add(Rect("login-or-right", "Line", 219, 631, 150, 1, Border));

        items.Add(Instance(secondary, "login-create", "Create account", 24, 662, new JsonObject { ["btn-secondary-label"] = new JsonObject { ["characters"] = "Create an account" } }));
        items.Add(Label("login-terms", "Terms", 24, 790, 345, 16, "By continuing you agree to the Terms and Privacy Policy.", Type(12, 500, 16, 0.2, "center"), Faint, "t-caption"));
        items.Add(Rect("login-home", "Home indicator", 130, 838, 133, 5, Ink, radius: 3));
        return screen;
    }

    private static JsonObject Home(JsonObject secondary, JsonObject habit)
    {
        var screen = Frame("home", "Home", 513, 0, 393, 852, Canvas);
        screen["fillStyleId"] = "c-canvas";
        var items = Children(screen);
        items.Add(StatusBar("home", Ink));

        items.Add(Label("home-date", "Date", 24, 70, 260, 16, "THURSDAY, 14 MARCH", Type(12, 600, 16, 0.8), Faint, null));
        items.Add(Label("home-title", "Greeting", 24, 90, 280, 36, "Good morning, Mia", Type(28, 700, 36, -0.5), Ink, null));

        var avatar = Frame("home-avatar", "Avatar", 329, 78, 40, 40, Coral);
        avatar["cornerRadius"] = 20;
        Children(avatar).Add(Label("home-avatar-initial", "Initial", 0, 10, 40, 20, "M", Type(15, 700, 20, align: "center"), Surface, null));
        avatar["prototype"] = new JsonObject
        {
            ["interactions"] = new JsonArray(new JsonObject
            {
                ["trigger"] = "click", ["action"] = "navigate", ["targetId"] = "login", ["transition"] = "dissolve", ["duration"] = 250,
            }),
        };
        items.Add(avatar);

        // the card of today: a gradient, the count, a sentence, a progress bar and a ring
        var today = Frame("home-today", "Today", 24, 152, 345, 148, null);
        today["fills"] = new JsonArray(new JsonObject
        {
            ["type"] = "linear", ["angle"] = 135,
            ["stops"] = new JsonArray(Stop(0, Primary, 1), Stop(1, PrimaryLight, 1)),
        });
        today["cornerRadius"] = 24;
        today["effects"] = new JsonArray(Shadow(Primary, 0.28, 6, 16, -4));
        today["effectStyleId"] = "e-button";
        var card = Children(today);
        var kicker = Label("home-today-kicker", "Kicker", 20, 20, 200, 16, "TODAY'S PROGRESS", Type(12, 600, 16, 0.8), Surface, null);
        kicker["opacity"] = 0.8;
        card.Add(kicker);
        card.Add(Label("home-today-count", "Count", 20, 42, 220, 32, "3 of 5 habits", Type(26, 700, 32, -0.4), Surface, null));
        var sentence = Label("home-today-text", "Sentence", 20, 78, 230, 20, "You're on a 12-day streak.", Type(14, 400, 20), Surface, null);
        sentence["opacity"] = 0.9;
        card.Add(sentence);
        var track = Rect("home-today-track", "Track", 20, 118, 305, 10, Surface, radius: 5);
        track["opacity"] = 0.25;
        card.Add(track);
        card.Add(Rect("home-today-bar", "Progress", 20, 118, 183, 10, Surface, radius: 5));
        var ring = Node("ellipse", "home-today-ring", "Ring", 261, 22, 64, 64);
        ring["strokes"] = new JsonArray(Solid(Surface, 0.35));
        ring["strokeWidth"] = 6;
        ring["strokeAlign"] = "inside";
        card.Add(ring);
        card.Add(Label("home-today-percent", "Percent", 261, 44, 64, 20, "60%", Type(15, 700, 20, align: "center"), Surface, null));
        items.Add(today);

        items.Add(Label("home-section", "Section", 24, 328, 220, 28, "Your habits", Type(20, 600, 28, -0.2), Ink, "t-heading"));
        items.Add(Label("home-see-all", "See all", 289, 332, 80, 20, "See all", Type(14, 600, 20, align: "right"), Primary, null));

        var list = Frame("home-list", "Habits", 24, 372, 345, 240, null);
        list["clipContent"] = false;
        list["layout"] = Layout("vertical", 12, [0, 0, 0, 0], "start", "stretch");
        list["sizing"] = Sizing("fixed", "hug");
        Children(list).Add(Habit(habit, "home-habit-1", 0, "Morning walk", "20 min · done at 7:40", PrimarySoft, Primary, done: true));
        Children(list).Add(Habit(habit, "home-habit-2", 84, "Read 10 pages", "Before bed", CoralSoft, Coral, done: false));
        Children(list).Add(Habit(habit, "home-habit-3", 168, "Drink water", "6 of 8 glasses", MintSoft, Mint, done: true));
        items.Add(list);

        items.Add(Instance(secondary, "home-add", "New habit", 24, 636, new JsonObject { ["btn-secondary-label"] = new JsonObject { ["characters"] = "New habit" } }));
        items.Add(TabBar());
        var indicator = Rect("home-indicator", "Home indicator", 130, 838, 133, 5, Ink, radius: 3);
        indicator["constraints"] = Constraints("center", "bottom");
        items.Add(indicator);
        return screen;
    }

    private static JsonObject Habit(JsonObject component, string id, double y, string name, string detail, string soft, string accent, bool done)
    {
        var overrides = new JsonObject
        {
            ["habit-name"] = new JsonObject { ["characters"] = name },
            ["habit-detail"] = new JsonObject { ["characters"] = detail },
            ["habit-icon"] = new JsonObject { ["fills"] = new JsonArray(Solid(soft)) },
            ["habit-star"] = new JsonObject { ["fills"] = new JsonArray(Solid(accent)) },
        };
        if (done)
        {
            overrides["habit-check"] = new JsonObject { ["fills"] = new JsonArray(Solid(Mint)), ["strokes"] = new JsonArray() };
            overrides["habit-tick"] = new JsonObject { ["visible"] = true };
        }

        var instance = Instance(component, id, name, 0, y, overrides);
        instance["sizing"] = Sizing("fill", "fixed");
        return instance;
    }

    /// <summary>The tab bar: four tabs spread by auto layout (space between), the first one active.</summary>
    private static JsonObject TabBar()
    {
        var bar = Frame("home-tabs", "Tab bar", 0, 768, 393, 84, Surface);
        bar["strokes"] = new JsonArray(Solid(Border));
        bar["strokeWidth"] = 1;
        bar["strokeAlign"] = "inside";
        bar["layout"] = Layout("horizontal", 0, [10, 24, 24, 24], "space-between", "start");
        bar["constraints"] = Constraints("stretch", "bottom");
        var gap = (345 - 4 * 56) / 3.0;
        string[] names = ["Today", "Stats", "Explore", "Profile"];
        for (var i = 0; i < names.Length; i++)
        {
            var active = i == 0;
            var colour = active ? Primary : Faint;
            var tab = Frame($"home-tab-{i + 1}", "Tab/" + names[i], 24 + i * (56 + gap), 10, 56, 44, null);
            tab["clipContent"] = false;
            tab["layout"] = Layout("vertical", 4, [0, 0, 0, 0], "start", "center");
            var icon = TabIcon(i, colour);
            Children(tab).Add(icon);
            Children(tab).Add(Label($"home-tab-{i + 1}-label", "Label", 0, 28, 56, 16, names[i], Type(11, active ? 600 : 500, 16, align: "center"), colour, null));
            Children(bar).Add(tab);
        }

        return bar;
    }

    private static JsonObject TabIcon(int index, string colour)
    {
        var icon = Frame($"home-tab-{index + 1}-icon", "Icon", 16, 0, 24, 24, null);
        icon["clipContent"] = false;
        var shapes = Children(icon);
        switch (index)
        {
            case 0:
                shapes.Add(Rect($"home-tab-{index + 1}-a", "Square", 3, 3, 18, 18, colour, radius: 6));
                break;
            case 1:
                shapes.Add(Rect($"home-tab-{index + 1}-a", "Bar", 4, 12, 4, 9, colour, radius: 2));
                shapes.Add(Rect($"home-tab-{index + 1}-b", "Bar", 10, 6, 4, 15, colour, radius: 2));
                shapes.Add(Rect($"home-tab-{index + 1}-c", "Bar", 16, 9, 4, 12, colour, radius: 2));
                break;
            case 2:
                var compass = Node("ellipse", $"home-tab-{index + 1}-a", "Circle", 3, 3, 18, 18);
                compass["strokes"] = new JsonArray(Solid(colour));
                compass["strokeWidth"] = 2;
                shapes.Add(compass);
                var needle = Node("polygon", $"home-tab-{index + 1}-b", "Needle", 9, 8, 6, 8);
                needle["sides"] = 3;
                needle["fills"] = new JsonArray(Solid(colour));
                shapes.Add(needle);
                break;
            default:
                var head = Node("ellipse", $"home-tab-{index + 1}-a", "Head", 8, 3, 8, 8);
                head["fills"] = new JsonArray(Solid(colour));
                shapes.Add(head);
                var body = Node("rect", $"home-tab-{index + 1}-b", "Body", 4, 13, 16, 8);
                body["fills"] = new JsonArray(Solid(colour));
                body["cornerRadius"] = new JsonArray(8, 8, 2, 2);
                shapes.Add(body);
                break;
        }

        return icon;
    }

    /// <summary>The status bar of a phone: the time, the signal, the network and the battery.</summary>
    private static JsonObject StatusBar(string prefix, string colour)
    {
        var bar = Frame(prefix + "-status", "Status bar", 0, 0, 393, 54, null);
        bar["clipContent"] = false;
        bar["constraints"] = Constraints("stretch", "top");
        var items = Children(bar);
        items.Add(Label(prefix + "-status-time", "Time", 21, 16, 70, 22, "9:41", Type(17, 600, 22, align: "center"), colour, null));
        double[] heights = [4, 6, 8, 10];
        for (var i = 0; i < heights.Length; i++)
        {
            items.Add(Rect($"{prefix}-status-signal-{i + 1}", "Signal", 293 + i * 5, 31 - heights[i], 3, heights[i], colour, radius: 1));
        }

        var wifi = Node("path", prefix + "-status-wifi", "Wi-Fi", 315, 20, 16, 11);
        wifi["path"] = new JsonObject { ["d"] = "M1 4.2a10.5 10.5 0 0 1 14 0M3.7 7.2a6.4 6.4 0 0 1 8.6 0M6.4 10.2a2.4 2.4 0 0 1 3.2 0", ["w"] = 16, ["h"] = 11 };
        wifi["strokes"] = new JsonArray(Solid(colour));
        wifi["strokeWidth"] = 1.8;
        items.Add(wifi);

        var battery = Rect(prefix + "-status-battery", "Battery", 335, 18, 25, 13, null, radius: 4);
        battery["strokes"] = new JsonArray(Solid(colour, 0.35));
        battery["strokeWidth"] = 1;
        battery["strokeAlign"] = "inside";
        items.Add(battery);
        items.Add(Rect(prefix + "-status-level", "Level", 337, 20, 21, 9, colour, radius: 2.5));
        var cap = Rect(prefix + "-status-cap", "Cap", 361.5, 22.5, 1.5, 4, colour, radius: 1);
        cap["opacity"] = 0.4;
        items.Add(cap);
        return bar;
    }

    // ---- small builders ----------------------------------------------------------------------------------------------------

    private static JsonObject Document(IEnumerable<JsonObject> pages, JsonObject? styles) => new()
    {
        ["version"] = 1,
        ["pages"] = new JsonArray(pages.Cast<JsonNode>().ToArray()),
        ["styles"] = styles ?? new JsonObject { ["colors"] = new JsonArray(), ["texts"] = new JsonArray(), ["effects"] = new JsonArray() },
    };

    private static JsonObject Page(string id, string name, string background, IEnumerable<JsonObject> children, string? startFrameId) => new()
    {
        ["id"] = id,
        ["name"] = name,
        ["background"] = background,
        ["children"] = new JsonArray(children.Cast<JsonNode>().ToArray()),
        ["startFrameId"] = startFrameId,
    };

    private static JsonObject Node(string type, string id, string name, double x, double y, double w, double h) => new()
    {
        ["id"] = id,
        ["type"] = type,
        ["name"] = name,
        ["x"] = x,
        ["y"] = y,
        ["width"] = w,
        ["height"] = h,
    };

    private static JsonArray Children(JsonObject container)
    {
        if (container["children"] is not JsonArray children)
        {
            children = [];
            container["children"] = children;
        }

        return children;
    }

    private static JsonObject Frame(string id, string name, double x, double y, double w, double h, string? fill)
    {
        var frame = Node("frame", id, name, x, y, w, h);
        frame["fills"] = fill is null ? new JsonArray() : new JsonArray(Solid(fill));
        frame["children"] = new JsonArray();
        return frame;
    }

    private static JsonObject Rect(string id, string name, double x, double y, double w, double h, string? fill, double radius = 0)
    {
        var rect = Node("rect", id, name, x, y, w, h);
        rect["fills"] = fill is null ? new JsonArray() : new JsonArray(Solid(fill));
        if (radius > 0)
        {
            rect["cornerRadius"] = radius;
        }

        return rect;
    }

    /// <summary>A text whose box holds one line of the given line height (auto height): the stored size needs no measuring.</summary>
    private static JsonObject Label(string id, string name, double x, double y, double w, double h, string characters, JsonObject type, string colour, string? styleId)
    {
        var text = Node("text", id, name, x, y, w, h);
        text["characters"] = characters;
        text["text"] = type;
        text["autoResize"] = "height";
        text["fills"] = new JsonArray(Solid(colour));
        if (styleId is not null)
        {
            text["textStyleId"] = styleId;
        }

        return text;
    }

    /// <summary>An instance of a component: the size, fills, strokes, corners and effects of the component, its own overrides.</summary>
    private static JsonObject Instance(JsonObject component, string id, string name, double x, double y, JsonObject overrides)
    {
        var instance = Node("instance", id, name, x, y, component["width"]!.GetValue<double>(), component["height"]!.GetValue<double>());
        foreach (var key in new[] { "fills", "strokes", "strokeWidth", "strokeAlign", "cornerRadius", "effects", "fillStyleId", "effectStyleId", "clipContent" })
        {
            if (component[key] is { } value)
            {
                instance[key] = value.DeepClone();
            }
        }

        instance["componentId"] = component["id"]!.GetValue<string>();
        instance["overrides"] = overrides;
        return instance;
    }

    private static JsonObject Type(double size, double weight, double lineHeight, double letterSpacing = 0, string align = "left") => new()
    {
        ["fontFamily"] = "Inter",
        ["fontSize"] = size,
        ["fontWeight"] = weight,
        ["italic"] = false,
        ["lineHeight"] = lineHeight,
        ["letterSpacing"] = letterSpacing,
        ["align"] = align,
        ["decoration"] = "none",
        ["case"] = "none",
    };

    private static JsonObject Solid(string color, double opacity = 1) => opacity < 1
        ? new JsonObject { ["type"] = "solid", ["color"] = color, ["opacity"] = opacity }
        : new JsonObject { ["type"] = "solid", ["color"] = color };

    private static JsonObject Stop(double pos, string color, double opacity) => new() { ["pos"] = pos, ["color"] = color, ["opacity"] = opacity };

    private static JsonObject Shadow(string color, double opacity, double y, double blur, double spread) => new()
    {
        ["type"] = "dropShadow", ["color"] = color, ["opacity"] = opacity, ["x"] = 0, ["y"] = y, ["blur"] = blur, ["spread"] = spread,
    };

    private static JsonObject Layout(string mode, double gap, double[] padding, string align, string crossAlign) => new()
    {
        ["mode"] = mode,
        ["gap"] = gap,
        ["padding"] = new JsonArray(padding.Select(p => (JsonNode)JsonValue.Create(p)).ToArray()),
        ["align"] = align,
        ["crossAlign"] = crossAlign,
        ["wrap"] = false,
    };

    private static JsonObject Sizing(string horizontal, string vertical) => new() { ["horizontal"] = horizontal, ["vertical"] = vertical };

    private static JsonObject Constraints(string horizontal, string vertical) => new() { ["horizontal"] = horizontal, ["vertical"] = vertical };

    private static JsonObject ColorStyle(string id, string name, string color) => new() { ["id"] = id, ["name"] = name, ["paint"] = Solid(color) };

    private static JsonObject TextStyleEntry(string id, string name, JsonObject type) => new() { ["id"] = id, ["name"] = name, ["text"] = type };
}
