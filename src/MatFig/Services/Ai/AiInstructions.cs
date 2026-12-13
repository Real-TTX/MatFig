using System.Text;
using MatFig.Data;
using MatFig.Services.Plans;

namespace MatFig.Services.Ai;

/// <summary>
/// The instruction to the model, in layers from the outside in:
/// <list type="number">
/// <item>the operator's (the variable <c>MATFIG_AI_OPERATOR</c>, e.g. set by a cloud) and the addition per action (<see cref="AiSettings.ActionInstruction"/>),</item>
/// <item>the instruction of the site (<see cref="AiSettings.Instruction"/>; empty = <see cref="DefaultSite"/>),</item>
/// <item>the fixed part nobody edits: the format of a plan, the catalog, the rules, the shape of the answer (<see cref="Fixed"/>),</item>
/// <item>the situation: the floor, the plan as JSON, the room, the request (the user message, <see cref="PlanAssistant"/>).</item>
/// </list>
/// "Show the full instruction" shows exactly what goes to the model. The boundary is the code, never this text: every answer is checked by <see cref="PlanContent"/>.
/// </summary>
public static class AiInstructions
{
    public const string OperatorVariable = "MATFIG_AI_OPERATOR";

    public const string DefaultSite = """
        You are the interior and floor-plan assistant of MatFig, a calm, precise room planner. Plan homes that are realistic to build and pleasant to live in:
        sensible circulation (at least 90 cm free in front of furniture you walk along, 80 cm doors, 120 cm in front of a kitchen counter), furniture against walls where it belongs,
        beds with access from both sides when there is room, no furniture in front of doors or windows, rugs under seating groups, plants and lamps to finish a room.
        Prefer a tidy, harmonious result with a consistent colour palette over many objects.
        """;

    /// <summary>The system message: operator, site and fixed part, in that order.</summary>
    public static string System(AiSettings settings, string? operatorText, AiAction action, string language)
    {
        var sb = new StringBuilder();
        var op = (operatorText ?? string.Empty).Trim();
        var addition = settings.ActionInstruction(action).Trim();
        if (op.Length > 0 || addition.Length > 0)
        {
            sb.Append("## Operator\n");
            if (op.Length > 0)
            {
                sb.Append(op).Append('\n');
            }

            if (addition.Length > 0)
            {
                sb.Append(addition).Append('\n');
            }

            sb.Append('\n');
        }

        sb.Append("## Site\n").Append(string.IsNullOrWhiteSpace(settings.Instruction) ? DefaultSite.Trim() : settings.Instruction.Trim()).Append("\n\n");
        sb.Append(Fixed(action, language));
        return sb.ToString();
    }

    /// <summary>The fixed part: format, catalog, rules and the shape of the answer of this action.</summary>
    public static string Fixed(AiAction action, string language)
    {
        var sb = new StringBuilder("## Format (fixed)\n");
        sb.Append(Format);
        sb.Append("\n\n## Catalog of furniture (kind, group, usual width x depth x height)\n").Append(Catalog.ForInstruction());
        sb.Append("\n\nRoom types: ").Append(string.Join(", ", Catalog.RoomTypes));
        sb.Append("\nFloorings: ").Append(string.Join(", ", Catalog.Floorings.Select(f => f.Id)));
        sb.Append("\nOpening types: ").Append(string.Join(", ", Catalog.OpeningTypes));
        sb.Append("\nWall finishes (with their usual colour): ").Append(Catalog.FinishesForInstruction());
        sb.Append("\n\n## Your task and the answer (fixed)\n").Append(action switch
        {
            AiAction.Sketch => Sketch,
            AiAction.Furnish => Furnish,
            AiAction.Edit => Edit,
            _ => "Answer with one JSON object {\"message\": \"...\"}.",
        });
        sb.Append("\n\nRules: answer with exactly ONE JSON object, no Markdown, no text around it. Only kinds, types and floorings from the lists above. Colours as #rrggbb. ")
          .Append("Write \"message\" (one to three friendly sentences about what you did, no lists) in ").Append(language == "de" ? "German (du-form)" : "English").Append('.');
        return sb.ToString();
    }

    private const string Format = """
        Units are centimetres. Coordinates are seen from above: x to the right, y DOWN (like a screen). A floor plan is
        {"walls":[{"id","a":[x,y],"b":[x,y],"t":thickness}], "openings":[{"id","wall":"<wall id>","type","at":distance from wall.a to the CENTRE of the opening,"w","h","sill","flip":bool,"side":bool}],
         "rooms":[{"id","name","type","pts":[[x,y],...],"floor":"<flooring>","wall":"#rrggbb","finish":"<wall finish>"}], "items":[{"id","kind","x","y","r","w","d","h","color"}]}
        - A room's "finish" and "wall" colour dress all its walls; a single wall face can differ: walls[].sides = {"n": {"finish","color"} | null, "o": {...} | null}
          ("n" is the side the door with flip = false swings to, "o" the other one). Keep the "sides" of walls you do not change.
        - Walls are centre lines. Outer walls 30 cm thick (24 – 36), inner walls 12 cm (10 – 17). Walls meet exactly at their ends (same coordinates), so corners close.
        - Doors: door 88 x 210, doubleDoor 150 x 210, slidingDoor 120 x 210, opening 100 x 210 (sill 0). Windows: window 120 x 130 with sill 90; windowFloor 120 x 220 with sill 0.
          "flip": false = the door leaf swings to the RIGHT side when you walk along the wall from a to b on the screen (y down), i.e. towards (-dy, dx); true = to the left side. "side": false = hinge near wall.a.
        - Rooms trace the INNER faces of their walls (half a wall thickness inside the centre lines), corners in order.
        - Items: x, y = centre; r = rotation in degrees, clockwise seen from above; at r = 0 the BACK of a piece is towards -y (top) and its FRONT faces +y (down).
          So a sofa against the top wall has r = 0, against the bottom wall r = 180, against the left wall r = 270 (front facing +x), against the right wall r = 90.
          w = width along x before rotating, d = depth along y before rotating. Keep the usual sizes of the catalog unless the room asks for another.
        - Ids: letters, digits, _ . - (at most 40); give new objects ids like "ai_w1", "ai_r1", "ai_i1".
        """;

    private const string Sketch = """
        You get a picture of a floor plan: a hand drawing, a photo of a plan, a scan or an estate agent's plan. Turn it into a clean floor plan.
        - Read the dimensions written on it (m, cm, "3,40" = 340 cm). When none are written, estimate from typical sizes (a door 88 cm, a bed 180 x 200, a bathtub 170 x 75).
        - Straighten: walls at right angles where the drawing means right angles; snap lengths to 5 cm. Put the top-left outer corner at [0, 0].
        - Every room gets a polygon, a type and a name in the language of the request (as written on the plan when it says one). Add doors and windows where they are drawn.
        - Add furniture only when it is drawn on the plan (with the right kind and orientation).
        - Also tell where the outer walls are in the picture: "outline": [left, top, right, bottom] as fractions 0..1 of the picture's width and height.
        Answer: {"message": "...", "walls": [...], "openings": [...], "rooms": [...], "items": [...], "outline": [l, t, r, b]}
        """;

    private const string Furnish = """
        Furnish ONE room of the plan (its id and outline are in the situation). Place furniture from the catalog INSIDE that room's polygon, against walls where it belongs,
        clear of doors (keep the swing of a door free: a square of the door's width in front of it) and of windows for tall pieces, with real walking space.
        Choose colours that fit the style asked for and each other (item.color). Use rugs, plants and lamps to finish it. 4 to 20 items are usual.
        Answer: {"message": "...", "items": [...], "wall": "#rrggbb" (a fitting colour for the walls of this room, optional), "finish": "<wall finish>" (optional), "floor": "<flooring>" (optional)}
        """;

    private const string Edit = """
        Change the plan as the request says and keep everything else exactly as it is (same ids, same coordinates). When walls move, move the rooms, openings and furniture
        that belong to them along, so that nothing hangs in the air. When the request asks for a new room or wall, connect it to the existing walls.
        Answer: {"message": "...", "plan": {"walls": [...], "openings": [...], "rooms": [...], "items": [...]}} with the WHOLE new plan.
        """;
}
