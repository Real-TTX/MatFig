using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace MatFig.Services.Plans;

/// <summary>
/// The check of a plan (docs/PLAN-FORMAT.md): everything the server stores goes through <see cref="Normalize"/>, from the editor, the AI and the templates alike.
/// Unknown fields are dropped, numbers are clamped into their ranges and rounded to millimetres, kinds come from the allow-lists of <see cref="Catalog"/>, colours must be
/// <c>#rrggbb</c>, ids must be unique, an opening must name a wall of the plan. What cannot be repaired (no JSON, too large, too many objects) is refused with a reason.
/// </summary>
public static partial class PlanContent
{
    public const int MaxBytes = 2 * 1024 * 1024;
    public const int MaxWalls = 2000;
    public const int MaxOpenings = 1000;
    public const int MaxRooms = 300;
    public const int MaxItems = 2000;
    public const int MaxCorners = 200;
    public const double MaxCoordinate = 100_000;

    public const string Empty = """{"v":1,"walls":[],"openings":[],"rooms":[],"items":[],"underlay":null}""";

    /// <summary>A plan as the server keeps it, or the reason it was refused (an English sentence for the log; the pages say "the plan could not be saved").</summary>
    public sealed record Result(string? Json, string? Problem, int Dropped)
    {
        public bool Ok => Json is not null;
    }

    public static Result Normalize(string? json, IReadOnlySet<long>? imageIds = null)
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return new Result(Empty, null, 0);
        }

        if (json.Length > MaxBytes)
        {
            return new Result(null, "the plan is larger than 2 MB", 0);
        }

        JsonNode? root;
        try
        {
            root = JsonNode.Parse(json, documentOptions: new JsonDocumentOptions { MaxDepth = 16 });
        }
        catch (JsonException)
        {
            return new Result(null, "the plan is not JSON", 0);
        }

        return root is JsonObject o ? Normalize(o, imageIds) : new Result(null, "the plan is not an object", 0);
    }

    public static Result Normalize(JsonObject source, IReadOnlySet<long>? imageIds = null)
    {
        var dropped = 0;
        var ids = new HashSet<string>(StringComparer.Ordinal);

        if (Count(source, "walls") > MaxWalls || Count(source, "openings") > MaxOpenings || Count(source, "rooms") > MaxRooms || Count(source, "items") > MaxItems)
        {
            return new Result(null, "the plan has too many objects", 0);
        }

        // ---- walls ----
        var walls = new JsonArray();
        var wallLengths = new Dictionary<string, double>(StringComparer.Ordinal);
        var renamed = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var w in Objects(source, "walls"))
        {
            var a = Point(w["a"]);
            var b = Point(w["b"]);
            var original = Str(w["id"]);
            var id = Id(w["id"], "w", ids);
            if (a is null || b is null || id is null)
            {
                dropped++;
                continue;
            }

            var length = Math.Sqrt(Math.Pow(b.Value.X - a.Value.X, 2) + Math.Pow(b.Value.Y - a.Value.Y, 2));
            if (length < 1)
            {
                dropped++;
                continue;
            }

            wallLengths[id] = length;
            var sides = Sides(w["sides"]);
            if (original is not null && original != id)
            {
                renamed.TryAdd(original, id);
            }

            walls.Add(new JsonObject
            {
                ["id"] = id,
                ["a"] = Pair(a.Value),
                ["b"] = Pair(b.Value),
                ["t"] = Clamp(Number(w["t"]) ?? 12, 1, 100),
                ["h"] = Number(w["h"]) is { } h && h > 0 ? Clamp(h, 1, 1000) : 0,
            });
            if (sides is not null)
            {
                ((JsonObject)walls[^1]!)["sides"] = sides;
            }
        }

        // ---- openings (only in walls that exist) ----
        var openings = new JsonArray();
        foreach (var o in Objects(source, "openings"))
        {
            var wall = Str(o["wall"]) is { } named ? renamed.GetValueOrDefault(named, named) : null;
            var type = Str(o["type"]);
            if (wall is null || !wallLengths.TryGetValue(wall, out var length) || type is null || !Catalog.OpeningTypes.Contains(type) || Id(o["id"], "o", ids) is not { } id)
            {
                dropped++;
                continue;
            }

            var door = Catalog.IsDoor(type);
            var width = Clamp(Number(o["w"]) ?? (door ? 88 : 120), 10, Math.Max(10, Math.Min(1000, length)));
            openings.Add(new JsonObject
            {
                ["id"] = id,
                ["wall"] = wall,
                ["type"] = type,
                ["at"] = Clamp(Number(o["at"]) ?? length / 2, width / 2, Math.Max(width / 2, length - width / 2)),
                ["w"] = width,
                ["h"] = Clamp(Number(o["h"]) ?? (door ? 210 : 130), 10, 1000),
                ["sill"] = Clamp(Number(o["sill"]) ?? (type == "window" ? 90 : 0), 0, 500),
                ["flip"] = Bool(o["flip"]),
                ["side"] = Bool(o["side"]),
            });
        }

        // ---- rooms ----
        var rooms = new JsonArray();
        foreach (var r in Objects(source, "rooms"))
        {
            var corners = new JsonArray();
            if (r["pts"] is JsonArray pts && pts.Count is >= 3 and <= MaxCorners)
            {
                foreach (var p in pts)
                {
                    if (Point(p) is { } point)
                    {
                        corners.Add(Pair(point));
                    }
                }
            }

            if (corners.Count < 3 || Id(r["id"], "r", ids) is not { } id)
            {
                dropped++;
                continue;
            }

            var type = Str(r["type"]) is { } t && Catalog.RoomTypes.Contains(t) ? t : "other";
            var floor = Str(r["floor"]) is { } f && Catalog.IsFlooring(f) ? f : Catalog.DefaultFlooring(type);
            rooms.Add(new JsonObject
            {
                ["id"] = id,
                ["name"] = Label(r["name"]) ?? Catalog.RoomName(type),
                ["type"] = type,
                ["pts"] = corners,
                ["floor"] = floor,
                ["wall"] = Color(r["wall"]) ?? "#f3f0ea",
                ["finish"] = Str(r["finish"]) is { } fin && Catalog.IsWallFinish(fin) ? fin : "paint",
            });
        }

        // ---- items ----
        var items = new JsonArray();
        foreach (var i in Objects(source, "items"))
        {
            var kind = Catalog.Find(Str(i["kind"]));
            var x = Number(i["x"]);
            var y = Number(i["y"]);
            if (kind is null || x is null || y is null || Math.Abs(x.Value) > MaxCoordinate || Math.Abs(y.Value) > MaxCoordinate || Id(i["id"], "i", ids) is not { } id)
            {
                dropped++;
                continue;
            }

            var item = new JsonObject
            {
                ["id"] = id,
                ["kind"] = kind.Kind,
                ["x"] = Round(x.Value),
                ["y"] = Round(y.Value),
                ["r"] = Angle(Number(i["r"]) ?? 0),
                ["w"] = Clamp(Number(i["w"]) ?? kind.Width, 1, 2000),
                ["d"] = Clamp(Number(i["d"]) ?? kind.Depth, 1, 2000),
                ["h"] = Clamp(Number(i["h"]) ?? kind.Height, 1, 2000),
                ["color"] = Color(i["color"]) ?? kind.Color,
            };
            var elevation = Number(i["elev"]) ?? kind.Elevation;
            if (elevation > 0)
            {
                item["elev"] = Clamp(elevation, 0, 500);
            }

            if (Label(i["label"]) is { } label)
            {
                item["label"] = label;
            }

            items.Add(item);
        }

        // ---- the underlay (a picture of this project) ----
        JsonNode? underlay = null;
        if (source["underlay"] is JsonObject u && Number(u["image"]) is { } image && image >= 1 && (imageIds is null || imageIds.Contains((long)image)))
        {
            underlay = new JsonObject
            {
                ["image"] = (long)image,
                ["x"] = Clamp(Number(u["x"]) ?? 0, -MaxCoordinate, MaxCoordinate),
                ["y"] = Clamp(Number(u["y"]) ?? 0, -MaxCoordinate, MaxCoordinate),
                ["scale"] = Math.Round(Math.Clamp(Number(u["scale"]) ?? 1, 0.001, 1000), 5),
                ["opacity"] = Math.Round(Math.Clamp(Number(u["opacity"]) ?? 0.45, 0.05, 1), 2),
                ["visible"] = u["visible"] is null || Bool(u["visible"]),
            };
        }

        var result = new JsonObject
        {
            ["v"] = 1,
            ["walls"] = walls,
            ["openings"] = openings,
            ["rooms"] = rooms,
            ["items"] = items,
            ["underlay"] = underlay,
        };
        var text = result.ToJsonString();
        return text.Length > MaxBytes ? new Result(null, "the plan is larger than 2 MB", dropped) : new Result(text, null, dropped);
    }

    // ---- what the pages show (derived, never stored) ----------------------------------------------------------------------------

    public sealed record RoomSummary(string Id, string Name, string Type, string Floor, double AreaM2, double PerimeterM);

    public sealed record Summary(IReadOnlyList<RoomSummary> Rooms, double TotalAreaM2, double LivingAreaM2, int Walls, int Doors, int Windows, int Items);

    /// <summary>The rooms with their areas, the living area (balconies count a quarter, garages not), and what the plan holds.</summary>
    public static Summary Summarize(string? json)
    {
        var rooms = new List<RoomSummary>();
        int walls = 0, doors = 0, windows = 0, items = 0;
        if (Parse(json) is { } root)
        {
            foreach (var r in Objects(root, "rooms"))
            {
                var pts = (r["pts"] as JsonArray ?? []).Select(Point).Where(p => p is not null).Select(p => p!.Value).ToList();
                if (pts.Count < 3)
                {
                    continue;
                }

                var type = Str(r["type"]) ?? "other";
                rooms.Add(new RoomSummary(Str(r["id"]) ?? string.Empty, Str(r["name"]) ?? Catalog.RoomName(type), type, Str(r["floor"]) ?? string.Empty, Area(pts) / 10_000, Perimeter(pts) / 100));
            }

            walls = Objects(root, "walls").Count();
            foreach (var o in Objects(root, "openings"))
            {
                if (Catalog.IsDoor(Str(o["type"]) ?? string.Empty))
                {
                    doors++;
                }
                else
                {
                    windows++;
                }
            }

            items = Objects(root, "items").Count();
        }

        var total = rooms.Sum(r => r.AreaM2);
        var living = rooms.Where(r => r.Type != "garage").Sum(r => r.Type == "balcony" ? r.AreaM2 / 4 : r.AreaM2);
        return new Summary(rooms, total, living, walls, doors, windows, items);
    }

    public static double Area(IReadOnlyList<(double X, double Y)> pts)
    {
        double sum = 0;
        for (var i = 0; i < pts.Count; i++)
        {
            var a = pts[i];
            var b = pts[(i + 1) % pts.Count];
            sum += a.X * b.Y - b.X * a.Y;
        }

        return Math.Abs(sum) / 2;
    }

    public static double Perimeter(IReadOnlyList<(double X, double Y)> pts)
    {
        double sum = 0;
        for (var i = 0; i < pts.Count; i++)
        {
            var a = pts[i];
            var b = pts[(i + 1) % pts.Count];
            sum += Math.Sqrt(Math.Pow(b.X - a.X, 2) + Math.Pow(b.Y - a.Y, 2));
        }

        return sum;
    }

    public static JsonObject? Parse(string? json)
    {
        try
        {
            return string.IsNullOrWhiteSpace(json) ? null : JsonNode.Parse(json) as JsonObject;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>The finishes of the two faces of a wall ("n" towards the normal, "o" the other side): each a known finish with a colour, or nothing. Null when neither is set.</summary>
    private static JsonObject? Sides(JsonNode? node)
    {
        if (node is not JsonObject o)
        {
            return null;
        }

        JsonNode? Side(JsonNode? s)
        {
            if (s is not JsonObject side || Str(side["finish"]) is not { } finish || !Catalog.IsWallFinish(finish))
            {
                return null;
            }

            return new JsonObject { ["finish"] = finish, ["color"] = Color(side["color"]) ?? Catalog.WallFinishes.First(x => x.Id == finish).Color };
        }

        var n = Side(o["n"]);
        var other = Side(o["o"]);
        return n is null && other is null ? null : new JsonObject { ["n"] = n, ["o"] = other };
    }

    // ---- reading leniently ------------------------------------------------------------------------------------------------------

    private static int Count(JsonObject o, string name) => o[name] is JsonArray a ? a.Count : 0;

    public static IEnumerable<JsonObject> Objects(JsonObject o, string name) => o[name] is JsonArray a ? a.OfType<JsonObject>() : [];

    public static double? Number(JsonNode? node)
    {
        if (node is not JsonValue v)
        {
            return null;
        }

        if (v.TryGetValue<double>(out var d))
        {
            return double.IsFinite(d) ? d : null;
        }

        return v.TryGetValue<string>(out var s) && double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed) && double.IsFinite(parsed) ? parsed : null;
    }

    public static string? Str(JsonNode? node) => node is JsonValue v && v.TryGetValue<string>(out var s) ? s : null;

    private static bool Bool(JsonNode? node) => node is JsonValue v && v.TryGetValue<bool>(out var b) && b;

    public static (double X, double Y)? Point(JsonNode? node)
    {
        if (node is JsonArray { Count: 2 } a && Number(a[0]) is { } x && Number(a[1]) is { } y && Math.Abs(x) <= MaxCoordinate && Math.Abs(y) <= MaxCoordinate)
        {
            return (x, y);
        }

        return null;
    }

    private static JsonArray Pair((double X, double Y) p) => [Round(p.X), Round(p.Y)];

    /// <summary>Millimetres are enough.</summary>
    private static double Round(double v) => Math.Round(v, 1);

    private static double Clamp(double v, double min, double max) => Round(Math.Clamp(v, min, max));

    private static double Angle(double degrees) => Round(((degrees % 360) + 360) % 360);

    /// <summary>The id as it is when it is valid and new, else a new one (an AI that repeats an id does not lose the object).</summary>
    private static string Id(JsonNode? node, string prefix, HashSet<string> taken)
    {
        var id = Str(node);
        if (id is null || !IdRegex().IsMatch(id) || taken.Contains(id))
        {
            do
            {
                id = $"{prefix}-{Guid.NewGuid().ToString("N")[..7]}";
            }
            while (taken.Contains(id));
        }

        taken.Add(id);
        return id;
    }

    /// <summary>A name or a label: trimmed, without control characters, at most 80 characters; null when empty.</summary>
    public static string? Label(JsonNode? node)
    {
        var s = Str(node);
        if (s is null)
        {
            return null;
        }

        var clean = new string(s.Where(c => !char.IsControl(c)).ToArray()).Trim();
        return clean.Length == 0 ? null : clean.Length > 80 ? clean[..80] : clean;
    }

    public static string? Color(JsonNode? node) => Str(node) is { } s && ColorRegex().IsMatch(s) ? s.ToLowerInvariant() : null;

    [GeneratedRegex("^[A-Za-z0-9_.-]{1,40}$")]
    private static partial Regex IdRegex();

    [GeneratedRegex("^#[0-9a-fA-F]{6}$")]
    private static partial Regex ColorRegex();
}
