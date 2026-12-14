using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Services.Ai;
using MatFig.Services.Designs;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace MatFig.Tests;

/// <summary>
/// The design assistant: the layers of the instruction, the situation (what the model sees), the merges of its answers (fresh ids, placement, the scope of a change,
/// overrides, styles) and – on PostgreSQL – storing, the journal, settling the laid-out result and undo, owners only.
/// </summary>
public sealed class DesignAssistantTests
{
    private static JsonObject Starter() => FileContent.Parse(FileTemplates.Build(FileTemplates.Starter))!.AsObject();

    private static JsonObject Parse(string json) => FileContent.Parse(json)!.AsObject();

    private static AssistRequest Request(AiAction action, string prompt = "x", string pageId = "page-screens", params string[] selection)
        => new(action, prompt, pageId, selection, null, true, "en", 1);

    private static JsonObject Page(JsonObject doc, string id) => doc["pages"]!.AsArray().OfType<JsonObject>().First(p => p["id"]!.GetValue<string>() == id);

    private static List<JsonObject> All(JsonObject doc)
    {
        var list = new List<JsonObject>();
        void Visit(JsonObject n)
        {
            list.Add(n);
            foreach (var c in (n["children"] as JsonArray ?? []).OfType<JsonObject>())
            {
                Visit(c);
            }
        }

        foreach (var page in doc["pages"]!.AsArray().OfType<JsonObject>())
        {
            foreach (var n in (page["children"] as JsonArray ?? []).OfType<JsonObject>())
            {
                Visit(n);
            }
        }

        return list;
    }

    private static JsonObject Node(JsonObject doc, string id) => All(doc).First(n => n["id"]!.GetValue<string>() == id);

    private static double Num(JsonNode? n) => n!.GetValue<double>();

    // ---- the instruction and the situation ---------------------------------------------------------------------------------

    [Fact]
    public void The_instruction_is_layered_from_the_outside_in()
    {
        var settings = new AiSettings { Instruction = "SITE RULE", EditInstruction = "EDIT ADDITION" };
        var text = AiInstructions.System(settings, "OPERATOR RULE", AiAction.Edit, "de");
        Assert.True(text.IndexOf("OPERATOR RULE", StringComparison.Ordinal) < text.IndexOf("EDIT ADDITION", StringComparison.Ordinal));
        Assert.True(text.IndexOf("EDIT ADDITION", StringComparison.Ordinal) < text.IndexOf("SITE RULE", StringComparison.Ordinal));
        Assert.True(text.IndexOf("SITE RULE", StringComparison.Ordinal) < text.IndexOf("## Format (fixed)", StringComparison.Ordinal));
        Assert.Contains("\"changes\"", text, StringComparison.Ordinal);
        Assert.Contains("German", text, StringComparison.Ordinal);

        var plain = AiInstructions.System(new AiSettings(), null, AiAction.Generate, "en");
        Assert.DoesNotContain("## Operator", plain, StringComparison.Ordinal);
        Assert.Contains(AiInstructions.DefaultSite.Trim()[..40], plain, StringComparison.Ordinal);
        Assert.Contains("\"nodes\"", plain, StringComparison.Ordinal);
        Assert.Equal("nodes|frame|node", AiInstructions.RequiredField(AiAction.FromImage));
    }

    [Fact]
    public void The_situation_shows_the_page_styles_and_components_and_names_the_project_only_when_allowed()
    {
        var doc = Starter();
        var hidden = DesignAssistant.Situation(doc, Request(AiAction.Generate, "A settings screen"), null, null);
        Assert.Contains("Action: generate", hidden, StringComparison.Ordinal);
        Assert.Contains("- login \"Login\" 393 x 852 at 0, 0", hidden, StringComparison.Ordinal);
        Assert.Contains("c-primary \"Brand/Primary\"", hidden, StringComparison.Ordinal);
        Assert.Contains("t-body \"Body/Regular\"", hidden, StringComparison.Ordinal);
        Assert.Contains("btn-primary \"Button/Primary\" 345 x 52", hidden, StringComparison.Ordinal);
        Assert.Contains("btn-primary-label (text", hidden, StringComparison.Ordinal);
        Assert.Contains("An existing screen of the file", hidden, StringComparison.Ordinal);
        Assert.EndsWith("A settings screen", hidden, StringComparison.Ordinal);
        Assert.DoesNotContain("Project:", hidden, StringComparison.Ordinal);

        var shown = DesignAssistant.Situation(doc, Request(AiAction.Generate), new DesignAssistant.ProjectDetails("Orbit for Acme GmbH", "Habit tracker", "Mobile"), null);
        Assert.Contains("Project: Orbit for Acme GmbH", shown, StringComparison.Ordinal);
        Assert.Contains("File: Mobile", shown, StringComparison.Ordinal);

        var picture = DesignAssistant.Situation(doc, Request(AiAction.FromImage, ""), null, new ReferenceImage(4, "Sketch", 1170, 2532));
        Assert.Contains("(\"Sketch\", 1170 x 2532 px)", picture, StringComparison.Ordinal);
        Assert.Contains("Rebuild the screen of the picture.", picture, StringComparison.Ordinal);
    }

    [Fact]
    public void The_situation_of_a_change_shows_the_selection_and_what_its_instances_show()
    {
        var doc = Starter();
        var text = DesignAssistant.Situation(doc, Request(AiAction.Edit, "Rounder", "page-screens", "login-signin", "login-title"), null, null);
        Assert.Contains("Selected ids: login-signin, login-title", text, StringComparison.Ordinal);
        Assert.Contains("\"id\":\"login-signin/btn-primary-label\"", text, StringComparison.Ordinal);
        Assert.Contains("\"characters\":\"Sign in\"", text, StringComparison.Ordinal);
        Assert.Contains("\"id\":\"login-title\"", text, StringComparison.Ordinal);
        Assert.DoesNotContain("\"id\":\"home\"", text, StringComparison.Ordinal);

        var page = DesignAssistant.Situation(doc, Request(AiAction.Edit, "Darker"), null, null);
        Assert.Contains("Nothing is selected: the scope is the whole page", page, StringComparison.Ordinal);
        Assert.Contains("\"id\":\"home\"", page, StringComparison.Ordinal);
    }

    // ---- merging new screens ------------------------------------------------------------------------------------------------

    [Fact]
    public void A_new_screen_gets_fresh_ids_its_styles_and_a_place_to_the_right_of_the_content()
    {
        var doc = Starter();
        var answer = Parse("""
            {"message":"A settings screen.","nodes":[{"id":"login","type":"frame","name":"Settings","x":0,"y":0,"width":393,"height":852,"fillStyleId":"c-canvas","children":[
              {"id":"ai_1","type":"text","name":"Title","x":24,"y":60,"width":200,"height":36,"characters":"Settings","text":{"fontSize":10},"textStyleId":"t-display"},
              {"id":"ai_2","type":"instance","name":"Save","x":24,"y":760,"width":345,"height":52,"componentId":"btn-primary","overrides":{"btn-primary-label":{"characters":"Save"}}},
              {"id":"ai_3","type":"hologram","name":"Unknown"}]}]}
            """);
        var merged = DesignAssistant.Merge(doc, "page-screens", AiAction.Generate, answer, []);
        Assert.Null(merged.Problem);
        var screen = Page(merged.Doc!, "page-screens")["children"]!.AsArray().OfType<JsonObject>().Last();
        var id = screen["id"]!.GetValue<string>();
        Assert.NotEqual("login", id);
        Assert.Equal([id], merged.Focus);
        Assert.Equal(906 + DesignAssistant.Gap, Num(screen["x"]));
        Assert.Equal(0, Num(screen["y"]));
        Assert.Equal("Login", Node(merged.Doc!, "login")["name"]!.GetValue<string>());

        // the linked styles carry their values, the instance keeps its component and its overrides
        var canvas = doc["styles"]!["colors"]!.AsArray().OfType<JsonObject>().First(s => s["id"]!.GetValue<string>() == "c-canvas")["paint"]!["color"]!.GetValue<string>();
        Assert.Equal(canvas, screen["fills"]![0]!["color"]!.GetValue<string>());
        var title = screen["children"]![0]!.AsObject();
        Assert.Equal(30, Num(title["text"]!["fontSize"]));
        var save = screen["children"]![1]!.AsObject();
        Assert.Equal("btn-primary", save["componentId"]!.GetValue<string>());
        Assert.Equal("Save", save["overrides"]!["btn-primary-label"]!["characters"]!.GetValue<string>());

        var checkedDoc = FileContent.Normalize(merged.Doc, new HashSet<long>());
        Assert.True(checkedDoc.Ok);
        Assert.Equal(2, Node(checkedDoc.Doc!, id)["children"]!.AsArray().Count);
        Assert.Equal("Save", Node(checkedDoc.Doc!, save["id"]!.GetValue<string>())["overrides"]!["btn-primary-label"]!["characters"]!.GetValue<string>());
        Assert.Equal(All(checkedDoc.Doc!).Count, All(checkedDoc.Doc!).Select(n => n["id"]!.GetValue<string>()).Distinct().Count());
    }

    [Fact]
    public void Layers_without_a_frame_are_wrapped_and_several_screens_stand_side_by_side()
    {
        var empty = Parse(FileTemplates.Build(FileTemplates.Empty));
        var pageId = empty["pages"]![0]!["id"]!.GetValue<string>();
        var loose = DesignAssistant.Merge(empty, pageId, AiAction.Generate, Parse("""{"nodes":[{"type":"rect","x":10,"y":20,"width":100,"height":50},{"type":"text","x":10,"y":90,"width":100,"height":20,"characters":"Hi"}]}"""), []);
        var frame = Page(loose.Doc!, pageId)["children"]![0]!.AsObject();
        Assert.Equal("frame", frame["type"]!.GetValue<string>());
        Assert.Equal((0d, 0d, 100d, 90d), (Num(frame["x"]), Num(frame["y"]), Num(frame["width"]), Num(frame["height"])));
        Assert.Equal(0, Num(frame["children"]![0]!["x"]));
        Assert.Equal(70, Num(frame["children"]![1]!["y"]));

        var two = DesignAssistant.Merge(empty, pageId, AiAction.Generate, Parse("""
            {"nodes":[{"id":"a","type":"frame","x":0,"y":0,"width":393,"height":852,"children":[]},{"id":"b","type":"frame","x":0,"y":0,"width":393,"height":852,"children":[]}]}
            """), []);
        var screens = Page(two.Doc!, pageId)["children"]!.AsArray().OfType<JsonObject>().ToList();
        Assert.Equal(0, Num(screens[0]["x"]));
        Assert.Equal(393 + DesignAssistant.ReferenceGap, Num(screens[1]["x"]));
        Assert.NotNull(DesignAssistant.Merge(empty, pageId, AiAction.Generate, Parse("""{"message":"nothing"}"""), []).Problem);
    }

    [Fact]
    public void A_picture_stays_beside_the_new_screen_as_a_locked_reference()
    {
        var doc = Starter();
        var merged = DesignAssistant.Merge(doc, "page-screens", AiAction.FromImage,
            Parse("""{"frame":{"type":"frame","name":"Shot","x":0,"y":0,"width":390,"height":844,"children":[]}}"""), [], new ReferenceImage(7, "Screenshot", 1170, 2532));
        var children = Page(merged.Doc!, "page-screens")["children"]!.AsArray().OfType<JsonObject>().ToList();
        var reference = children[^2];
        var screen = children[^1];
        Assert.Equal("rect", reference["type"]!.GetValue<string>());
        Assert.True(reference["locked"]!.GetValue<bool>());
        Assert.Equal(7, reference["fills"]![0]!["imageId"]!.GetValue<long>());
        Assert.Equal(844, Num(reference["height"]));
        Assert.Equal(390, Num(reference["width"]), 1);
        Assert.Equal(906 + DesignAssistant.Gap, Num(reference["x"]));
        Assert.Equal(Num(reference["x"]) + Num(reference["width"]) + DesignAssistant.ReferenceGap, Num(screen["x"]), 3);
        Assert.Equal([screen["id"]!.GetValue<string>()], merged.Focus);

        // an image of another file does not pass the check: the reference loses its paint, nothing else
        var checkedDoc = FileContent.Normalize(merged.Doc, new HashSet<long> { 8 });
        Assert.Empty(Node(checkedDoc.Doc!, reference["id"]!.GetValue<string>())["fills"]!.AsArray());
    }

    [Fact]
    public void New_components_and_links_inside_an_answer_follow_their_new_ids()
    {
        var doc = Starter();
        var merged = DesignAssistant.Merge(doc, "page-screens", AiAction.Generate, Parse("""
            {"nodes":[
              {"id":"s1","type":"frame","x":0,"y":0,"width":393,"height":852,"children":[
                {"id":"chip","type":"component","x":0,"y":0,"width":80,"height":32,"children":[{"id":"chip-text","type":"text","x":8,"y":6,"width":64,"height":20,"characters":"Chip","text":{}}]},
                {"id":"i1","type":"instance","x":0,"y":40,"width":80,"height":32,"componentId":"chip","overrides":{"chip-text":{"characters":"New"}},
                 "prototype":{"interactions":[{"trigger":"click","action":"navigate","targetId":"s2"}]}},
                {"id":"i2","type":"instance","x":0,"y":80,"width":345,"height":52,"componentId":"btn-primary",
                 "prototype":{"interactions":[{"trigger":"click","action":"navigate","targetId":"home"}]}}]},
              {"id":"s2","type":"frame","x":500,"y":0,"width":393,"height":852,"children":[]}]}
            """), []);
        var checkedDoc = FileContent.Normalize(merged.Doc, null);
        Assert.True(checkedDoc.Ok);
        var screens = Page(checkedDoc.Doc!, "page-screens")["children"]!.AsArray().OfType<JsonObject>().ToList();
        var (first, second) = (screens[^2], screens[^1]);
        var chip = first["children"]![0]!.AsObject();
        var instance = first["children"]![1]!.AsObject();
        Assert.Equal(chip["id"]!.GetValue<string>(), instance["componentId"]!.GetValue<string>());
        Assert.Equal("New", instance["overrides"]![chip["children"]![0]!["id"]!.GetValue<string>()]!["characters"]!.GetValue<string>());
        Assert.Equal(second["id"]!.GetValue<string>(), instance["prototype"]!["interactions"]![0]!["targetId"]!.GetValue<string>());
        var other = first["children"]![2]!.AsObject();
        Assert.Equal("btn-primary", other["componentId"]!.GetValue<string>());
        Assert.Equal("home", other["prototype"]!["interactions"]![0]!["targetId"]!.GetValue<string>());
    }

    [Fact]
    public void A_new_instance_takes_the_look_and_size_of_its_component()
    {
        var doc = Starter();
        var component = Node(doc, "btn-primary");
        var merged = DesignAssistant.Merge(doc, "page-screens", AiAction.Generate, Parse("""
            {"nodes":[{"type":"frame","x":0,"y":0,"width":393,"height":852,"children":[
              {"id":"a","type":"instance","name":"Go","x":24,"y":700,"componentId":"btn-primary"},
              {"id":"b","type":"instance","name":"Flat","x":24,"y":770,"width":200,"height":40,"componentId":"btn-primary","fills":[],"cornerRadius":4}]}]}
            """), []);
        Assert.Null(merged.Problem);
        var screen = Page(merged.Doc!, "page-screens")["children"]!.AsArray().OfType<JsonObject>().Last();
        var go = screen["children"]![0]!.AsObject();
        Assert.Equal(component["fills"]!.ToJsonString(), go["fills"]!.ToJsonString());
        Assert.Equal(component["cornerRadius"]!.ToJsonString(), go["cornerRadius"]!.ToJsonString());
        Assert.Equal(component["fillStyleId"]?.ToJsonString(), go["fillStyleId"]?.ToJsonString());
        Assert.Equal(Num(component["width"]), Num(go["width"]));
        Assert.Equal(Num(component["height"]), Num(go["height"]));

        // what the answer gave stays
        var flat = screen["children"]![1]!.AsObject();
        Assert.Empty(flat["fills"]!.AsArray());
        Assert.Equal(4, Num(flat["cornerRadius"]));
        Assert.Equal(200, Num(flat["width"]));
        Assert.True(FileContent.Normalize(merged.Doc, null).Ok);
    }

    [Fact]
    public void An_instance_given_another_component_takes_its_look_and_drops_the_old_overrides()
    {
        var doc = Starter();
        var secondary = Node(doc, "btn-secondary");
        var merged = DesignAssistant.Merge(doc, "page-screens", AiAction.Edit, Parse("""{"changes":[{"id":"login-signin","set":{"componentId":"btn-secondary"}}]}"""), ["login-signin"]);
        Assert.Null(merged.Problem);
        var instance = Node(merged.Doc!, "login-signin");
        Assert.Equal("btn-secondary", instance["componentId"]!.GetValue<string>());
        Assert.Equal((secondary["fills"] ?? new JsonArray()).ToJsonString(), (instance["fills"] ?? new JsonArray()).ToJsonString());
        Assert.Equal((secondary["strokes"] ?? new JsonArray()).ToJsonString(), (instance["strokes"] ?? new JsonArray()).ToJsonString());
        Assert.Empty(instance["overrides"]!.AsObject());
    }

    [Fact]
    public void Without_a_selection_the_whole_page_is_the_scope()
    {
        var doc = Starter();
        var merged = DesignAssistant.Merge(doc, "page-screens", AiAction.Edit, Parse("""
            {"changes":[{"id":"home-title","set":{"characters":"Hallo"}},{"id":"btn-primary","set":{"name":"Other page"}}],
             "add":[{"node":{"type":"text","name":"Note","x":0,"y":-60,"width":200,"height":24,"characters":"Draft","text":{}}}]}
            """), []);
        Assert.Null(merged.Problem);
        Assert.Equal("Hallo", Node(merged.Doc!, "home-title")["characters"]!.GetValue<string>());
        Assert.Equal("Button/Primary", Node(merged.Doc!, "btn-primary")["name"]!.GetValue<string>());   // another page
        Assert.Equal(1, merged.Dropped);
        var note = Page(merged.Doc!, "page-screens")["children"]!.AsArray().OfType<JsonObject>().Last();
        Assert.Equal("Draft", note["characters"]!.GetValue<string>());
        Assert.Contains(note["id"]!.GetValue<string>(), merged.Focus);
    }

    [Fact]
    public void A_layer_inside_a_nested_instance_is_changed_by_its_path()
    {
        var doc = Starter();
        var merged = DesignAssistant.Merge(doc, "page-screens", AiAction.Edit, Parse("""
            {"changes":[{"id":"login-signin/btn-primary-label","set":{"visible":false,"fills":[{"type":"solid","color":"#ABCDEF"}]}}]}
            """), ["login-signin/btn-primary-label"]);
        Assert.Null(merged.Problem);
        var entry = Node(merged.Doc!, "login-signin")["overrides"]!["btn-primary-label"]!.AsObject();
        Assert.False(entry["visible"]!.GetValue<bool>());
        var checkedDoc = FileContent.Normalize(merged.Doc, null);
        Assert.Equal("#abcdef", Node(checkedDoc.Doc!, "login-signin")["overrides"]!["btn-primary-label"]!["fills"]![0]!["color"]!.GetValue<string>());
        Assert.Equal(["login-signin"], merged.Focus);
    }

    // ---- merging a change ---------------------------------------------------------------------------------------------------

    [Fact]
    public void A_change_touches_only_the_scope_merges_objects_and_detaches_styles()
    {
        var doc = Starter();
        var answer = Parse("""
            {"changes":[
              {"id":"login-title","set":{"characters":"Willkommen zurück","text":{"fontSize":32},"id":"evil","type":"rect"}},
              {"id":"login-subtitle","set":{"fills":[{"type":"solid","color":"#ff0000"}]}},
              {"id":"home","set":{"name":"Hacked"}}],
             "add":[{"parentId":"login","node":{"id":"login-title","type":"text","name":"Badge","x":24,"y":180,"width":80,"height":20,"characters":"NEU","text":{}}},
                    {"parentId":"home","node":{"type":"rect","x":0,"y":0,"width":10,"height":10}}],
             "remove":["login-terms","home-title"]}
            """);
        var merged = DesignAssistant.Merge(doc, "page-screens", AiAction.Edit, answer, ["login"]);
        Assert.Null(merged.Problem);
        var after = merged.Doc!;
        var title = Node(after, "login-title");
        Assert.Equal("text", title["type"]!.GetValue<string>());
        Assert.Equal("Willkommen zurück", title["characters"]!.GetValue<string>());
        Assert.Equal(32, Num(title["text"]!["fontSize"]));
        Assert.Equal(700, Num(title["text"]!["fontWeight"]));                 // merged, not replaced
        Assert.Null(title["textStyleId"]);                                    // a value set by hand detaches the style
        var subtitle = Node(after, "login-subtitle");
        Assert.Equal("#ff0000", subtitle["fills"]![0]!["color"]!.GetValue<string>());
        Assert.Null(subtitle["fillStyleId"]?.GetValue<string>());
        Assert.Equal("Home", Node(after, "home")["name"]!.GetValue<string>());  // outside the selection
        Assert.DoesNotContain(All(after), n => n["id"]!.GetValue<string>() == "login-terms");
        Assert.Contains(All(after), n => n["id"]!.GetValue<string>() == "home-title");
        var badge = All(after).Single(n => n["name"]?.GetValue<string>() == "Badge");
        Assert.NotEqual("login-title", badge["id"]!.GetValue<string>());
        Assert.Equal(3, merged.Dropped);                                      // the change of home, the add into home, the removal of home-title
        Assert.Contains(badge["id"]!.GetValue<string>(), merged.Focus);
        Assert.True(FileContent.Normalize(after, null).Ok);
    }

    [Fact]
    public void A_layer_an_instance_shows_is_changed_through_its_overrides()
    {
        var doc = Starter();
        var merged = DesignAssistant.Merge(doc, "page-screens", AiAction.Edit, Parse("""
            {"changes":[{"id":"login-signin/btn-primary-label","set":{"characters":"Anmelden","x":5,"text":{"fontWeight":700}}},
                        {"id":"login-signin","set":{"cornerRadius":26}}]}
            """), ["login-signin"]);
        var instance = Node(merged.Doc!, "login-signin");
        Assert.Equal("Anmelden", instance["overrides"]!["btn-primary-label"]!["characters"]!.GetValue<string>());
        Assert.Equal(700, Num(instance["overrides"]!["btn-primary-label"]!["text"]!["fontWeight"]));
        Assert.Null(instance["overrides"]!["btn-primary-label"]!["x"]);
        Assert.Equal(26, Num(instance["cornerRadius"]));
        var checkedDoc = FileContent.Normalize(merged.Doc, null);
        Assert.Equal("Anmelden", Node(checkedDoc.Doc!, "login-signin")["overrides"]!["btn-primary-label"]!["characters"]!.GetValue<string>());
    }

    [Fact]
    public void A_change_outside_the_selection_or_without_any_effect_is_refused()
    {
        var doc = Starter();
        Assert.NotNull(DesignAssistant.Merge(doc, "page-screens", AiAction.Edit, Parse("""{"changes":[{"id":"home","set":{"name":"X"}}]}"""), ["login"]).Problem);
        Assert.NotNull(DesignAssistant.Merge(doc, "page-screens", AiAction.Edit, Parse("""{"changes":[]}"""), []).Problem);

        // a component that instances still show is not removed
        var kept = DesignAssistant.Merge(doc, "page-components", AiAction.Edit, Parse("""{"changes":[{"id":"components-title","set":{"name":"T"}}],"remove":["btn-primary"]}"""), []);
        Assert.Contains(All(kept.Doc!), n => n["id"]!.GetValue<string>() == "btn-primary");
        Assert.Equal(1, kept.Dropped);
    }

    // ---- storing, settling, undo (PostgreSQL) ----------------------------------------------------------------------------------

    private static IServiceProvider Services()
        => new ServiceCollection().AddSingleton<IConfiguration>(new ConfigurationBuilder().Build()).BuildServiceProvider();

    [DbFact]
    public async Task An_answer_is_stored_settled_and_undone_from_the_journal_by_its_owner_only()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var owner = (await database.AddUserAsync("Owner")).Id;
        var admin = (await database.AddUserAsync("Admin", UserRole.Admin)).Id;
        var project = (await ProjectService.CreateAsync(db, owner, new ProjectInput("App", null, null))).Value!;
        var file = (await FileService.CreateAsync(db, owner, project.Id, null, FileTemplates.Starter)).Value!;
        var answer = Parse("""{"message":"Done","nodes":[{"type":"frame","name":"Settings","x":0,"y":0,"width":393,"height":852,"layout":{"mode":"vertical","gap":8,"padding":[24,24,24,24]},"children":[{"type":"rect","x":0,"y":0,"width":10,"height":10}]}]}""");
        var request = Request(AiAction.Generate, "A settings screen") with { Revision = file.Revision };

        // somebody else gets nothing
        var (_, denied) = await DesignAssistant.CommitAsync(db, admin, file.Id, request, answer, null, null);
        Assert.Equal(DesignAssistant.Codes.Denied, denied!.Code);
        var (_, previewDenied) = await DesignAssistant.PreviewAsync(db, Services(), admin, file.Id, request);
        Assert.Equal(DesignAssistant.Codes.Denied, previewDenied!.Code);

        var (preview, _) = await DesignAssistant.PreviewAsync(db, Services(), owner, file.Id, request);
        Assert.StartsWith("[system]", preview, StringComparison.Ordinal);
        Assert.Contains("[user]\n## Situation", preview, StringComparison.Ordinal);
        Assert.Contains("A settings screen", preview, StringComparison.Ordinal);

        // a picture is named in the instruction (never shown); only a picture of the same file
        var png = Convert.FromBase64String("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==");
        var picture = (await ImageService.UploadAsync(db, owner, file.Id, "Sketch", png)).Value!;
        var withPicture = Request(AiAction.FromImage, "") with { ImageId = picture.Id, Revision = file.Revision };
        var (pictureText, _) = await DesignAssistant.PreviewAsync(db, Services(), owner, file.Id, withPicture);
        Assert.Contains("(\"Sketch\", 1 x 1 px)", pictureText, StringComparison.Ordinal);
        Assert.EndsWith("[image: Sketch, image/png, 1 x 1 px, 1 KB]", pictureText, StringComparison.Ordinal);
        var other = (await FileService.CreateAsync(db, owner, project.Id, null, FileTemplates.Empty)).Value!;
        var (_, foreign) = await DesignAssistant.AssistAsync(db, Services(), owner, other.Id, withPicture with { Revision = other.Revision }, null, false);
        Assert.Equal(DesignAssistant.Codes.Invalid, foreign!.Code);

        var (result, failure) = await DesignAssistant.CommitAsync(db, owner, file.Id, request, answer, null, null);
        Assert.Null(failure);
        Assert.Equal(file.Revision + 1, result!.Revision);
        var stored = Parse(result.Doc);
        var screenId = Assert.Single(result.Focus);
        Assert.Equal("Settings", Node(stored, screenId)["name"]!.GetValue<string>());
        var journal = Assert.Single((await JournalService.ListAsync(db, owner, file.Id))!);
        Assert.True(journal.CanUndo);
        Assert.EndsWith(": A settings screen", journal.Label, StringComparison.Ordinal);

        // the editor laid the result out: the settle becomes part of the change of the AI
        var laid = (JsonObject)stored.DeepClone();
        Node(laid, screenId)["children"]![0]!["x"] = 24;
        Node(laid, screenId)["children"]![0]!["y"] = 24;
        Assert.True((await DesignAssistant.SettleAsync(db, admin, result.JournalId, result.Revision, laid)).NotAllowed);
        var settled = await DesignAssistant.SettleAsync(db, owner, result.JournalId, result.Revision, laid);
        Assert.True(settled.Ok);
        Assert.Equal(result.Revision + 1, settled.Value!.Revision);
        Assert.True((await DesignAssistant.SettleAsync(db, owner, result.JournalId, result.Revision, laid)).Conflict);   // only once, only from that revision

        var undone = await JournalService.UndoAsync(db, owner, result.JournalId);
        Assert.True(undone.Ok);
        Assert.False(undone.Value!.LostLaterChanges);
        Assert.DoesNotContain(All(Parse(undone.Value.File.Doc!)), n => n["id"]!.GetValue<string>() == screenId);

        // a change that changes nothing is refused and stores nothing
        var before = (await FileService.GetAsync(db, owner, file.Id))!.Revision;
        var (_, nothing) = await DesignAssistant.CommitAsync(db, owner, file.Id, Request(AiAction.Edit, "x", "page-screens", "login") with { Revision = before },
            Parse("""{"changes":[{"id":"login","set":{"name":"Login"}}]}"""), null, null);
        Assert.Equal(DesignAssistant.Codes.Invalid, nothing!.Code);
        Assert.Equal(before, (await FileService.GetAsync(db, owner, file.Id))!.Revision);

        // stopped by the person: nothing is stored, nothing is journaled
        using var stop = new CancellationTokenSource();
        await stop.CancelAsync();
        var (_, stopped) = await DesignAssistant.CommitAsync(db, owner, file.Id, Request(AiAction.Edit, "x", "page-screens", "login") with { Revision = before },
            Parse("""{"changes":[{"id":"login","set":{"name":"Sign-in"}}]}"""), null, null, stop.Token);
        Assert.NotNull(stopped);
        Assert.Equal(before, (await FileService.GetAsync(db, owner, file.Id))!.Revision);
        Assert.Single((await JournalService.ListAsync(db, owner, file.Id))!);

        // a save in between (another tab): the answer is merged into the newer state, not over it
        var current = Parse((await FileService.GetAsync(db, owner, file.Id))!.Content);
        Node(current, "home-title")["characters"] = "Saved elsewhere";
        var saved = await FileService.SaveAsync(db, owner, file.Id, before, current, force: false);
        Assert.True(saved.Ok);
        var (merged, _) = await DesignAssistant.CommitAsync(db, owner, file.Id, Request(AiAction.Edit, "x", "page-screens", "login-title") with { Revision = before },
            Parse("""{"changes":[{"id":"login-title","set":{"characters":"Hi"}}]}"""), null, null);
        var doc = Parse(merged!.Doc);
        Assert.Equal("Saved elsewhere", Node(doc, "home-title")["characters"]!.GetValue<string>());
        Assert.Equal("Hi", Node(doc, "login-title")["characters"]!.GetValue<string>());
        Assert.Equal(saved.Value!.Revision + 1, merged.Revision);
    }
}
