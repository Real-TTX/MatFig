# JavaScript unit tests (editor and hand-off)

Node's own test runner, no packages: the pure modules of `src/MatFig/wwwroot/js/fig/` (`model.js`, `layout.js`, `store.js`, `inspect.js`, `export.js`, the canvas helpers, `controls.js` …) run
without a DOM.

```
node --test tests/js                  # runs all.mjs (the "main" of package.json): every *.test.mjs in one process
node --test "tests/js/*.test.mjs"     # one process per file
```

Node 22 or newer (the tests use `t.mock.timers` and `structuredClone`).

| File | What |
| --- | --- |
| `model.test.mjs` | the format: factories and defaults, ids and names, the tree (also after changes in place), absolute boxes and matrices with rotation, `placeAbsolute`, `fitGroup` (rotated too), `cloneWithNewIds` (references follow), colours, `paintCss`/`paintsCss`, gradient lines, corner radii, polygons/stars, path data (parse, arcs, bounds), text styles, linked styles, frame presets |
| `layout.test.mjs` | text lines (wrapping, long words, paragraphs, alignment, justify, vertical alignment, letter spacing, case), auto layout (hug, gap, padding, every alignment, fill, stretch, nested frames bottom-up, wrap, hidden and rotated children), constraints (all five, down the tree, groups), instances (namespaced ids, overrides, nested overrides, hugging, cycles, missing components, `setOverride`, `instanceToFrame`) |
| `store.test.mjs` | patches (a seeded random property test: forward and back), apply/undo/redo, drags, events, settling (texts, constraints, auto layout, hug → fixed, groups, instances following their component, linked styles), selection and pages, the clipboard (positions, into frames, text, missing components), every operation (duplicate, remove, group, frame, component, detach, auto layout, align, distribute, reorder, move), saving (debounce, revision and token, server documents, conflicts, offline copy and retry, errors, restoring) |
| `inspect.test.mjs` | inspect.js: the red measuring lines between two layers (`measureBoxes`, also used by the canvas for the Alt distances), a layer as CSS, a frame as HTML / React, design tokens, the highlighter |
| `inspect-handoff.test.mjs` | the rest of the client hand-off: export.js (file names, export settings, raster limits, the ZIP), prototype.js (start frame, hotspots), comments.js (initials, numbers, where a pin sits) |
| `canvas-geom.test.mjs` | canvas-geom.js: hit testing (rotation, clipping, hidden and locked nodes, groups, instances), which node a click selects, drop targets, the marquee, resizing from a handle (ratio, centre, flips), scaling several nodes, handles and cursors, the auto-layout slot, component cycles |
| `canvas-snap.test.mjs` | canvas-snap.js: snapping to edges, centres, the parent and its grid; equal spacing; guides and hints; neighbour distances |
| `canvas-pen.test.mjs` | canvas-pen.js: path data ↔ contours, splitting, nearest points, flattening and inside tests, handles, smooth points, removing points |
| `controls.test.mjs` | controls.js: what is typed into a number field (calculations, relative edits), numbers as shown, the colours of a document, shortcut labels |

`fixtures.mjs` loads the English `Js.Core.*` texts, installs a monospace text measurer (every character is half the font size wide, so
expected sizes are easy to compute) and provides fakes for `fetch`, `localStorage` and the window.

`render.js`, `viewport.js`, `canvas.js` and the pages need a browser (the end-to-end flow `tests/e2e/flow.js` covers them in the app);
`render.js` and `viewport.js` were also checked in Playwright's headless shell (every node type, paint and effect, the
incremental `updatePage`, exports, 3 000 nodes; pans, wheel zoom, pinch) under a strict CSP.
