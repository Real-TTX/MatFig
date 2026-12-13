# The editor (`/Design/{fileId}`) and the viewer (`/s/{token}`)

Plain JavaScript ES modules in `src/MatFig/wwwroot/js/fig/`, no build step, no CDN, no framework. The CSP forbids inline script and
inline style: scripts set styles through the CSSOM (`el.style.setProperty(...)`), SVG uses presentation attributes (`fill="…"`).

The editor page writes JSON blocks that the scripts read (type `application/json`, never executed):

- `#fig-data`: `{ file: { id, name, projectId, projectName, revision }, doc: { … }, ai: true|false, readonly: false, canShare: true, me: { id, name }, imageUrl: "/img/{id}" }`
- `#mf-texts`: every `Js.*` text (`texts.js` → `t('Js.Fig.Rectangle')`)

The viewer page writes `#fig-view`: `{ token, name, doc, inspect: true|false, comments: true|false, export: true|false, imageUrl: "/s/{token}/img/{id}" }`.

## Modules and who owns what

| Module | Owns |
| --- | --- |
| `model.js` | the format (docs/FIG-FORMAT.md): `newId`, node factories `newNode(type, props)`, defaults, tree helpers (`walk`, `findNode`, `parentOf`, `pathTo`, `absoluteBox`, `absoluteMatrix`, `cloneWithNewIds`, `fitGroup`), paints/colours (`hexToRgb`, `paintCss`), `resolveInstance` result shape, frame presets (`FRAME_PRESETS`) |
| `layout.js` | auto layout (`applyAutoLayout(doc, frameId)`, `relayoutAncestors(doc, nodeId)`), constraints when a parent is resized (`resizeWithConstraints`), instance resolution (`resolveInstance(doc, instance) → virtual children`) |
| `store.js` | the state: `doc`, `pageId`, `selection` (ids), `tool`, `hoverId`; undo/redo; transactions (`begin/preview/commit/cancel` for drags, `apply(fn, label)` for one step); events; saving (debounced PUT with the revision, conflict → event, offline queue); clipboard |
| `render.js` | the document as SVG: `renderPage(doc, page, opts) → SVGGElement`, `renderNode(doc, node, opts)`, `svgString(doc, nodeId, opts) → string` (for export and thumbnails, images inlined as data URLs when `opts.inlineImages`), text layout (line wrapping with a measuring canvas), gradients/effects as `<defs>` with ids prefixed per render (several renders on one page never collide) |
| `viewport.js` | pan and zoom of an SVG host: wheel (Ctrl = zoom), space/middle drag, pinch and two-finger pan, `zoomToFit(box)`, `zoomTo(scale, point)`, `screenToDoc`, `docToScreen`, events `view` — used by the editor and the viewer |
| `canvas.js` | the editor's canvas: renders the page through `render.js` into the viewport, the overlays (selection box, handles, rotation, hover outline, marquee, smart guides, **distance labels**, frame titles), hit-testing, every tool, snapping, text editing in place, the pen |
| `panels.js` | the side panels: left = pages + layers (tree: rename, hide, lock, drag to reorder/re-parent) + assets (components, styles, images); right = inspector tabs **Design** (position/size/rotation/radius, auto layout, constraints/sizing, fills, strokes, effects, text, layout grid, export), **Prototype** (interactions, start frame), **Inspect** (through `inspect.js`) |
| `inspect.js` | measuring and code: `measure(doc, aId, bId) → [{ axis, from, to, distance }]` (red lines like the Inspect panels of design tools), `nodeCss(doc, node) → { prop: value }`, `codeFor(doc, nodeId, lang)` with `lang` = `css` · `html` (a frame as HTML + CSS: absolute positions, flexbox for auto layout) · `jsx` (a React component with inline style objects) · `tokens-css` (custom properties of the styles) · `tokens-json` (W3C design tokens) · `tokens-js` (`export const tokens = {…}`); `renderInspectPanel(host, doc, nodeId, opts)` |
| `export.js` | `exportNode(doc, nodeId, { format, scale }) → Promise<Blob>` (svg via `svgString`, png/jpg through a canvas), `downloadBlob(blob, name)`, the export settings of a node |
| `prototype.js` | the presentation player: `createPlayer(host, doc, { pageId, startFrameId, imageUrl })` – one top-level frame at a time scaled to fit, hotspots from interactions, transitions, back, keyboard (←/→/Esc), a frame list |
| `comments.js` | comment pins on the canvas/viewer and the thread panel: list, add (with a position on a frame), reply, resolve; talks to `/live/files/{id}/comments` or `/s/{token}/comments` |
| `ai.js` | the AI dialog of the editor (generate a screen, from a picture, change the selection), the instruction preview, the journal with undo |
| `texts.js` | `t(key, …args)` reading `#mf-texts` |
| `editor.js` | the page: top bar (menu, file name, zoom, undo/redo, present, share, AI, save state), the tool bar, keyboard shortcuts, wiring all modules, offline/conflict banners |
| `viewer.js` | the public page: renders the shared file (pages, top-level frames) in a viewport; modes **View**, **Inspect** (click a layer → sizes, distances on hover, CSS/code, colours, typography, assets to download if allowed), **Prototype** (the player), **Comments** (if allowed) |

## Contracts

```js
// store.js
import { createStore } from './store.js';
const store = createStore({ doc, fileId, revision, readonly, saveUrl: `/live/files/${id}`, antiforgery });
store.doc; store.page; store.pageId; store.selection; store.tool; store.hoverId
store.on('change' | 'selection' | 'page' | 'tool' | 'hover' | 'save' | 'conflict' | 'offline', fn)   // returns an unsubscribe
store.apply(doc => { /* mutate */ }, 'Label')   // one undo step, relayouts touched auto-layout ancestors, schedules a save
store.begin('Move'); store.preview(doc => {}); store.commit(); store.cancel()   // a drag: previews replace each other, commit = one undo step
store.undo(); store.redo(); store.canUndo; store.canRedo
store.select(ids, { add }); store.setPage(id); store.setTool(name, options); store.setHover(id)
store.copy(); store.paste({ at }); store.duplicate(); store.remove(ids)
store.group(); store.ungroup(); store.frameSelection(); store.createComponent(); store.detachInstance(id)
store.align('left'|'center'|'right'|'top'|'middle'|'bottom'); store.distribute('horizontal'|'vertical')
store.reorder(id, 'front'|'back'|'forward'|'backward'); store.move(ids, parentId, index)
store.replaceDoc(doc, revision, label)   // after the AI or a restore: one undo step
store.saveNow() → Promise; store.saveState   // 'saved' | 'saving' | 'dirty' | 'offline' | 'conflict'

// canvas.js
import { createCanvas } from './canvas.js';
const canvas = createCanvas(host, store, { readonly, imageUrl: id => url, onStatus: text => {}, onOpen: id => {}, onContext: (ev, id) => {} });
canvas.setTool('move' | 'hand' | 'frame' | 'rect' | 'ellipse' | 'line' | 'arrow' | 'polygon' | 'star' | 'pen' | 'text' | 'image' | 'comment', options)
canvas.zoomToFit(); canvas.zoomToSelection(); canvas.zoomBy(f); canvas.zoomPercent; canvas.resize(); canvas.destroy()
canvas.placeImage(file)        // upload through /live/files/{id}/images, then a rect with an image fill at the centre of the view
```

Keyboard (editor): V move, H hand, F frame, R rect, O ellipse, L line, Shift+L arrow, P pen, T text, C comment, Shift+A auto layout,
Ctrl+G group, Ctrl+Shift+G ungroup, Ctrl+Alt+G frame selection, Ctrl+Alt+K component, Ctrl+D duplicate, Ctrl+C/V/X, Delete,
arrows nudge (Shift = 10), Ctrl+Z / Ctrl+Shift+Z, Ctrl+0 fit, Ctrl+1 100 %, Ctrl+2 selection, Ctrl+]/[ forward/backward,
Alt while a node is selected and another hovered = **distances**, Shift = keep ratio / 45°, Alt = from the centre, Enter = into the
group, Esc = up/clear. Ctrl means Cmd on a Mac.

## Saving

`PUT /live/files/{id}` with `{ revision, doc }` (header `RequestVerificationToken`). Answers `{ revision, doc? }` – `doc` only when the
server changed something in `Normalize` (the editor then takes it without an undo step). `409` = someone else saved a newer
revision: the editor shows "changed elsewhere" with **Load theirs** / **Keep mine (overwrite)** (overwrite = PUT with `force: true`).
Offline: the store keeps the latest doc in `localStorage` (`matfig:file:<id>`) and saves when the connection returns.
