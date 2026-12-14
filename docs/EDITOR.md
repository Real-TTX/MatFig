# The editor (`/Design/{fileId}`) and the viewer (`/s/{token}`)

Plain JavaScript ES modules in `src/MatFig/wwwroot/js/fig/`, no build step, no CDN, no framework. The CSP forbids inline script and
inline style: scripts set styles through the CSSOM (`el.style.setProperty(...)`), SVG uses presentation attributes (`fill="…"`).

The editor page writes JSON blocks that the scripts read (type `application/json`, never executed):

- `#fig-data`: `{ file: { id, name, projectId, projectName, revision }, doc: { … }, ai: true|false, readonly: false, canShare: true, me: { id, name }, imageUrl: "/img/{id}", language: "en"|"de" }`
  (the modules read the language of the page through `texts.js` → `language()`; `language` here says the same)
- `#mf-texts`: every `Js.*` text (`texts.js` → `t('Js.Fig.Rectangle')`)

The viewer page writes `#fig-view`: `{ token, name, revision, updated, doc, inspect: true|false, comments: true|false, export: true|false, prototype: true|false, imageUrl: "/s/{token}/img/{id}" }`
(the switches of the link; the page shows only the modes they allow). Its state lives in the address: `#mode=inspect&page=…&node=…` or `&frame=…` (with `mode=prototype` the player starts on that frame).

## Modules and who owns what

| Module | Owns |
| --- | --- |
| `model.js` | the format (docs/FIG-FORMAT.md): `newId`, node factories `newNode(type, props)`, defaults, tree helpers (`walk`, `findNode`, `parentOf`, `pathTo`, `absoluteBox`, `absoluteMatrix`, `cloneWithNewIds`, `fitGroup`), paints/colours (`hexToRgb`, `paintCss`), `resolveInstance` result shape, frame presets (`FRAME_PRESETS`) |
| `layout.js` | auto layout (`applyAutoLayout(doc, frameId)`, `relayoutAncestors(doc, nodeId)`), constraints when a parent is resized (`resizeWithConstraints`), instance resolution (`resolveInstance(doc, instance) → virtual children`) |
| `store.js` | the state: `doc`, `pageId`, `selection` (ids), `tool`, `hoverId`; undo/redo; transactions (`begin/preview/commit/cancel` for drags, `apply(fn, label)` for one step); events; saving (debounced PUT with the revision, conflict → event, offline queue); clipboard |
| `render.js` | the document as SVG: `renderPage(doc, page, opts) → SVGGElement`, `renderNode(doc, node, opts)`, `svgString(doc, nodeId, opts) → string` (for export and thumbnails, images inlined as data URLs when `opts.inlineImages`), text layout (line wrapping with a measuring canvas), gradients/effects as `<defs>` with ids prefixed per render (several renders on one page never collide) |
| `viewport.js` | pan and zoom of an SVG host: wheel (Ctrl = zoom), space/middle drag, pinch and two-finger pan, `zoomToFit(box)`, `zoomTo(scale, point)`, `screenToDoc`, `docToScreen`, events `view` — used by the editor and the viewer |
| `canvas.js` | the editor's canvas: renders the page through `render.js` into the viewport, the overlays (selection box, handles, rotation, hover outline, marquee, smart guides, **distance labels**, frame titles), hit-testing, every tool, snapping, text editing in place, the pen |
| `panels.js` (+ `panels-layers.js`, `panels-assets.js`, `panels-inspector.js`, `panels-prototype.js`, `controls.js` for the shared inputs) | the side panels: left = pages + layers (tree: rename, hide, lock, drag to reorder/re-parent) + assets (components, styles, images); right = inspector tabs **Design** (position/size/rotation/radius, auto layout, constraints/sizing, fills, strokes, effects, text, layout grid, export), **Prototype** (interactions, start frame), **Inspect** (through `inspect.js`) |
| `inspect.js` | measuring and code: `measure(doc, aId, bId) → [{ axis, from, to, distance }]` (red lines like the Inspect panels of design tools), `nodeCss(doc, node) → { prop: value }`, `codeFor(doc, nodeId, lang)` with `lang` = `css` · `html` (a frame as HTML + CSS: absolute positions, flexbox for auto layout; a layer named button/btn/cta is a `<button>` and everything in it a `<span>`; a line is a border centred on its y like the design) · `jsx` (a React component with inline style objects) · `tokens-css` (custom properties of the styles) · `tokens-json` (W3C design tokens) · `tokens-js` (`export const tokens = {…}`) – the tokens are the same text as the files of the tab Export (`tokensFor(doc, format, { title, unit })` follows `TokenExport`); `measureBoxes(a, b)` (the lines of two page boxes, also for the canvas), `nodeCss(doc, node, { unit: 'px'·'rem' })`; `renderInspectPanel(host, doc, nodeId, { imageUrl, codeImageUrl, allowExport, fileName, hint, onSelect }) → { update(doc, nodeId), destroy() }` |
| `export.js` | `exportNode(doc, nodeId, { format, scale, imageUrl }) → Promise<Blob>` (svg via `svgString` with the images inlined, png/jpg through a canvas, kept within what a canvas holds), `downloadBlob(blob, name)`, the export settings of a node (`exportSettings`, `exportFileName` → `Login@2x.png`), `exportAll(doc, id)` (every setting: one file or a ZIP), `exportFrames(doc, pageId, { format, scale })` (the frames of a page as a ZIP) |
| `prototype.js` | the presentation player: `createPlayer(host, doc, { pageId, startFrameId, imageUrl, onFrame, onExit })` → `{ go, back, next, previous, restart, setDoc, resize, destroy, current, element }` – one top-level frame at a time scaled down to fit (a long page scrolls), a device frame for phone and tablet screens, hotspots from interactions (a click beside them flashes them), click/hover/after-delay triggers, navigate/back/overlay (centred over a backdrop)/close/url (http, https, mailto in a new tab), transitions, a back stack, keyboard (←/→/Esc, R restarts), a frame list; a navigate or overlay to a frame of another page takes the player to that page (`onFrame(frameId, pageId)`; R goes back to the page it started on); the after-delay timers of an overlay end when it closes |
| `comments.js` | comment pins on the canvas/viewer and the thread panel: `createComments({ panel, source: { fileId } or { token }, antiforgery, canComment, me, doc, pageId, onPage, onFocus, onChange })` → `{ attach(layer, { toLocal }), layout(), setDoc, setPage, compose(point), open(id), refresh(), destroy() }`: numbered pins with initials, filter open/resolved/all, add (with a position on a frame), reply, resolve/reopen and delete (as the server allows); talks to `/live/files/{id}/comments` or `/s/{token}/comments` (a guest gives a name once, kept in this browser) |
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
const canvas = createCanvas(host, store, { readonly, imageUrl: id => url, onStatus: text => {}, onOpen: id => {}, onContext: (ev, id) => {}, onComment: point => {} });
canvas.setTool('move' | 'hand' | 'frame' | 'rect' | 'ellipse' | 'line' | 'arrow' | 'polygon' | 'star' | 'pen' | 'text' | 'image' | 'comment', options)
canvas.zoomToFit(); canvas.zoomToSelection(); canvas.zoomBy(f); canvas.zoomPercent; canvas.resize(); canvas.destroy()
canvas.placeImage(file)        // upload through /live/files/{id}/images, then a rect with an image fill at the centre of the view

// ai.js (the page renders <partial name="_AiDialog" /> when #fig-data.ai is true; the partial brings its own stylesheet css/ai.css)
import { createAi } from './ai.js';
const ai = createAi({ store, fileId, antiforgery, available: data.ai, onFocus: ids => { store.select(ids); canvas.zoomToSelection(); } });
ai.open(tab?)                  // 'generate' | 'fromImage' | 'edit'; without one: 'edit' when something is selected, else 'generate'
ai.openJournal()               // the same dialog on its History view (the changes of the AI, undo the newest)
ai.busy                        // true while a run, an upload or an undo is going; ai.on('busy', busy => {}) (a boolean) → unsubscribe
ai.destroy()
```

The AI never edits the store directly: it saves the pending changes first (`store.saveNow()`), the server merges the answer into the stored
document, checks it (`FileContent.Normalize`), stores it with a new revision and writes the journal; `ai.js` lays the result out
(`layout.relayoutAll`, texts measured), sends that once to `POST /live/journal/{jid}/settle` (so the journal's "after" is the laid-out state)
and hands it to `store.replaceDoc(doc, revision, label)` – one undo step in the editor, one entry in the journal.
Keys, paste, copy and cut inside the dialog do not reach the editor (they stop at the dialog); the dialog cannot be closed while it runs (Stop ends a run).
A picture for "From a picture" is chosen, dropped anywhere on the dialog or pasted (it is uploaded as an image of the file first), or one of the file's images is picked.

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

## Deep links

`/Design/{id}#node=<nodeId>` opens the page of that node, selects it and zooms to it (the screens of the file's Overview link this way);
`#page=<pageId>` opens a page fitted; `#comment=<threadId>` turns on the comment tool and opens that thread (the Comments tab links
this way; a thread that is gone gives a toast). editor.js reads the hash after the canvas started and on `hashchange`, then removes it
from the address (a reload opens the file as usual).

## The core modules in detail (`model.js`, `layout.js`, `store.js`, `render.js`, `viewport.js`, `texts.js`)

Unit tests: `node --test tests/js` (tests/js/README.md). model/layout/store run without a DOM.

**model.js** (pure): constants of the format (`NODE_TYPES`, `BLEND_MODES`, `FONT_FAMILIES`, `LIMITS`, `DEFAULT_TEXT_STYLE`, …),
`newId()`, `newDocument()`, `newPage(name)`, `newNode(type, props)` (every field at its default; `text`/`layout`/`constraints`/`sizing`/`path`
merged), `newInstance(component, props)`, `newPaint(type, from)`, `solid(color, opacity)`, `newEffect(type)`, `newInteraction()`, `newExport()`,
`newGrid(type)`, `newStyle(kind, name, value)`, `ensureDocument(doc)`, `typeName(type)`, `nextName(doc, base)` ("Rectangle 3"), `copyName(name)`.
Tree: `walk(root, (node, parent, depth) => false?)`, `findNode(doc, id)` (pages too; virtual ids → the virtual node), `findPage`, `pageOf`,
`parentOf` (a node or the page), `pathTo` ([page, …, node]), `indexOf`, `topMost(doc, ids)`, `sortByDocumentOrder`, `isAncestor`,
`topLevelFrames(page)` (type frame on the page), `isTopLevelFrame(doc, id)`, `componentOf`, `allComponents`, `instancesOf`, `allNodes`,
`countNodes`, `isContainer`, `isAutoLayout`, `isVirtualId`, `overrideTarget(virtualId) → { instanceId, key }`.
Geometry (matrices `[a, b, c, d, e, f]` as SVG): `localMatrix(node)`, `transformAttr(node)`, `absoluteMatrix(doc, id)`, `parentMatrix`, `absoluteRotation`, `absoluteCorners`, `absoluteBox(doc, id) → { x, y, width, height, rotation }`
(page coordinates, axis-aligned around a rotated node), `rotatedBounds(node)` (in the parent), `selectionBox(doc, ids)`, `unionBoxes`,
`toLocal`/`toAbsolute`, `placeAbsolute(doc, node, matrix, parentId)`, `multiply`/`invert`/`applyMatrix`/`rotation`/`translation`, `fitGroup(group)`,
`cloneWithNewIds(nodeOrList, idMap?)`, `stripVirtual`. Colours and paints: `normalizeHex`, `hexToRgb`, `rgbToHex`, `rgba(hex, opacity)`,
`hexToHsv`/`hsvToHex`, `hexToHsl`/`hslToHex`, `contrastRatio`, `mixHex`, `visiblePaints`, `sortedStops`, `gradientLine(angle, w, h)`,
`paintCss(paint, { imageUrl })` (one CSS background layer), `paintsCss(paints)` (a `background` value; an image below 100 % gets a wash of the opaque solid under it, else a comment that CSS cannot fade it), `firstSolid`, `paintSwatch`, `imageHref(imageUrl, id)`,
`imageIdsOf(node)`. Shapes: `cornerRadii(node)` ([tl, tr, br, bl], clamped), `roundedRectPath`, `ellipsePath`, `polygonPoints`, `starPoints`,
`shapePath(node)` (the outline in node coordinates), `nodePathData(node)`, `isOpenShape`; path data: `parsePath`, `serializePath`, `transformPath`,
`scalePath`, `pathBounds`, `arcToCubics`, `pathNodeGeometry(d)` (what the pen stores). Text: `textStyleOf(node)`, `fontStack(family)`,
`fontCss(style)`, `lineHeightPx(style)` (auto = 1.2 × size), `applyTextCase`, `textCss(style)` (CSS properties), `fontWeightName`, `textStyleLabel`,
`textSizing(node)`. Styles: `findStyle(doc, id) → { kind, style }`, `linkStyle(node, 'fill'|'stroke'|'text'|'effect', style)`, `syncStyles(doc)`.
`FRAME_PRESETS` (groups phone, tablet, desktop, watch, social, paper, presentation: `{ id, name | key, width, height }`), `presetName(p)`, `framePreset(id)`.

**layout.js** (pure; in a browser it measures texts with a canvas, `installCanvasMeasurer()` runs on load):
`layoutText(node, { width }) → { lines: [{ text, width, x, top, baseline, words? }], width, height, lineHeight, boxWidth, boxHeight }`, `measureText(node)`, `fitText(node)`, `measureRun(text, style)`, `textMode(node)`,
`setTextMeasurer({ width, metrics })`, `clearTextCache()`; `layoutFrame(frame)` (one auto layout frame), `layoutDeep(node, { doc })` (a subtree
bottom-up), `applyAutoLayout(doc, frameId)`, `relayoutAncestors(doc, nodeId)`, `relayoutAll(doc)`, `inferAutoLayout(nodes)`; `resizeNode(node, w, h,
{ constraints })` / `resizeWithConstraints(node, w, h)`, `applyConstraints(child, w0, h0, w1, h1)`, `applyConstraintsToChildren(node, w0, h0)`;
`resolveInstance(doc, instance) → virtual children`, `resolveInstanceTree(doc, instance) → { children, width, height, component, index, missing }`,
`fitInstance(doc, instance)`, `setOverride(doc, virtualId, { characters?, fills?, strokes?, visible?, text?, opacity? })` (null removes),
`resetOverrides(doc, instanceId, key?)`, `instanceToFrame(doc, instance)`. Virtual nodes carry `virtual: true`, `sourceId`, `instanceId`.
Auto layout notes: hidden children take no space; `crossAlign: 'stretch'` stretches children whose cross sizing is not `hug`; `space-between`
uses at least `gap`; `wrap` uses `gap` between lines too; `fill` inside a hugging axis keeps the child's size.

**store.js** — beyond the contract above: `store.apply(fn, label, { constraints: false })` (Ctrl-resize ignoring constraints, also for `begin`);
the mutator returns `false` to change nothing; `apply` returns true when the document changed. The store **settles** every change: texts fit,
a frame resized (not its children) moves its children by their constraints, a resized group scales its children, a hugging frame/instance resized
by hand becomes fixed on that axis, a text resized by hand switches auto width → auto height → fixed, auto layout frames and groups up the tree
lay out again (deepest first), empty groups disappear, instances follow their component (look and hug size), linked styles are copied into
their nodes. So a tool only writes the plain change (e.g. `node.width = 300` or `node.characters = '…'`). Events: `change { kind: 'apply' |
'preview' | 'commit' | 'cancel' | 'undo' | 'redo' | 'replace' | 'server' | 'theirs', label, touched: [ids to draw again], removed: [ids],
structure }`, `selection { selection }`, `page { pageId }`, `tool { tool, options }`, `hover { id }`, `save { state, error }` (state also `'error'`
for 4xx answers, `error = { status, message }`), `conflict { revision, pending, loadTheirs(), keepMine() }`, `offline { offline, stored }`,
`restored { at }`. More: `store.select(ids, { add, toggle })` (add: union, one already selected id toggles), `store.find(id)`, `store.selectedNodes`,
`store.addAutoLayout()` (Shift+A), `store.cut()`, `store.paste({ at, text, parentId })` → Promise of ids (`text` from a paste event; other text
becomes a text node; layers from another file bring their images: copies through `POST …/images/import`, a paint whose image cannot be copied is
left out and the event `notice { kind: 'images-dropped', count }` says so; an instance pasted together with its component stays an instance of the
pasted copy), `store.addPage(name)`, `store.duplicatePage(id)`, `store.removePage(id)`, `store.movePage(id, index)`, `store.loadTheirs()`,
`store.keepMine()`, `store.undoLabel`/`redoLabel`, `store.dirty`, `store.revision`, `store.destroy()`. `move(ids, parentId, index)`: `index` counts
the target's children as they are now; null = on top. Previews copy only the current page for the mutator (a preview must not change other pages);
pages that settling reaches (nodes linked to a changed style, instances of a component on the current page) are copied too, so the document of
`begin()` is never changed in place. `store.preview(fn, { scope: [ids] })`: the mutator changes only these nodes (their fields, their children,
their subtrees); only they are copied (with the subtree of their top-most group or auto layout ancestor), so a drag costs what it moves, not what
the page holds (the canvas passes it for move, resize, rotate and line ends; on a page with components, or when the styles change, the whole page
is copied as without it). A save during a transaction sends the state of `begin()`; an open transaction is committed when the tab is hidden
or closed. `align`/`distribute` work in the parent's own coordinates when all layers share one parent (a rotated frame: along its edges).
A copy kept offline is offered once after creation (restored as an undo step, or a `conflict` with `pending: true` when the server moved on).

**render.js** (DOM): `renderPage(doc, page, opts) → <g class="mf-page" data-scope>`, `renderNode(doc, node, opts) → <g data-id data-type>` (the
node with its transform in its parent), `updatePage(pageGroup, doc, page, change, opts)` (applies a store `change` event incrementally: removed
nodes go, the top-most touched subtrees are drawn again, children lists are re-ordered), `renderSvg(doc, id, opts) → <svg>` (a node or a page as a
standalone element: thumbnails, assets, the player), `svgString(doc, id, opts) → string` (`opts.inlineImages: true` → a Promise of the string with
images as data URLs; or a Map id → data URL), `inlineImageData(doc, id, opts) → Promise<Map>`, `imageIdsUsed(doc, id)`, `exportBounds(doc, id)`
(the box with strokes and shadows), `nodeElement(root, id)`. Options: `imageUrl` (function or "/img/{id}"),
`grids` (layout grids), `scope` (renderNode: the page group's `data-scope`), `showHidden`, `onImageLoad` (an image size became known: draw again).
Every node element has `data-id` (virtual nodes: their virtual id and `data-virtual`), so hit-testing reads `closest('[data-id]')`; a text
has an invisible hit area over its box.

**texts.js**: `t(key, …args)` (reads `#mf-texts`; the key itself when missing), `hasText(key)`, `setTexts(map)` (tests, pages without the
block), `language()`, `formatNumber(value, digits)`. The core modules' own texts are `Js.Core.*` (`Resources/Texts/JsCore.json`).

**viewport.js** (DOM): `createViewport(host, { minZoom: 0.02, maxZoom: 256, touchPan: 'two' | 'one', wheel: 'pan' | 'zoom' }) → vp` with `vp.svg`,
`vp.content` (document coordinates), `vp.overlay` (host pixels, for handles), `vp.scale`, `vp.x`, `vp.y` (host pixel = doc × scale + x/y),
`vp.zoomPercent`, `vp.zoomTo(scale, point?, { animate })`, `vp.zoomBy(factor, point?, { animate })` (`point` = a client point `{ x, y }` or an event;
default the middle), `vp.zoomToFit(box, { padding: 48, maxScale, animate })` (waits for the host to have a size), `vp.panBy(dx, dy)`,
`vp.centerOn(docPoint, { scale, animate })`, `vp.setView({ x, y, scale }, { animate })`, `vp.screenToDoc(clientX, clientY | event)`, `vp.docToScreen(x, y)`
(client coordinates), `vp.localToDoc`/`vp.docToLocal` (host pixels), `vp.visibleBox()`, `vp.handTool` (left drag pans), `vp.panning`,
`vp.on('view' | 'gesture' | 'panstart' | 'panend', fn)`, `vp.resize()`, `vp.destroy()`. Zoom 2 %…25 600 %; Ctrl/Cmd + wheel and trackpad pinch zoom
at the pointer (a mouse wheel notch = ×1.25, animated), wheel pans (Shift = sideways), Safari gesture events zoom. Pans (space/middle/hand drag,
two fingers) are taken in the capture phase and do not reach the canvas; a second finger emits `gesture { phase: 'start' }` (the canvas cancels
its drag), lifting it `{ phase: 'end' }`. Space is only taken while the pointer is over the host or nothing else has the focus.

## The canvas in detail (`canvas.js` and its helpers)

Helpers: `canvas-geom.js` (pure: hit tests honouring rotation, clipping, hidden/locked nodes and the virtual children of instances;
`resolveTarget` – which node a click selects; `containerAt` – the frame a drop lands in; the marquee; resizing from a handle; scaling several
nodes; the handles and their cursors; the slot in an auto layout; component cycles), `canvas-snap.js` (pure: snap targets, edges/centres,
the parent and its layout grid, equal spacing, guides, neighbour distances), `canvas-pen.js` (pure: path data ⇄ contours of anchors with
handles, splitting, nearest point, flattening), `canvas-text.js` (the contenteditable editor in place), `canvas-overlay.js` (SVG drawing).
The Alt measuring lines are `inspect.js`'s `measureBoxes` (the Inspect panel and the viewer draw the same). Styles `css/canvas.css` (the page may
link it; otherwise `createCanvas` adds the link itself), texts `Js.Canvas.*` (`JsCanvas.json`). Unit tests: `canvas-geom/snap/pen.test.mjs`.

Options beyond the contract: `fileId` (default `store.fileId`), `uploadUrl`/`imagesUrl` (default `/live/files/{fileId}/images`), `antiforgery`
(default the page's token), `onComment({ pageId, nodeId, x, y, frameX, frameY, clientX, clientY })` – a click of the comment tool: `x`/`y` in
page coordinates (what `comments.compose(point)` takes), `nodeId` the top-level frame there (or null), `frameX`/`frameY` relative to it;
`onImagePlaced({ id, imageId })` (a picture was uploaded and placed: the assets list is stale); `keyboard: false` (the page calls
`nudge/remove/enter/escape` itself); `grids` (layout grids), `pixelGrid` (from 800 %), `snapping`, `pixelSnap` (all default true).

More of the object: `canvas.viewport` (the `vp`), `tool`, `toolOptions`, `scale`, `readonly`, `editing` (`'text' | 'points' | 'pen' | null`),
`handlesComments` (true: the page need not catch comment clicks), `snapping`/`pixelSnap`/`showGrids`/`showPixelGrid` (read/write),
`setOptions({ layoutGrids, pixelGrid, snapping, pixelSnap })`, `setGrids(on)`, `on('view' | 'tool' | 'editing' | 'comment' | 'context' | 'open' |
'status', fn)` → unsubscribe, `zoomTo(scale)`, `centerOn(id?)`, `refresh()`, `screenToDoc`/`docToScreen`, `placeFiles(files, at)`,
`insertImage({ id, width, height, name }, { at, parentId })`, `placeComponent(componentId, at)` (an instance centred at a page point),
`editText(id)` (virtual ids: an override), `editPath(id)` (polygons, stars and ellipses become paths on the first change), `stopEditing()`,
`nudge(dx, dy)` (children of auto layout move along the flow), `remove()` (points while editing a path, the last pen point while drawing),
`enter()` (edit a text, edit points, select the children), `escape()` (cancel a drag → end the pen/point editor → move tool → the parents),
`selectParents()`, `selectSibling(step)`. Exports: `TOOLS`, `COMPONENT_TYPE` / `IMAGE_TYPE` (`application/x-matfig-component` = a component
id, `application/x-matfig-image` = a picture id or `{ id, width, height, name }`).

Keys the canvas takes itself (window, capture phase; not while typing, in a dialog/menu/tree/listbox/toolbar or under a modal): arrows nudge
(Shift = 10), Delete/Backspace, Enter (Shift+Enter = parents), Esc, Tab/Shift+Tab (siblings, only while the canvas or nothing has the focus).
A key it handles stops there (the page does not act twice); Shift/Alt/Ctrl going down or up update a running drag and the Alt distances.
Drops on the canvas (files, components, pictures of the assets) stop there too: the page's own drop handler around it sees none of them.

Selection: a click selects the deepest node whose parent is a selection context – the page, a screen (a frame or component on the page: its
children are selected directly), or the parent of a selected node; a group or a nested frame is selected before what is inside it. A double
click goes one level deeper (or edits a text / the points of a shape; on an instance or anything else `onOpen`); Ctrl/Cmd+click selects the
deepest node; Shift+click adds or removes; a drag on empty space (or on the empty part of a screen) is a marquee. Frame titles select and
move their frame; a double click on a title renames it. Moving: snapping to siblings/parent/grid (red guides, distance labels, equal spacing),
whole pixels, Shift = one axis, Alt = a copy, Ctrl/Cmd = stay in the current frame; a node dropped over another frame moves into it (a frame
only when it fits whole), into an auto layout frame at the slot under the pointer (the others make room, a ghost follows). Resizing: Shift
keeps the ratio, Alt from the centre, Ctrl/Cmd resizes a frame without its children following their constraints; rotating outside a
corner, Shift = 15°. Drawing tools return to the move tool afterwards unless the tool options say `{ keep: true }`; the frame tool takes
`{ preset }` (a click places that size), the polygon/star tools `{ sides }`/`{ points, innerRatio }`, the text tool `{ text, color }`.
