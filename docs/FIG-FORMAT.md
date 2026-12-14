# The design document (`DesignFile.Content`)

One JSON document per design file (column `DesignFile.Content`, jsonb). The editor holds it in memory, the server stores it
after `FileContent.Normalize` (THE check: unknown fields dropped, numbers clamped, kinds from allow-lists). Every module that
reads or writes a document follows this page. Changing the format means changing this page, `model.js` and
`Services/Designs/FileContent.cs` together.

## Top level

```jsonc
{
  "version": 1,
  "pages": [ Page ],               // at least one
  "styles": {
    "colors":  [ { "id": "s1", "name": "Brand/Primary", "paint": Paint } ],
    "texts":   [ { "id": "s2", "name": "Heading/H1", "text": TextStyle } ],
    "effects": [ { "id": "s3", "name": "Shadow/Card", "effects": [ Effect ] } ]
  }
}
```

`Page`: `{ "id", "name", "background": "#f5f5f5", "children": [ Node ], "startFrameId": "<id of a top-level frame or null>" }`

Ids are short strings `[A-Za-z0-9_-]{1,40}`, unique in the whole document (pages, nodes, styles). `model.newId()` makes them.

## Nodes

Every node:

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | unique |
| `type` | `frame` · `group` · `rect` · `ellipse` · `line` · `polygon` · `star` · `path` · `text` · `component` · `instance` | allow-list |
| `name` | string ≤ 200 | shown in the layers panel |
| `x`, `y` | number | top-left, **relative to the parent's top-left** (top level: relative to the page origin); −1e6…1e6 |
| `width`, `height` | number | 0…1e6 (a `line` has height 0) |
| `rotation` | number | degrees, −360…360, around the centre |
| `visible`, `locked` | bool | default true / false |
| `opacity` | 0…1 | default 1 |
| `blendMode` | `normal` · `multiply` · `screen` · `overlay` · `darken` · `lighten` | default normal |
| `fills` | [ Paint ] | bottom to top |
| `strokes` | [ Paint ] | |
| `strokeWidth` | 0…1000 | |
| `strokeAlign` | `inside` · `center` · `outside` | |
| `strokeDash` | [ number ] ≤ 8 | empty = solid |
| `cornerRadius` | number or `[tl, tr, br, bl]` | rect, frame, component, instance, image fills |
| `effects` | [ Effect ] | |
| `fillStyleId`, `strokeStyleId`, `textStyleId`, `effectStyleId` | id or null | linked style; the node also keeps the resolved values |
| `constraints` | `{ "horizontal": "left"·"right"·"center"·"stretch"·"scale", "vertical": "top"·"bottom"·"center"·"stretch"·"scale" }` | used when the parent (no auto layout) is resized |
| `sizing` | `{ "horizontal": "fixed"·"hug"·"fill", "vertical": … }` | hug only for auto-layout containers and text, fill only inside an auto-layout parent |
| `prototype` | `{ "interactions": [ Interaction ] }` | |
| `exports` | [ `{ "format": "png"·"jpg"·"svg", "scale": 0.5…4, "suffix": "" }` ] | |

Container fields (`frame`, `group`, `component`, `instance`):

| Field | Notes |
| --- | --- |
| `children` | [ Node ] – not stored on an `instance` (it shows its component) |
| `clipContent` | frame/component/instance; default true for frames |
| `layout` | frame/component only: `{ "mode": "none"·"horizontal"·"vertical", "gap": 0…10000, "padding": [t, r, b, l], "align": "start"·"center"·"end"·"space-between", "crossAlign": "start"·"center"·"end"·"stretch", "wrap": false }` |
| `grid` | frame only, layout grids: [ `{ "type": "columns"·"rows"·"grid", "count", "gutter", "margin", "size", "color": "#rrggbb", "opacity" }` ] |

A `group` has no fills of its own; its bounds always fit its children (`model.fitGroup`).

Type fields:

- `polygon`: `"sides": 3…60` · `star`: `"points": 3…60, "innerRatio": 0.05…1`
- `line`: from (0,0) to (width, 0) rotated; `"startCap"`/`"endCap"`: `none` · `arrow` · `circle`
- `path`: `"path": { "d": "M0 0 L10 10 Z", "w": 10, "h": 10 }` – SVG path data in a reference box w × h; drawn scaled to width × height.
  `d` only contains the letters `MmLlHhVvCcSsQqTtAaZz`, numbers, spaces, commas, signs, dots and `e`; ≤ 200 000 characters.
- `text`: `"characters"` (≤ 100 000) and `"text": TextStyle`, `"autoResize": "none"·"height"·"width"`, `"verticalAlign": "top"·"center"·"bottom"`
- `instance`: `"componentId"` (a `component` node in this document) and `"overrides": { "<id of a node inside the component>": { "characters"?, "fills"?, "strokes"?, "visible"?, "text"?, "opacity"? } }`

`TextStyle`: `{ "fontFamily": "Inter", "fontSize": 1…1000, "fontWeight": 100…900, "italic": false, "lineHeight": null | px, "letterSpacing": px, "align": "left"·"center"·"right"·"justify", "decoration": "none"·"underline"·"strike", "case": "none"·"upper"·"lower"·"title" }`
Font families: any name of `[A-Za-z0-9 \-]{1,60}`. The editor offers the system stacks (`Inter`, `system-ui`, `Arial`, `Helvetica`, `Georgia`, `Times New Roman`, `Courier New`, `Verdana`, `Roboto`, `Segoe UI`) – no web fonts are loaded from anywhere.

`Paint`:

```jsonc
{ "type": "solid", "color": "#rrggbb", "opacity": 1, "visible": true }
{ "type": "linear" | "radial", "angle": 0…360, "stops": [ { "pos": 0…1, "color": "#rrggbb", "opacity": 1 } ], "opacity": 1, "visible": true }   // 2…16 stops
{ "type": "image", "imageId": 12, "scaleMode": "fill" | "fit" | "tile" | "stretch", "opacity": 1, "visible": true }   // an image of the same design file (DesignImage.Id)
```

`Effect`: `{ "type": "dropShadow" | "innerShadow" | "layerBlur" | "backgroundBlur", "color": "#rrggbb", "opacity": 0…1, "x", "y", "blur": 0…1000, "spread", "visible": true }`

`Interaction`: `{ "trigger": "click" | "hover" | "afterDelay", "delay": 0…60000 (ms), "action": "navigate" | "back" | "overlay" | "close" | "url", "targetId": "<top-level frame id>", "url": "https://…", "transition": "instant" | "dissolve" | "slideLeft" | "slideRight" | "slideUp" | "slideDown" | "push", "duration": 0…5000 }`
`url` only `http:`, `https:` or `mailto:`.

## Rules the editor keeps (the server does not compute layout)

- **Auto layout is resolved in the editor** (`layout.js`) and the resulting `x/y/width/height` of every child are stored. Viewers,
  exports and the server simply read the coordinates.
- A resized instance stores its own `width/height`; its children come from the component, placed by their `constraints`
  (`layout.js: resolveInstance`).
- Absolute position of a node = the sum of the `x/y` of its ancestors (rotation of an ancestor rotates around its centre).
- `rotation` is clockwise (as SVG and CSS `rotate()`). Gradient `angle`s are CSS angles (0 = towards the top, 90 = towards the right,
  180 = top to bottom, the default); a `radial` gradient is the ellipse around the centre touching the sides (CSS `radial-gradient(closest-side, …)`).
  A text `lineHeight` of null is 1.2 × the font size.
- The children an instance shows are virtual: ids `"<instanceId>/<id inside the component>"` (nested instances add `/<id>`), never stored.
  Override keys for nodes inside a nested instance are `"<nestedInstanceId>/<id>"`.
- Top-level frames are the "screens": prototype targets, presentation slides, the frames of the inspect view.

## Limits (checked by the server, `FileContent`)

≤ 50 pages, ≤ 30 000 nodes, nesting ≤ 64, the JSON ≤ 16 MB. Unknown fields and unknown types are dropped, numbers clamped,
colours `#rrggbb` (lower case), ids made unique (a renamed id is followed by `componentId`, `overrides`, `targetId`,
`startFrameId` and style references where possible, else the reference is cleared), image paints only with an image of the same file.

Details of the check (`FileContent.Normalize`), so the editor can keep a document the server takes back unchanged:

- A document beyond a limit (also a path `d` over 200 000 characters) is refused as a whole (HTTP 413), never cut. Lists are cut at their caps
  instead: 32 paints per list, 16 gradient stops, 16 effects, 8 dash values, 8 layout grids, 32 interactions, 16 export settings, 2 000 styles of each kind. Names are cut to 200,
  `characters` to 100 000; control characters go (line breaks and tabs stay in `characters`).
- Optional fields are kept only when they are there: the check adds no defaults (a node always has `id`, `type`, `name`, `x`, `y`,
  `width`, `height`; containers `children`; text `characters` and `text`; path `path`; instance `componentId`; a page all its fields;
  `styles` its three lists). `#rgb` and `#rrggbbaa` become `#rrggbb` (the alpha goes: opacity is a field of its own).
- A "top-level frame" (`startFrameId`, `targetId`, the `NodeId` of a comment) is a node of `type` `frame` directly on a page.
- A `group` keeps `fills` and `strokes` as empty lists. `sizing` hug falls back to fixed where it is not allowed, so does fill.
- An image paint with `"imageId": null` (no picture chosen yet) is kept; one with the id of a picture of another file is dropped.
- An interaction keeps `targetId` (null when it names no top-level frame) and `url` (`""` when it is not `http:`, `https:` or `mailto:`).
- An override key is a node id inside the component, or a path through nested instances (`"<nestedInstanceId>/<id>"`); other keys go.
- An instance that would show itself (a component holding an instance of itself, also through other components) loses its `componentId`.

## Templates

`Services/Designs/FileTemplates.cs`: `empty` (one page), `mobile` (an iPhone 15 frame 393 × 852 with a status bar), `web` (a desktop
frame 1440 × 1024), `starter` (a small design system: colour, text and effect styles, a button component with instances, a login
screen and a home screen linked as a prototype). The landing page draws the starter; the README pictures show it too, next to the banking app
"Lumio" of `tests/e2e/fixtures/lumio-banking.matfig.json` (a `.matfig.json` built by the same rules: auto-layout frames carry the coordinates their layout gives).

The starter is "Orbit", a fictional habit app: page **Screens** (`page-screens`: frames `login` and `home`, start frame `login`; the
Sign in button navigates to `home` with slideLeft, the avatar on `home` back to `login` with dissolve) and page **Components**
(`page-components`: `btn-primary`, `btn-secondary`, `field` (a text field), `habit` (a habit card with an override-able tick)). Nine
colour styles (`c-…`), six text styles (`t-…`), two effect styles (`e-card`, `e-button`). Its auto-layout frames carry the coordinates
their layout gives (a test checks it, and that the check finds nothing to correct in any template).
