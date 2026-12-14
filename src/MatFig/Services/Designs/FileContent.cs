using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using MatFig.Localization;

namespace MatFig.Services.Designs;

/// <summary>What a design document holds, in numbers (the overview of a file, the list of files).</summary>
public sealed record DocSummary(
    int Pages,
    int Frames,
    int Nodes,
    int Components,
    int Instances,
    int ColorStyles,
    int TextStyles,
    int EffectStyles,
    int Images,
    int Interactions,
    IReadOnlyList<PageSummary> PageList)
{
    public int Styles => ColorStyles + TextStyles + EffectStyles;
}

/// <summary>A page of a document: its id, name and top-level frames (the screens).</summary>
public sealed record PageSummary(string Id, string Name, IReadOnlyList<FrameSummary> Frames);

/// <summary>A top-level frame (a screen) with its size.</summary>
public sealed record FrameSummary(string Id, string Name, double Width, double Height);

/// <summary>
/// THE check of a design document (docs/FIG-FORMAT.md): everything the editor, the AI, a restored version or a template stores goes through <see cref="Normalize(string?, IReadOnlySet{long}?)"/>.
/// Unknown fields and unknown node types are dropped, numbers clamped, kinds taken from allow-lists, colours made <c>#rrggbb</c> (lower case), ids made unique (a renamed id is
/// followed by <c>componentId</c>, <c>overrides</c>, <c>targetId</c>, <c>startFrameId</c> and the style references where possible, else the reference is cleared), cycles of
/// components through their instances are cut, image paints are kept only with an image of the same file, path data only with the characters of SVG path data.
/// A document beyond the limits (16 MB, 50 pages, 30 000 nodes, nesting 64, a path of 200 000 characters) is refused as a whole, never cut.
/// </summary>
public static partial class FileContent
{
    public const int MaxBytes = 16 * 1024 * 1024;
    public const int MaxPages = 50;
    public const int MaxNodes = 30_000;
    public const int MaxDepth = 64;
    public const int MaxName = 200;
    public const int MaxCharacters = 100_000;
    public const int MaxPathData = 200_000;
    public const int MaxStylesPerKind = 2_000;
    public const int MaxPaints = 32;
    public const int MaxStops = 16;
    public const int MaxEffects = 16;
    public const int MaxInteractions = 32;
    public const int MaxExports = 16;
    public const int MaxGrids = 8;
    public const int MaxDash = 8;
    public const double MaxCoordinate = 1_000_000;

    public const string DefaultPageBackground = "#f5f5f5";

    /// <summary>The node types (the allow-list).</summary>
    public static readonly IReadOnlySet<string> NodeTypes = new HashSet<string>(StringComparer.Ordinal)
    {
        "frame", "group", "rect", "ellipse", "line", "polygon", "star", "path", "text", "component", "instance",
    };

    private static readonly HashSet<string> Containers = ["frame", "group", "component"];
    private static readonly HashSet<string> RadiusTypes = ["rect", "frame", "component", "instance"];
    private static readonly string[] BlendModes = ["normal", "multiply", "screen", "overlay", "darken", "lighten"];
    private static readonly string[] StrokeAligns = ["inside", "center", "outside"];
    private static readonly string[] Horizontal = ["left", "right", "center", "stretch", "scale"];
    private static readonly string[] Vertical = ["top", "bottom", "center", "stretch", "scale"];
    private static readonly string[] Sizings = ["fixed", "hug", "fill"];
    private static readonly string[] LayoutModes = ["none", "horizontal", "vertical"];
    private static readonly string[] Aligns = ["start", "center", "end", "space-between"];
    private static readonly string[] CrossAligns = ["start", "center", "end", "stretch"];
    private static readonly string[] GridTypes = ["columns", "rows", "grid"];
    private static readonly string[] Caps = ["none", "arrow", "circle"];
    private static readonly string[] AutoResizes = ["none", "height", "width"];
    private static readonly string[] VerticalAligns = ["top", "center", "bottom"];
    private static readonly string[] TextAligns = ["left", "center", "right", "justify"];
    private static readonly string[] Decorations = ["none", "underline", "strike"];
    private static readonly string[] Cases = ["none", "upper", "lower", "title"];
    private static readonly string[] PaintTypes = ["solid", "linear", "radial", "image"];
    private static readonly string[] ScaleModes = ["fill", "fit", "tile", "stretch"];
    private static readonly string[] EffectTypes = ["dropShadow", "innerShadow", "layerBlur", "backgroundBlur"];
    private static readonly string[] Triggers = ["click", "hover", "afterDelay"];
    private static readonly string[] Actions = ["navigate", "back", "overlay", "close", "url"];
    private static readonly string[] Transitions = ["instant", "dissolve", "slideLeft", "slideRight", "slideUp", "slideDown", "push"];
    private static readonly string[] ExportFormats = ["png", "jpg", "svg"];

    private static readonly Dictionary<string, string> DefaultNames = new(StringComparer.Ordinal)
    {
        ["frame"] = "Frame", ["group"] = "Group", ["rect"] = "Rectangle", ["ellipse"] = "Ellipse", ["line"] = "Line", ["polygon"] = "Polygon",
        ["star"] = "Star", ["path"] = "Vector", ["text"] = "Text", ["component"] = "Component", ["instance"] = "Instance",
    };

    /// <summary>How a document is read: deep enough for nesting 64 and the paints inside (a deeper document is refused by the check, not by the parser).</summary>
    public static readonly JsonDocumentOptions ReadOptions = new() { MaxDepth = 1024 };

    /// <summary>How a document is written: compact, deep enough, text as it is (the JSON is never written into HTML unescaped: the pages embed it through the serializer).</summary>
    public static readonly JsonSerializerOptions WriteOptions = new() { MaxDepth = 1024, Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    [GeneratedRegex("^[A-Za-z0-9_-]{1,40}$")]
    private static partial Regex IdRegex();

    [GeneratedRegex("^[A-Za-z0-9 \\-]{1,60}$")]
    private static partial Regex FontRegex();

    [GeneratedRegex("^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$")]
    private static partial Regex ColorRegex();

    /// <summary>The result of <see cref="Normalize(string?, IReadOnlySet{long}?)"/>: the checked document (as JSON and as a tree) and whether the check changed anything, or why it was refused.</summary>
    public sealed record Result(string? Json, JsonObject? Doc, bool Changed, string? Error, bool TooLarge)
    {
        public bool Ok => Json is not null;

        public static Result Invalid() => new(null, null, false, Text.T("Files.Invalid"), false);

        public static Result Large(string error) => new(null, null, false, error, true);
    }

    /// <summary>Whether a string is an id of the format (<c>[A-Za-z0-9_-]{1,40}</c>).</summary>
    public static bool IsId(string? value) => value is not null && IdRegex().IsMatch(value);

    /// <summary>Reads a document (deep enough); null when it is not JSON.</summary>
    public static JsonNode? Parse(string? json)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return null;
        }

        try
        {
            return JsonNode.Parse(json, documentOptions: ReadOptions);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>Whether JSON text nests deeper than the reader takes (<see cref="ReadOptions"/>): such a document is refused for its nesting, not as unreadable.</summary>
    public static bool TooDeep(ReadOnlySpan<byte> utf8)
    {
        var depth = 0;
        var inString = false;
        var escaped = false;
        foreach (var b in utf8)
        {
            if (inString)
            {
                if (escaped)
                {
                    escaped = false;
                }
                else if (b == (byte)'\\')
                {
                    escaped = true;
                }
                else if (b == (byte)'"')
                {
                    inString = false;
                }

                continue;
            }

            switch (b)
            {
                case (byte)'"':
                    inString = true;
                    break;
                case (byte)'{' or (byte)'[':
                    if (++depth >= ReadOptions.MaxDepth)
                    {
                        return true;
                    }

                    break;
                case (byte)'}' or (byte)']':
                    depth--;
                    break;
            }
        }

        return false;
    }

    /// <summary>Writes a document (compact).</summary>
    public static string Serialize(JsonNode node) => node.ToJsonString(WriteOptions);

    /// <summary>Checks a document given as JSON text; <paramref name="imageIds"/> are the images of the file (an image paint with another id is dropped).</summary>
    public static Result Normalize(string? json, IReadOnlySet<long>? imageIds)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return Result.Invalid();
        }

        if (json.Length > MaxBytes || Encoding.UTF8.GetByteCount(json) > MaxBytes)
        {
            return Result.Large(Text.T("Files.Limit.Size", MaxBytes / 1024 / 1024));
        }

        JsonNode? node;
        try
        {
            node = JsonNode.Parse(json, documentOptions: ReadOptions);
        }
        catch (JsonException)
        {
            return TooDeep(Encoding.UTF8.GetBytes(json)) ? Result.Large(Text.T("Files.Limit.Depth", MaxDepth)) : Result.Invalid();
        }

        return Normalize(node, imageIds);
    }

    /// <summary>Checks a document given as a tree (it is not changed; the result is a new tree).</summary>
    public static Result Normalize(JsonNode? input, IReadOnlySet<long>? imageIds)
    {
        if (input is not JsonObject source)
        {
            return Result.Invalid();
        }

        var normalizer = new Normalizer(imageIds ?? new HashSet<long>());
        if (normalizer.Run(source) is not { } doc)
        {
            return normalizer.Refusal ?? Result.Invalid();
        }

        var json = Serialize(doc);
        if (Encoding.UTF8.GetByteCount(json) > MaxBytes)
        {
            return Result.Large(Text.T("Files.Limit.Size", MaxBytes / 1024 / 1024));
        }

        return new Result(json, doc, !Same(source, doc), null, false);
    }

    /// <summary>Whether two JSON trees mean the same: objects regardless of the order of their fields, numbers by value.</summary>
    public static bool Same(JsonNode? a, JsonNode? b)
    {
        switch (a, b)
        {
            case (null, null):
                return true;
            case (JsonObject oa, JsonObject ob):
                if (oa.Count != ob.Count)
                {
                    return false;
                }

                foreach (var (key, value) in oa)
                {
                    if (!ob.TryGetPropertyValue(key, out var other) || !Same(value, other))
                    {
                        return false;
                    }
                }

                return true;
            case (JsonArray aa, JsonArray ab):
                if (aa.Count != ab.Count)
                {
                    return false;
                }

                for (var i = 0; i < aa.Count; i++)
                {
                    if (!Same(aa[i], ab[i]))
                    {
                        return false;
                    }
                }

                return true;
            case (JsonValue va, JsonValue vb):
                var kind = va.GetValueKind();
                if (kind != vb.GetValueKind())
                {
                    return false;
                }

                return kind switch
                {
                    JsonValueKind.Number => NumberOf(va) == NumberOf(vb),
                    JsonValueKind.String => va.GetValue<string>() == vb.GetValue<string>(),
                    _ => true,
                };
            default:
                return false;
        }
    }

    /// <summary>A number of any kind of JSON value (one read from text, or an int or a double put in by code).</summary>
    private static double NumberOf(JsonValue value)
        => value.TryGetValue<double>(out var d) ? d : double.Parse(value.ToJsonString(), NumberStyles.Float, CultureInfo.InvariantCulture);

    /// <summary>The ids of the images the document uses (image paints of nodes, overrides and colour styles).</summary>
    public static HashSet<long> ImageIds(JsonNode? doc)
    {
        var ids = new HashSet<long>();
        Visit(doc, o =>
        {
            if (Str(o["type"]) == "image" && Long(o["imageId"]) is { } id)
            {
                ids.Add(id);
            }
        });
        return ids;
    }

    /// <summary>Puts other image ids into the image paints (a copy of a file has copies of its images).</summary>
    public static void RemapImages(JsonNode? doc, IReadOnlyDictionary<long, long> map)
    {
        Visit(doc, o =>
        {
            if (Str(o["type"]) == "image" && Long(o["imageId"]) is { } id && map.TryGetValue(id, out var to))
            {
                o["imageId"] = to;
            }
        });
    }

    private static void Visit(JsonNode? node, Action<JsonObject> action)
    {
        var stack = new Stack<JsonNode>();
        if (node is not null)
        {
            stack.Push(node);
        }

        while (stack.Count > 0)
        {
            switch (stack.Pop())
            {
                case JsonObject o:
                    action(o);
                    foreach (var (_, child) in o)
                    {
                        if (child is not null)
                        {
                            stack.Push(child);
                        }
                    }

                    break;
                case JsonArray a:
                    foreach (var child in a)
                    {
                        if (child is not null)
                        {
                            stack.Push(child);
                        }
                    }

                    break;
            }
        }
    }

    // ---- the summary ---------------------------------------------------------------------------------------------------------

    /// <summary>What a (checked) document holds, in numbers. An unreadable document counts as empty.</summary>
    public static DocSummary Summarize(string? json) => Summarize(Parse(json));

    public static DocSummary Summarize(JsonNode? doc)
    {
        var pages = new List<PageSummary>();
        int frames = 0, nodes = 0, components = 0, instances = 0, interactions = 0;
        var images = ImageIds(doc);
        foreach (var page in (doc?["pages"] as JsonArray ?? []).OfType<JsonObject>())
        {
            var screens = new List<FrameSummary>();
            foreach (var top in (page["children"] as JsonArray ?? []).OfType<JsonObject>())
            {
                if (Str(top["type"]) == "frame")
                {
                    screens.Add(new FrameSummary(Str(top["id"]) ?? string.Empty, Str(top["name"]) ?? string.Empty, Num(top["width"]) ?? 0, Num(top["height"]) ?? 0));
                }
            }

            frames += screens.Count;
            var stack = new Stack<JsonObject>((page["children"] as JsonArray ?? []).OfType<JsonObject>());
            while (stack.Count > 0)
            {
                var node = stack.Pop();
                nodes++;
                switch (Str(node["type"]))
                {
                    case "component":
                        components++;
                        break;
                    case "instance":
                        instances++;
                        break;
                }

                interactions += (node["prototype"]?["interactions"] as JsonArray)?.Count ?? 0;
                foreach (var child in (node["children"] as JsonArray ?? []).OfType<JsonObject>())
                {
                    stack.Push(child);
                }
            }

            pages.Add(new PageSummary(Str(page["id"]) ?? string.Empty, Str(page["name"]) ?? string.Empty, screens));
        }

        var styles = doc?["styles"];
        return new DocSummary(
            pages.Count, frames, nodes, components, instances,
            (styles?["colors"] as JsonArray)?.Count ?? 0,
            (styles?["texts"] as JsonArray)?.Count ?? 0,
            (styles?["effects"] as JsonArray)?.Count ?? 0,
            images.Count, interactions, pages);
    }

    // ---- reading values ------------------------------------------------------------------------------------------------------

    internal static string? Str(JsonNode? node) => node is JsonValue v && v.GetValueKind() == JsonValueKind.String ? v.GetValue<string>() : null;

    internal static double? Num(JsonNode? node)
    {
        if (node is JsonValue v && v.GetValueKind() == JsonValueKind.Number && NumberOf(v) is var d && double.IsFinite(d))
        {
            return d;
        }

        return null;
    }

    internal static bool? Bool(JsonNode? node) => node is JsonValue v ? v.GetValueKind() switch { JsonValueKind.True => true, JsonValueKind.False => false, _ => null } : null;

    internal static long? Long(JsonNode? node) => Num(node) is { } d && d >= 1 && d <= long.MaxValue / 2 && Math.Floor(d) == d ? (long)d : null;

    /// <summary>A colour as <c>#rrggbb</c> (lower case) from <c>#rgb</c>, <c>#rrggbb</c> or <c>#rrggbbaa</c> (the alpha is dropped: opacity is a field of its own); null otherwise.</summary>
    internal static string? Color(JsonNode? node)
    {
        var s = Str(node);
        if (s is null || !ColorRegex().IsMatch(s))
        {
            return null;
        }

        var hex = s.TrimStart('#').ToLowerInvariant();
        if (hex.Length == 3)
        {
            hex = string.Concat(hex.Select(c => new string(c, 2)));
        }

        return "#" + hex[..6];
    }

    private static string? Enum(JsonNode? node, string[] allowed) => Str(node) is { } s && allowed.Contains(s, StringComparer.Ordinal) ? s : null;

    private static double Clamp(double value, double min, double max) => Math.Min(max, Math.Max(min, value));

    private static double? Clamped(JsonNode? node, double min, double max) => Num(node) is { } d ? Clamp(d, min, max) : null;

    /// <summary>A text without control characters (line breaks and tabs only where <paramref name="multiline"/>), cut to <paramref name="max"/>.</summary>
    internal static string Clean(string value, int max, bool multiline = false)
    {
        var sb = new StringBuilder(Math.Min(value.Length, max));
        foreach (var c in value)
        {
            if (sb.Length >= max)
            {
                break;
            }

            if (char.IsControl(c) && !(multiline && c is '\n' or '\t'))
            {
                continue;
            }

            // the line and paragraph separators end a line (and a JavaScript comment) like a line feed
            if (c is '\u2028' or '\u2029')
            {
                if (multiline)
                {
                    sb.Append('\n');
                }

                continue;
            }

            sb.Append(c);
        }

        // a cut must not leave half of a surrogate pair
        if (sb.Length > 0 && char.IsHighSurrogate(sb[^1]))
        {
            sb.Length--;
        }

        return sb.ToString();
    }

    /// <summary>SVG path data with only the letters of the path commands, digits, spaces, commas, signs, dots and the exponent; empty when it does not start with a move.</summary>
    public static string CleanPathData(string d)
    {
        var sb = new StringBuilder(d.Length);
        foreach (var c in d)
        {
            if (c is >= '0' and <= '9' or ' ' or ',' or '-' or '+' or '.' or 'e'
                || "MmLlHhVvCcSsQqTtAaZz".Contains(c, StringComparison.Ordinal))
            {
                sb.Append(c);
            }
            else if (c == 'E')
            {
                sb.Append('e');
            }
            else if (c is '\n' or '\r' or '\t')
            {
                sb.Append(' ');
            }
        }

        var cleaned = sb.ToString().Trim();
        return cleaned.Length > 0 && cleaned[0] is 'M' or 'm' ? cleaned : string.Empty;
    }

    private static bool IsSafeUrl(string url)
        => url.Length <= 2000 && Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme is "http" or "https" or "mailto";

    // ---- the check -----------------------------------------------------------------------------------------------------------

    private abstract class Item
    {
        public string? OriginalId { get; init; }

        public string Id { get; set; } = string.Empty;

        /// <summary>The place of the item in the document (pages and their nodes depth-first, then the styles): the first of several items with one id wins.</summary>
        public int Order { get; set; }
    }

    private sealed class PageItem : Item
    {
        public required JsonObject Source { get; init; }

        public List<NodeItem> Children { get; } = [];
    }

    private sealed class NodeItem : Item
    {
        public required JsonObject Source { get; init; }

        public required string Type { get; init; }

        public required PageItem Page { get; init; }

        public NodeItem? Parent { get; init; }

        public List<NodeItem> Children { get; } = [];

        /// <summary>The component an instance shows (after the ids are made unique and the cycles cut).</summary>
        public NodeItem? Target { get; set; }

        public bool IsTopFrame => Parent is null && Type == "frame";
    }

    private sealed class StyleItem : Item
    {
        public required string Kind { get; init; }

        public required string Name { get; init; }

        public required JsonNode Value { get; init; }
    }

    private sealed class Normalizer(IReadOnlySet<long> imageIds)
    {
        private readonly List<PageItem> _pages = [];
        private readonly List<NodeItem> _nodes = [];
        private readonly List<StyleItem> _styles = [];
        // the first item of each kind that had an id, for references (several items may carry the same id in a broken document: one lookup each, never a scan)
        private readonly Dictionary<string, NodeItem> _components = new(StringComparer.Ordinal);
        private readonly Dictionary<string, NodeItem> _topFrames = new(StringComparer.Ordinal);
        private readonly Dictionary<(PageItem Page, string Id), NodeItem> _topFramesOnPage = [];
        private readonly Dictionary<(string Kind, string Id), StyleItem> _stylesById = [];
        private readonly Dictionary<NodeItem, OwnNodes> _ownNodes = [];
        private int _count;
        private bool _tooDeep;

        public Result? Refusal { get; private set; }

        public JsonObject? Run(JsonObject source)
        {
            // pass 1: the tree of the pages and nodes of known types, the styles, the limits
            var pages = source["pages"] as JsonArray ?? [];
            if (pages.Count > MaxPages)
            {
                Refusal = Result.Large(Text.T("Files.Limit.Pages", MaxPages));
                return null;
            }

            foreach (var p in pages.OfType<JsonObject>())
            {
                var page = new PageItem { Source = p, OriginalId = Str(p["id"]) };
                _pages.Add(page);
                foreach (var child in p["children"] as JsonArray ?? [])
                {
                    if (Collect(child, null, page, 1) is { } node)
                    {
                        page.Children.Add(node);
                    }
                }
            }

            if (_tooDeep)
            {
                Refusal = Result.Large(Text.T("Files.Limit.Depth", MaxDepth));
                return null;
            }

            if (_count > MaxNodes)
            {
                Refusal = Result.Large(Text.T("Files.Limit.Nodes", MaxNodes.ToString("N0", CultureInfo.InvariantCulture)));
                return null;
            }

            if (_nodes.Any(n => n.Type == "path" && Str(n.Source["path"]?["d"]) is { Length: > MaxPathData }))
            {
                Refusal = Result.Large(Text.T("Files.Limit.Path", MaxPathData.ToString("N0", CultureInfo.InvariantCulture)));
                return null;
            }

            if (_pages.Count == 0)
            {
                _pages.Add(new PageItem { Source = new JsonObject { ["name"] = "Page 1" }, OriginalId = null });
            }

            CollectStyles(source["styles"] as JsonObject);

            // pass 2: unique ids, then the references and the cycles of components
            AssignIds();
            foreach (var instance in _nodes.Where(n => n.Type == "instance"))
            {
                instance.Target = Str(instance.Source["componentId"]) is { } componentId ? _components.GetValueOrDefault(componentId) : null;
            }

            CutCycles();

            // pass 3: the checked document
            var doc = new JsonObject { ["version"] = 1 };
            var outPages = new JsonArray();
            for (var i = 0; i < _pages.Count; i++)
            {
                outPages.Add(EmitPage(_pages[i], i));
            }

            doc["pages"] = outPages;
            doc["styles"] = EmitStyles();
            return doc;
        }

        private NodeItem? Collect(JsonNode? node, NodeItem? parent, PageItem page, int depth)
        {
            if (node is not JsonObject o || Str(o["type"]) is not { } type || !NodeTypes.Contains(type))
            {
                return null;
            }

            if (depth > MaxDepth)
            {
                _tooDeep = true;
                return null;
            }

            if (++_count > MaxNodes)
            {
                return null;
            }

            var item = new NodeItem { Source = o, Type = type, Page = page, Parent = parent, OriginalId = Str(o["id"]) };
            _nodes.Add(item);
            if (Containers.Contains(type))
            {
                foreach (var child in o["children"] as JsonArray ?? [])
                {
                    if (Collect(child, item, page, depth + 1) is { } c)
                    {
                        item.Children.Add(c);
                    }
                }
            }

            return item;
        }

        private void CollectStyles(JsonObject? styles)
        {
            if (styles is null)
            {
                return;
            }

            foreach (var s in (styles["colors"] as JsonArray ?? []).OfType<JsonObject>().Take(MaxStylesPerKind))
            {
                if (Paint(s["paint"]) is { } paint)
                {
                    _styles.Add(new StyleItem { Kind = "colors", OriginalId = Str(s["id"]), Name = StyleName(s), Value = paint });
                }
            }

            foreach (var s in (styles["texts"] as JsonArray ?? []).OfType<JsonObject>().Take(MaxStylesPerKind))
            {
                _styles.Add(new StyleItem { Kind = "texts", OriginalId = Str(s["id"]), Name = StyleName(s), Value = TextStyle(s["text"]) });
            }

            foreach (var s in (styles["effects"] as JsonArray ?? []).OfType<JsonObject>().Take(MaxStylesPerKind))
            {
                _styles.Add(new StyleItem { Kind = "effects", OriginalId = Str(s["id"]), Name = StyleName(s), Value = Effects(s["effects"]) ?? [] });
            }
        }

        private static string StyleName(JsonObject s) => Clean(Str(s["name"]) ?? string.Empty, MaxName) is { Length: > 0 } name ? name : "Style";

        /// <summary>Keeps every valid id the first time it appears; a missing, malformed or repeated one gets a new id that no other item has or had.</summary>
        private void AssignIds()
        {
            var items = new List<Item>();
            foreach (var page in _pages)
            {
                items.Add(page);
                var stack = new Stack<NodeItem>(Enumerable.Reverse(page.Children));
                while (stack.Count > 0)
                {
                    var node = stack.Pop();
                    items.Add(node);
                    for (var i = node.Children.Count - 1; i >= 0; i--)
                    {
                        stack.Push(node.Children[i]);
                    }
                }
            }

            items.AddRange(_styles);
            var reserved = items.Select(i => i.OriginalId).Where(IsId).ToHashSet(StringComparer.Ordinal);
            var used = new HashSet<string>(StringComparer.Ordinal);
            for (var order = 0; order < items.Count; order++)
            {
                var item = items[order];
                item.Order = order;
                var id = item.OriginalId;
                if (!IsId(id) || used.Contains(id!))
                {
                    do
                    {
                        id = NewId();
                    }
                    while (used.Contains(id) || reserved.Contains(id));
                }

                item.Id = id!;
                used.Add(id!);
                if (item.OriginalId is { } original)
                {
                    Index(item, original);
                }
            }
        }

        /// <summary>Remembers the item for the references to its id, unless an earlier item of the same kind had that id.</summary>
        private void Index(Item item, string original)
        {
            switch (item)
            {
                case NodeItem { Type: "component" } component:
                    _components.TryAdd(original, component);
                    break;
                case NodeItem { IsTopFrame: true } frame:
                    _topFrames.TryAdd(original, frame);
                    _topFramesOnPage.TryAdd((frame.Page, original), frame);
                    break;
                case StyleItem style:
                    _stylesById.TryAdd((style.Kind, original), style);
                    break;
            }
        }

        /// <summary>
        /// An instance must not show a component that (through its instances) shows the instance again. One depth-first search over the components
        /// (an edge from every component to the components its instances show) clears every reference that closes a cycle; without those the graph has none.
        /// </summary>
        private void CutCycles()
        {
            var edges = new Dictionary<NodeItem, List<NodeItem>>();
            foreach (var instance in _nodes)
            {
                if (instance.Type != "instance" || instance.Target is null)
                {
                    continue;
                }

                for (var a = instance.Parent; a is not null; a = a.Parent)
                {
                    if (a.Type == "component")
                    {
                        if (!edges.TryGetValue(a, out var list))
                        {
                            edges[a] = list = [];
                        }

                        list.Add(instance);
                    }
                }
            }

            // 1 = on the path of the search, 2 = done
            var state = new Dictionary<NodeItem, int>();
            var stack = new Stack<(NodeItem Component, int Next)>();
            foreach (var start in edges.Keys)
            {
                if (state.ContainsKey(start))
                {
                    continue;
                }

                stack.Push((start, 0));
                state[start] = 1;
                while (stack.Count > 0)
                {
                    var (component, next) = stack.Pop();
                    var outgoing = edges.GetValueOrDefault(component) ?? [];
                    if (next >= outgoing.Count)
                    {
                        state[component] = 2;
                        continue;
                    }

                    stack.Push((component, next + 1));
                    var instance = outgoing[next];
                    if (instance.Target is not { } target)
                    {
                        continue;
                    }

                    var seen = state.GetValueOrDefault(target);
                    if (seen == 1)
                    {
                        // a back edge: the component shows itself again
                        instance.Target = null;
                    }
                    else if (seen == 0)
                    {
                        state[target] = 1;
                        stack.Push((target, 0));
                    }
                }
            }
        }

        /// <summary>The nodes a component holds itself (not those its instances show), by their original id: the first node and the first live nested instance.</summary>
        private sealed class OwnNodes
        {
            public Dictionary<string, NodeItem> Nodes { get; } = new(StringComparer.Ordinal);

            public Dictionary<string, NodeItem> Instances { get; } = new(StringComparer.Ordinal);
        }

        private OwnNodes Own(NodeItem component)
        {
            if (_ownNodes.TryGetValue(component, out var known))
            {
                return known;
            }

            var own = new OwnNodes();
            var stack = new Stack<NodeItem>(component.Children);
            while (stack.Count > 0)
            {
                var node = stack.Pop();
                if (node.OriginalId is { } original)
                {
                    Earliest(own.Nodes, original, node);
                    if (node.Type == "instance" && node.Target is not null)
                    {
                        Earliest(own.Instances, original, node);
                    }
                }

                foreach (var child in node.Children)
                {
                    stack.Push(child);
                }
            }

            _ownNodes[component] = own;
            return own;
        }

        private static void Earliest(Dictionary<string, NodeItem> map, string key, NodeItem node)
        {
            if (!map.TryGetValue(key, out var known) || node.Order < known.Order)
            {
                map[key] = node;
            }
        }

        /// <summary>
        /// The key of an override as it is stored: the (new) id of a node of the component, or for a node inside a nested instance the path
        /// <c>&lt;nested instance id&gt;/&lt;id&gt;</c> (deeper nesting adds segments; docs/FIG-FORMAT.md). Null when the key names nothing the instance shows.
        /// </summary>
        private string? OverrideKey(string key, NodeItem component)
        {
            var segments = key.Split('/');
            if (segments.Length > MaxDepth)
            {
                return null;
            }

            var current = component;
            var resolved = new List<string>(segments.Length);
            for (var i = 0; i < segments.Length; i++)
            {
                var own = Own(current);
                var last = i == segments.Length - 1;
                var item = (last ? own.Nodes : own.Instances).GetValueOrDefault(segments[i]);
                if (item is null)
                {
                    return null;
                }

                resolved.Add(item.Id);
                if (!last)
                {
                    current = item.Target!;
                }
            }

            return string.Join('/', resolved);
        }

        // ---- emitting --------------------------------------------------------------------------------------------------------

        private JsonObject EmitPage(PageItem page, int index)
        {
            var s = page.Source;
            var children = new JsonArray();
            foreach (var child in page.Children)
            {
                children.Add(EmitNode(child));
            }

            var start = Str(s["startFrameId"]) is { } startId ? _topFramesOnPage.GetValueOrDefault((page, startId)) : null;
            return new JsonObject
            {
                ["id"] = page.Id,
                ["name"] = Clean(Str(s["name"]) ?? string.Empty, MaxName) is { Length: > 0 } name ? name : $"Page {index + 1}",
                ["background"] = Color(s["background"]) ?? DefaultPageBackground,
                ["children"] = children,
                ["startFrameId"] = start?.Id,
            };
        }

        private JsonObject EmitStyles()
        {
            JsonArray Of(string kind, string field) => new(_styles.Where(s => s.Kind == kind)
                .Select(s => (JsonNode)new JsonObject { ["id"] = s.Id, ["name"] = s.Name, [field] = s.Value.DeepClone() }).ToArray());
            return new JsonObject
            {
                ["colors"] = Of("colors", "paint"),
                ["texts"] = Of("texts", "text"),
                ["effects"] = Of("effects", "effects"),
            };
        }

        private JsonObject EmitNode(NodeItem node)
        {
            var s = node.Source;
            var type = node.Type;
            var o = new JsonObject
            {
                ["id"] = node.Id,
                ["type"] = type,
                ["name"] = Clean(Str(s["name"]) ?? string.Empty, MaxName) is { Length: > 0 } name ? name : DefaultNames[type],
                ["x"] = Clamped(s["x"], -MaxCoordinate, MaxCoordinate) ?? 0,
                ["y"] = Clamped(s["y"], -MaxCoordinate, MaxCoordinate) ?? 0,
                ["width"] = Clamped(s["width"], 0, MaxCoordinate) ?? 0,
                ["height"] = type == "line" ? 0 : Clamped(s["height"], 0, MaxCoordinate) ?? 0,
            };

            Optional(o, "rotation", Clamped(s["rotation"], -360, 360));
            Optional(o, "visible", Bool(s["visible"]));
            Optional(o, "locked", Bool(s["locked"]));
            Optional(o, "opacity", Clamped(s["opacity"], 0, 1));
            Optional(o, "blendMode", Enum(s["blendMode"], BlendModes));
            // a group has no paints of its own: its lists stay empty
            Optional(o, "fills", type == "group" ? s["fills"] is JsonArray ? new JsonArray() : null : Paints(s["fills"]));
            Optional(o, "strokes", type == "group" ? s["strokes"] is JsonArray ? new JsonArray() : null : Paints(s["strokes"]));
            Optional(o, "strokeWidth", Clamped(s["strokeWidth"], 0, 1000));
            Optional(o, "strokeAlign", Enum(s["strokeAlign"], StrokeAligns));
            Optional(o, "strokeDash", Dash(s["strokeDash"]));
            StyleReference(o, s, "fillStyleId", "colors");
            StyleReference(o, s, "strokeStyleId", "colors");

            if (RadiusTypes.Contains(type))
            {
                Optional(o, "cornerRadius", Radius(s["cornerRadius"]));
            }

            Optional(o, "effects", Effects(s["effects"]));
            StyleReference(o, s, "effectStyleId", "effects");
            StyleReference(o, s, "textStyleId", "texts");

            Optional(o, "constraints", Constraints(s["constraints"]));
            Optional(o, "sizing", Sizing(node, s["sizing"]));
            Optional(o, "prototype", Prototype(s["prototype"]));
            Optional(o, "exports", Exports(s["exports"]));

            switch (type)
            {
                case "frame" or "component":
                    Optional(o, "clipContent", Bool(s["clipContent"]));
                    Optional(o, "layout", Layout(s["layout"]));
                    if (type == "frame")
                    {
                        Optional(o, "grid", Grids(s["grid"]));
                    }

                    break;
                case "instance":
                    Optional(o, "clipContent", Bool(s["clipContent"]));
                    break;
                case "polygon":
                    o["sides"] = (int)Math.Round(Clamped(s["sides"], 3, 60) ?? 3);
                    break;
                case "star":
                    o["points"] = (int)Math.Round(Clamped(s["points"], 3, 60) ?? 5);
                    o["innerRatio"] = Clamped(s["innerRatio"], 0.05, 1) ?? 0.382;
                    break;
                case "line":
                    Optional(o, "startCap", Enum(s["startCap"], Caps));
                    Optional(o, "endCap", Enum(s["endCap"], Caps));
                    break;
                case "path":
                    var path = s["path"] as JsonObject;
                    o["path"] = new JsonObject
                    {
                        ["d"] = CleanPathData(Str(path?["d"]) ?? string.Empty),
                        ["w"] = Clamped(path?["w"], 0, MaxCoordinate) ?? 0,
                        ["h"] = Clamped(path?["h"], 0, MaxCoordinate) ?? 0,
                    };
                    break;
                case "text":
                    o["characters"] = Clean(Str(s["characters"]) ?? string.Empty, MaxCharacters, multiline: true);
                    o["text"] = TextStyle(s["text"]);
                    Optional(o, "autoResize", Enum(s["autoResize"], AutoResizes));
                    Optional(o, "verticalAlign", Enum(s["verticalAlign"], VerticalAligns));
                    break;
            }

            if (type == "instance")
            {
                o["componentId"] = node.Target?.Id;
                if (node.Target is { } component)
                {
                    Optional(o, "overrides", Overrides(s["overrides"], component));
                }
                else if (s["overrides"] is JsonObject)
                {
                    // without its component an instance has nothing to override
                    o["overrides"] = new JsonObject();
                }
            }

            if (Containers.Contains(type))
            {
                var children = new JsonArray();
                foreach (var child in node.Children)
                {
                    children.Add(EmitNode(child));
                }

                o["children"] = children;
            }

            return o;
        }

        private static void Optional(JsonObject o, string key, JsonNode? value)
        {
            if (value is not null)
            {
                o[key] = value;
            }
        }

        private static void Optional(JsonObject o, string key, double? value)
        {
            if (value is { } v)
            {
                o[key] = v;
            }
        }

        private static void Optional(JsonObject o, string key, bool? value)
        {
            if (value is { } v)
            {
                o[key] = v;
            }
        }

        private static void Optional(JsonObject o, string key, string? value)
        {
            if (value is not null)
            {
                o[key] = value;
            }
        }

        /// <summary>A reference to a style of the kind: kept when it resolves, cleared (null) when it does not, left out when it was not there.</summary>
        private void StyleReference(JsonObject o, JsonObject s, string key, string kind)
        {
            if (!s.TryGetPropertyValue(key, out var value))
            {
                return;
            }

            o[key] = Str(value) is { } id ? _stylesById.GetValueOrDefault((kind, id))?.Id : null;
        }

        private JsonArray? Paints(JsonNode? node)
        {
            if (node is not JsonArray list)
            {
                return null;
            }

            var result = new JsonArray();
            foreach (var item in list.Take(MaxPaints * 4))
            {
                if (result.Count >= MaxPaints)
                {
                    break;
                }

                if (Paint(item) is { } paint)
                {
                    result.Add(paint);
                }
            }

            return result;
        }

        private JsonObject? Paint(JsonNode? node)
        {
            if (node is not JsonObject s || Enum(s["type"], PaintTypes) is not { } type)
            {
                return null;
            }

            var o = new JsonObject { ["type"] = type };
            switch (type)
            {
                case "solid":
                    if (Color(s["color"]) is not { } color)
                    {
                        return null;
                    }

                    o["color"] = color;
                    break;
                case "linear" or "radial":
                    Optional(o, "angle", Clamped(s["angle"], 0, 360));
                    var stops = new JsonArray();
                    foreach (var stop in (s["stops"] as JsonArray ?? []).OfType<JsonObject>())
                    {
                        if (stops.Count >= MaxStops)
                        {
                            break;
                        }

                        if (Color(stop["color"]) is { } stopColor)
                        {
                            var so = new JsonObject { ["pos"] = Clamped(stop["pos"], 0, 1) ?? 0, ["color"] = stopColor };
                            Optional(so, "opacity", Clamped(stop["opacity"], 0, 1));
                            stops.Add(so);
                        }
                    }

                    if (stops.Count < 2)
                    {
                        return null;
                    }

                    o["stops"] = stops;
                    break;
                case "image":
                    // null = no image chosen yet; an id only of an image of this file
                    if (s["imageId"] is null)
                    {
                        o["imageId"] = null;
                    }
                    else if (Long(s["imageId"]) is { } imageId && imageIds.Contains(imageId))
                    {
                        o["imageId"] = imageId;
                    }
                    else
                    {
                        return null;
                    }

                    Optional(o, "scaleMode", Enum(s["scaleMode"], ScaleModes));
                    break;
            }

            Optional(o, "opacity", Clamped(s["opacity"], 0, 1));
            Optional(o, "visible", Bool(s["visible"]));
            return o;
        }

        private static JsonArray? Effects(JsonNode? node)
        {
            if (node is not JsonArray list)
            {
                return null;
            }

            var result = new JsonArray();
            foreach (var item in list.OfType<JsonObject>())
            {
                if (result.Count >= MaxEffects)
                {
                    break;
                }

                if (Enum(item["type"], EffectTypes) is not { } type)
                {
                    continue;
                }

                var o = new JsonObject { ["type"] = type };
                Optional(o, "color", Color(item["color"]));
                Optional(o, "opacity", Clamped(item["opacity"], 0, 1));
                Optional(o, "x", Clamped(item["x"], -10_000, 10_000));
                Optional(o, "y", Clamped(item["y"], -10_000, 10_000));
                Optional(o, "blur", Clamped(item["blur"], 0, 1000));
                Optional(o, "spread", Clamped(item["spread"], -1000, 1000));
                Optional(o, "visible", Bool(item["visible"]));
                result.Add(o);
            }

            return result;
        }

        private static JsonArray? Dash(JsonNode? node)
        {
            if (node is not JsonArray list)
            {
                return null;
            }

            var result = new JsonArray();
            foreach (var item in list)
            {
                if (result.Count >= MaxDash)
                {
                    break;
                }

                if (Clamped(item, 0, 1000) is { } d)
                {
                    result.Add(d);
                }
            }

            return result;
        }

        private static JsonNode? Radius(JsonNode? node)
        {
            if (Clamped(node, 0, MaxCoordinate) is { } single)
            {
                return single;
            }

            if (node is JsonArray { Count: 4 } corners && corners.All(c => Num(c) is not null))
            {
                return new JsonArray(corners.Select(c => (JsonNode)JsonValue.Create(Clamp(Num(c)!.Value, 0, MaxCoordinate))).ToArray());
            }

            return null;
        }

        private static JsonObject? Constraints(JsonNode? node)
        {
            if (node is not JsonObject s)
            {
                return null;
            }

            return new JsonObject
            {
                ["horizontal"] = Enum(s["horizontal"], Horizontal) ?? "left",
                ["vertical"] = Enum(s["vertical"], Vertical) ?? "top",
            };
        }

        /// <summary>Hug only for an auto-layout container (or an instance of one) and text; fill only inside an auto-layout parent.</summary>
        private JsonObject? Sizing(NodeItem node, JsonNode? value)
        {
            if (value is not JsonObject s)
            {
                return null;
            }

            var canHug = node.Type == "text" || LayoutMode(node) != "none" || (node.Type == "instance" && node.Target is { } target && LayoutMode(target) != "none");
            var canFill = node.Parent is { } parent && LayoutMode(parent) != "none";
            string Pick(JsonNode? v) => Enum(v, Sizings) switch
            {
                "hug" when canHug => "hug",
                "fill" when canFill => "fill",
                _ => "fixed",
            };

            return new JsonObject { ["horizontal"] = Pick(s["horizontal"]), ["vertical"] = Pick(s["vertical"]) };
        }

        private static string LayoutMode(NodeItem node)
            => node.Type is "frame" or "component" ? Enum(node.Source["layout"]?["mode"], LayoutModes) ?? "none" : "none";

        private static JsonObject? Layout(JsonNode? node)
        {
            if (node is not JsonObject s)
            {
                return null;
            }

            var o = new JsonObject
            {
                ["mode"] = Enum(s["mode"], LayoutModes) ?? "none",
                ["gap"] = Clamped(s["gap"], 0, 10_000) ?? 0,
                ["padding"] = Padding(s["padding"]),
                ["align"] = Enum(s["align"], Aligns) ?? "start",
                ["crossAlign"] = Enum(s["crossAlign"], CrossAligns) ?? "start",
                ["wrap"] = Bool(s["wrap"]) ?? false,
            };
            return o;
        }

        private static JsonArray Padding(JsonNode? node)
        {
            if (Clamped(node, 0, 10_000) is { } all)
            {
                return [all, all, all, all];
            }

            var values = new double[4];
            if (node is JsonArray list)
            {
                for (var i = 0; i < 4 && i < list.Count; i++)
                {
                    values[i] = Clamped(list[i], 0, 10_000) ?? 0;
                }
            }

            return [values[0], values[1], values[2], values[3]];
        }

        private static JsonArray? Grids(JsonNode? node)
        {
            if (node is not JsonArray list)
            {
                return null;
            }

            var result = new JsonArray();
            foreach (var g in list.OfType<JsonObject>())
            {
                if (result.Count >= MaxGrids)
                {
                    break;
                }

                if (Enum(g["type"], GridTypes) is not { } type)
                {
                    continue;
                }

                result.Add(new JsonObject
                {
                    ["type"] = type,
                    ["count"] = (int)Math.Round(Clamped(g["count"], 0, 100) ?? 12),
                    ["gutter"] = Clamped(g["gutter"], 0, 10_000) ?? 20,
                    ["margin"] = Clamped(g["margin"], 0, 10_000) ?? 0,
                    ["size"] = Clamped(g["size"], 0, 10_000) ?? 8,
                    ["color"] = Color(g["color"]) ?? "#ff0000",
                    ["opacity"] = Clamped(g["opacity"], 0, 1) ?? 0.1,
                });
            }

            return result;
        }

        private static JsonObject TextStyle(JsonNode? node)
        {
            var s = node as JsonObject;
            var o = new JsonObject();
            if (s is null)
            {
                return o;
            }

            Optional(o, "fontFamily", Str(s["fontFamily"]) is { } family && FontRegex().IsMatch(family) ? family : null);
            Optional(o, "fontSize", Clamped(s["fontSize"], 1, 1000));
            Optional(o, "fontWeight", Clamped(s["fontWeight"], 100, 900) is { } weight ? (double?)Math.Round(weight) : null);
            Optional(o, "italic", Bool(s["italic"]));
            if (s.TryGetPropertyValue("lineHeight", out var lineHeight))
            {
                // null = automatic
                if (lineHeight is null)
                {
                    o["lineHeight"] = null;
                }
                else
                {
                    Optional(o, "lineHeight", Clamped(lineHeight, 0, 10_000));
                }
            }

            Optional(o, "letterSpacing", Clamped(s["letterSpacing"], -1000, 1000));
            Optional(o, "align", Enum(s["align"], TextAligns));
            Optional(o, "decoration", Enum(s["decoration"], Decorations));
            Optional(o, "case", Enum(s["case"], Cases));
            return o;
        }

        private JsonObject? Prototype(JsonNode? node)
        {
            if (node is not JsonObject s)
            {
                return null;
            }

            var list = new JsonArray();
            foreach (var i in (s["interactions"] as JsonArray ?? []).OfType<JsonObject>())
            {
                if (list.Count >= MaxInteractions)
                {
                    break;
                }

                var action = Enum(i["action"], Actions) ?? "navigate";
                var o = new JsonObject
                {
                    ["trigger"] = Enum(i["trigger"], Triggers) ?? "click",
                    ["action"] = action,
                };
                Optional(o, "delay", Clamped(i["delay"], 0, 60_000));
                if (i.ContainsKey("targetId") || action is "navigate" or "overlay")
                {
                    o["targetId"] = Str(i["targetId"]) is { } targetId ? _topFrames.GetValueOrDefault(targetId)?.Id : null;
                }

                if (i.ContainsKey("url") || action == "url")
                {
                    // a link only to the web or a mail address (never javascript: or data:); empty while none is entered
                    var url = Str(i["url"])?.Trim() ?? string.Empty;
                    o["url"] = IsSafeUrl(url) ? url : string.Empty;
                }

                Optional(o, "transition", Enum(i["transition"], Transitions));
                Optional(o, "duration", Clamped(i["duration"], 0, 5000));
                list.Add(o);
            }

            return new JsonObject { ["interactions"] = list };
        }

        private static JsonArray? Exports(JsonNode? node)
        {
            if (node is not JsonArray list)
            {
                return null;
            }

            var result = new JsonArray();
            foreach (var e in list.OfType<JsonObject>())
            {
                if (result.Count >= MaxExports)
                {
                    break;
                }

                if (Enum(e["format"], ExportFormats) is not { } format)
                {
                    continue;
                }

                var suffix = new string((Str(e["suffix"]) ?? string.Empty).Where(c => char.IsAsciiLetterOrDigit(c) || c is '@' or '.' or '_' or '-').Take(40).ToArray());
                result.Add(new JsonObject { ["format"] = format, ["scale"] = Clamped(e["scale"], 0.5, 4) ?? 1, ["suffix"] = suffix });
            }

            return result;
        }

        /// <summary>The overrides of an instance: only for nodes the component shows (also inside its nested instances), only the fields that may differ.</summary>
        private JsonObject? Overrides(JsonNode? node, NodeItem component)
        {
            if (node is not JsonObject s)
            {
                return null;
            }

            var result = new JsonObject();
            foreach (var (key, value) in s)
            {
                if (value is not JsonObject v)
                {
                    continue;
                }

                var id = OverrideKey(key, component);
                if (id is null || result.ContainsKey(id))
                {
                    continue;
                }

                var o = new JsonObject();
                if (Str(v["characters"]) is { } characters)
                {
                    o["characters"] = Clean(characters, MaxCharacters, multiline: true);
                }

                Optional(o, "fills", Paints(v["fills"]));
                Optional(o, "strokes", Paints(v["strokes"]));
                Optional(o, "visible", Bool(v["visible"]));
                if (v["text"] is JsonObject text)
                {
                    o["text"] = TextStyle(text);
                }

                Optional(o, "opacity", Clamped(v["opacity"], 0, 1));
                if (o.Count > 0)
                {
                    result[id] = o;
                }
            }

            return result;
        }
    }

    /// <summary>A new id of the format (12 characters of letters and digits).</summary>
    public static string NewId()
    {
        const string alphabet = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
        Span<char> chars = stackalloc char[12];
        for (var i = 0; i < chars.Length; i++)
        {
            chars[i] = alphabet[RandomNumberGenerator.GetInt32(i == 0 ? 52 : alphabet.Length)];
        }

        return new string(chars);
    }
}
