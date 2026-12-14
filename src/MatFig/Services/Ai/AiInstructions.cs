using System.Text;
using MatFig.Data;

namespace MatFig.Services.Ai;

/// <summary>
/// The instruction to the model, in layers from the outside in:
/// <list type="number">
/// <item>the operator's (the variable <c>MATFIG_AI_OPERATOR</c>, e.g. set by a cloud) and the addition per action (<see cref="AiSettings.ActionInstruction"/>),</item>
/// <item>the instruction of the site (<see cref="AiSettings.Instruction"/>; empty = <see cref="DefaultSite"/>),</item>
/// <item>the fixed part nobody edits: the format of a design document, the rules, the shape of the answer (<see cref="Fixed"/>),</item>
/// <item>the situation: the page, the selection, the styles and components, the request (the user message, written by <see cref="DesignAssistant"/>).</item>
/// </list>
/// "Show the full instruction" shows exactly what goes to the model. The boundary is the code, never this text: every answer is merged by
/// <see cref="DesignAssistant"/> (only the layers of the scope, fresh ids) and checked by <c>Services.Designs.FileContent.Normalize</c> before it is stored.
/// </summary>
public static class AiInstructions
{
    public const string OperatorVariable = "MATFIG_AI_OPERATOR";

    public const string DefaultSite = """
        You are the design assistant of MatFig, a calm, precise interface design tool. Design screens that a real product team would ship:
        a clear hierarchy (one primary action per screen), an 8-point spacing system, generous white space, aligned edges, readable type (body 16 px, at least 12 px),
        WCAG AA contrast for text, touch targets of at least 44 px on phones, consistent corner radii and a restrained palette. Reuse the colour, text and effect styles
        and the components of the file before you invent new ones, and use auto layout for stacks, rows, buttons, cards and lists.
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

    /// <summary>The fields one of which the answer of an action must have (<see cref="AiService.Call.RequiredField"/>: alternatives separated by <c>|</c>).</summary>
    public static string RequiredField(AiAction action) => action switch
    {
        AiAction.Generate or AiAction.FromImage => "nodes|frame|node",
        AiAction.Edit => "changes|add|remove",
        _ => "message",
    };

    /// <summary>The fixed part: the format, the rules and the shape of the answer of this action.</summary>
    public static string Fixed(AiAction action, string language)
    {
        var sb = new StringBuilder("## Format (fixed)\n");
        sb.Append(Format.Trim());
        sb.Append("\n\n## Your task and the answer (fixed)\n").Append((action switch
        {
            AiAction.Generate => Generate,
            AiAction.FromImage => FromImage,
            AiAction.Edit => Edit,
            _ => "Answer with one JSON object {\"message\": \"...\"}.",
        }).Trim());
        sb.Append("\n\nRules: answer with exactly ONE JSON object, no Markdown, no text around it. Only the node types, fields and values of the format. Colours as #rrggbb. ")
          .Append("Write the texts of the design in the language of the request (or of the design when the request asks for none). Write \"message\" (one to three friendly sentences about what you did, no lists) in ")
          .Append(language == "de" ? "German (informal \"du\")" : "English").Append('.');
        return sb.ToString();
    }

    private const string Format = """
        Units are pixels; x to the right, y DOWN. A node is {"id","type","name","x","y","width","height", ...}; x and y are relative to the top-left of its parent
        (a top-level frame: relative to the page). Types: frame, group, rect, ellipse, line, polygon, star, path, text, component, instance.
        - Common fields: "rotation" (degrees, clockwise), "visible", "opacity" 0..1, "fills" and "strokes" (lists of paints, bottom to top), "strokeWidth", "strokeAlign" (inside|center|outside),
          "cornerRadius" (a number or [tl, tr, br, bl]; rect, frame, component, instance), "effects", "constraints" {"horizontal": left|right|center|stretch|scale, "vertical": top|bottom|center|stretch|scale},
          "sizing" {"horizontal": fixed|hug|fill, "vertical": ...} (hug only for auto-layout frames and texts, fill only inside an auto-layout parent),
          "fillStyleId", "strokeStyleId", "textStyleId", "effectStyleId" (ids of styles of the file; a node with a style also carries its values).
        - Paint: {"type":"solid","color":"#rrggbb","opacity":1} or {"type":"linear"|"radial","angle":0..360,"stops":[{"pos":0..1,"color":"#rrggbb","opacity":1}, ...]} (angle as in CSS: 180 = top to bottom).
        - Effect: {"type":"dropShadow"|"innerShadow"|"layerBlur"|"backgroundBlur","color":"#rrggbb","opacity","x","y","blur","spread"}.
        - frame / component: "children", "clipContent", "layout" {"mode": none|horizontal|vertical, "gap", "padding": [top, right, bottom, left], "align": start|center|end|space-between,
          "crossAlign": start|center|end|stretch}. With auto layout give every child the x, y, width and height the layout gives it (the editor measures again).
        - group: "children" only, no fills; its box fits its children.
        - text: "characters", "text" {"fontFamily": "Inter", "fontSize", "fontWeight" 100..900, "lineHeight" (px or null = 1.2 x size), "letterSpacing", "align": left|center|right|justify},
          "autoResize": none|height|width (width: one line as wide as the words; height: wraps at the width). The colour of a text is its fill. Fonts: Inter, system-ui, Arial, Helvetica, Georgia, Roboto.
        - instance: "componentId" (a component of the file) and "overrides" {"<id of a layer inside the component>": {"characters"?, "fills"?, "visible"?, "text"?, "opacity"?}};
          an instance has no "children" of its own (it shows its component) and takes the fills, strokes, corners and effects of its component unless you give them.
        - line: from (0,0) to (width, 0), "height" 0. path: "path" {"d": "SVG path data", "w", "h"} drawn scaled to width x height.
        - Ids: letters, digits, _ and - (at most 40). Give new nodes ids like "ai_1", "ai_2" (the app makes them unique).
        """;

    private const string Generate = """
        Design what the request asks for as ONE new screen (or a few screens when it asks for several): a top-level frame with everything inside it. Unless the request names
        a size, a phone screen is 393 x 852, a tablet 834 x 1194, a desktop 1440 x 1024. Give a top-level frame x 0 and y 0: the app places it to the right of the existing screens.
        Use the colour and text styles and the components of the file (they are in the situation) and match the look of the existing screens.
        Answer: {"message": "...", "nodes": [ the new top-level frame(s), each with its children ]}
        """;

    private const string FromImage = """
        You get a picture of an interface: a screenshot, a wireframe, a sketch on paper or a photo of a whiteboard. Rebuild it as an editable screen: a top-level frame of the size
        of the screen in the picture (a phone screenshot: the phone's width in points, e.g. 393), with frames, auto layout, texts, shapes and the colours you read (a sketch gets a clean,
        modern look). Read the texts as they are written. Icons and photos become simple shapes (a rounded rect or an ellipse) with a fitting name.
        Use the styles and components of the file where they fit. Give the top-level frame x 0 and y 0: the app places it.
        Answer: {"message": "...", "nodes": [ the new top-level frame with its children ]}
        """;

    private const string Edit = """
        Change the layers of the scope (the selection, or the page when nothing is selected) as the request says; everything you do not name stays exactly as it is.
        Answer: {"message": "...", "changes": [ {"id": "<id>", "set": { only the fields that change }} ], "add": [ {"parentId": "<id of a frame, group or component, or of the page>",
        "index": <position among its children, 0 = at the bottom; leave it out = on top>, "node": { a new node with its children }} ], "remove": [ "<id>" ]}
        - "changes" is always there (it may be empty); "add" and "remove" only when needed.
        - In "set" the objects "text", "layout", "constraints" and "sizing" are merged field by field; lists ("fills", "strokes", "effects", "cornerRadius" as four numbers) replace the old ones.
          "id", "type" and "children" cannot be set: add and remove layers instead. Setting "fills" without "fillStyleId" detaches the style (the same for strokes, text, effects).
        - A layer an instance shows has the id "<instance id>/<id inside the component>"; for it "set" takes only "characters", "fills", "strokes", "visible", "text" and "opacity".
        - Only ids of the situation. Keep auto layout working: change a frame's layout rather than moving its children one by one.
        """;
}
