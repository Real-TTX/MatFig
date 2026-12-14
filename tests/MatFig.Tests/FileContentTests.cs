using System.Text;
using System.Text.Json.Nodes;
using MatFig.Services.Designs;

namespace MatFig.Tests;

/// <summary>THE check of a design document (docs/FIG-FORMAT.md): what is dropped, clamped, renamed and followed, what is refused; the templates and the thumbnails.</summary>
public sealed class FileContentTests
{
    private static readonly HashSet<long> NoImages = [];

    private static JsonObject Check(string json, IReadOnlySet<long>? images = null)
    {
        var result = FileContent.Normalize(json, images ?? NoImages);
        Assert.True(result.Ok, result.Error);
        return result.Doc!;
    }

    private static JsonObject Page(JsonObject doc, int index = 0) => (JsonObject)doc["pages"]![index]!;

    private static JsonObject Child(JsonObject parent, int index) => (JsonObject)parent["children"]![index]!;

    private static string Doc(string children, string styles = "{}", string pageExtra = "")
        => $$"""{"version":1,"pages":[{"id":"p1","name":"Page","children":[{{children}}]{{pageExtra}}}],"styles":{{styles}}}""";

    [Fact]
    public void Unknown_fields_and_unknown_types_are_dropped()
    {
        var doc = Check(Doc("""
            {"id":"f1","type":"frame","name":"Screen","x":0,"y":0,"width":100,"height":100,"secret":"x","onclick":"alert(1)","children":[
              {"id":"r1","type":"rect","x":1,"y":2,"width":3,"height":4,"html":"<b>"},
              {"id":"v1","type":"video","x":0,"y":0,"width":10,"height":10,"children":[{"id":"r2","type":"rect"}]},
              {"id":"t1","type":"text","x":0,"y":0,"width":10,"height":10,"characters":"Hi","text":{"fontFamily":"Inter","fontSize":16,"shadow":"1px"},"componentId":"x"}
            ]}
            """));
        var frame = Child(Page(doc), 0);
        Assert.False(frame.ContainsKey("secret"));
        Assert.False(frame.ContainsKey("onclick"));
        var children = frame["children"]!.AsArray();
        Assert.Equal(2, children.Count);
        Assert.False(children[0]!.AsObject().ContainsKey("html"));
        Assert.Equal("t1", children[1]!["id"]!.GetValue<string>());
        Assert.False(children[1]!["text"]!.AsObject().ContainsKey("shadow"));
        Assert.False(children[1]!.AsObject().ContainsKey("componentId"));
        Assert.False(doc.ContainsKey("x"));
    }

    [Fact]
    public void Numbers_are_clamped_and_kinds_come_from_the_allow_lists()
    {
        var doc = Check(Doc("""
            {"id":"r1","type":"rect","x":5000000,"y":-9000000,"width":-5,"height":2000000,"rotation":900,"opacity":3,"blendMode":"exclusion",
             "strokeWidth":5000,"strokeAlign":"middle","strokeDash":[1,2,3,4,5,6,7,8,9,10],"cornerRadius":[1,2,3],"fills":[{"type":"solid","color":"#ABC","opacity":-1}]},
            {"id":"s1","type":"star","x":0,"y":0,"width":10,"height":10,"points":100,"innerRatio":0},
            {"id":"t1","type":"text","x":0,"y":0,"width":10,"height":10,"characters":"x","text":{"fontSize":5000,"fontWeight":950,"fontFamily":"Comic<Sans>","align":"middle"}}
            """));
        var rect = Child(Page(doc), 0);
        Assert.Equal(1_000_000, rect["x"]!.GetValue<double>());
        Assert.Equal(-1_000_000, rect["y"]!.GetValue<double>());
        Assert.Equal(0, rect["width"]!.GetValue<double>());
        Assert.Equal(1_000_000, rect["height"]!.GetValue<double>());
        Assert.Equal(360, rect["rotation"]!.GetValue<double>());
        Assert.Equal(1, rect["opacity"]!.GetValue<double>());
        Assert.False(rect.ContainsKey("blendMode"));
        Assert.Equal(1000, rect["strokeWidth"]!.GetValue<double>());
        Assert.False(rect.ContainsKey("strokeAlign"));
        Assert.Equal(8, rect["strokeDash"]!.AsArray().Count);
        Assert.False(rect.ContainsKey("cornerRadius"));
        var fill = rect["fills"]![0]!;
        Assert.Equal("#aabbcc", fill["color"]!.GetValue<string>());
        Assert.Equal(0, fill["opacity"]!.GetValue<double>());

        var star = Child(Page(doc), 1);
        Assert.Equal(60, star["points"]!.GetValue<int>());
        Assert.Equal(0.05, star["innerRatio"]!.GetValue<double>());

        var text = Child(Page(doc), 2)["text"]!;
        Assert.Equal(1000, text["fontSize"]!.GetValue<double>());
        Assert.Equal(900, text["fontWeight"]!.GetValue<double>());
        Assert.Null(text["fontFamily"]);
        Assert.Null(text["align"]);
    }

    [Fact]
    public void Colours_are_lower_case_hex_and_a_paint_without_one_is_dropped()
    {
        var doc = Check(Doc("""
            {"id":"r1","type":"rect","x":0,"y":0,"width":1,"height":1,"fills":[
              {"type":"solid","color":"red"},{"type":"solid","color":"#FF00AA80"},{"type":"linear","stops":[{"pos":0,"color":"#000"}]},
              {"type":"linear","angle":400,"stops":[{"pos":-1,"color":"#000000"},{"pos":2,"color":"url(x)"},{"pos":0.5,"color":"#FFFFFF"}]},{"type":"pattern"}]}
            """));
        var fills = Child(Page(doc), 0)["fills"]!.AsArray();
        Assert.Equal(2, fills.Count);
        Assert.Equal("#ff00aa", fills[0]!["color"]!.GetValue<string>());
        Assert.Equal(360, fills[1]!["angle"]!.GetValue<double>());
        Assert.Equal(2, fills[1]!["stops"]!.AsArray().Count);
        Assert.Equal(0, fills[1]!["stops"]![0]!["pos"]!.GetValue<double>());
    }

    [Fact]
    public void Ids_are_made_unique_and_the_references_follow_a_renamed_id()
    {
        var doc = Check("""
            {"version":1,"pages":[{"id":"p1","name":"A","startFrameId":"screen two","children":[
              {"id":"same","type":"frame","x":0,"y":0,"width":10,"height":10,"children":[]},
              {"id":"screen two","type":"frame","x":20,"y":0,"width":10,"height":10,"children":[],
               "prototype":{"interactions":[{"trigger":"click","action":"navigate","targetId":"same"},{"action":"navigate","targetId":"nowhere"}]}},
              {"id":"bad id!","type":"component","x":0,"y":40,"width":10,"height":10,"children":[{"id":"same","type":"text","x":0,"y":0,"width":5,"height":5,"characters":"Label"}]},
              {"id":"i1","type":"instance","x":0,"y":80,"width":10,"height":10,"componentId":"bad id!","overrides":{"same":{"characters":"Go","secret":1},"ghost":{"characters":"x"}},
               "fillStyleId":"c1","textStyleId":"c1","effectStyleId":"none"}
            ]},{"id":"p1","name":"B","children":[]}],
            "styles":{"colors":[{"id":"c1","name":"Brand","paint":{"type":"solid","color":"#123456"}}],"texts":[],"effects":[]}}
            """);
        var ids = new List<string>();
        foreach (var page in doc["pages"]!.AsArray())
        {
            ids.Add(page!["id"]!.GetValue<string>());
            Collect(page["children"]!.AsArray(), ids);
        }

        ids.Add(doc["styles"]!["colors"]![0]!["id"]!.GetValue<string>());
        Assert.Equal(ids.Count, ids.Distinct().Count());
        Assert.All(ids, id => Assert.True(FileContent.IsId(id), id));

        var a = Page(doc);
        var first = Child(a, 0);
        var second = Child(a, 1);
        var component = Child(a, 2);
        var instance = Child(a, 3);
        Assert.Equal("same", first["id"]!.GetValue<string>());
        Assert.NotEqual("screen two", second["id"]!.GetValue<string>());

        // the page names its start frame by the renamed id; the interaction follows the first frame named "same", an unknown target is cleared
        Assert.Equal(second["id"]!.GetValue<string>(), a["startFrameId"]!.GetValue<string>());
        var interactions = second["prototype"]!["interactions"]!.AsArray();
        Assert.Equal("same", interactions[0]!["targetId"]!.GetValue<string>());
        Assert.Null(interactions[1]!["targetId"]);

        // the instance follows its renamed component; the override follows the renamed node inside it, a key of no node goes
        Assert.Equal(component["id"]!.GetValue<string>(), instance["componentId"]!.GetValue<string>());
        var label = Child(component, 0)["id"]!.GetValue<string>();
        Assert.NotEqual("same", label);
        var overrides = instance["overrides"]!.AsObject();
        Assert.Single(overrides);
        Assert.Equal("Go", overrides[label]!["characters"]!.GetValue<string>());
        Assert.False(overrides[label]!.AsObject().ContainsKey("secret"));

        // a colour style resolves as a fill style, not as a text style; an unknown style is cleared
        Assert.Equal("c1", instance["fillStyleId"]!.GetValue<string>());
        Assert.Null(instance["textStyleId"]);
        Assert.Null(instance["effectStyleId"]);
        Assert.True(instance.ContainsKey("effectStyleId"));
    }

    private static void Collect(JsonArray nodes, List<string> ids)
    {
        foreach (var n in nodes)
        {
            ids.Add(n!["id"]!.GetValue<string>());
            if (n["children"] is JsonArray children)
            {
                Collect(children, ids);
            }
        }
    }

    [Fact]
    public void An_override_inside_a_nested_instance_names_the_path_of_ids()
    {
        var doc = Check(Doc("""
            {"id":"btn","type":"component","x":0,"y":0,"width":10,"height":10,"children":[{"id":"label","type":"text","x":0,"y":0,"width":5,"height":5,"characters":"OK"}]},
            {"id":"card","type":"component","x":0,"y":20,"width":10,"height":10,"children":[{"id":"cta","type":"instance","x":0,"y":0,"width":10,"height":10,"componentId":"btn"}]},
            {"id":"i","type":"instance","x":0,"y":40,"width":10,"height":10,"componentId":"card",
             "overrides":{"cta/label":{"characters":"Buy"},"cta/nothing":{"characters":"x"},"label":{"characters":"y"},"cta":{"opacity":0.5},"x/y/z":{"visible":false}}}
            """));
        var overrides = Child(Page(doc), 2)["overrides"]!.AsObject();
        Assert.Equal(["cta", "cta/label"], overrides.Select(o => o.Key).Order(StringComparer.Ordinal));
        Assert.Equal("Buy", overrides["cta/label"]!["characters"]!.GetValue<string>());

        // the thumbnail shows the text of the nested override
        Assert.Contains(">Buy</tspan>", FileSvg.Render(doc), StringComparison.Ordinal);
    }

    [Fact]
    public void An_instance_that_would_show_itself_loses_its_component()
    {
        var doc = Check(Doc("""
            {"id":"a","type":"component","x":0,"y":0,"width":10,"height":10,"children":[{"id":"ia","type":"instance","x":0,"y":0,"width":5,"height":5,"componentId":"b"}]},
            {"id":"b","type":"component","x":0,"y":20,"width":10,"height":10,"children":[{"id":"ib","type":"instance","x":0,"y":0,"width":5,"height":5,"componentId":"a"}]},
            {"id":"c","type":"component","x":0,"y":40,"width":10,"height":10,"children":[{"id":"ic","type":"instance","x":0,"y":0,"width":5,"height":5,"componentId":"c"}]},
            {"id":"top","type":"instance","x":0,"y":60,"width":10,"height":10,"componentId":"a"}
            """));
        var page = Page(doc);
        var ia = Child(Child(page, 0), 0)["componentId"];
        var ib = Child(Child(page, 1), 0)["componentId"];
        Assert.True(ia is null || ib is null, "one reference of the cycle a → b → a is cut");
        Assert.False(ia is null && ib is null, "only one reference is cut");
        Assert.Null(Child(Child(page, 2), 0)["componentId"]);
        Assert.Equal("a", Child(page, 3)["componentId"]!.GetValue<string>());
    }

    [Fact]
    public void Thousands_of_instances_that_show_themselves_are_cut_in_one_pass()
    {
        // a component holding 9,500 instances of itself (500 of them 40 groups deep): every reference is cut, in about linear time
        var children = new List<string>();
        for (var i = 0; i < 9_000; i++)
        {
            children.Add($$"""{"id":"x{{i}}","type":"instance","x":0,"y":0,"width":1,"height":1,"componentId":"c"}""");
        }

        for (var i = 0; i < 500; i++)
        {
            var node = $$"""{"id":"i{{i}}","type":"instance","x":0,"y":0,"width":1,"height":1,"componentId":"c"}""";
            for (var d = 0; d < 40; d++)
            {
                node = $$"""{"id":"g{{i}}_{{d}}","type":"group","x":0,"y":0,"width":1,"height":1,"children":[{{node}}]}""";
            }

            children.Add(node);
        }

        var json = Doc($$"""{"id":"c","type":"component","x":0,"y":0,"width":10,"height":10,"children":[{{string.Join(",", children)}}]}""");
        var watch = System.Diagnostics.Stopwatch.StartNew();
        var doc = Check(json);
        watch.Stop();
        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(10), $"took {watch.Elapsed}");
        var cut = 0;
        var stack = new Stack<JsonObject>([Child(Page(doc), 0)]);
        while (stack.Count > 0)
        {
            var node = stack.Pop();
            if (node["type"]!.GetValue<string>() == "instance")
            {
                Assert.Null(node["componentId"]);
                cut++;
            }

            foreach (var child in node["children"]?.AsArray() ?? [])
            {
                stack.Push((JsonObject)child!);
            }
        }

        Assert.Equal(9_500, cut);
    }

    [Fact]
    public void A_thumbnail_does_not_copy_what_an_instance_hides()
    {
        // 2,000 instances of a component whose only child is a hidden group of 10,000 rectangles: drawn at once
        var rects = string.Join(",", Enumerable.Range(0, 10_000).Select(i => $$"""{"id":"r{{i}}","type":"rect","x":{{i % 100}},"y":{{i / 100}},"width":1,"height":1}"""));
        var instances = string.Join(",", Enumerable.Range(0, 2_000).Select(i => $$"""{"id":"i{{i}}","type":"instance","x":{{i % 50 * 12}},"y":{{i / 50 * 12}},"width":10,"height":10,"componentId":"c"}"""));
        var json = Doc($$"""
            {"id":"c","type":"component","x":-100,"y":-100,"width":10,"height":10,"children":[{"id":"hidden","type":"group","visible":false,"x":0,"y":0,"width":100,"height":100,"children":[{{rects}}]}]},
            {"id":"f","type":"frame","x":0,"y":0,"width":600,"height":500,"children":[{{instances}}]}
            """);
        var doc = Check(json);
        var watch = System.Diagnostics.Stopwatch.StartNew();
        var svg = FileSvg.Render(doc);
        watch.Stop();
        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(5), $"took {watch.Elapsed}");
        Assert.StartsWith("<svg", svg, StringComparison.Ordinal);
    }

    [Fact]
    public void An_override_of_a_nested_node_still_shows_in_the_thumbnail_when_the_component_holds_it_deep()
    {
        var doc = Check(Doc("""
            {"id":"c","type":"component","x":0,"y":0,"width":100,"height":40,"children":[
              {"id":"g","type":"group","x":0,"y":0,"width":100,"height":40,"children":[
                {"id":"label","type":"text","x":0,"y":0,"width":100,"height":20,"characters":"Old"},
                {"id":"gone","type":"text","x":0,"y":20,"width":100,"height":20,"characters":"Visible"}]}]},
            {"id":"i","type":"instance","x":0,"y":100,"width":100,"height":40,"componentId":"c","overrides":{"label":{"characters":"New"},"gone":{"visible":false}}}
            """));
        var svg = FileSvg.Render(doc);
        Assert.Contains(">New</tspan>", svg, StringComparison.Ordinal);
        Assert.Contains(">Old</tspan>", svg, StringComparison.Ordinal);
        Assert.Equal(1, svg.Split(">Visible</tspan>").Length - 1);
    }

    [Fact]
    public void An_image_paint_needs_an_image_of_the_same_file()
    {
        var json = Doc("""
            {"id":"r1","type":"rect","x":0,"y":0,"width":10,"height":10,"fills":[
              {"type":"image","imageId":7,"scaleMode":"fit"},{"type":"image","imageId":99},{"type":"image","imageId":null},{"type":"image","imageId":"7"},{"type":"image","imageId":-7}]}
            """);
        var fills = Child(Page(Check(json, new HashSet<long> { 7 })), 0)["fills"]!.AsArray();
        Assert.Equal(2, fills.Count);
        Assert.Equal(7, fills[0]!["imageId"]!.GetValue<long>());
        Assert.Equal("fit", fills[0]!["scaleMode"]!.GetValue<string>());
        Assert.Null(fills[1]!["imageId"]);

        // the same document checked for another file keeps none of its images
        var other = Child(Page(Check(json, new HashSet<long> { 8 })), 0)["fills"]!.AsArray();
        Assert.Single(other);
    }

    [Theory]
    [InlineData("M0 0 L10 10 Z", "M0 0 L10 10 Z")]
    [InlineData("M0,0 C1E2,2 3,4 5,6z\"><script>alert(1)</script>", "M0,0 C1e2,2 3,4 5,6zsctalet1sct")]
    [InlineData("javascript:alert(1)", "")]
    [InlineData("  M 1 2\nL 3 4  ", "M 1 2 L 3 4")]
    [InlineData("url(#x) M0 0", "")]
    public void Path_data_keeps_only_the_characters_of_svg_paths(string d, string expected)
    {
        var doc = Check(Doc($$$"""{"id":"v","type":"path","x":0,"y":0,"width":10,"height":10,"path":{"d":{{{JsonValue.Create(d).ToJsonString()}}},"w":10,"h":-3}}"""));
        var path = Child(Page(doc), 0)["path"]!;
        Assert.Equal(expected, path["d"]!.GetValue<string>());
        Assert.Equal(0, path["h"]!.GetValue<double>());
    }

    [Fact]
    public void A_link_of_a_prototype_goes_only_to_the_web_or_a_mail_address()
    {
        var doc = Check(Doc("""
            {"id":"f","type":"frame","x":0,"y":0,"width":10,"height":10,"children":[],"prototype":{"interactions":[
              {"trigger":"click","action":"url","url":"javascript:alert(1)"},{"action":"url","url":"https://example.com/a?b=c"},{"action":"url","url":"mailto:a@example.com"},
              {"trigger":"press","action":"teleport","transition":"warp","duration":99999,"delay":-5}]}}
            """));
        var list = Child(Page(doc), 0)["prototype"]!["interactions"]!.AsArray();
        Assert.Equal(4, list.Count);
        Assert.Equal(string.Empty, list[0]!["url"]!.GetValue<string>());
        Assert.Equal("https://example.com/a?b=c", list[1]!["url"]!.GetValue<string>());
        Assert.Equal("mailto:a@example.com", list[2]!["url"]!.GetValue<string>());
        Assert.Equal("click", list[3]!["trigger"]!.GetValue<string>());
        Assert.Equal("navigate", list[3]!["action"]!.GetValue<string>());
        Assert.Null(list[3]!["transition"]);
        Assert.Equal(5000, list[3]!["duration"]!.GetValue<double>());
        Assert.Equal(0, list[3]!["delay"]!.GetValue<double>());
    }

    [Fact]
    public void Fill_needs_an_auto_layout_parent_and_hug_an_auto_layout_container_or_text()
    {
        var doc = Check(Doc("""
            {"id":"f","type":"frame","x":0,"y":0,"width":100,"height":100,"sizing":{"horizontal":"hug","vertical":"fill"},"layout":{"mode":"none"},"children":[
              {"id":"r","type":"rect","x":0,"y":0,"width":10,"height":10,"sizing":{"horizontal":"fill","vertical":"hug"}}]},
            {"id":"g","type":"frame","x":0,"y":0,"width":100,"height":100,"sizing":{"horizontal":"hug","vertical":"fixed"},"layout":{"mode":"vertical","gap":8,"padding":12},"children":[
              {"id":"t","type":"text","x":0,"y":0,"width":10,"height":10,"characters":"a","sizing":{"horizontal":"fill","vertical":"hug"}}]}
            """));
        var page = Page(doc);
        Assert.Equal("fixed", Child(page, 0)["sizing"]!["horizontal"]!.GetValue<string>());
        Assert.Equal("fixed", Child(page, 0)["sizing"]!["vertical"]!.GetValue<string>());
        Assert.Equal("fixed", Child(Child(page, 0), 0)["sizing"]!["horizontal"]!.GetValue<string>());
        Assert.Equal("fixed", Child(Child(page, 0), 0)["sizing"]!["vertical"]!.GetValue<string>());
        Assert.Equal("hug", Child(page, 1)["sizing"]!["horizontal"]!.GetValue<string>());
        Assert.Equal("fill", Child(Child(page, 1), 0)["sizing"]!["horizontal"]!.GetValue<string>());
        Assert.Equal("hug", Child(Child(page, 1), 0)["sizing"]!["vertical"]!.GetValue<string>());
        Assert.Equal(new double[] { 12, 12, 12, 12 }, Child(page, 1)["layout"]!["padding"]!.AsArray().Select(p => p!.GetValue<double>()));
    }

    [Fact]
    public void A_document_beyond_the_limits_is_refused_never_cut()
    {
        var pages = string.Join(',', Enumerable.Range(0, FileContent.MaxPages + 1).Select(i => $$"""{"id":"p{{i}}","name":"P","children":[]}"""));
        var tooManyPages = FileContent.Normalize($$"""{"version":1,"pages":[{{pages}}]}""", NoImages);
        Assert.True(tooManyPages.TooLarge);
        Assert.False(tooManyPages.Ok);

        var nodes = string.Join(',', Enumerable.Range(0, FileContent.MaxNodes + 1).Select(i => $$"""{"type":"rect","id":"r{{i}}"}"""));
        Assert.True(FileContent.Normalize(Doc(nodes), NoImages).TooLarge);
        Assert.True(FileContent.Normalize(Doc(string.Join(',', Enumerable.Range(0, FileContent.MaxNodes).Select(i => $$"""{"type":"rect","id":"r{{i}}"}"""))), NoImages).Ok);

        string Nested(int depth) => depth == 0 ? """{"type":"rect"}""" : $$"""{"type":"group","children":[{{Nested(depth - 1)}}]}""";
        Assert.True(FileContent.Normalize(Doc(Nested(FileContent.MaxDepth - 1)), NoImages).Ok);
        Assert.True(FileContent.Normalize(Doc(Nested(FileContent.MaxDepth)), NoImages).TooLarge);
        Assert.True(FileContent.Normalize(Doc(Nested(600)), NoImages).TooLarge);

        var longPath = "M0 0" + string.Concat(Enumerable.Repeat(" L1 1", FileContent.MaxPathData / 5));
        Assert.True(FileContent.Normalize(Doc($$$"""{"type":"path","path":{"d":"{{{longPath}}}","w":1,"h":1}}"""), NoImages).TooLarge);

        var huge = new StringBuilder("{\"version\":1,\"pages\":[{\"id\":\"p\",\"name\":\"");
        huge.Append('x', FileContent.MaxBytes);
        huge.Append("\",\"children\":[]}]}");
        Assert.True(FileContent.Normalize(huge.ToString(), NoImages).TooLarge);

        Assert.False(FileContent.Normalize("[1,2]", NoImages).Ok);
        Assert.False(FileContent.Normalize("{not json", NoImages).Ok);
        Assert.False(FileContent.Normalize("{not json", NoImages).TooLarge);
    }

    [Fact]
    public void Texts_are_cut_to_their_limits_and_lose_control_characters()
    {
        var name = new string('n', 300) + "\u0007";
        var characters = "Line 1\nLine 2\u0000" + new string('c', FileContent.MaxCharacters);
        var doc = Check(Doc($$"""{"id":"t","type":"text","name":{{JsonValue.Create(name).ToJsonString()}},"x":0,"y":0,"width":1,"height":1,"characters":{{JsonValue.Create(characters).ToJsonString()}}}"""));
        var text = Child(Page(doc), 0);
        Assert.Equal(FileContent.MaxName, text["name"]!.GetValue<string>().Length);
        var kept = text["characters"]!.GetValue<string>();
        Assert.Equal(FileContent.MaxCharacters, kept.Length);
        Assert.StartsWith("Line 1\nLine 2c", kept, StringComparison.Ordinal);
    }

    [Fact]
    public void A_checked_document_checks_again_unchanged_and_says_so()
    {
        var json = """
            {"styles":{"effects":[],"texts":[],"colors":[]},"pages":[{"children":[{"fills":[{"visible":true,"opacity":0.5,"color":"#ff0000","type":"solid"}],"height":4,"width":3,"y":2,"x":1.5,"type":"rect","id":"r1","name":"Box"}],
             "startFrameId":null,"background":"#f5f5f5","name":"Page","id":"p1"}],"version":1}
            """;
        var first = FileContent.Normalize(json, NoImages);
        Assert.False(first.Changed, "a valid document in another order of fields is not a change");

        var second = FileContent.Normalize(first.Json, NoImages);
        Assert.False(second.Changed);
        Assert.Equal(first.Json, second.Json);

        Assert.True(FileContent.Normalize(Doc("""{"id":"r1","type":"rect","x":1,"y":2,"width":3,"height":4,"extra":1}"""), NoImages).Changed);
        Assert.True(FileContent.Normalize("""{"pages":[]}""", NoImages).Changed);
    }

    [Theory]
    [InlineData(FileTemplates.Empty)]
    [InlineData(FileTemplates.Mobile)]
    [InlineData(FileTemplates.Web)]
    [InlineData(FileTemplates.Starter)]
    public void Every_template_is_a_valid_document_as_it_is(string template)
    {
        // the template as it is built needs no correction by the check
        var check = FileContent.Normalize(FileTemplates.Raw(template), NoImages);
        Assert.True(check.Ok);
        Assert.False(check.Changed, "the template needs no correction");
        var json = FileTemplates.Build(template);
        Assert.Equal(check.Json, json);
        var svg = FileSvg.Render(json);
        Assert.StartsWith("<svg xmlns=\"http://www.w3.org/2000/svg\"", svg, StringComparison.Ordinal);
        Assert.EndsWith("</svg>", svg, StringComparison.Ordinal);
    }

    [Fact]
    public void The_starter_is_a_small_design_system_with_a_linked_prototype()
    {
        var doc = FileContent.Parse(FileTemplates.Build(FileTemplates.Starter))!;
        var summary = FileContent.Summarize(doc);
        Assert.Equal(2, summary.Pages);
        Assert.Equal(2, summary.Frames);
        Assert.True(summary.Components >= 3);
        Assert.True(summary.Instances >= 6);
        Assert.True(summary.ColorStyles >= 6 && summary.TextStyles >= 4 && summary.EffectStyles >= 1);
        Assert.True(summary.Interactions >= 2);

        // the screens link to each other and the page starts with the login
        var screens = summary.PageList[0];
        Assert.Equal(["login", "home"], screens.Frames.Select(f => f.Id));
        Assert.Equal("login", doc["pages"]![0]!["startFrameId"]!.GetValue<string>());
        var targets = new List<string>();
        Walk(doc["pages"]![0]!["children"]!.AsArray(), n =>
        {
            foreach (var i in n["prototype"]?["interactions"]?.AsArray() ?? [])
            {
                targets.Add(i!["targetId"]!.GetValue<string>());
            }
        });
        Assert.Contains("home", targets);
        Assert.Contains("login", targets);

        // auto layout stores the coordinates its layout gives: the children of a vertical stack follow each other by the gap
        var form = Find(doc, "login-form")!;
        var gap = form["layout"]!["gap"]!.GetValue<double>();
        var items = form["children"]!.AsArray().Select(c => c!.AsObject()).ToList();
        for (var i = 1; i < items.Count; i++)
        {
            var before = items[i - 1];
            Assert.Equal(before["y"]!.GetValue<double>() + before["height"]!.GetValue<double>() + gap, items[i]["y"]!.GetValue<double>());
        }

        Assert.Equal(items[^1]["y"]!.GetValue<double>() + items[^1]["height"]!.GetValue<double>(), form["height"]!.GetValue<double>());

        // the label of a button sits inside its padding
        var button = Find(doc, "btn-primary")!;
        var padding = button["layout"]!["padding"]!.AsArray().Select(p => p!.GetValue<double>()).ToArray();
        var label = button["children"]![0]!;
        Assert.Equal(padding[3], label["x"]!.GetValue<double>());
        Assert.Equal(button["width"]!.GetValue<double>() - padding[1] - padding[3], label["width"]!.GetValue<double>());
        Assert.Equal((button["height"]!.GetValue<double>() - label["height"]!.GetValue<double>()) / 2, label["y"]!.GetValue<double>());
    }

    private static JsonObject? Find(JsonNode doc, string id)
    {
        JsonObject? found = null;
        foreach (var page in doc["pages"]!.AsArray())
        {
            Walk(page!["children"]!.AsArray(), n =>
            {
                if (n["id"]!.GetValue<string>() == id)
                {
                    found = n;
                }
            });
        }

        return found;
    }

    private static void Walk(JsonArray nodes, Action<JsonObject> visit)
    {
        foreach (var n in nodes.OfType<JsonObject>())
        {
            visit(n);
            if (n["children"] is JsonArray children)
            {
                Walk(children, visit);
            }
        }
    }

    [Fact]
    public void The_thumbnail_escapes_what_it_writes()
    {
        var doc = Check(Doc("""
            {"id":"f","type":"frame","name":"<b>","x":0,"y":0,"width":100,"height":100,"fills":[{"type":"solid","color":"#ffffff"}],"children":[
              {"id":"t","type":"text","x":0,"y":0,"width":100,"height":20,"characters":"</text><script>alert('x')</script> & \"q\"","text":{"fontFamily":"Inter"}},
              {"id":"img","type":"rect","x":0,"y":0,"width":10,"height":10,"fills":[{"type":"image","imageId":3}]}]}
            """), new HashSet<long> { 3 });
        var svg = FileSvg.Render(doc);
        Assert.DoesNotContain("<script", svg, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("&lt;/text&gt;&lt;script&gt;", svg, StringComparison.Ordinal);
        Assert.Contains("&amp;", svg, StringComparison.Ordinal);
        Assert.Contains("#d4d4da", svg, StringComparison.Ordinal);
    }

    [Fact]
    public void Image_types_are_read_from_their_first_bytes_never_svg()
    {
        var png = new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, (byte)'I', (byte)'H', (byte)'D', (byte)'R', 0, 0, 1, 0, 0, 0, 0, 200 };
        Assert.Equal(new ImageService.Info("image/png", 256, 200), ImageService.Inspect(png));
        var gif = "GIF89a"u8.ToArray().Concat(new byte[] { 0x40, 0x01, 0xF0, 0x00 }).ToArray();
        Assert.Equal(new ImageService.Info("image/gif", 320, 240), ImageService.Inspect(gif));
        Assert.Null(ImageService.Inspect("<svg xmlns=\"http://www.w3.org/2000/svg\"><script/></svg>"u8));
        Assert.Null(ImageService.Inspect(new byte[] { 0xFF, 0xD8, 0xFF }));
    }

    [Fact]
    public void Image_ids_can_be_found_and_moved_to_copies()
    {
        var doc = Check(Doc("""{"id":"r","type":"rect","x":0,"y":0,"width":1,"height":1,"fills":[{"type":"image","imageId":5},{"type":"solid","color":"#000000"}]}"""), new HashSet<long> { 5 });
        Assert.Equal([5L], FileContent.ImageIds(doc));
        FileContent.RemapImages(doc, new Dictionary<long, long> { [5] = 50 });
        Assert.Equal([50L], FileContent.ImageIds(doc));
    }
}
