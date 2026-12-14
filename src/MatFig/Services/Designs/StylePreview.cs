using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json.Nodes;

namespace MatFig.Services.Designs;

/// <summary>A colour style as the overview of a file shows it: the name, the CSS value and a small SVG of the paint.</summary>
public sealed record ColorSample(string Name, string Value, string Svg);

/// <summary>A text style as the overview shows it: the name, a line that describes it ("Inter · 30/36 · Bold") and an SVG of a sample in that style.</summary>
public sealed record TextSample(string Name, string Description, string Svg);

/// <summary>An effect style as the overview shows it: the name, the CSS value and an SVG of a card with the effect.</summary>
public sealed record EffectSample(string Name, string Value, string Svg);

/// <summary>
/// The styles of a document as small pictures for the overview of a file (the design system at a glance). Everything is SVG with presentation attributes – no inline style
/// (the CSP forbids it) – and every value is escaped; gradient and filter ids carry a prefix per picture, so many pictures can stand on one page.
/// </summary>
public static class StylePreview
{
    public static IReadOnlyList<ColorSample> Colors(JsonNode? doc)
    {
        var list = new List<ColorSample>();
        var n = 0;
        foreach (var style in (doc?["styles"]?["colors"] as JsonArray ?? []).OfType<JsonObject>())
        {
            var paint = style["paint"] as JsonObject;
            var value = TokenExport.PaintCss(paint) ?? (FileContent.Str(paint?["type"]) == "image" ? "image" : "–");
            list.Add(new ColorSample(FileContent.Str(style["name"]) ?? string.Empty, value, PaintSvg(paint, $"sw{++n}")));
        }

        return list;
    }

    public static IReadOnlyList<TextSample> Texts(JsonNode? doc, string sample)
    {
        var list = new List<TextSample>();
        foreach (var style in (doc?["styles"]?["texts"] as JsonArray ?? []).OfType<JsonObject>())
        {
            var t = style["text"] as JsonObject;
            var family = FileContent.Str(t?["fontFamily"]) is { Length: > 0 } f ? f : "Inter";
            var size = FileContent.Num(t?["fontSize"]) ?? 16;
            var weight = (int)Math.Clamp(Math.Round((FileContent.Num(t?["fontWeight"]) ?? 400) / 100) * 100, 100, 900);
            var lineHeight = FileContent.Num(t?["lineHeight"]) is { } lh && lh > 0 ? F(lh) : "auto";
            var spacing = FileContent.Num(t?["letterSpacing"]) ?? 0;
            var italic = FileContent.Bool(t?["italic"]) == true;
            var description = $"{family} · {F(size)}/{lineHeight} · {weight}{(italic ? " italic" : string.Empty)}{(Math.Abs(spacing) > 0.001 ? $" · {F(spacing)} px" : string.Empty)}";
            list.Add(new TextSample(FileContent.Str(style["name"]) ?? string.Empty, description, TextSvg(sample, family, size, weight, italic, spacing, FileContent.Str(t?["case"]))));
        }

        return list;
    }

    public static IReadOnlyList<EffectSample> Effects(JsonNode? doc)
    {
        var list = new List<EffectSample>();
        var n = 0;
        foreach (var style in (doc?["styles"]?["effects"] as JsonArray ?? []).OfType<JsonObject>())
        {
            var effects = (style["effects"] as JsonArray ?? []).OfType<JsonObject>().Where(e => FileContent.Bool(e["visible"]) != false).ToList();
            var value = string.Join(", ", effects.Select(Describe));
            list.Add(new EffectSample(FileContent.Str(style["name"]) ?? string.Empty, value.Length == 0 ? "–" : value, EffectSvg(effects, $"fx{++n}")));
        }

        return list;
    }

    private static string Describe(JsonObject e)
    {
        var blur = FileContent.Num(e["blur"]) ?? 0;
        return FileContent.Str(e["type"]) switch
        {
            "layerBlur" => $"blur({F(blur / 2)}px)",
            "backgroundBlur" => $"backdrop-filter: blur({F(blur / 2)}px)",
            "innerShadow" => $"inset {F(FileContent.Num(e["x"]) ?? 0)} {F(FileContent.Num(e["y"]) ?? 0)} {F(blur)} {F(FileContent.Num(e["spread"]) ?? 0)} {TokenExport.Rgba(FileContent.Str(e["color"]), FileContent.Num(e["opacity"]) ?? 0.25)}",
            _ => $"{F(FileContent.Num(e["x"]) ?? 0)} {F(FileContent.Num(e["y"]) ?? 0)} {F(blur)} {F(FileContent.Num(e["spread"]) ?? 0)} {TokenExport.Rgba(FileContent.Str(e["color"]), FileContent.Num(e["opacity"]) ?? 0.25)}",
        };
    }

    /// <summary>A paint on a square with rounded corners, over a checkerboard when it lets light through.</summary>
    private static string PaintSvg(JsonObject? paint, string prefix)
    {
        var sb = new StringBuilder("<svg class=\"mf-swatch__svg\" viewBox=\"0 0 64 64\" preserveAspectRatio=\"none\" aria-hidden=\"true\" focusable=\"false\"><defs>");
        sb.Append("<pattern id=\"").Append(prefix).Append("-ck\" width=\"16\" height=\"16\" patternUnits=\"userSpaceOnUse\"><rect width=\"16\" height=\"16\" fill=\"#ffffff\"/><rect width=\"8\" height=\"8\" fill=\"#e4e4e7\"/><rect x=\"8\" y=\"8\" width=\"8\" height=\"8\" fill=\"#e4e4e7\"/></pattern>");
        var fill = "#d4d4da";
        var opacity = Math.Clamp(FileContent.Num(paint?["opacity"]) ?? 1, 0, 1);
        switch (FileContent.Str(paint?["type"]))
        {
            case "solid":
                fill = FileContent.Color(paint?["color"]) ?? "#000000";
                break;
            case "linear":
            case "radial":
                var id = prefix + "-g";
                var linear = FileContent.Str(paint?["type"]) == "linear";
                if (linear)
                {
                    // a CSS angle (0 = to the top, 90 = to the right) as the line of an SVG gradient over the square
                    var a = (FileContent.Num(paint?["angle"]) ?? 180) * Math.PI / 180;
                    var dx = Math.Sin(a) / 2;
                    var dy = -Math.Cos(a) / 2;
                    sb.Append("<linearGradient id=\"").Append(id).Append("\" x1=\"").Append(F(0.5 - dx)).Append("\" y1=\"").Append(F(0.5 - dy))
                      .Append("\" x2=\"").Append(F(0.5 + dx)).Append("\" y2=\"").Append(F(0.5 + dy)).Append("\">");
                }
                else
                {
                    sb.Append("<radialGradient id=\"").Append(id).Append("\" cx=\"0.5\" cy=\"0.5\" r=\"0.5\">");
                }

                foreach (var stop in (paint?["stops"] as JsonArray ?? []).OfType<JsonObject>().OrderBy(s => FileContent.Num(s["pos"]) ?? 0))
                {
                    sb.Append("<stop offset=\"").Append(F(Math.Clamp(FileContent.Num(stop["pos"]) ?? 0, 0, 1))).Append("\" stop-color=\"")
                      .Append(E(FileContent.Color(stop["color"]) ?? "#000000")).Append("\" stop-opacity=\"").Append(F(Math.Clamp(FileContent.Num(stop["opacity"]) ?? 1, 0, 1))).Append("\"/>");
                }

                sb.Append(linear ? "</linearGradient>" : "</radialGradient>");
                fill = $"url(#{id})";
                break;
        }

        sb.Append("</defs>");
        sb.Append("<rect width=\"64\" height=\"64\" fill=\"url(#").Append(prefix).Append("-ck)\"/>");
        sb.Append("<rect width=\"64\" height=\"64\" fill=\"").Append(E(fill)).Append("\" fill-opacity=\"").Append(F(opacity)).Append("\"/>");
        sb.Append("</svg>");
        return sb.ToString();
    }

    /// <summary>A sample text in the style (the size is capped so a display style fits the row).</summary>
    private static string TextSvg(string sample, string family, double size, int weight, bool italic, double spacing, string? textCase)
    {
        var shown = Math.Clamp(size, 8, 40);
        var height = Math.Ceiling(shown * 1.4);
        var text = textCase switch
        {
            "upper" => sample.ToUpper(CultureInfo.CurrentCulture),
            "lower" => sample.ToLower(CultureInfo.CurrentCulture),
            _ => sample,
        };
        var sb = new StringBuilder();
        sb.Append("<svg class=\"mf-typesample\" viewBox=\"0 0 640 ").Append(F(height)).Append("\" height=\"").Append(F(height)).Append("\" preserveAspectRatio=\"xMinYMid meet\" role=\"img\" aria-label=\"")
          .Append(E(text)).Append("\"><text x=\"0\" y=\"").Append(F(height * 0.72)).Append("\" fill=\"currentColor\" font-family=\"").Append(E(TokenExport.FontStack(family)))
          .Append("\" font-size=\"").Append(F(shown)).Append("\" font-weight=\"").Append(weight).Append('"');
        if (italic)
        {
            sb.Append(" font-style=\"italic\"");
        }

        if (Math.Abs(spacing) > 0.001)
        {
            sb.Append(" letter-spacing=\"").Append(F(spacing * shown / Math.Max(1, size))).Append('"');
        }

        sb.Append('>').Append(E(text)).Append("</text></svg>");
        return sb.ToString();
    }

    /// <summary>A white card on a light ground with the shadows (and blurs) of the style.</summary>
    private static string EffectSvg(IReadOnlyList<JsonObject> effects, string prefix)
    {
        var sb = new StringBuilder("<svg class=\"mf-effect__svg\" viewBox=\"0 0 120 80\" aria-hidden=\"true\" focusable=\"false\"><defs>");
        sb.Append("<filter id=\"").Append(prefix).Append("\" x=\"-50%\" y=\"-50%\" width=\"200%\" height=\"200%\">");
        var outs = new List<string>();
        var i = 0;
        foreach (var e in effects)
        {
            var type = FileContent.Str(e["type"]);
            var color = E(FileContent.Color(e["color"]) ?? "#000000");
            var opacity = F(Math.Clamp(FileContent.Num(e["opacity"]) ?? 0.25, 0, 1));
            var dev = F(Math.Max(0, (FileContent.Num(e["blur"]) ?? 0) / 2));
            var dx = F(FileContent.Num(e["x"]) ?? 0);
            var dy = F(FileContent.Num(e["y"]) ?? 0);
            var spread = FileContent.Num(e["spread"]) ?? 0;
            var r = $"r{++i}";
            switch (type)
            {
                case "dropShadow":
                    sb.Append("<feMorphology in=\"SourceAlpha\" operator=\"").Append(spread >= 0 ? "dilate" : "erode").Append("\" radius=\"").Append(F(Math.Abs(spread))).Append("\" result=\"").Append(r).Append("m\"/>");
                    sb.Append("<feGaussianBlur in=\"").Append(r).Append("m\" stdDeviation=\"").Append(dev).Append("\" result=\"").Append(r).Append("b\"/>");
                    sb.Append("<feOffset in=\"").Append(r).Append("b\" dx=\"").Append(dx).Append("\" dy=\"").Append(dy).Append("\" result=\"").Append(r).Append("o\"/>");
                    sb.Append("<feFlood flood-color=\"").Append(color).Append("\" flood-opacity=\"").Append(opacity).Append("\" result=\"").Append(r).Append("c\"/>");
                    sb.Append("<feComposite in=\"").Append(r).Append("c\" in2=\"").Append(r).Append("o\" operator=\"in\" result=\"").Append(r).Append("\"/>");
                    outs.Add(r);
                    break;
                case "innerShadow":
                    sb.Append("<feOffset in=\"SourceAlpha\" dx=\"").Append(dx).Append("\" dy=\"").Append(dy).Append("\" result=\"").Append(r).Append("o\"/>");
                    sb.Append("<feGaussianBlur in=\"").Append(r).Append("o\" stdDeviation=\"").Append(dev).Append("\" result=\"").Append(r).Append("b\"/>");
                    sb.Append("<feComposite in=\"SourceAlpha\" in2=\"").Append(r).Append("b\" operator=\"out\" result=\"").Append(r).Append("i\"/>");
                    sb.Append("<feFlood flood-color=\"").Append(color).Append("\" flood-opacity=\"").Append(opacity).Append("\" result=\"").Append(r).Append("c\"/>");
                    sb.Append("<feComposite in=\"").Append(r).Append("c\" in2=\"").Append(r).Append("i\" operator=\"in\" result=\"").Append(r).Append("\"/>");
                    outs.Add("inner:" + r);
                    break;
            }
        }

        // drop shadows under the card, the card, inner shadows on it
        sb.Append("<feMerge>");
        foreach (var o in outs.Where(o => !o.StartsWith("inner:", StringComparison.Ordinal)))
        {
            sb.Append("<feMergeNode in=\"").Append(o).Append("\"/>");
        }

        sb.Append("<feMergeNode in=\"SourceGraphic\"/>");
        foreach (var o in outs.Where(o => o.StartsWith("inner:", StringComparison.Ordinal)))
        {
            sb.Append("<feMergeNode in=\"").Append(o[6..]).Append("\"/>");
        }

        sb.Append("</feMerge></filter></defs>");
        var blur = effects.FirstOrDefault(e => FileContent.Str(e["type"]) == "layerBlur") is { } lb ? Math.Max(0, (FileContent.Num(lb["blur"]) ?? 0) / 2) : 0;
        sb.Append("<rect width=\"120\" height=\"80\" fill=\"#f1f1f4\"/>");
        sb.Append("<g filter=\"url(#").Append(prefix).Append(")\"><rect x=\"28\" y=\"18\" width=\"64\" height=\"44\" rx=\"10\" fill=\"#ffffff\"/></g>");
        if (blur > 0)
        {
            sb.Append("<text x=\"60\" y=\"45\" text-anchor=\"middle\" font-size=\"10\" fill=\"#71717a\" font-family=\"system-ui, sans-serif\">blur ").Append(F(blur * 2)).Append("</text>");
        }

        sb.Append("</svg>");
        return sb.ToString();
    }

    private static string E(string value) => WebUtility.HtmlEncode(value);

    private static string F(double value) => Math.Round(value, 3).ToString("0.###", CultureInfo.InvariantCulture);
}
