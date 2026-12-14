using System.Globalization;
using System.Text;
using System.Text.Json.Nodes;

namespace MatFig.Services.Designs;

/// <summary>
/// A design document as a small SVG on the server: the thumbnail of a file (the lists, the overview, the preview of the link). It draws the first top-level frame of the first
/// page that has one (else the whole first page): rectangles, ellipses, lines, polygons, stars, paths, text as simple <c>&lt;text&gt;</c> with a rough line wrap, solid and
/// gradient fills, strokes, drop shadows, clipping, instances with their component and overrides; images as a grey box. It reads only what <see cref="FileContent"/> allowed,
/// and still escapes every value it writes. The editor and the viewer render the real thing in the browser (render.js).
/// </summary>
public static class FileSvg
{
    /// <summary>At most this many nodes are drawn (a thumbnail of a huge frame stays small).</summary>
    public const int MaxNodes = 4000;

    private const int MaxInstanceDepth = 12;
    private const int MaxTextLength = 4000;
    private const string ImageGrey = "#d4d4da";

    /// <summary>The thumbnail of a document (any JSON; an unreadable one draws an empty sheet).</summary>
    public static string Render(string? json) => Render(FileContent.Parse(json));

    public static string Render(JsonNode? doc)
    {
        var page = (doc?["pages"] as JsonArray ?? []).OfType<JsonObject>()
            .FirstOrDefault(p => (p["children"] as JsonArray ?? []).OfType<JsonObject>().Any(n => S(n["type"]) == "frame"))
            ?? (doc?["pages"] as JsonArray ?? []).OfType<JsonObject>().FirstOrDefault();
        var children = (page?["children"] as JsonArray ?? []).OfType<JsonObject>().ToList();
        var background = FileContent.Color(page?["background"]) ?? FileContent.DefaultPageBackground;
        var renderer = new Renderer(doc);

        var frame = children.FirstOrDefault(n => S(n["type"]) == "frame" && B(n["visible"]) != false)
                    ?? children.FirstOrDefault(n => S(n["type"]) == "frame");
        if (frame is not null)
        {
            var w = Math.Max(1, N(frame["width"]) ?? 1);
            var h = Math.Max(1, N(frame["height"]) ?? 1);
            var x = N(frame["x"]) ?? 0;
            var y = N(frame["y"]) ?? 0;
            renderer.Node(frame, 0, null, []);
            return renderer.Document(x, y, w, h, background);
        }

        return Page(renderer, children, background, 40);
    }

    /// <summary>One top-level node of a page (a screen of the overview of a file); null when the page or the node is not there.</summary>
    public static string? RenderFrame(JsonNode? doc, string pageId, string nodeId)
    {
        var page = (doc?["pages"] as JsonArray ?? []).OfType<JsonObject>().FirstOrDefault(p => S(p["id"]) == pageId);
        var node = (page?["children"] as JsonArray ?? []).OfType<JsonObject>().FirstOrDefault(n => S(n["id"]) == nodeId);
        if (page is null || node is null)
        {
            return null;
        }

        var renderer = new Renderer(doc);
        renderer.Node(node, 0, null, []);
        return renderer.Document(N(node["x"]) ?? 0, N(node["y"]) ?? 0, Math.Max(1, N(node["width"]) ?? 1), Math.Max(1, N(node["height"]) ?? 1),
            FileContent.Color(page["background"]) ?? FileContent.DefaultPageBackground);
    }

    /// <summary>A whole page – every top-level node – with a margin (the start page shows the screens of the starter side by side).</summary>
    public static string RenderPage(JsonNode? doc, int pageIndex, double margin)
    {
        var page = (doc?["pages"] as JsonArray ?? []).OfType<JsonObject>().ElementAtOrDefault(pageIndex);
        var children = (page?["children"] as JsonArray ?? []).OfType<JsonObject>().ToList();
        return Page(new Renderer(doc), children, FileContent.Color(page?["background"]) ?? FileContent.DefaultPageBackground, margin);
    }

    private static string Page(Renderer renderer, List<JsonObject> children, string background, double margin)
    {
        if (children.Count == 0)
        {
            return renderer.Document(0, 0, 400, 300, background);
        }

        double minX = double.MaxValue, minY = double.MaxValue, maxX = double.MinValue, maxY = double.MinValue;
        foreach (var n in children)
        {
            var nx = N(n["x"]) ?? 0;
            var ny = N(n["y"]) ?? 0;
            minX = Math.Min(minX, nx);
            minY = Math.Min(minY, ny);
            maxX = Math.Max(maxX, nx + (N(n["width"]) ?? 0));
            maxY = Math.Max(maxY, ny + (N(n["height"]) ?? 0));
        }

        foreach (var n in children)
        {
            renderer.Node(n, 0, null, []);
        }

        return renderer.Document(minX - margin, minY - margin, Math.Max(1, maxX - minX) + 2 * margin, Math.Max(1, maxY - minY) + 2 * margin, background);
    }

    /// <summary>The overrides of one level of instances: the id (or path) of a node of the component → the fields the instance changes.</summary>
    private sealed class Overrides(IEqualityComparer<string> comparer) : Dictionary<string, JsonObject>(comparer);

    private sealed class Renderer(JsonNode? doc)
    {
        private readonly StringBuilder _body = new();
        private readonly StringBuilder _defs = new();
        private readonly Dictionary<string, JsonObject> _components = Components(doc);
        private int _nodes;
        private int _ids;

        public string Document(double x, double y, double w, double h, string background)
        {
            // the picture is at most 800 px on its long side; the view box keeps the coordinates of the document
            var scale = Math.Min(1, 800 / Math.Max(w, h));
            var sb = new StringBuilder();
            sb.Append("<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"").Append(F(x)).Append(' ').Append(F(y)).Append(' ').Append(F(w)).Append(' ').Append(F(h))
              .Append("\" width=\"").Append(F(Math.Max(1, w * scale))).Append("\" height=\"").Append(F(Math.Max(1, h * scale))).Append("\" preserveAspectRatio=\"xMidYMid meet\">");
            if (_defs.Length > 0)
            {
                sb.Append("<defs>").Append(_defs).Append("</defs>");
            }

            sb.Append("<rect x=\"").Append(F(x)).Append("\" y=\"").Append(F(y)).Append("\" width=\"").Append(F(w)).Append("\" height=\"").Append(F(h)).Append("\" fill=\"").Append(Esc(background)).Append("\"/>");
            sb.Append(_body);
            sb.Append("</svg>");
            return sb.ToString();
        }

        private static Dictionary<string, JsonObject> Components(JsonNode? doc)
        {
            var map = new Dictionary<string, JsonObject>(StringComparer.Ordinal);
            var stack = new Stack<JsonObject>();
            foreach (var page in (doc?["pages"] as JsonArray ?? []).OfType<JsonObject>())
            {
                foreach (var n in (page["children"] as JsonArray ?? []).OfType<JsonObject>())
                {
                    stack.Push(n);
                }
            }

            while (stack.Count > 0)
            {
                var n = stack.Pop();
                if (S(n["type"]) == "component" && S(n["id"]) is { } id)
                {
                    map.TryAdd(id, n);
                }

                foreach (var c in (n["children"] as JsonArray ?? []).OfType<JsonObject>())
                {
                    stack.Push(c);
                }
            }

            return map;
        }

        private string NextId(string prefix) => $"{prefix}{++_ids}";

        /// <summary>
        /// Draws a node (and its children). <paramref name="box"/> moves and sizes it differently (a child of a resized instance, placed by its constraints).
        /// Inside an instance <paramref name="overrides"/> are put on the node as it is drawn: the nodes of a component are never copied as a whole, so a hidden
        /// or cut-off subtree costs nothing, and every node drawn counts against <see cref="MaxNodes"/>.
        /// </summary>
        public void Node(JsonObject source, int instanceDepth, (double X, double Y, double W, double H)? box, IReadOnlyList<Overrides> overrides)
        {
            if (++_nodes > MaxNodes)
            {
                return;
            }

            var v = WithOverrides(source, overrides);
            if (B(v["visible"]) == false)
            {
                return;
            }

            var type = S(v["type"]) ?? string.Empty;
            var x = box?.X ?? N(v["x"]) ?? 0;
            var y = box?.Y ?? N(v["y"]) ?? 0;
            var w = box?.W ?? N(v["width"]) ?? 0;
            var h = box?.H ?? N(v["height"]) ?? 0;
            var rotation = N(v["rotation"]) ?? 0;
            var opacity = N(v["opacity"]) ?? 1;

            _body.Append("<g transform=\"translate(").Append(F(x)).Append(' ').Append(F(y)).Append(')');
            if (Math.Abs(rotation) > 0.001)
            {
                _body.Append(" rotate(").Append(F(rotation)).Append(' ').Append(F(w / 2)).Append(' ').Append(F(h / 2)).Append(')');
            }

            _body.Append('"');
            if (opacity < 1)
            {
                _body.Append(" opacity=\"").Append(F(opacity)).Append('"');
            }

            if (Filter(v) is { } filter)
            {
                _body.Append(" filter=\"url(#").Append(filter).Append(")\"");
            }

            _body.Append('>');

            switch (type)
            {
                case "rect":
                    Shape(v, RectShape(v, w, h));
                    break;
                case "ellipse":
                    Shape(v, $"<ellipse cx=\"{F(w / 2)}\" cy=\"{F(h / 2)}\" rx=\"{F(w / 2)}\" ry=\"{F(h / 2)}\"");
                    break;
                case "line":
                    Stroke(v, $"<line x1=\"0\" y1=\"0\" x2=\"{F(w)}\" y2=\"0\"");
                    break;
                case "polygon":
                    Shape(v, $"<polygon points=\"{Points(PolygonPoints(N(v["sides"]) ?? 3, w, h))}\"");
                    break;
                case "star":
                    Shape(v, $"<polygon points=\"{Points(StarPoints(N(v["points"]) ?? 5, N(v["innerRatio"]) ?? 0.382, w, h))}\"");
                    break;
                case "path":
                    var d = FileContent.CleanPathData(S(v["path"]?["d"]) ?? string.Empty);
                    var pw = N(v["path"]?["w"]) ?? 0;
                    var ph = N(v["path"]?["h"]) ?? 0;
                    if (d.Length > 0)
                    {
                        var sx = pw > 0 ? w / pw : 1;
                        var sy = ph > 0 ? h / ph : 1;
                        Shape(v, $"<path d=\"{Esc(d)}\" transform=\"scale({F(sx)} {F(sy)})\" vector-effect=\"non-scaling-stroke\"");
                    }

                    break;
                case "text":
                    Text(v, w, h);
                    break;
                case "frame" or "component":
                    Container(v, w, h, Children(source), instanceDepth, null, overrides);
                    break;
                case "group":
                    foreach (var c in Children(source))
                    {
                        Node(c, instanceDepth, null, overrides);
                    }

                    break;
                case "instance":
                    Instance(v, w, h, instanceDepth, overrides);
                    break;
            }

            _body.Append("</g>");
        }

        /// <summary>
        /// An instance: its own fills and strokes, then the children of its component as copies with the overrides applied, placed by their constraints when the
        /// instance has another size than the component. <paramref name="outer"/> are the overrides of the level the instance sits in (keys relative to it).
        /// </summary>
        private void Instance(JsonObject v, double w, double h, int depth, IReadOnlyList<Overrides> outer)
        {
            var component = S(v["componentId"]) is { } id ? _components.GetValueOrDefault(id) : null;
            if (component is null || depth >= MaxInstanceDepth)
            {
                Container(v, w, h, [], depth, null, outer);
                return;
            }

            // the instance's own overrides, then those of the instances around it that reach into it ("<this id>/<id>"), which win
            var overrides = new List<Overrides>();
            if (v["overrides"] is JsonObject own)
            {
                var level = new Overrides(StringComparer.Ordinal);
                foreach (var (key, value) in own)
                {
                    if (value is JsonObject o)
                    {
                        level[key] = o;
                    }
                }

                if (level.Count > 0)
                {
                    overrides.Add(level);
                }
            }

            var prefix = (S(v["id"]) ?? string.Empty) + "/";
            foreach (var o in outer)
            {
                var scoped = new Overrides(StringComparer.Ordinal);
                foreach (var (key, value) in o)
                {
                    if (key.StartsWith(prefix, StringComparison.Ordinal))
                    {
                        scoped[key[prefix.Length..]] = value;
                    }
                }

                if (scoped.Count > 0)
                {
                    overrides.Add(scoped);
                }
            }

            var cw = N(component["width"]) ?? w;
            var ch = N(component["height"]) ?? h;
            Container(v, w, h, Children(component), depth + 1, (cw, ch), overrides);
        }

        private static List<JsonObject> Children(JsonObject node) => [.. (node["children"] as JsonArray ?? []).OfType<JsonObject>()];

        /// <summary>A frame, component or instance: its fills and strokes, then its children (clipped unless it says not to).</summary>
        private void Container(JsonObject v, double w, double h, List<JsonObject> children, int depth, (double W, double H)? component, IReadOnlyList<Overrides> overrides)
        {
            Shape(v, RectShape(v, w, h));
            string? clipId = null;
            if (B(v["clipContent"]) ?? true)
            {
                clipId = NextId("c");
                _defs.Append("<clipPath id=\"").Append(clipId).Append("\">").Append(RectShape(v, w, h)).Append("/></clipPath>");
                _body.Append("<g clip-path=\"url(#").Append(clipId).Append(")\">");
            }

            var resized = component is { } c && (Math.Abs(c.W - w) > 0.01 || Math.Abs(c.H - h) > 0.01);
            foreach (var child in children)
            {
                Node(child, depth, resized ? Constrained(child, component!.Value.W, component.Value.H, w, h) : null, overrides);
            }

            if (clipId is not null)
            {
                _body.Append("</g>");
            }
        }

        private static readonly string[] OverrideFields = ["characters", "fills", "strokes", "visible", "opacity"];

        /// <summary>
        /// The node as an instance shows it: the node itself when no override names it, else a copy of its own fields (not its children) with the overrides put
        /// on it (the later levels in the list win).
        /// </summary>
        private static JsonObject WithOverrides(JsonObject node, IReadOnlyList<Overrides> overrides)
        {
            if (overrides.Count == 0 || S(node["id"]) is not { } id || !overrides.Any(level => level.ContainsKey(id)))
            {
                return node;
            }

            var n = new JsonObject();
            foreach (var (key, value) in node)
            {
                if (key != "children")
                {
                    n[key] = value?.DeepClone();
                }
            }

            foreach (var level in overrides)
            {
                if (!level.TryGetValue(id, out var o))
                {
                    continue;
                }

                foreach (var key in OverrideFields)
                {
                    if (o.ContainsKey(key))
                    {
                        n[key] = o[key]?.DeepClone();
                    }
                }

                if (o["text"] is JsonObject text)
                {
                    if (n["text"] is not JsonObject merged)
                    {
                        merged = [];
                        n["text"] = merged;
                    }

                    foreach (var (key, value) in text)
                    {
                        merged[key] = value?.DeepClone();
                    }
                }
            }

            return n;
        }

        /// <summary>Where a child of a component goes in an instance of another size (its constraints).</summary>
        private static (double X, double Y, double W, double H) Constrained(JsonObject child, double cw, double ch, double iw, double ih)
        {
            var x = N(child["x"]) ?? 0;
            var y = N(child["y"]) ?? 0;
            var w = N(child["width"]) ?? 0;
            var h = N(child["height"]) ?? 0;
            (x, w) = Axis(S(child["constraints"]?["horizontal"]) ?? "left", x, w, cw, iw);
            (y, h) = Axis(S(child["constraints"]?["vertical"]) ?? "top", y, h, ch, ih);
            return (x, y, w, h);

            static (double Pos, double Size) Axis(string rule, double pos, double size, double from, double to) => rule switch
            {
                "right" or "bottom" => (pos + to - from, size),
                "center" => (pos + (to - from) / 2, size),
                "stretch" => (pos, Math.Max(0, size + to - from)),
                "scale" when from > 0 => (pos * to / from, size * to / from),
                _ => (pos, size),
            };
        }

        private static string RectShape(JsonObject v, double w, double h)
        {
            var radius = v["cornerRadius"];
            if (radius is JsonArray { Count: 4 } corners)
            {
                var max = Math.Min(w, h) / 2;
                var tl = Math.Min(max, N(corners[0]) ?? 0);
                var tr = Math.Min(max, N(corners[1]) ?? 0);
                var br = Math.Min(max, N(corners[2]) ?? 0);
                var bl = Math.Min(max, N(corners[3]) ?? 0);
                return $"<path d=\"M{F(tl)} 0H{F(w - tr)}A{F(tr)} {F(tr)} 0 0 1 {F(w)} {F(tr)}V{F(h - br)}A{F(br)} {F(br)} 0 0 1 {F(w - br)} {F(h)}H{F(bl)}A{F(bl)} {F(bl)} 0 0 1 0 {F(h - bl)}V{F(tl)}A{F(tl)} {F(tl)} 0 0 1 {F(tl)} 0Z\"";
            }

            var r = Math.Min(N(radius) ?? 0, Math.Min(w, h) / 2);
            return $"<rect width=\"{F(w)}\" height=\"{F(h)}\"" + (r > 0 ? $" rx=\"{F(r)}\"" : string.Empty);
        }

        /// <summary>The shape once per visible fill (bottom to top), then once with the top visible stroke.</summary>
        private void Shape(JsonObject v, string open)
        {
            foreach (var paint in (v["fills"] as JsonArray ?? []).OfType<JsonObject>())
            {
                if (Fill(paint) is { } fill)
                {
                    _body.Append(open).Append(" fill=\"").Append(fill.Value).Append('"');
                    if (fill.Opacity < 1)
                    {
                        _body.Append(" fill-opacity=\"").Append(F(fill.Opacity)).Append('"');
                    }

                    _body.Append("/>");
                }
            }

            Stroke(v, open);
        }

        private void Stroke(JsonObject v, string open)
        {
            var width = N(v["strokeWidth"]) ?? 1;
            var stroke = (v["strokes"] as JsonArray ?? []).OfType<JsonObject>().Select(Fill).LastOrDefault(f => f is not null);
            if (stroke is null || width <= 0)
            {
                return;
            }

            _body.Append(open).Append(" fill=\"none\" stroke=\"").Append(stroke.Value.Value).Append("\" stroke-width=\"").Append(F(width)).Append('"');
            if (stroke.Value.Opacity < 1)
            {
                _body.Append(" stroke-opacity=\"").Append(F(stroke.Value.Opacity)).Append('"');
            }

            if (v["strokeDash"] is JsonArray { Count: > 0 } dash)
            {
                _body.Append(" stroke-dasharray=\"").Append(string.Join(' ', dash.Select(d => F(N(d) ?? 0)))).Append('"');
            }

            _body.Append("/>");
        }

        /// <summary>The value of a fill attribute for a paint (a colour or a gradient) and its opacity; null for a hidden or unknown paint.</summary>
        private (string Value, double Opacity)? Fill(JsonObject paint)
        {
            if (B(paint["visible"]) == false)
            {
                return null;
            }

            var opacity = N(paint["opacity"]) ?? 1;
            switch (S(paint["type"]))
            {
                case "solid":
                    return FileContent.Color(paint["color"]) is { } color ? (color, opacity) : null;
                case "image":
                    return (ImageGrey, opacity);
                case "linear" or "radial":
                    var stops = (paint["stops"] as JsonArray ?? []).OfType<JsonObject>().ToList();
                    if (stops.Count < 2)
                    {
                        return null;
                    }

                    var id = NextId("g");
                    if (S(paint["type"]) == "linear")
                    {
                        // the angle like CSS: 0 = towards the top, 90 = towards the right, 180 = towards the bottom
                        var a = (N(paint["angle"]) ?? 180) * Math.PI / 180;
                        var dx = Math.Sin(a) / 2;
                        var dy = -Math.Cos(a) / 2;
                        _defs.Append("<linearGradient id=\"").Append(id).Append("\" x1=\"").Append(F(0.5 - dx)).Append("\" y1=\"").Append(F(0.5 - dy))
                             .Append("\" x2=\"").Append(F(0.5 + dx)).Append("\" y2=\"").Append(F(0.5 + dy)).Append("\">");
                    }
                    else
                    {
                        _defs.Append("<radialGradient id=\"").Append(id).Append("\" cx=\"0.5\" cy=\"0.5\" r=\"0.5\">");
                    }

                    foreach (var stop in stops)
                    {
                        _defs.Append("<stop offset=\"").Append(F(N(stop["pos"]) ?? 0)).Append("\" stop-color=\"").Append(Esc(FileContent.Color(stop["color"]) ?? "#000000")).Append('"');
                        if (N(stop["opacity"]) is { } so && so < 1)
                        {
                            _defs.Append(" stop-opacity=\"").Append(F(so)).Append('"');
                        }

                        _defs.Append("/>");
                    }

                    _defs.Append(S(paint["type"]) == "linear" ? "</linearGradient>" : "</radialGradient>");
                    return ($"url(#{id})", opacity);
                default:
                    return null;
            }
        }

        /// <summary>The first visible drop shadow or layer blur as a filter; null when there is none.</summary>
        private string? Filter(JsonObject v)
        {
            var effect = (v["effects"] as JsonArray ?? []).OfType<JsonObject>()
                .FirstOrDefault(e => B(e["visible"]) != false && S(e["type"]) is "dropShadow" or "layerBlur");
            if (effect is null)
            {
                return null;
            }

            var id = NextId("f");
            var blur = (N(effect["blur"]) ?? 0) / 2;
            _defs.Append("<filter id=\"").Append(id).Append("\" x=\"-50%\" y=\"-50%\" width=\"200%\" height=\"200%\">");
            if (S(effect["type"]) == "dropShadow")
            {
                _defs.Append("<feDropShadow dx=\"").Append(F(N(effect["x"]) ?? 0)).Append("\" dy=\"").Append(F(N(effect["y"]) ?? 0)).Append("\" stdDeviation=\"").Append(F(blur))
                     .Append("\" flood-color=\"").Append(Esc(FileContent.Color(effect["color"]) ?? "#000000")).Append("\" flood-opacity=\"").Append(F(N(effect["opacity"]) ?? 0.25)).Append("\"/>");
            }
            else
            {
                _defs.Append("<feGaussianBlur stdDeviation=\"").Append(F(blur)).Append("\"/>");
            }

            _defs.Append("</filter>");
            return id;
        }

        private void Text(JsonObject v, double w, double h)
        {
            var characters = S(v["characters"]) ?? string.Empty;
            if (characters.Length > MaxTextLength)
            {
                characters = characters[..MaxTextLength];
            }

            characters = (TextProp(v, "case") ?? "none") switch
            {
                "upper" => characters.ToUpperInvariant(),
                "lower" => characters.ToLowerInvariant(),
                "title" => CultureInfo.InvariantCulture.TextInfo.ToTitleCase(characters),
                _ => characters,
            };

            var size = N(v["text"]?["fontSize"]) ?? 16;
            var lineHeight = N(v["text"]?["lineHeight"]) ?? size * 1.2;
            var spacing = N(v["text"]?["letterSpacing"]) ?? 0;
            var align = TextProp(v, "align") ?? "left";
            var fill = (v["fills"] as JsonArray ?? []).OfType<JsonObject>().Select(Fill).LastOrDefault(f => f is not null) ?? ("#000000", 1);
            var wrap = (S(v["autoResize"]) ?? "height") != "width" && w > 0;
            var lines = Lines(characters, wrap ? w : double.MaxValue, size, spacing);
            var total = lines.Count * lineHeight;
            var top = (S(v["verticalAlign"]) ?? "top") switch
            {
                "center" => (h - total) / 2,
                "bottom" => h - total,
                _ => 0,
            };
            var (anchor, ax) = align switch
            {
                "center" => ("middle", w / 2),
                "right" => ("end", w),
                _ => ("start", 0d),
            };

            _body.Append("<text font-family=\"").Append(Esc(TextProp(v, "fontFamily") ?? "Inter")).Append(", system-ui, sans-serif\" font-size=\"").Append(F(size))
                 .Append("\" font-weight=\"").Append(F(N(v["text"]?["fontWeight"]) ?? 400)).Append("\" fill=\"").Append(fill.Value).Append('"');
            if (fill.Opacity < 1)
            {
                _body.Append(" fill-opacity=\"").Append(F(fill.Opacity)).Append('"');
            }

            if (B(v["text"]?["italic"]) == true)
            {
                _body.Append(" font-style=\"italic\"");
            }

            if (Math.Abs(spacing) > 0.001)
            {
                _body.Append(" letter-spacing=\"").Append(F(spacing)).Append('"');
            }

            switch (TextProp(v, "decoration"))
            {
                case "underline":
                    _body.Append(" text-decoration=\"underline\"");
                    break;
                case "strike":
                    _body.Append(" text-decoration=\"line-through\"");
                    break;
            }

            if (anchor != "start")
            {
                _body.Append(" text-anchor=\"").Append(anchor).Append('"');
            }

            _body.Append('>');
            for (var i = 0; i < lines.Count; i++)
            {
                // the baseline sits about 0.8 of the font size below the top of the line box
                var baseline = top + i * lineHeight + (lineHeight - size) / 2 + size * 0.8;
                _body.Append("<tspan x=\"").Append(F(ax)).Append("\" y=\"").Append(F(baseline)).Append("\">").Append(Esc(lines[i])).Append("</tspan>");
            }

            _body.Append("</text>");
        }

        /// <summary>The lines of a text: its own line breaks, and words wrapped at the width by an estimate of the width of a character (no fonts on the server).</summary>
        private static List<string> Lines(string text, double width, double size, double spacing)
        {
            var lines = new List<string>();
            var perChar = size * 0.55 + spacing;
            foreach (var paragraph in text.Replace("\r", string.Empty, StringComparison.Ordinal).Split('\n'))
            {
                if (perChar <= 0 || width == double.MaxValue)
                {
                    lines.Add(paragraph);
                    continue;
                }

                var max = Math.Max(1, (int)(width / perChar));
                var line = new StringBuilder();
                foreach (var word in paragraph.Split(' '))
                {
                    if (line.Length > 0 && line.Length + 1 + word.Length > max)
                    {
                        lines.Add(line.ToString());
                        line.Clear();
                    }

                    if (line.Length > 0)
                    {
                        line.Append(' ');
                    }

                    line.Append(word);
                }

                lines.Add(line.ToString());
                if (lines.Count > 400)
                {
                    break;
                }
            }

            return lines;
        }

        private static IEnumerable<(double X, double Y)> PolygonPoints(double sides, double w, double h)
        {
            var n = Math.Clamp((int)Math.Round(sides), 3, 60);
            for (var i = 0; i < n; i++)
            {
                var a = -Math.PI / 2 + i * 2 * Math.PI / n;
                yield return (w / 2 + w / 2 * Math.Cos(a), h / 2 + h / 2 * Math.Sin(a));
            }
        }

        private static IEnumerable<(double X, double Y)> StarPoints(double points, double inner, double w, double h)
        {
            var n = Math.Clamp((int)Math.Round(points), 3, 60);
            for (var i = 0; i < n * 2; i++)
            {
                var a = -Math.PI / 2 + i * Math.PI / n;
                var r = i % 2 == 0 ? 1 : inner;
                yield return (w / 2 + w / 2 * r * Math.Cos(a), h / 2 + h / 2 * r * Math.Sin(a));
            }
        }

        private static string Points(IEnumerable<(double X, double Y)> points) => string.Join(' ', points.Select(p => $"{F(p.X)},{F(p.Y)}"));
    }

    private static string? S(JsonNode? n) => FileContent.Str(n);

    private static double? N(JsonNode? n) => FileContent.Num(n);

    private static bool? B(JsonNode? n) => FileContent.Bool(n);

    private static string? TextProp(JsonObject node, string key) => S(node["text"]?[key]);

    private static string F(double value) => Math.Round(value, 2).ToString("0.##", CultureInfo.InvariantCulture);

    /// <summary>Escapes a value for an attribute or the text of an element.</summary>
    private static string Esc(string value)
    {
        var sb = new StringBuilder(value.Length);
        foreach (var c in value)
        {
            switch (c)
            {
                case '&':
                    sb.Append("&amp;");
                    break;
                case '<':
                    sb.Append("&lt;");
                    break;
                case '>':
                    sb.Append("&gt;");
                    break;
                case '"':
                    sb.Append("&quot;");
                    break;
                case '\'':
                    sb.Append("&#39;");
                    break;
                default:
                    if (!char.IsControl(c))
                    {
                        sb.Append(c);
                    }

                    break;
            }
        }

        return sb.ToString();
    }
}
