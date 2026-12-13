using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json.Nodes;

namespace MatFig.Services.Plans;

/// <summary>
/// A plan as an SVG picture drawn on the server: the thumbnail of a project in the lists (<c>/p/{id}/thumb.svg</c>), the plans of the exposé and of the shared page.
/// The editor draws richer symbols itself (<c>view2d.js</c>); this one is calm on purpose: tinted rooms with name and area, dark walls with their openings (door leaves
/// with their swing, windows as thin double lines) and the furniture as soft rounded shapes in their colours. Everything is escaped; nothing of the plan is markup.
/// </summary>
public static class PlanSvg
{
    public sealed record Options(bool Labels = true, bool Furniture = true, bool Background = false, int Padding = 60, string Font = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif");

    private static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

    private static string N(double v) => Math.Round(v, 1).ToString(Inv);

    public static string Render(string? json, Options? options = null, string? language = null)
    {
        var o = options ?? new Options();
        var root = PlanContent.Parse(json) ?? new JsonObject();
        var walls = PlanContent.Objects(root, "walls").ToList();
        var rooms = PlanContent.Objects(root, "rooms").ToList();
        var items = PlanContent.Objects(root, "items").ToList();
        var openings = PlanContent.Objects(root, "openings").ToList();

        // ---- the frame ----
        var pts = new List<(double X, double Y)>();
        foreach (var w in walls)
        {
            if (PlanContent.Point(w["a"]) is { } a && PlanContent.Point(w["b"]) is { } b)
            {
                var t = (PlanContent.Number(w["t"]) ?? 12) / 2;
                pts.Add((a.X - t, a.Y - t));
                pts.Add((b.X + t, b.Y + t));
                pts.Add((a.X + t, a.Y + t));
                pts.Add((b.X - t, b.Y - t));
            }
        }

        foreach (var r in rooms)
        {
            pts.AddRange((r["pts"] as JsonArray ?? []).Select(PlanContent.Point).Where(p => p is not null).Select(p => p!.Value));
        }

        foreach (var i in items)
        {
            if (PlanContent.Number(i["x"]) is { } x && PlanContent.Number(i["y"]) is { } y)
            {
                var half = Math.Max(PlanContent.Number(i["w"]) ?? 50, PlanContent.Number(i["d"]) ?? 50) / 2;
                pts.Add((x - half, y - half));
                pts.Add((x + half, y + half));
            }
        }

        if (pts.Count == 0)
        {
            pts.AddRange([(0, 0), (500, 400)]);
        }

        var minX = pts.Min(p => p.X) - o.Padding;
        var minY = pts.Min(p => p.Y) - o.Padding;
        var width = pts.Max(p => p.X) + o.Padding - minX;
        var height = pts.Max(p => p.Y) + o.Padding - minY;
        var unit = Math.Max(width, height) / 100;   // 1 % of the larger side: strokes and fonts scale with the plan

        var svg = new StringBuilder();
        svg.Append($"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"{N(minX)} {N(minY)} {N(width)} {N(height)}\" font-family=\"{Esc(o.Font)}\">");
        if (o.Background)
        {
            svg.Append($"<rect x=\"{N(minX)}\" y=\"{N(minY)}\" width=\"{N(width)}\" height=\"{N(height)}\" fill=\"#ffffff\"/>");
        }

        // ---- rooms ----
        foreach (var r in rooms)
        {
            var corners = (r["pts"] as JsonArray ?? []).Select(PlanContent.Point).Where(p => p is not null).Select(p => p!.Value).ToList();
            if (corners.Count < 3)
            {
                continue;
            }

            var type = PlanContent.Str(r["type"]) ?? "other";
            svg.Append($"<polygon points=\"{string.Join(' ', corners.Select(p => $"{N(p.X)},{N(p.Y)}"))}\" fill=\"{Catalog.RoomTint(type)}\"/>");
        }

        // ---- furniture (under the walls, above the floors) ----
        if (o.Furniture)
        {
            foreach (var i in items)
            {
                if (PlanContent.Number(i["x"]) is not { } x || PlanContent.Number(i["y"]) is not { } y)
                {
                    continue;
                }

                var w = PlanContent.Number(i["w"]) ?? 50;
                var d = PlanContent.Number(i["d"]) ?? 50;
                var r = PlanContent.Number(i["r"]) ?? 0;
                var color = PlanContent.Color(i["color"]) ?? "#b9b4ab";
                var kind = PlanContent.Str(i["kind"]) ?? string.Empty;
                var flat = kind is "rug" or "rugRound";
                var round = kind is "rugRound" or "diningTableRound" or "plant";
                var radius = round ? Math.Min(w, d) / 2 : Math.Min(Math.Min(w, d) * 0.12, 8);
                svg.Append($"<g transform=\"translate({N(x)} {N(y)}) rotate({N(r)})\">");
                svg.Append(round
                    ? $"<ellipse rx=\"{N(w / 2)}\" ry=\"{N(d / 2)}\""
                    : $"<rect x=\"{N(-w / 2)}\" y=\"{N(-d / 2)}\" width=\"{N(w)}\" height=\"{N(d)}\" rx=\"{N(radius)}\"");
                svg.Append($" fill=\"{color}\" fill-opacity=\"{(flat ? "0.45" : "0.9")}\" stroke=\"#3a3a3c\" stroke-opacity=\"0.35\" stroke-width=\"{N(unit * 0.12)}\"/>");
                if (!flat && !round && d > 20)
                {
                    // the back of the piece (towards −y at r = 0): a darker band, so the plan reads which way it faces
                    svg.Append($"<rect x=\"{N(-w / 2)}\" y=\"{N(-d / 2)}\" width=\"{N(w)}\" height=\"{N(Math.Min(d * 0.18, 14))}\" rx=\"{N(radius)}\" fill=\"#000000\" fill-opacity=\"0.12\"/>");
                }

                svg.Append("</g>");
            }
        }

        // ---- walls: one dark path of their outlines, square ends so corners close ----
        var wallById = new Dictionary<string, JsonObject>(StringComparer.Ordinal);
        foreach (var w in walls)
        {
            if (PlanContent.Point(w["a"]) is not { } a || PlanContent.Point(w["b"]) is not { } b)
            {
                continue;
            }

            wallById[PlanContent.Str(w["id"]) ?? string.Empty] = w;
            svg.Append($"<line x1=\"{N(a.X)}\" y1=\"{N(a.Y)}\" x2=\"{N(b.X)}\" y2=\"{N(b.Y)}\" stroke=\"#2c2c2e\" stroke-width=\"{N(PlanContent.Number(w["t"]) ?? 12)}\" stroke-linecap=\"square\"/>");
        }

        // ---- openings: a gap in the wall, then the leaf or the glass ----
        foreach (var op in openings)
        {
            if (!wallById.TryGetValue(PlanContent.Str(op["wall"]) ?? string.Empty, out var w) || PlanContent.Point(w["a"]) is not { } a || PlanContent.Point(w["b"]) is not { } b)
            {
                continue;
            }

            var length = Math.Sqrt(Math.Pow(b.X - a.X, 2) + Math.Pow(b.Y - a.Y, 2));
            if (length < 1)
            {
                continue;
            }

            var (dx, dy) = ((b.X - a.X) / length, (b.Y - a.Y) / length);
            var (nx, ny) = (-dy, dx);
            var t = PlanContent.Number(w["t"]) ?? 12;
            var ow = Math.Min(PlanContent.Number(op["w"]) ?? 88, length);
            var start = Math.Clamp((PlanContent.Number(op["at"]) ?? length / 2) - ow / 2, 0, length - ow);
            var (s, e) = ((a.X + dx * start, a.Y + dy * start), (a.X + dx * (start + ow), a.Y + dy * (start + ow)));
            var type = PlanContent.Str(op["type"]) ?? "door";
            svg.Append($"<line x1=\"{N(s.Item1)}\" y1=\"{N(s.Item2)}\" x2=\"{N(e.Item1)}\" y2=\"{N(e.Item2)}\" stroke=\"#ffffff\" stroke-width=\"{N(t + 1)}\"/>");
            var thin = N(unit * 0.18);
            if (type is "window" or "windowFloor")
            {
                foreach (var k in new[] { -0.22, 0.22 })
                {
                    svg.Append($"<line x1=\"{N(s.Item1 + nx * t * k)}\" y1=\"{N(s.Item2 + ny * t * k)}\" x2=\"{N(e.Item1 + nx * t * k)}\" y2=\"{N(e.Item2 + ny * t * k)}\" stroke=\"#5b8db8\" stroke-width=\"{thin}\"/>");
                }

                foreach (var p in new[] { s, e })
                {
                    svg.Append($"<line x1=\"{N(p.Item1 + nx * t / 2)}\" y1=\"{N(p.Item2 + ny * t / 2)}\" x2=\"{N(p.Item1 - nx * t / 2)}\" y2=\"{N(p.Item2 - ny * t / 2)}\" stroke=\"#2c2c2e\" stroke-width=\"{thin}\"/>");
                }
            }
            else if (type == "door" || type == "doubleDoor")
            {
                var side = op["side"] is JsonValue sv && sv.TryGetValue<bool>(out var sb) && sb;
                var flip = op["flip"] is JsonValue fv && fv.TryGetValue<bool>(out var fb) && fb;
                var dir = flip ? -1 : 1;
                var leaves = type == "doubleDoor" ? new[] { (s, e, ow / 2), (e, s, ow / 2) } : [side ? (e, s, ow) : (s, e, ow)];
                foreach (var (hinge, other, leaf) in leaves)
                {
                    var (hx, hy) = (hinge.Item1 + nx * dir * t / 2, hinge.Item2 + ny * dir * t / 2);
                    var (ux, uy) = ((other.Item1 - hinge.Item1) / ow, (other.Item2 - hinge.Item2) / ow);
                    var tip = (hx + nx * dir * leaf, hy + ny * dir * leaf);
                    var end = (hx + ux * leaf, hy + uy * leaf);
                    var sweep = (ux * ny * dir - uy * nx * dir) > 0 ? 0 : 1;
                    svg.Append($"<line x1=\"{N(hx)}\" y1=\"{N(hy)}\" x2=\"{N(tip.Item1)}\" y2=\"{N(tip.Item2)}\" stroke=\"#2c2c2e\" stroke-width=\"{N(unit * 0.25)}\"/>");
                    svg.Append($"<path d=\"M {N(tip.Item1)} {N(tip.Item2)} A {N(leaf)} {N(leaf)} 0 0 {sweep} {N(end.Item1)} {N(end.Item2)}\" fill=\"none\" stroke=\"#2c2c2e\" stroke-opacity=\"0.45\" stroke-width=\"{thin}\" stroke-dasharray=\"{N(unit * 0.6)} {N(unit * 0.4)}\"/>");
                }
            }
            else if (type == "slidingDoor")
            {
                svg.Append($"<line x1=\"{N(s.Item1)}\" y1=\"{N(s.Item2)}\" x2=\"{N((s.Item1 + e.Item1) / 2 + dx * ow * 0.1)}\" y2=\"{N((s.Item2 + e.Item2) / 2 + dy * ow * 0.1)}\" stroke=\"#2c2c2e\" stroke-width=\"{N(unit * 0.3)}\"/>");
            }
        }

        // ---- labels: name and area in the middle of each room ----
        if (o.Labels)
        {
            var culture = CultureInfo.GetCultureInfo(language == "de" ? "de-DE" : "en-GB");
            var nameSize = Math.Clamp(unit * 2.2, 12, 40);
            foreach (var r in rooms)
            {
                var corners = (r["pts"] as JsonArray ?? []).Select(PlanContent.Point).Where(p => p is not null).Select(p => p!.Value).ToList();
                if (corners.Count < 3)
                {
                    continue;
                }

                var area = PlanContent.Area(corners) / 10_000;
                var (cx, cy) = (corners.Average(p => p.X), corners.Average(p => p.Y));
                var name = PlanContent.Str(r["name"]) ?? string.Empty;
                svg.Append($"<text x=\"{N(cx)}\" y=\"{N(cy)}\" text-anchor=\"middle\" font-size=\"{N(nameSize)}\" font-weight=\"600\" fill=\"#1d1d1f\">{Esc(name)}</text>");
                svg.Append($"<text x=\"{N(cx)}\" y=\"{N(cy + nameSize * 1.25)}\" text-anchor=\"middle\" font-size=\"{N(nameSize * 0.82)}\" fill=\"#6e6e73\">{area.ToString("N1", culture)} m²</text>");
            }
        }

        svg.Append("</svg>");
        return svg.ToString();
    }

    private static string Esc(string s) => WebUtility.HtmlEncode(s);
}
