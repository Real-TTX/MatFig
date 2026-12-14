using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace MatFig.Services.Designs;

/// <summary>One style of a document as a design token: its kind (<c>color</c>, <c>typography</c>, <c>shadow</c>, <c>blur</c>), the name in the file, the path of its name and the CSS value.</summary>
public sealed record DesignToken(string Kind, string Name, IReadOnlyList<string> Path, string Css, string? Swatch);

/// <summary>
/// The styles of a design document as design tokens (the tab Export of a file; docs/SERVER.md "Design tokens"): CSS custom properties (<c>tokens.css</c>), the format of the
/// W3C Design Tokens Community Group (<c>tokens.json</c>) and a JavaScript module (<c>tokens.js</c>). A style name like <c>Brand/Primary</c> is a path: <c>--color-brand-primary</c>,
/// <c>color.brand.primary</c>, <c>tokens.color.brandPrimary</c>. Colours follow the editor (model.js: <c>rgba</c>, <c>paintCss</c>, <c>fontStack</c>), so the code of the
/// inspect panel and these files say the same. It reads a checked document (<see cref="FileContent.Normalize(string?, IReadOnlySet{long}?)"/>) and writes text only.
/// </summary>
public static class TokenExport
{
    public const string Css = "css";
    public const string Json = "json";
    public const string Js = "js";

    public static readonly IReadOnlyList<string> Formats = [Css, Json, Js];

    private static readonly Dictionary<string, string> FontStacks = new(StringComparer.Ordinal)
    {
        ["Inter"] = "Inter, 'Segoe UI', system-ui, -apple-system, Roboto, Helvetica, Arial, sans-serif",
        ["system-ui"] = "system-ui, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
        ["Arial"] = "Arial, Helvetica, sans-serif",
        ["Helvetica"] = "Helvetica, Arial, sans-serif",
        ["Georgia"] = "Georgia, 'Times New Roman', Times, serif",
        ["Times New Roman"] = "'Times New Roman', Times, serif",
        ["Courier New"] = "'Courier New', Courier, monospace",
        ["Verdana"] = "Verdana, Geneva, sans-serif",
        ["Roboto"] = "Roboto, 'Segoe UI', system-ui, Helvetica, Arial, sans-serif",
        ["Segoe UI"] = "'Segoe UI', system-ui, -apple-system, Helvetica, Arial, sans-serif",
    };

    private static readonly JsonSerializerOptions Indented = new() { WriteIndented = true, Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    /// <summary>The file name of a format (<c>tokens.css</c> …).</summary>
    public static string FileName(string format) => $"tokens.{(Formats.Contains(format) ? format : Css)}";

    /// <summary>The content type of a format.</summary>
    public static string ContentType(string format) => format switch
    {
        Json => "application/json",
        Js => "text/javascript",
        _ => "text/css",
    };

    /// <summary>The tokens of a document in a format (<see cref="Css"/>, <see cref="Json"/>, <see cref="Js"/>); <paramref name="title"/> is the name of the file (a comment at the top).</summary>
    public static string Build(JsonNode? doc, string format, string title) => format switch
    {
        Json => ToJson(doc),
        Js => ToJs(doc, title),
        _ => ToCss(doc, title),
    };

    /// <summary>Every style of the document as a token, in the order of the styles panel (colours, texts, effects). Image paints and hidden paints give no token.</summary>
    public static IReadOnlyList<DesignToken> Tokens(JsonNode? doc)
    {
        var list = new List<DesignToken>();
        var styles = doc?["styles"];
        foreach (var style in (styles?["colors"] as JsonArray ?? []).OfType<JsonObject>())
        {
            if (PaintCss(style["paint"] as JsonObject) is { } css)
            {
                var name = Str(style["name"]);
                list.Add(new DesignToken("color", name, PathOf(name), css, css));
            }
        }

        foreach (var style in (styles?["texts"] as JsonArray ?? []).OfType<JsonObject>())
        {
            var name = Str(style["name"]);
            list.Add(new DesignToken("typography", name, PathOf(name), FontShorthand(style["text"] as JsonObject), null));
        }

        foreach (var style in (styles?["effects"] as JsonArray ?? []).OfType<JsonObject>())
        {
            var name = Str(style["name"]);
            var effects = (style["effects"] as JsonArray ?? []).OfType<JsonObject>().Where(e => Bool(e["visible"]) != false).ToList();
            var shadows = effects.Where(e => Str(e["type"]) is "dropShadow" or "innerShadow").ToList();
            if (shadows.Count > 0)
            {
                list.Add(new DesignToken("shadow", name, PathOf(name), string.Join(", ", shadows.Select(ShadowCss)), null));
            }

            if (effects.FirstOrDefault(e => Str(e["type"]) == "layerBlur") is { } blur)
            {
                list.Add(new DesignToken("blur", name, PathOf(name), $"blur({F((Num(blur["blur"]) ?? 0) / 2)}px)", null));
            }

            if (effects.FirstOrDefault(e => Str(e["type"]) == "backgroundBlur") is { } backdrop)
            {
                list.Add(new DesignToken("backdrop", name, PathOf(name), $"blur({F((Num(backdrop["blur"]) ?? 0) / 2)}px)", null));
            }
        }

        return list;
    }

    // ---- CSS -----------------------------------------------------------------------------------------------------------------

    private static string ToCss(JsonNode? doc, string title)
    {
        var tokens = Tokens(doc);
        var names = new UniqueNames();
        var classes = new UniqueNames(); // the utility classes are names of their own: two styles with one slug get two classes
        var sb = new StringBuilder();
        sb.Append("/* Design tokens of \"").Append(Comment(title)).Append("\" – exported from MatFig */\n");
        if (tokens.Count == 0)
        {
            sb.Append("/* This file has no styles yet. */\n:root {}\n");
            return sb.ToString();
        }

        sb.Append(":root {\n");
        var utilities = new StringBuilder();
        foreach (var group in tokens.GroupBy(t => t.Kind))
        {
            sb.Append("  /* ").Append(group.Key switch
            {
                "color" => "Colours",
                "typography" => "Typography",
                "shadow" => "Shadows",
                "blur" => "Layer blurs",
                _ => "Background blurs",
            }).Append(" */\n");
            foreach (var token in group)
            {
                var prefix = group.Key switch { "color" => "color", "typography" => "font", "shadow" => "shadow", "blur" => "blur", _ => "backdrop-blur" };
                var name = names.Take(prefix + "-" + Slug(token.Path, prefix));
                if (token.Kind == "typography")
                {
                    var style = TextStyleOf(doc, token.Name);
                    sb.Append("  --").Append(name).Append(": ").Append(token.Css).Append(";\n");
                    sb.Append("  --").Append(name).Append("-family: ").Append(FontStack(Str(style?["fontFamily"]))).Append(";\n");
                    sb.Append("  --").Append(name).Append("-size: ").Append(F(Num(style?["fontSize"]) ?? 16)).Append("px;\n");
                    sb.Append("  --").Append(name).Append("-weight: ").Append(Weight(style)).Append(";\n");
                    sb.Append("  --").Append(name).Append("-line-height: ").Append(LineHeight(style)).Append(";\n");
                    sb.Append("  --").Append(name).Append("-letter-spacing: ").Append(F(Num(style?["letterSpacing"]) ?? 0)).Append("px;\n");
                    utilities.Append('.').Append(classes.Take("text-" + Slug(token.Path, "text"))).Append(" {\n")
                        .Append("  font: var(--").Append(name).Append(");\n")
                        .Append("  letter-spacing: var(--").Append(name).Append("-letter-spacing);\n");
                    if (TextCase(style) is { } textCase)
                    {
                        utilities.Append("  text-transform: ").Append(textCase).Append(";\n");
                    }

                    if (Decoration(style) is { } decoration)
                    {
                        utilities.Append("  text-decoration: ").Append(decoration).Append(";\n");
                    }

                    utilities.Append("}\n");
                }
                else
                {
                    sb.Append("  --").Append(name).Append(": ").Append(token.Css).Append(";\n");
                }
            }
        }

        sb.Append("}\n");
        if (utilities.Length > 0)
        {
            sb.Append("\n/* Text styles as classes */\n").Append(utilities);
        }

        return sb.ToString();
    }

    // ---- W3C design tokens (JSON) --------------------------------------------------------------------------------------------

    private static string ToJson(JsonNode? doc)
    {
        var root = new JsonObject();
        foreach (var token in Tokens(doc))
        {
            var style = token.Kind == "typography" ? TextStyleOf(doc, token.Name) : null;
            JsonObject leaf;
            switch (token.Kind)
            {
                case "color":
                    var paint = ColorStyleOf(doc, token.Name)?["paint"] as JsonObject;
                    leaf = Str(paint?["type"]) == "solid"
                        ? new JsonObject { ["$type"] = "color", ["$value"] = Hex8(Str(paint?["color"]), Num(paint?["opacity"]) ?? 1) }
                        : new JsonObject { ["$type"] = "gradient", ["$value"] = GradientStops(paint) };
                    break;
                case "typography":
                    var fontSize = Num(style?["fontSize"]) ?? 16;
                    leaf = new JsonObject
                    {
                        ["$type"] = "typography",
                        ["$value"] = new JsonObject
                        {
                            ["fontFamily"] = Str(style?["fontFamily"]) is { Length: > 0 } family ? family : "Inter",
                            ["fontSize"] = Px(fontSize),
                            ["fontWeight"] = Weight(style),
                            // DTCG: the line height of a typography token is a number, a multiple of the font size
                            ["lineHeight"] = LineRatio(style, fontSize),
                            ["letterSpacing"] = Px(Num(style?["letterSpacing"]) ?? 0),
                        },
                    };
                    if (Bool(style?["italic"]) == true)
                    {
                        // the composite type has no font style: it travels as an extension
                        leaf["$extensions"] = new JsonObject { [Extension] = new JsonObject { ["fontStyle"] = "italic" } };
                    }

                    break;
                case "shadow":
                    var shadows = ShadowsOf(doc, token.Name).Select(s => (JsonNode)new JsonObject
                    {
                        ["color"] = Hex8(Str(s["color"]), Num(s["opacity"]) ?? 0.25),
                        ["offsetX"] = Px(Num(s["x"]) ?? 0),
                        ["offsetY"] = Px(Num(s["y"]) ?? 0),
                        ["blur"] = Px(Num(s["blur"]) ?? 0),
                        ["spread"] = Px(Num(s["spread"]) ?? 0),
                        ["inset"] = Str(s["type"]) == "innerShadow",
                    }).ToArray();
                    leaf = new JsonObject { ["$type"] = "shadow", ["$value"] = shadows.Length == 1 ? shadows[0] : new JsonArray(shadows) };
                    break;
                default:
                    leaf = new JsonObject { ["$type"] = "dimension", ["$value"] = token.Css.Replace("blur(", string.Empty, StringComparison.Ordinal).TrimEnd(')') };
                    break;
            }

            var group = root;
            var top = token.Kind switch { "color" => "color", "typography" => "typography", "shadow" => "shadow", "blur" => "blur", _ => "backdropBlur" };
            var path = new List<string> { top };
            path.AddRange(token.Path.Select(Segment).Where(s => s.Length > 0));
            if (path.Count > 1 && path[1] == top)
            {
                path.RemoveAt(1);
            }

            if (path.Count == 1)
            {
                path.Add("default");
            }

            // DTCG: a token never holds other tokens. When a token and a group share a name (Brand/Primary and Brand/Primary/Dark, in either order), the name
            // is a group and the token is its "default" member
            for (var i = 0; i < path.Count - 1; i++)
            {
                switch (group[path[i]])
                {
                    case JsonObject held when held.ContainsKey("$value"):
                        var wrapper = new JsonObject();
                        group[path[i]] = wrapper;
                        wrapper["default"] = held;
                        group = wrapper;
                        break;
                    case JsonObject next:
                        group = next;
                        break;
                    default:
                        var created = new JsonObject();
                        group[path[i]] = created;
                        group = created;
                        break;
                }
            }

            var key = path[^1];
            if (group[key] is JsonObject existing && !existing.ContainsKey("$value"))
            {
                group = existing;
                key = "default";
            }

            // two styles of the same name: the second one is "<name>-2" (as in the CSS)
            var unique = key;
            for (var n = 2; group.ContainsKey(unique); n++)
            {
                unique = $"{key}-{n.ToString(CultureInfo.InvariantCulture)}";
            }

            group[unique] = leaf;
        }

        return root.ToJsonString(Indented) + "\n";
    }

    /// <summary>The key of MatFig's own fields in <c>$extensions</c> of a design token.</summary>
    private const string Extension = "de.matthix.matfig";

    /// <summary>The line height of a text style as a multiple of its font size (DTCG typography); "auto" is 1.2.</summary>
    private static double LineRatio(JsonNode? style, double fontSize)
        => Num(style?["lineHeight"]) is { } lineHeight && lineHeight > 0 && fontSize > 0 ? Math.Round(lineHeight / fontSize, 4, MidpointRounding.AwayFromZero) : 1.2;

    // ---- JavaScript ----------------------------------------------------------------------------------------------------------

    private static string ToJs(JsonNode? doc, string title)
    {
        var groups = new Dictionary<string, JsonObject>(StringComparer.Ordinal);
        var used = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        foreach (var token in Tokens(doc))
        {
            var group = token.Kind switch { "color" => "color", "typography" => "typography", "shadow" => "shadow", "blur" => "blur", _ => "backdropBlur" };
            var target = groups.TryGetValue(group, out var g) ? g : groups[group] = new JsonObject();
            var names = used.TryGetValue(group, out var u) ? u : used[group] = new HashSet<string>(StringComparer.Ordinal);
            var key = Camel(token.Path, group);
            var unique = key;
            for (var n = 2; !names.Add(unique); n++)
            {
                unique = key + n.ToString(CultureInfo.InvariantCulture);
            }

            if (token.Kind == "typography")
            {
                var style = TextStyleOf(doc, token.Name);
                var value = new JsonObject
                {
                    ["fontFamily"] = FontStack(Str(style?["fontFamily"])),
                    ["fontSize"] = Num(style?["fontSize"]) ?? 16,
                    ["fontWeight"] = Weight(style),
                    // a bare number is a multiplier for line-height (CSS, React): a fixed line height always carries its unit
                    ["lineHeight"] = Num(style?["lineHeight"]) is { } lh && lh > 0 ? JsonValue.Create(Px(lh)) : JsonValue.Create(1.2),
                    ["letterSpacing"] = Num(style?["letterSpacing"]) ?? 0,
                };
                if (Bool(style?["italic"]) == true)
                {
                    value["fontStyle"] = "italic";
                }

                if (TextCase(style) is { } textCase)
                {
                    value["textTransform"] = textCase;
                }

                target[unique] = value;
            }
            else
            {
                target[unique] = token.Css;
            }
        }

        var body = new JsonObject();
        foreach (var (k, v) in groups)
        {
            body[k] = v;
        }

        return $"// Design tokens of \"{Comment(title)}\" – exported from MatFig\nexport const tokens = {body.ToJsonString(Indented)};\n\nexport default tokens;\n";
    }

    // ---- values --------------------------------------------------------------------------------------------------------------

    /// <summary>A paint as one CSS value (as model.js <c>paintCss</c>): a colour, or a gradient; null for an image or a hidden paint.</summary>
    public static string? PaintCss(JsonObject? paint)
    {
        if (paint is null || Bool(paint["visible"]) == false)
        {
            return null;
        }

        var opacity = Math.Clamp(Num(paint["opacity"]) ?? 1, 0, 1);
        switch (Str(paint["type"]))
        {
            case "solid":
                return Rgba(Str(paint["color"]), opacity);
            case "linear":
            case "radial":
                var stops = (paint["stops"] as JsonArray ?? []).OfType<JsonObject>()
                    .OrderBy(s => Num(s["pos"]) ?? 0)
                    .Select(s => $"{Rgba(Str(s["color"]), (Num(s["opacity"]) ?? 1) * opacity)} {F(Math.Round((Num(s["pos"]) ?? 0) * 100, 2))}%");
                return Str(paint["type"]) == "linear"
                    ? $"linear-gradient({F(Math.Round(Num(paint["angle"]) ?? 180, 2))}deg, {string.Join(", ", stops)})"
                    : $"radial-gradient(closest-side, {string.Join(", ", stops)})";
            default:
                return null;
        }
    }

    /// <summary>A colour with an opacity as model.js <c>rgba</c> writes it: <c>#rrggbb</c> when opaque, else <c>rgba(r, g, b, a)</c>.</summary>
    public static string Rgba(string? hex, double opacity)
    {
        var (r, g, b) = Rgb(hex);
        var a = Math.Clamp(opacity, 0, 1);
        return a >= 1 ? $"#{r:x2}{g:x2}{b:x2}" : $"rgba({r}, {g}, {b}, {F(Math.Round(a, 3))})";
    }

    private static (int R, int G, int B) Rgb(string? hex)
    {
        var h = (hex ?? "#000000").TrimStart('#');
        if (h.Length == 3)
        {
            h = string.Concat(h.Select(c => new string(c, 2)));
        }

        return h.Length >= 6
               && int.TryParse(h[..2], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var r)
               && int.TryParse(h[2..4], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var g)
               && int.TryParse(h[4..6], NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var b)
            ? (r, g, b)
            : (0, 0, 0);
    }

    private static string Hex8(string? hex, double opacity)
    {
        var (r, g, b) = Rgb(hex);
        var a = (int)Math.Round(Math.Clamp(opacity, 0, 1) * 255);
        return a >= 255 ? $"#{r:x2}{g:x2}{b:x2}" : $"#{r:x2}{g:x2}{b:x2}{a:x2}";
    }

    private static JsonArray GradientStops(JsonObject? paint)
    {
        var opacity = Math.Clamp(Num(paint?["opacity"]) ?? 1, 0, 1);
        return new JsonArray((paint?["stops"] as JsonArray ?? []).OfType<JsonObject>().OrderBy(s => Num(s["pos"]) ?? 0)
            .Select(s => (JsonNode)new JsonObject { ["color"] = Hex8(Str(s["color"]), (Num(s["opacity"]) ?? 1) * opacity), ["position"] = Math.Round(Num(s["pos"]) ?? 0, 4) })
            .ToArray());
    }

    private static string ShadowCss(JsonObject e)
    {
        var inset = Str(e["type"]) == "innerShadow" ? "inset " : string.Empty;
        return $"{inset}{F(Num(e["x"]) ?? 0)}px {F(Num(e["y"]) ?? 0)}px {F(Num(e["blur"]) ?? 0)}px {F(Num(e["spread"]) ?? 0)}px {Rgba(Str(e["color"]), Num(e["opacity"]) ?? 0.25)}";
    }

    /// <summary>The CSS <c>font</c> shorthand of a text style: weight, size / line height, the family stack.</summary>
    private static string FontShorthand(JsonObject? style)
    {
        var italic = Bool(style?["italic"]) == true ? "italic " : string.Empty;
        return $"{italic}{Weight(style)} {F(Num(style?["fontSize"]) ?? 16)}px/{LineHeight(style)} {FontStack(Str(style?["fontFamily"]))}";
    }

    private static int Weight(JsonNode? style) => (int)Math.Clamp(Math.Round((Num(style?["fontWeight"]) ?? 400) / 100) * 100, 100, 900);

    private static string LineHeight(JsonNode? style) => Num(style?["lineHeight"]) is { } lh && lh > 0 ? $"{F(lh)}px" : "1.2";

    private static string? TextCase(JsonNode? style) => Str(style?["case"]) switch
    {
        "upper" => "uppercase",
        "lower" => "lowercase",
        "title" => "capitalize",
        _ => null,
    };

    private static string? Decoration(JsonNode? style) => Str(style?["decoration"]) switch
    {
        "underline" => "underline",
        "strike" => "line-through",
        _ => null,
    };

    /// <summary>The font-family list of a family (system stacks, never a web font), as model.js <c>fontStack</c>.</summary>
    public static string FontStack(string? family)
    {
        var name = new string((string.IsNullOrWhiteSpace(family) ? "Inter" : family).Where(c => c is not ('\'' or '"' or '\\' or ';' or '<' or '>')).ToArray());
        return FontStacks.TryGetValue(name, out var stack) ? stack : $"'{name}', system-ui, sans-serif";
    }

    private static JsonObject? TextStyleOf(JsonNode? doc, string name)
        => (doc?["styles"]?["texts"] as JsonArray ?? []).OfType<JsonObject>().FirstOrDefault(s => Str(s["name"]) == name)?["text"] as JsonObject;

    private static JsonObject? ColorStyleOf(JsonNode? doc, string name)
        => (doc?["styles"]?["colors"] as JsonArray ?? []).OfType<JsonObject>().FirstOrDefault(s => Str(s["name"]) == name);

    private static IEnumerable<JsonObject> ShadowsOf(JsonNode? doc, string name)
        => ((doc?["styles"]?["effects"] as JsonArray ?? []).OfType<JsonObject>().FirstOrDefault(s => Str(s["name"]) == name)?["effects"] as JsonArray ?? [])
            .OfType<JsonObject>().Where(e => Bool(e["visible"]) != false && Str(e["type"]) is "dropShadow" or "innerShadow");

    // ---- names ---------------------------------------------------------------------------------------------------------------

    /// <summary>The parts of a style name: <c>Brand/Primary Soft</c> → [Brand, Primary Soft].</summary>
    public static IReadOnlyList<string> PathOf(string name)
    {
        var parts = name.Split('/', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        return parts.Length == 0 ? ["style"] : parts;
    }

    /// <summary>A path as a CSS name: lower case, letters and digits, parts joined by dashes (<c>brand-primary-soft</c>); a first part that repeats the prefix is left out.</summary>
    public static string Slug(IReadOnlyList<string> path, string prefix)
    {
        var parts = path.Select(Segment).Where(s => s.Length > 0).ToList();
        if (parts.Count > 1 && (parts[0] == prefix || parts[0] == prefix + "s"))
        {
            parts.RemoveAt(0);
        }

        var slug = string.Join('-', parts);
        return slug.Length == 0 ? "style" : slug;
    }

    /// <summary>One part of a name: lower case ASCII letters and digits with dashes (accents go: <c>Größe</c> → <c>grosse</c>).</summary>
    private static string Segment(string part)
    {
        var sb = new StringBuilder();
        foreach (var c in part.Replace("ß", "ss", StringComparison.Ordinal).Normalize(NormalizationForm.FormD).ToLowerInvariant())
        {
            if (CharUnicodeInfo.GetUnicodeCategory(c) == UnicodeCategory.NonSpacingMark)
            {
                continue;
            }

            if (c is >= 'a' and <= 'z' or >= '0' and <= '9')
            {
                sb.Append(c);
            }
            else if (sb.Length > 0 && sb[^1] != '-')
            {
                sb.Append('-');
            }
        }

        return sb.ToString().Trim('-');
    }

    /// <summary>A path as a JavaScript key in camel case (<c>brandPrimarySoft</c>); a name that starts with a digit gets an underscore.</summary>
    private static string Camel(IReadOnlyList<string> path, string group)
    {
        var words = Slug(path, group).Split('-', StringSplitOptions.RemoveEmptyEntries);
        var sb = new StringBuilder();
        foreach (var w in words)
        {
            sb.Append(sb.Length == 0 ? w : char.ToUpperInvariant(w[0]) + w[1..]);
        }

        var key = sb.Length == 0 ? "style" : sb.ToString();
        return char.IsDigit(key[0]) ? "_" + key : key;
    }

    /// <summary>
    /// A text inside a comment of the exported code (a <c>/* */</c> block or a <c>//</c> line): one line, never the end of the block, no quote. Every line
    /// terminator (line feed, carriage return, the line and paragraph separators) and every other control character becomes a space.
    /// </summary>
    private static string Comment(string text)
    {
        var sb = new StringBuilder(text.Length);
        foreach (var c in text)
        {
            sb.Append(char.IsControl(c) || c is '\u2028' or '\u2029' or '\u0085' ? ' ' : c == '"' ? '\'' : c);
        }

        return sb.ToString().Replace("*/", "* /", StringComparison.Ordinal);
    }

    private static string Px(double value) => $"{F(value)}px";

    private static string F(double value) => Math.Round(value, 3).ToString("0.###", CultureInfo.InvariantCulture);

    private static string Str(JsonNode? node) => FileContent.Str(node) ?? string.Empty;

    private static double? Num(JsonNode? node) => FileContent.Num(node);

    private static bool? Bool(JsonNode? node) => FileContent.Bool(node);

    /// <summary>Names already given in a file: a second <c>--color-x</c> becomes <c>--color-x-2</c>.</summary>
    private sealed class UniqueNames
    {
        private readonly HashSet<string> _used = new(StringComparer.Ordinal);

        public string Take(string name)
        {
            var unique = name;
            for (var n = 2; !_used.Add(unique); n++)
            {
                unique = $"{name}-{n.ToString(CultureInfo.InvariantCulture)}";
            }

            return unique;
        }
    }
}
