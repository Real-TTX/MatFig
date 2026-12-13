using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Services.Ai;
using MatFig.Services.Plans;
using MatFig.Services.Projects;

namespace MatFig.Tests;

/// <summary>The check of a plan (the boundary for the editor, the AI and the templates) and the merging of the answers of the AI.</summary>
public sealed class PlanContentTests
{
    private static JsonObject Parse(string json) => (JsonObject)JsonNode.Parse(json)!;

    [Fact]
    public void An_empty_or_missing_plan_is_the_empty_plan()
    {
        Assert.Equal(PlanContent.Empty, PlanContent.Normalize((string?)null).Json);
        Assert.Equal(PlanContent.Empty, PlanContent.Normalize("  ").Json);
        Assert.False(PlanContent.Normalize("not json").Ok);
        Assert.False(PlanContent.Normalize("[1,2]").Ok);
    }

    [Fact]
    public void Unknown_kinds_types_and_colours_are_dropped_or_replaced()
    {
        var result = PlanContent.Normalize("""
            {"walls":[{"id":"w1","a":[0,0],"b":[400,0],"t":500,"extra":"<script>"}],
             "openings":[{"id":"o1","wall":"w1","type":"portal","at":10},{"id":"o2","wall":"nope","type":"door"},{"id":"o3","wall":"w1","type":"door","at":-50,"w":90}],
             "rooms":[{"id":"r1","name":"  Living\u0007 ","type":"ballroom","pts":[[0,0],[400,0],[400,300]],"floor":"gold","wall":"red"}],
             "items":[{"id":"i1","kind":"rocket","x":1,"y":1},{"id":"i2","kind":"sofa","x":100,"y":100,"r":-90,"color":"#ABCDEF"}]}
            """);
        Assert.True(result.Ok);
        var plan = Parse(result.Json!);
        var wall = plan["walls"]![0]!;
        Assert.Equal(100, wall["t"]!.GetValue<double>());                     // thickness clamped
        Assert.Null(wall["extra"]);                                            // unknown fields go
        var openings = plan["openings"]!.AsArray();
        Assert.Single(openings);                                               // unknown type and unknown wall dropped
        Assert.Equal(45, openings[0]!["at"]!.GetValue<double>());              // kept inside the wall: half the width
        var room = plan["rooms"]![0]!;
        Assert.Equal("Living", room["name"]!.GetValue<string>());              // trimmed, no control characters
        Assert.Equal("other", room["type"]!.GetValue<string>());
        Assert.Equal(Catalog.DefaultFlooring("other"), room["floor"]!.GetValue<string>());
        Assert.Equal("#f3f0ea", room["wall"]!.GetValue<string>());
        var items = plan["items"]!.AsArray();
        Assert.Single(items);                                                  // a kind outside the catalog is dropped
        Assert.Equal(270, items[0]!["r"]!.GetValue<double>());                 // the angle normalised
        Assert.Equal("#abcdef", items[0]!["color"]!.GetValue<string>());
        Assert.Equal(3, result.Dropped);
    }

    [Fact]
    public void Wall_faces_and_room_finishes_come_from_the_allow_list()
    {
        var result = PlanContent.Normalize("""
            {"walls":[{"id":"w1","a":[0,0],"b":[400,0],"sides":{"n":{"finish":"brick"},"o":{"finish":"gold leaf","color":"#ffffff"}}},
                      {"id":"w2","a":[400,0],"b":[400,300],"sides":{"n":{"finish":"nope"},"o":null}}],
             "rooms":[{"id":"r1","type":"living","pts":[[0,0],[400,0],[400,300]],"finish":"wallpaperDamask"},{"id":"r2","type":"kids","pts":[[0,0],[100,0],[100,100]],"finish":"lava"}]}
            """);
        var plan = Parse(result.Json!);
        var sides = plan["walls"]![0]!["sides"]!;
        Assert.Equal("brick", sides["n"]!["finish"]!.GetValue<string>());
        Assert.Equal("#a4553b", sides["n"]!["color"]!.GetValue<string>());     // the usual colour of the finish when none was given
        Assert.Null(sides["o"]);                                               // an unknown finish is dropped
        Assert.Null(plan["walls"]![1]!["sides"]);                              // nothing valid: no sides at all
        Assert.Equal("wallpaperDamask", plan["rooms"]![0]!["finish"]!.GetValue<string>());
        Assert.Equal("paint", plan["rooms"]![1]!["finish"]!.GetValue<string>());
    }

    [Fact]
    public void Ids_stay_unique_and_openings_follow_a_renamed_wall()
    {
        var result = PlanContent.Normalize("""
            {"walls":[{"id":"bad id!","a":[0,0],"b":[300,0]},{"id":"w2","a":[300,0],"b":[300,300]},{"id":"w2","a":[0,0],"b":[0,300]}],
             "openings":[{"id":"o1","wall":"bad id!","type":"window","at":150}]}
            """);
        var plan = Parse(result.Json!);
        var ids = plan["walls"]!.AsArray().Select(w => w!["id"]!.GetValue<string>()).ToList();
        Assert.Equal(3, ids.Distinct().Count());
        Assert.Equal(ids[0], plan["openings"]![0]!["wall"]!.GetValue<string>());
    }

    [Fact]
    public void Too_many_objects_or_too_far_away_coordinates_are_refused()
    {
        var walls = string.Join(',', Enumerable.Range(0, PlanContent.MaxWalls + 1).Select(i => $$"""{"id":"w{{i}}","a":[0,{{i}}],"b":[100,{{i}}]}"""));
        Assert.False(PlanContent.Normalize($$"""{"walls":[{{walls}}]}""").Ok);
        var far = PlanContent.Normalize("""{"walls":[{"id":"w1","a":[0,0],"b":[9999999,0]}]}""");
        Assert.Empty(Parse(far.Json!)["walls"]!.AsArray());
    }

    [Fact]
    public void An_underlay_must_be_a_picture_of_the_project()
    {
        const string plan = """{"underlay":{"image":12,"scale":0.5,"opacity":3}}""";
        Assert.Null(Parse(PlanContent.Normalize(plan, new HashSet<long> { 7 }).Json!)["underlay"]);
        var kept = Parse(PlanContent.Normalize(plan, new HashSet<long> { 12 }).Json!)["underlay"]!;
        Assert.Equal(1, kept["opacity"]!.GetValue<double>());
    }

    [Fact]
    public void Every_template_passes_the_check_and_the_sample_flat_has_its_rooms()
    {
        foreach (var template in PlanTemplates.All)
        {
            Assert.True(PlanContent.Normalize(PlanTemplates.Build(template)).Ok, template);
        }

        var flat = PlanContent.Normalize(PlanTemplates.Build(PlanTemplates.Flat));
        Assert.Equal(0, flat.Dropped);
        var summary = PlanContent.Summarize(flat.Json);
        Assert.Equal(5, summary.Rooms.Count);
        Assert.InRange(summary.TotalAreaM2, 70, 80);
        Assert.Equal(5, summary.Doors);
        Assert.Equal(6, summary.Windows);
    }

    [Fact]
    public void The_living_area_counts_a_balcony_at_a_quarter_and_no_garage()
    {
        var summary = PlanContent.Summarize("""
            {"rooms":[{"id":"a","type":"living","pts":[[0,0],[400,0],[400,500],[0,500]]},
                      {"id":"b","type":"balcony","pts":[[0,0],[400,0],[400,200],[0,200]]},
                      {"id":"c","type":"garage","pts":[[0,0],[300,0],[300,600],[0,600]]}]}
            """);
        Assert.Equal(20 + 8 + 18, summary.TotalAreaM2, 3);
        Assert.Equal(20 + 2, summary.LivingAreaM2, 3);
    }

    [Fact]
    public void Furnishing_puts_only_the_pieces_inside_the_room_and_replaces_what_stood_there()
    {
        var current = Parse("""
            {"v":1,"walls":[],"openings":[],
             "rooms":[{"id":"r1","name":"Living","type":"living","pts":[[0,0],[400,0],[400,400],[0,400]]}],
             "items":[{"id":"old","kind":"chair","x":100,"y":100},{"id":"outside","kind":"chair","x":900,"y":900}]}
            """);
        var answer = Parse("""{"message":"ok","items":[{"id":"ai_1","kind":"sofa","x":200,"y":300},{"id":"ai_2","kind":"plant","x":-50,"y":10}],"wall":"#eeeeee","floor":"walnut"}""");
        var (plan, problem) = PlanAssistant.MergeFurnish(current, answer, "r1", keepItems: false);
        Assert.Null(problem);
        var ids = plan!["items"]!.AsArray().Select(i => i!["id"]!.GetValue<string>()).ToList();
        Assert.Equal(["outside", "ai_1"], ids);
        Assert.Equal("#eeeeee", plan["rooms"]![0]!["wall"]!.GetValue<string>());
        Assert.Equal("walnut", plan["rooms"]![0]!["floor"]!.GetValue<string>());

        var (kept, _) = PlanAssistant.MergeFurnish(current, answer, "r1", keepItems: true);
        Assert.Equal(3, kept!["items"]!.AsArray().Count);
    }

    [Fact]
    public void A_sketch_replaces_the_plan_and_lays_the_picture_under_it()
    {
        var answer = Parse("""{"walls":[{"id":"ai_w1","a":[0,0],"b":[800,0]},{"id":"ai_w2","a":[800,0],"b":[800,600]}],"rooms":[],"outline":[0.1,0.2,0.9,0.8]}""");
        var image = new ProjectImage { Id = 5, Width = 1000, Height = 800 };
        var (plan, problem) = PlanAssistant.MergeSketch(Parse(PlanContent.Empty), answer, image);
        Assert.Null(problem);
        var underlay = plan!["underlay"]!;
        Assert.Equal(5, underlay["image"]!.GetValue<long>());
        Assert.Equal(1.0, underlay["scale"]!.GetValue<double>(), 3);           // 800 cm over 80 % of 1000 px
        Assert.Equal(-100, underlay["x"]!.GetValue<double>(), 3);
        Assert.Equal(-160, underlay["y"]!.GetValue<double>(), 3);
        Assert.NotNull(PlanAssistant.MergeSketch(Parse(PlanContent.Empty), Parse("""{"message":"no walls"}"""), image).Problem);
    }

    [Fact]
    public void A_change_keeps_the_underlay()
    {
        var current = Parse("""{"v":1,"walls":[],"underlay":{"image":3,"scale":1}}""");
        var (plan, _) = PlanAssistant.MergeEdit(current, Parse("""{"plan":{"walls":[{"id":"w","a":[0,0],"b":[100,0]}],"underlay":{"image":99}}}"""));
        Assert.Equal(3, plan!["underlay"]!["image"]!.GetValue<long>());
    }

    [Fact]
    public void The_instruction_is_layered_from_the_outside_in()
    {
        var settings = new AiSettings { Instruction = "SITE RULE", FurnishInstruction = "FURNISH ADDITION" };
        var text = AiInstructions.System(settings, "OPERATOR RULE", AiAction.Furnish, "de");
        Assert.True(text.IndexOf("OPERATOR RULE", StringComparison.Ordinal) < text.IndexOf("FURNISH ADDITION", StringComparison.Ordinal));
        Assert.True(text.IndexOf("FURNISH ADDITION", StringComparison.Ordinal) < text.IndexOf("SITE RULE", StringComparison.Ordinal));
        Assert.True(text.IndexOf("SITE RULE", StringComparison.Ordinal) < text.IndexOf("## Format (fixed)", StringComparison.Ordinal));
        Assert.Contains("German", text, StringComparison.Ordinal);
        Assert.DoesNotContain("## Operator", AiInstructions.System(new AiSettings(), null, AiAction.Edit, "en"), StringComparison.Ordinal);
        Assert.Contains(AiInstructions.DefaultSite.Trim()[..40], AiInstructions.System(new AiSettings(), null, AiAction.Edit, "en"), StringComparison.Ordinal);
    }

    [Fact]
    public void The_situation_names_the_project_only_when_allowed()
    {
        var project = new Project { Name = "Haus Meier", Address = "Lindenstraße 4, Kassel" };
        var floor = new Floor { Name = "EG", CeilingHeight = 250, WallThickness = 12 };
        var plan = Parse(PlanContent.Empty);
        var hidden = PlanAssistant.Situation(new AiSettings(), project, floor, plan, null, AiAction.Edit, "wider", false);
        Assert.DoesNotContain("Meier", hidden, StringComparison.Ordinal);
        Assert.DoesNotContain("Lindenstraße", hidden, StringComparison.Ordinal);
        var shown = PlanAssistant.Situation(new AiSettings { SendProjectDetails = true }, project, floor, plan, null, AiAction.Edit, "wider", false);
        Assert.Contains("Lindenstraße", shown, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x07, 0x80, 0, 0, 0x04, 0x38 }, "image/png", 1920, 1080)]
    public void The_type_and_size_of_a_picture_come_from_its_header(byte[] data, string type, int width, int height)
    {
        var info = ImageService.Inspect(data);
        Assert.NotNull(info);
        Assert.Equal((type, width, height), (info!.ContentType, info.Width, info.Height));
    }

    [Fact]
    public void An_svg_or_anything_else_is_no_picture()
    {
        Assert.Null(ImageService.Inspect("<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>"u8));
        Assert.Null(ImageService.Inspect([1, 2, 3]));
    }
}
