using System.Text.Json.Nodes;
using MatFig.Localization;

namespace MatFig.Services.Plans;

/// <summary>
/// What a new project starts with: an empty floor, a single room (4 × 5 m with a door and a window) or a furnished sample flat of about 75 m²
/// (living room with dining and kitchen, bedroom, children's room, hallway, bathroom). Rooms are named in the language of the request.
/// Every template goes through <see cref="PlanContent.Normalize(string?, IReadOnlySet{long}?)"/> like any other plan.
/// </summary>
public static class PlanTemplates
{
    public const string Empty = "empty";
    public const string Room = "room";
    public const string Flat = "flat";
    public const string Sketch = "sketch";

    public static readonly IReadOnlyList<string> All = [Empty, Room, Flat, Sketch];

    public static string Build(string template) => PlanContent.Normalize(template switch
    {
        Room => SingleRoom(),
        Flat => SampleFlat(),
        _ => PlanContent.Empty,
    }).Json ?? PlanContent.Empty;

    private static JsonArray P(params double[][] points) => [.. points.Select(p => (JsonNode)new JsonArray(p[0], p[1]))];

    private static JsonObject Wall(string id, double ax, double ay, double bx, double by, double t)
        => new() { ["id"] = id, ["a"] = new JsonArray(ax, ay), ["b"] = new JsonArray(bx, by), ["t"] = t, ["h"] = 0 };

    private static JsonObject Opening(string id, string wall, string type, double at, double w, double h, double sill, bool flip = false, bool side = false)
        => new() { ["id"] = id, ["wall"] = wall, ["type"] = type, ["at"] = at, ["w"] = w, ["h"] = h, ["sill"] = sill, ["flip"] = flip, ["side"] = side };

    private static JsonObject RoomOf(string id, string type, string wall, params double[][] points)
        => new() { ["id"] = id, ["name"] = Catalog.RoomName(type), ["type"] = type, ["pts"] = P(points), ["floor"] = Catalog.DefaultFlooring(type), ["wall"] = wall };

    private static JsonObject Item(string id, string kind, double x, double y, double r, double? w = null, double? d = null)
    {
        var k = Catalog.Find(kind)!;
        var item = new JsonObject { ["id"] = id, ["kind"] = kind, ["x"] = x, ["y"] = y, ["r"] = r, ["w"] = w ?? k.Width, ["d"] = d ?? k.Depth, ["h"] = k.Height, ["color"] = k.Color };
        if (k.Elevation > 0)
        {
            item["elev"] = k.Elevation;
        }

        return item;
    }

    private static string SingleRoom()
    {
        var plan = new JsonObject
        {
            ["v"] = 1,
            ["walls"] = new JsonArray(
                Wall("w1", 0, 0, 400, 0, 24), Wall("w2", 400, 0, 400, 500, 24), Wall("w3", 400, 500, 0, 500, 24), Wall("w4", 0, 500, 0, 0, 24)),
            ["openings"] = new JsonArray(
                Opening("o1", "w3", "door", 320, 88, 210, 0),
                Opening("o2", "w1", "window", 200, 140, 130, 90)),
            ["rooms"] = new JsonArray(RoomOf("r1", "living", "#f4f1ea", [12, 12], [388, 12], [388, 488], [12, 488])),
            ["items"] = new JsonArray(),
            ["underlay"] = null,
        };
        return plan.ToJsonString();
    }

    private static string SampleFlat()
    {
        var plan = new JsonObject
        {
            ["v"] = 1,
            ["walls"] = new JsonArray(
                Wall("w1", 0, 0, 1000, 0, 30),
                Wall("w2", 1000, 0, 1000, 800, 30),
                Wall("w3", 1000, 800, 0, 800, 30),
                Wall("w4", 0, 800, 0, 0, 30),
                Wall("w5", 600, 0, 600, 450, 12),
                Wall("w6", 0, 450, 1000, 450, 12),
                Wall("w7", 350, 450, 350, 800, 12),
                Wall("w8", 700, 450, 700, 800, 12)),
            ["openings"] = new JsonArray(
                Opening("o1", "w3", "door", 500, 100, 210, 0),                        // the front door, opens into the hallway
                Opening("o2", "w6", "door", 470, 88, 210, 0, flip: true),             // hallway → living room
                Opening("o3", "w6", "door", 650, 80, 210, 0, flip: true, side: true),  // hallway → bedroom
                Opening("o4", "w7", "door", 110, 80, 210, 0, flip: false),            // hallway → children's room
                Opening("o5", "w8", "door", 150, 80, 210, 0, flip: true),             // hallway → bathroom
                Opening("o6", "w1", "windowFloor", 190, 200, 220, 0),                 // living room
                Opening("o7", "w1", "window", 480, 120, 100, 110),                    // kitchen
                Opening("o8", "w4", "window", 580, 120, 130, 90),                     // living room, left
                Opening("o9", "w1", "window", 800, 140, 130, 90),                     // bedroom
                Opening("o10", "w3", "window", 825, 120, 130, 90),                    // children's room
                Opening("o11", "w2", "window", 620, 80, 100, 120)),                   // bathroom
            ["rooms"] = new JsonArray(
                RoomOf("r1", "living", "#f4f1ea", [15, 15], [594, 15], [594, 444], [15, 444]),
                RoomOf("r2", "bedroom", "#e9edf2", [606, 15], [985, 15], [985, 444], [606, 444]),
                RoomOf("r3", "kids", "#f3ece4", [15, 456], [344, 456], [344, 785], [15, 785]),
                RoomOf("r4", "hallway", "#f2f0ec", [356, 456], [694, 456], [694, 785], [356, 785]),
                RoomOf("r5", "bathroom", "#eef3f4", [706, 456], [985, 456], [985, 785], [706, 785])),
            ["items"] = new JsonArray(
                // living room with dining and kitchen
                Item("i1", "rug", 215, 230, 90, 240, 170),
                Item("i2", "tvUnit", 36, 230, 270),
                Item("i3", "tv", 40, 230, 270),
                Item("i4", "sofa", 330, 230, 90),
                Item("i5", "coffeeTable", 205, 230, 90),
                Item("i6", "plant", 50, 50, 0),
                Item("i7", "diningTable", 480, 335, 0, 160, 90),
                Item("i8", "chair", 440, 272, 0),
                Item("i9", "chair", 520, 272, 0),
                Item("i10", "chair", 440, 398, 180),
                Item("i11", "chair", 520, 398, 180),
                Item("i12", "kitchenCounter", 490, 46, 0, 208, 62),
                Item("i13", "fridge", 355, 48, 0),
                Item("i14", "pendantLamp", 480, 335, 0),
                // bedroom
                Item("i15", "bedDouble", 880, 260, 90),
                Item("i16", "nightstand", 965, 145, 90),
                Item("i17", "nightstand", 965, 375, 90),
                Item("i18", "wardrobe", 636, 140, 270),
                Item("i19", "rug", 760, 260, 90, 200, 140),
                // children's room
                Item("i20", "bedSingle", 80, 561, 0),
                Item("i21", "desk", 230, 750, 180),
                Item("i22", "officeChair", 230, 690, 0),
                Item("i23", "shelf", 326, 740, 90),
                Item("i24", "rugRound", 200, 600, 0, 120, 120),
                // hallway
                Item("i25", "rug", 525, 640, 0, 80, 200),
                Item("i26", "plant", 390, 750, 0, 40, 40),
                // bathroom
                Item("i27", "bathtub", 900, 747, 180),
                Item("i28", "toilet", 954, 560, 90),
                Item("i29", "washbasin", 800, 479, 0),
                Item("i30", "washingMachine", 738, 520, 270)),
            ["underlay"] = null,
        };
        return plan.ToJsonString();
    }

    /// <summary>The name of the first floor of a new project.</summary>
    public static string FirstFloorName() => Text.T("Floors.GroundFloor");
}
