using System.Text;
using System.Text.Json.Nodes;
using MatFig.Data;
using MatFig.Services;
using MatFig.Services.Designs;

namespace MatFig.Tests;

/// <summary>The pages of a file beyond the editor: the design tokens of its styles, the export as <c>.matfig.json</c> with its pictures and the import back, the head and the pictures of the overview.</summary>
public sealed class FileTransferTests
{
    /// <summary>A PNG of 2 × 1 pixels (the header is what the check reads).</summary>
    private static readonly byte[] Png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, (byte)'I', (byte)'H', (byte)'D', (byte)'R', 0, 0, 0, 2, 0, 0, 0, 1, 8, 6, 0, 0, 0];

    private static JsonNode Starter() => FileContent.Parse(FileTemplates.Build(FileTemplates.Starter))!;

    [Fact]
    public void The_styles_of_the_starter_become_css_custom_properties()
    {
        var css = TokenExport.Build(Starter(), TokenExport.Css, "Orbit");
        Assert.StartsWith("/* Design tokens of \"Orbit\"", css, StringComparison.Ordinal);
        Assert.Contains("--color-brand-primary: #5b47e0;", css, StringComparison.Ordinal);
        Assert.Contains("--color-brand-primary-soft:", css, StringComparison.Ordinal);
        Assert.Contains("--font-display-title: 700 30px/36px Inter, 'Segoe UI'", css, StringComparison.Ordinal);
        Assert.Contains("--font-display-title-letter-spacing: -0.5px;", css, StringComparison.Ordinal);
        // "Shadow/Card" is not "--shadow-shadow-card"
        Assert.Contains("--shadow-card: 0px 8px 24px -6px rgba(29, 22, 64, 0.08);", css, StringComparison.Ordinal);
        Assert.Contains(".text-display-title {", css, StringComparison.Ordinal);
        Assert.DoesNotContain("--shadow-shadow", css, StringComparison.Ordinal);
    }

    [Fact]
    public void The_styles_of_the_starter_become_w3c_design_tokens_and_a_module()
    {
        var json = JsonNode.Parse(TokenExport.Build(Starter(), TokenExport.Json, "Orbit"))!;
        Assert.Equal("color", json["color"]!["brand"]!["primary"]!["$type"]!.GetValue<string>());
        Assert.Equal("#5b47e0", json["color"]!["brand"]!["primary"]!["$value"]!.GetValue<string>());
        Assert.Equal("30px", json["typography"]!["display"]!["title"]!["$value"]!["fontSize"]!.GetValue<string>());
        Assert.Equal(700, json["typography"]!["display"]!["title"]!["$value"]!["fontWeight"]!.GetValue<int>());
        Assert.Equal("shadow", json["shadow"]!["card"]!["$type"]!.GetValue<string>());
        Assert.Equal("#1d164014", json["shadow"]!["card"]!["$value"]!["color"]!.GetValue<string>());

        var js = TokenExport.Build(Starter(), TokenExport.Js, "Orbit");
        Assert.Contains("export const tokens = {", js, StringComparison.Ordinal);
        Assert.Contains("\"brandPrimary\": \"#5b47e0\"", js, StringComparison.Ordinal);
        Assert.EndsWith("export default tokens;\n", js, StringComparison.Ordinal);
    }

    [Fact]
    public void Names_values_and_gradients_follow_the_editor()
    {
        Assert.Equal("grosse-uberschrift-1", TokenExport.Slug(TokenExport.PathOf("Größe / Überschrift 1"), "font"));
        Assert.Equal("primary", TokenExport.Slug(TokenExport.PathOf("Color/Primary"), "color"));
        Assert.Equal("rgba(91, 71, 224, 0.5)", TokenExport.Rgba("#5b47e0", 0.5));
        Assert.Equal("#5b47e0", TokenExport.Rgba("#5b47e0", 1));

        var doc = JsonNode.Parse("""
            { "version": 1, "pages": [], "styles": { "colors": [
              { "id": "a", "name": "Brand", "paint": { "type": "linear", "angle": 90, "stops": [ { "pos": 1, "color": "#ffffff", "opacity": 1 }, { "pos": 0, "color": "#000000", "opacity": 0.5 } ], "opacity": 1, "visible": true } },
              { "id": "b", "name": "Brand", "paint": { "type": "solid", "color": "#ff0000", "opacity": 1, "visible": true } },
              { "id": "c", "name": "Photo", "paint": { "type": "image", "imageId": null, "scaleMode": "fill", "opacity": 1, "visible": true } }
            ], "texts": [], "effects": [] } }
            """);
        var css = TokenExport.Build(doc, TokenExport.Css, "x");
        Assert.Contains("--color-brand: linear-gradient(90deg, rgba(0, 0, 0, 0.5) 0%, #ffffff 100%);", css, StringComparison.Ordinal);
        Assert.Contains("--color-brand-2: #ff0000;", css, StringComparison.Ordinal);
        Assert.DoesNotContain("photo", css, StringComparison.Ordinal);
        var json = JsonNode.Parse(TokenExport.Build(doc, TokenExport.Json, "x"))!;
        Assert.Equal("gradient", json["color"]!["brand"]!["$type"]!.GetValue<string>());

        // two text styles with one slug: two variables and two classes with the same suffix (as inspect.js writes them)
        var texts = JsonNode.Parse("""
            { "version": 1, "pages": [], "styles": { "colors": [], "texts": [
              { "id": "a", "name": "Heading/Large", "text": { "fontFamily": "Inter", "fontSize": 32, "fontWeight": 700 } },
              { "id": "b", "name": "Heading Large", "text": { "fontFamily": "Inter", "fontSize": 28, "fontWeight": 700 } }
            ], "effects": [] } }
            """);
        var textCss = TokenExport.Build(texts, TokenExport.Css, "x");
        Assert.Contains(".text-heading-large {\n  font: var(--font-heading-large);", textCss, StringComparison.Ordinal);
        Assert.Contains(".text-heading-large-2 {\n  font: var(--font-heading-large-2);", textCss, StringComparison.Ordinal);

        // a file without styles still gives valid files
        var empty = FileContent.Parse(FileTemplates.Build(FileTemplates.Empty));
        Assert.Contains(":root {}", TokenExport.Build(empty, TokenExport.Css, "x"), StringComparison.Ordinal);
        Assert.Equal("{}", JsonNode.Parse(TokenExport.Build(empty, TokenExport.Json, "x"))!.ToJsonString());
    }

    [Theory]
    [InlineData("p", "d")]
    [InlineData("d", "p")]
    public void A_token_never_holds_tokens_and_line_heights_follow_dtcg(string first, string second)
    {
        var styles = new Dictionary<string, string>
        {
            ["p"] = """{ "id": "p", "name": "Brand/Primary", "paint": { "type": "solid", "color": "#8f3fbf", "opacity": 1, "visible": true } }""",
            ["d"] = """{ "id": "d", "name": "Brand/Primary/Dark", "paint": { "type": "solid", "color": "#5f2f7f", "opacity": 1, "visible": true } }""",
        };
        var doc = JsonNode.Parse($$"""
            { "version": 1, "pages": [], "styles": { "colors": [ {{styles[first]}}, {{styles[second]}} ],
              "texts": [ { "id": "t", "name": "Body", "text": { "fontFamily": "Inter", "fontSize": 16, "fontWeight": 400, "lineHeight": 24, "italic": true } } ], "effects": [] } }
            """);
        var json = JsonNode.Parse(TokenExport.Build(doc, TokenExport.Json, "x"))!;
        var primary = json["color"]!["brand"]!["primary"]!.AsObject();
        Assert.False(primary.ContainsKey("$value"));
        Assert.Equal("#8f3fbf", primary["default"]!["$value"]!.GetValue<string>());
        Assert.Equal("#5f2f7f", primary["dark"]!["$value"]!.GetValue<string>());
        var body = json["typography"]!["body"]!;
        Assert.Equal(1.5, body["$value"]!["lineHeight"]!.GetValue<double>());
        Assert.Null(body["$value"]!["fontStyle"]);
        Assert.Equal("italic", body["$extensions"]!["de.matthix.matfig"]!["fontStyle"]!.GetValue<string>());

        var js = TokenExport.Build(doc, TokenExport.Js, "x");
        Assert.Contains("\"lineHeight\": \"24px\"", js, StringComparison.Ordinal);
    }

    [Fact]
    public void A_title_cannot_leave_the_comment_of_the_exported_code()
    {
        var title = "Brand" + (char)0x2028 + "fetch('x')" + (char)0x2029 + "\r*/ \"y\"";
        var js = TokenExport.Build(Starter(), TokenExport.Js, title);
        var firstLine = js.Split(['\n', '\r', (char)0x2028, (char)0x2029])[0];
        Assert.Equal("// Design tokens of \"Brand fetch('x')  * / 'y'\" – exported from MatFig", firstLine);
        Assert.Equal("Brand", FileService.CleanName("Brand" + (char)0x2028 + "\n"));
    }

    [Fact]
    public void The_overview_draws_the_styles_without_inline_style()
    {
        var doc = Starter();
        var colors = StylePreview.Colors(doc);
        Assert.Equal(9, colors.Count);
        Assert.All(colors, c => Assert.DoesNotContain("style=", c.Svg, StringComparison.Ordinal));
        var texts = StylePreview.Texts(doc, "<b>Sample</b>");
        Assert.Equal(6, texts.Count);
        Assert.All(texts, t => Assert.Contains("&lt;b&gt;Sample&lt;/b&gt;", t.Svg, StringComparison.Ordinal));
        Assert.Equal(2, StylePreview.Effects(doc).Count);
        Assert.NotNull(FileSvg.RenderFrame(doc, "page-screens", "login"));
        Assert.Null(FileSvg.RenderFrame(doc, "page-screens", "nothing"));
    }

    [DbFact]
    public async Task A_file_goes_out_with_its_pictures_and_comes_back_as_a_new_file()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var owner = (await database.AddUserAsync("Owner")).Id;
        var other = (await database.AddUserAsync("Other", UserRole.Admin)).Id;
        var project = (await ProjectService.CreateAsync(db, owner, new ProjectInput("App", null, null))).Value!;
        var target = (await ProjectService.CreateAsync(db, owner, new ProjectInput("Archive", null, null))).Value!;
        var file = (await FileService.CreateAsync(db, owner, project.Id, "Photo page", FileTemplates.Empty)).Value!;
        var image = (await ImageService.UploadAsync(db, owner, file.Id, "Photo", Png)).Value!;
        var unused = (await ImageService.UploadAsync(db, owner, file.Id, "Unused", Png)).Value!;
        var doc = JsonNode.Parse($$"""
            { "version": 1, "pages": [ { "id": "p1", "name": "Page 1", "background": "#ffffff", "startFrameId": null, "children": [
              { "id": "f1", "type": "frame", "name": "Screen", "x": 0, "y": 0, "width": 200, "height": 100, "children": [
                { "id": "r1", "type": "rect", "name": "Picture", "x": 10, "y": 10, "width": 100, "height": 80,
                  "fills": [ { "type": "image", "imageId": {{image.Id}}, "scaleMode": "fill", "opacity": 1, "visible": true } ] } ] } ] } ],
              "styles": { "colors": [ { "id": "s1", "name": "Ink", "paint": { "type": "solid", "color": "#111111", "opacity": 1, "visible": true } } ], "texts": [], "effects": [] } }
            """);
        Assert.True((await FileService.SaveAsync(db, owner, file.Id, file.Revision, doc, force: false)).Ok);

        // only the owner exports; only the pictures the document uses travel
        Assert.Null(await FileTransfer.ExportAsync(db, other, file.Id));
        var export = (await FileTransfer.ExportAsync(db, owner, file.Id))!;
        Assert.Equal("Photo page.matfig.json", export.FileName);
        var exported = JsonNode.Parse(export.Bytes)!;
        Assert.Equal("matfig", exported["format"]!.GetValue<string>());
        var pictures = exported["images"]!.AsArray();
        Assert.Equal(image.Id, Assert.Single(pictures)!["id"]!.GetValue<long>());
        Assert.DoesNotContain(unused.Id.ToString(System.Globalization.CultureInfo.InvariantCulture), pictures.ToJsonString(), StringComparison.Ordinal);

        // nobody imports into a project of somebody else
        Assert.True((await FileTransfer.ImportAsync(db, other, target.Id, new MemoryStream(export.Bytes), export.FileName)).NotAllowed);

        var imported = await FileTransfer.ImportAsync(db, owner, target.Id, new MemoryStream(export.Bytes), export.FileName);
        Assert.True(imported.Ok, imported.Error);
        Assert.Equal(1, imported.Value!.Images);
        Assert.Equal(0, imported.Value.SkippedImages);
        var copy = (await FileService.GetAsync(db, owner, imported.Value.File.Id))!;
        Assert.Equal("Photo page", copy.Name);
        Assert.Equal(target.Id, copy.ProjectId);
        var newImage = Assert.Single((await ImageService.ListAsync(db, owner, copy.Id))!);
        Assert.NotEqual(image.Id, newImage.Id);
        Assert.Equal(new HashSet<long> { newImage.Id }, FileContent.ImageIds(FileContent.Parse(copy.Content)));
        Assert.Contains("Ink", copy.Content, StringComparison.Ordinal);

        // a bare document works as well; its picture paints have no picture to point to and go
        var bare = await FileTransfer.ImportAsync(db, owner, target.Id, new MemoryStream(Encoding.UTF8.GetBytes(doc!.ToJsonString())), "Bare.json");
        Assert.True(bare.Ok, bare.Error);
        Assert.Equal("Bare", bare.Value!.File.Name);
        Assert.Empty(FileContent.ImageIds(FileContent.Parse(bare.Value.File.Content)));

        // what is not a design is refused and leaves nothing behind
        var before = (await FileService.ListAsync(db, owner, target.Id, new FileQuery(null, "changed", true), 1, 50)).Total;
        Assert.False((await FileTransfer.ImportAsync(db, owner, target.Id, new MemoryStream("{\"hello\":1}"u8.ToArray()), "x.json")).Ok);
        Assert.False((await FileTransfer.ImportAsync(db, owner, target.Id, new MemoryStream("not json"u8.ToArray()), "x.json")).Ok);
        Assert.False((await FileTransfer.ImportAsync(db, owner, target.Id, new MemoryStream("{\"format\":\"other\",\"doc\":{\"pages\":[]}}"u8.ToArray()), "x.json")).Ok);
        Assert.Equal(before, (await FileService.ListAsync(db, owner, target.Id, new FileQuery(null, "changed", true), 1, 50)).Total);

        // the tokens of the file, as a download
        var tokens = (await FileTransfer.TokensAsync(db, owner, file.Id, TokenExport.Json))!;
        Assert.Equal("tokens.json", tokens.FileName);
        Assert.Null(await FileTransfer.TokensAsync(db, other, file.Id, TokenExport.Css));
    }

    [DbFact]
    public async Task The_head_and_the_pictures_of_the_overview_are_for_the_owner_only()
    {
        await using var database = await TestDatabase.CreateAsync();
        var db = database.Db;
        var owner = (await database.AddUserAsync("Owner")).Id;
        var admin = (await database.AddUserAsync("Admin", UserRole.Admin)).Id;
        var project = (await ProjectService.CreateAsync(db, owner, new ProjectInput("App", null, null))).Value!;
        var file = (await FileService.CreateAsync(db, owner, project.Id, null, FileTemplates.Starter)).Value!;
        await CommentService.AddAsync(db, owner, file.Id, new CommentInput("page-screens", "login", 10, 10, "Bigger"));
        await VersionService.CreateAsync(db, owner, file.Id, "First", null);

        var head = (await FileService.HeaderAsync(db, owner, file.Id))!;
        Assert.Equal(1, head.OpenComments);
        Assert.Equal(1, head.Versions);
        Assert.Equal("App", head.ProjectName);
        Assert.StartsWith("<svg", await FileService.FrameSvgAsync(db, owner, file.Id, "page-screens", "home"), StringComparison.Ordinal);
        Assert.StartsWith("<svg", await FileService.PageSvgAsync(db, owner, file.Id, 1), StringComparison.Ordinal);
        var overview = (await FileService.OverviewAsync(db, owner, file.Id))!;
        Assert.Equal(2, overview.Details.Summary.Pages);
        Assert.NotNull(overview.Doc);

        Assert.Null(await FileService.HeaderAsync(db, admin, file.Id));
        Assert.Null(await FileService.FrameSvgAsync(db, admin, file.Id, "page-screens", "home"));
        Assert.Null(await FileService.PageSvgAsync(db, admin, file.Id, 0));
        Assert.Null(await FileService.OverviewAsync(db, admin, file.Id));
    }
}
