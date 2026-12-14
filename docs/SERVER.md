# Server: data, business layer, endpoints, pages

MatFig is a design tool in the browser (an alternative to the well-known collaborative interface design tools): **projects** hold
**design files**; a file is one document (docs/FIG-FORMAT.md) with pages, frames, shapes, text, images, components, styles and
prototype links. The editor is `/Design/{fileId}` (docs/EDITOR.md). Results are shown and handed over through a **link for the
client** (`/s/{token}`): view, **inspect** (sizes, distances, colours, typography, CSS/code), **prototype**, comments, asset export.

## Data (`Data/Entities.cs`, PostgreSQL, PascalCase singular tables, `Id` BIGINT, Create/Update columns on every record)

| Entity | Fields | Notes |
| --- | --- | --- |
| `User`, `UserSession`, `SystemSetting`, `AiProfile`, `AiRun`, `AiRunStep` | accounts, sessions, settings; the AI profiles and the log of AI runs | the shared parts of the Mat apps (see below for `AiRun`) |
| `Project` (SoftEntity) | `OwnerId`, `Name` ≤ 200, `Description` ≤ 2000, `Color` `#rrggbb` (tile tint) | a folder of files |
| `DesignFile` (SoftEntity) | `ProjectId`, `Name` ≤ 200, `Content` jsonb, `Revision` (long), `ThumbnailSvg` (text, server-made), `LastOpenedDate`, `Token` (uuid, the client link), `ShareOn` bool, `ShareInspect` bool, `ShareComments` bool, `ShareExport` bool, `SharePrototype` bool, `ShareExpires` DateTime? | the document |
| `DesignImage` | `FileId`, `Name`, `ContentType`, `Width`, `Height`, `Bytes` (bytea), `Size` | PNG/JPEG/WebP/GIF by magic bytes, never SVG, ≤ 15 MB, ≤ 8000 px |
| `DesignVersion` | `FileId`, `Name` ≤ 200, `Description`, `Content` jsonb, `Revision`, `IsAuto` | named versions + automatic ones (one per hour of editing at most, the newest 50 automatic kept) |
| `DesignComment` (SoftEntity) | `FileId`, `ParentId?`, `PageId`, `NodeId?` (a top-level frame), `X`, `Y` (relative to the frame or the page), `Text` ≤ 5000, `AuthorUserId?`, `GuestName` ≤ 80 (from the link), `GuestHash` (daily hash of the address, never the IP), `ResolvedDate?`, `ResolvedUserId?` | threads: a root has `ParentId` null |
| `DesignJournal` | `FileId`, `RunId?`, `Label`, `Before` jsonb, `After` jsonb, `AfterRevision` (the revision right after the change: a later save = hand work an undo throws away), `UndoneDate?`, `UndoneUserId?` | AI changes, undo newest-first |

`AiRun` names the file it worked on (`ProjectId?`, `FileId?`); `AiAction` is `Test`, `Generate`, `FromImage`, `Edit`. A run on a design file logs only sizes
in its steps and keeps no `ResultJson` (an administrator reads the run log but has no access to the design); erasing an account deletes the steps of its runs
and clears request, answer and error, leaving the numbers. The query filters hide
soft-deleted projects, files and comments; a file of a deleted project is not reachable either (`DesignAccess.Files`).

## Business layer (`Services/Designs/`, static classes, permission check in every function, `Outcome<T>`)

- `DesignAccess`: a project and its files belong to its owner. An administrator has **no** access to others' projects. Not visible → 404.
- `ProjectService`: list (search, sort, paging), create, update, delete (soft, with its files), overview (files with thumbnails).
- `FileService`: list (of a project, or all recent of the person: "Recent"), create from a template (`FileTemplates`), rename/move,
  duplicate, delete (soft), `SaveAsync(actor, fileId, expectedRevision, doc, force)` → `Normalize` → conditional update
  (revision = expected, else `Stale`) → new thumbnail → maybe an automatic version; `Open` (stamps `LastOpenedDate`). For the pages of a
  file: `HeaderAsync` (the head of the tabs, no document: name, project, revision, shared, open comments, versions), `DetailsAsync` /
  `OverviewAsync` (the details with the summary; the overview also hands out the parsed document), `FrameSvgAsync(fileId, pageId, nodeId)`
  (one screen) and `PageSvgAsync(fileId, pageIndex)` (a whole page, the screens side by side) – the pictures of the overview.
- `FileTransfer`: `ExportAsync` (the file as `<name>.matfig.json`: `{ format: "matfig", version: 1, name, exported, app, doc, images: [{ id,
  name, contentType, data }] }` – the pictures the document uses, base64), `ImportAsync(actor, projectId, stream, fileName)` (that file or a
  bare document → a new file in a project of the person: the document is checked first (refused as a whole, nothing written), then the
  pictures are added like uploads (one that is not a picture or too large is left out and counted) and the document is checked again with
  their new ids; ≤ 100 MB), `TokensAsync(actor, fileId, format)` (the design tokens as a download).
- `TokenExport` (pure): the styles of a document as **design tokens** – `css` (custom properties on `:root`: `--color-<name>`, `--font-<name>`
  (the `font` shorthand) with `-family`/`-size`/`-weight`/`-line-height`/`-letter-spacing`, `--shadow-<name>` (a `box-shadow` list),
  `--blur-<name>`, `--backdrop-blur-<name>`, plus a class `.text-<name>` per text style; two styles with one name get `-2`, `-3` … on the variable and the class alike), `json` (the format of the W3C Design Tokens
  Community Group: groups `color`, `typography`, `shadow`, `blur`, `backdropBlur`, the path of the style name below them, `$type`/`$value`;
  colours `#rrggbb` or `#rrggbbaa`, gradients `{ color, position }` stops; a token never holds tokens: when a style name is also the start of
  another one – `Brand/Primary` and `Brand/Primary/Dark` – the name is a group and the token is its member `default`; typography: `lineHeight`
  a number (line height ÷ font size, `auto` = 1.2), italic as `$extensions["de.matthix.matfig"].fontStyle`) and `js`
  (`export const tokens = { color: { brandPrimary: … } }`; a fixed `lineHeight` is a string with its unit, `'24px'`, as a bare number is a multiplier).
  A style name is a path: `Brand/Primary Soft` → `brand-primary-soft` (lower case ASCII, accents dropped, parts joined by `-`; a first part
  that repeats the group – `Shadow/Card` – is left out; the same name twice → `-2`). Colours as model.js writes them (`#rrggbb` when opaque,
  else `rgba(r, g, b, a)`; gradients as `paintCss`), fonts as `fontStack`. Image paints and hidden paints make no token.
  The inspect panel (`inspect.js` `tokensFor`, its code tab Tokens) writes the same text (`tests/js/inspect.test.mjs` follows this class; checked
  against the download in the browser test – only the line breaks of the JSON differ on Windows, where .NET writes CRLF).
- `StylePreview` (pure): the colour, text and effect styles as small SVG pictures for the overview (presentation attributes only, escaped).
- `FileContent`: **Normalize** (THE check, docs/FIG-FORMAT.md "Limits"), `Summarize` (pages, frames, node count, components, styles).
- `FileSvg`: the first top-level frame (or the page) as a small SVG on the server for thumbnails (rects, ellipses, lines, paths, text as
  simple `<text>`, solid/gradient fills, images as a grey box) – only what `FileContent` allowed, attributes escaped. `RenderFrame(doc,
  pageId, nodeId)` draws one screen, `RenderPage(doc, index, margin)` a whole page (the overview of a file, the start page).
- `FileTemplates`: `empty`, `mobile`, `web`, `starter` (docs/FIG-FORMAT.md "Templates").
- `ImageService`: upload, read (owner; via token when the file is shared and on), delete unused (housekeeping).
- `VersionService`: list, create named, restore (makes the current state an automatic version first, then replaces), delete.
- `CommentService`: list (with replies), add (user or guest through the link when `ShareComments`), reply, resolve/reopen, delete (own, or file owner).
- `ShareService`: switch on/off, options, new token (the old link dies), expiry, QR code (QRCoder, SVG + PNG), mail through MatSMTP (at most
  100 mails an hour and 300 a day per person; the queue of `MailService` takes all addresses of a mail or none and never drops waiting mails;
  the text (`BodyOf`) promises the prototype and sizes/code only when the link offers them).
- `JournalService`: record, list, undo newest-first.
- `Services/Ai/DesignAssistant` (the AI on a file of the person, `DesignAccess` through `FileService`): **generate** (a new screen right of the content
  of the page), **fromImage** (a picture of the file becomes a screen; with `keepImage` the picture stays beside it as a locked reference rect),
  **edit** (`changes` / `add` / `remove` only inside the selection, or the page when nothing is selected; a layer an instance shows becomes an
  override). New layers get fresh ids (references inside the answer follow them), linked styles are resolved, a new instance takes the look
  (fills, strokes, corners, effects …) and size of its component where the answer left them out, an instance given another `componentId` takes
  the look and size of the new one (its old overrides go), everything passes
  `FileContent.Normalize`, then `FileService.StoreAsync` (merged again on the newest state when a save came in between) and `JournalService.RecordAsync`.
  Stop (the request aborted) after the answer came but before the store stores nothing; once stored, the journal entry is always written.
  The situation the model sees: the page and its screens, the styles and components, an example screen (generate) or the scope as compact JSON
  (edit), size-limited; the names of the project and the file only with `AiSettings.SendProjectDetails`. `SettleAsync` (see `/settle`).

`Outcome<T>` (`DesignAccess.cs`) carries `Value` and a `Status`: `Ok`, `Failed` (`Error` worded for the person, `Field`), `Denied` (→ 404),
`Stale` (→ 409, `Value` = what is stored now), `TooLarge` (→ 413), `Limited` (→ 429). A function that writes a document someone else made
(the AI, a restore, an undo) uses `FileService.StoreAsync(db, actor, file, checkedJson)`: the conditional write with a new thumbnail; false
when another save came first. The write sets the audit columns itself (`UpdateDate`, `UpdateUserId`, `UpdateState` = 2 on the file and its
project), as `ExecuteUpdate` passes `SaveChanges` by. `FileContent.Normalize` answers `Changed` (the check corrected something: the editor gets `doc` back).

## Endpoints (`Services/Designs/DesignEndpoints.cs`; JSON endpoints take the antiforgery token in the header `RequestVerificationToken`)

| Route | What |
| --- | --- |
| `GET /live/files/{id}` | `{ revision, doc, name }` |
| `PUT /live/files/{id}` | `{ revision, doc, force? }` → `{ revision, doc? }`; 409 `{ revision }` when stale; 413 when too big |
| `POST /live/files/{id}/images` | multipart `file` (+ optional `name`) → `{ id, width, height, name, contentType, size }`; 413 over 15 MB, 422 not a picture |
| `GET /live/files/{id}/images` | `{ images: [{ id, name, contentType, width, height, size, createDate }] }` (the assets panel) |
| `POST /live/files/{id}/images/import` `{ ids: [imageId] }` | layers pasted from another file of the person bring their images: copies in this file (`ImageService.ImportAsync`, ≤ 100, within the 500 of a file) → `{ map: { "<old id>": newId } }`; ids that are not the person's are left out |
| `GET /img/{id}` | an image of a file you may see (cache: private, immutable by id) |
| `GET /live/files/{id}/versions`, `POST …/versions` `{ name, description }`, `POST …/versions/{vid}/restore` → `{ revision, doc }`, `DELETE …/versions/{vid}` | versions: `{ versions: [{ id, name, description, revision, isAuto, createDate }] }` (an automatic one is named "Automatic version") |
| `GET /thumb/versions/{vid}.svg` | the thumbnail of a version (owner) |
| `GET /live/files/{id}/comments`, `POST …/comments` `{ pageId, nodeId, x, y, text, parentId? }`, `POST …/comments/{cid}/resolve` `{ resolved }`, `DELETE …/comments/{cid}` | comments: `{ comments: [Comment] }`, a new one answers the `Comment` |
| `GET /live/files/{id}/journal`, `POST /live/journal/{jid}/undo` → `{ revision, doc, lostLaterChanges }` (409 `{ error }` unless it is the newest) | the journal of the AI: `{ entries: [{ id, label, runId, createDate, undoneDate, canUndo }] }` |
| `GET /thumb/{fileId}.svg` | the thumbnail (owner; `?v={revision}` makes it cacheable) |
| `GET /s/{token}/file` | the shared document (only while on and not expired): `{ name, revision, inspect, comments, export, prototype, doc }` |
| `GET /s/{token}/img/{id}` | an image of the shared file |
| `GET /s/{token}/comments`, `POST /s/{token}/comments` `{ name, pageId, nodeId, x, y, text, parentId? }` | guests (when `ShareComments`; rate limited 10/min per address hash; a file holds at most 5,000 live comments, of them at most 1,000 from guests, and guests add at most 200 a day per file) |
| `GET /s/{token}/thumb.svg`, `GET /s/{token}/qr.svg`, `GET /s/{token}/qr.png` | for the link preview; the QR code of the link (only while it works) |
| `GET /landing/sample.svg` | the screens of the starter design side by side (the start page, anonymous) |
| `GET /health` (`Program.cs`) | `ok` while the database answers, else 503 (the container's health check; the platform's `/api/health` says more) |
| `POST /language` form `language`, `returnUrl` (`Program.cs`, antiforgery) | the language switch: a cookie, and the account's language when signed in |
| `GET /live/ai/available`, `POST /live/ai/models` (antiforgery header), `GET /live/ai/profiles/{id}/chatgpt` | AI layer (`Services/Ai/AiEndpoints.cs`): whether the AI can be offered; the helpers of the profile page (administrators; a saved key only goes to the saved address of its profile) |
| `POST /live/files/{id}/ai` `{ action: "generate"·"fromImage"·"edit", prompt, pageId, selection: [ids], imageId?, keepImage?, language, revision }` | the design assistant (`Services/Ai/DesignAssistant.cs`) → `{ message, doc, revision, journalId, runId, tokens, dropped, pageId, focus: [ids] }` (the document as stored now, one journal entry); 409 `{ error, code }` when `revision` is not the stored one; 422 `{ error, code, settingsUrl? }` (`settingsUrl` only for administrators); 429 for a limit |
| `POST /live/files/{id}/ai/preview` (the same body) | `{ instruction }`: exactly what would go to the model ("show the full instruction"; a picture as a line with its name and size) |
| `POST /live/journal/{jid}/settle` `{ revision, doc }` | the editor laid the AI's result out (auto layout, measured texts) and saves it once as part of that change: the journal entry's `After`/`AfterRevision` follow, so an undo does not report it as work by hand → `{ revision, doc? }`; 409 `{ revision }` unless it is the newest entry and nothing was saved since |

`Comment` = `{ id, parentId, pageId, nodeId, x, y, text, author, isGuest, mine, canDelete, canResolve, createDate, resolvedDate, replies: [Comment] }`
(open threads first, then resolved, each newest first; a reply to a reply answers the root). An error answers `{ error, field? }`.
A document travels as raw JSON (the body of a save may be 16 MB and nest deeper than the binding of minimal APIs allows: the endpoint reads it itself).

## Pages (Razor Pages, MatUi, MatDesign rules)

- `/` landing (signed out: hero with the starter screens as a picture made on the server, the hand-off as a drawing, features; no external
  asset) → `/Files` (signed in): **Recent** files gallery (thumbnails), toolbar (search, filter Shared, sort, view gallery/list), pager.
  Under every tile (`_FileCard`): open in the editor, overview, share, duplicate, (space) delete.
- `/Projects` list (toolbar, gallery/table, pager, actions left below: New project) · `/Projects/Edit/{id?}` (Save, Back, space, Delete).
- A project has **tabs** (pages of their own): **Files** (`/Projects/{id}/Files`: gallery of files with thumbnails, New file → template
  cards (shown in the empty state too), open, overview, share, duplicate, delete; **Import** opens a dialog: a `.matfig.json` becomes a new
  file of the project, `FileTransfer.ImportAsync`) · **General** (`/Projects/Edit/{id}`).
- `/Files/New` (optional `?project={id}&template=empty|mobile|web|starter`): **New file** without opening a project first – the same
  template cards plus the project to put it in (preselected: the project of the file opened last; with no project yet, one is created
  with the file). The target of the PWA shortcut *New file* (`manifest.webmanifest`) and of the launcher's **New file**.
- A file has **tabs** (`_FileHead`: the tabs with the counts of versions and open comments, a dot while the link works, and the bar with
  the project and **Open in editor**): **Overview** (`/Files/{id}`: the first page with screens big, the figures, every page with its
  screens (a page without screens but with layers as one picture), the design system: colour, text and effect styles; the pictures are
  page handlers `?handler=Page&index=` and `?handler=Frame&screenPage=&frame=`, cacheable by `&v={revision}`; a screen opens the editor on it, `/Design/{id}#node=<frame>`) · **General**
  (`/Files/Edit/{id}`: name, project; Save, Back, Duplicate, space, Delete) · **Versions** (`/Files/{id}/Versions`: toolbar (search,
  filter named/automatic, sort), table with the picture of each version, restore (asks; the current state becomes an automatic version),
  edit, delete, pager; **Save version** → `/Files/{id}/Versions/Edit/{vid?}`: name, description; Save, Back, Restore, space, Delete – an
  automatic version given a name is kept like a named one) · **Comments** (`/Files/{id}/Comments`: toolbar (search, filter open/resolved/
  all, sort), threads with replies and where they are pinned (a link to the thread in the editor, `/Design/{id}#comment=<id>`), reply, resolve/reopen, delete a thread (with its replies) or one reply; new threads are pinned in the editor) ·
  **Share** (`/Files/{id}/Share`: switch, options Inspect/Prototype/Comments/Export, the last day it works (in the zone of the person; the
  link works through that day), the address with copy and the share sheet, QR (SVG/PNG), mail through MatSMTP (else a note), a preview of
  what the client sees first, **New link** with confirm) · **Export** (`/Files/{id}/Export`: design tokens CSS/JSON/JS shown, copied and
  downloaded (`?handler=Tokens&format=`), the file as `.matfig.json` (`?handler=File`), the first screen as SVG (`?handler=Preview`)).
- `/Design/{id}` the editor (`_LayoutEditor`: the whole window; it loads `canvas.css`, `viewer.css` and `editor.css`, and `_AiDialog` when the AI is there). Page handlers for the bar, all through the business layer: `?handler=Rename` (`name` → `{ name }`), `?handler=Duplicate` (→ `{ id, name, url }`), `?handler=Share` (GET the state of the link, POST `on` switches it; the other options stay on the Share tab).
- `/s/{token}` the viewer (`_LayoutPublic`, anonymous).
- Both routes come from `Program.cs` (`AddPageRouteModelConvention`): `Pages/Design/Index` gets `Design/{id:long}`, `Pages/Share/Index`
  `s/{token:guid}` (the folder `/Share` is anonymous). The pages may declare `@page` without a template or with the same one (no duplicate).
- `/Admin/...` users, AI (profiles, runs, settings), connections, system – as in the scaffold.
- `/About` reached from the version at the foot of the menu.

## PWA (`wwwroot/sw.js`, `js/pwa.js`, the layouts)

The service worker: static files with `?v=` cache-first; static files without (the ES modules in `js/fig/`) network-first with the cache as
fallback; the pages `/Design/{id}`, `/Files`, `/Files/{id}` (with its pictures), `/Projects`, `/Projects/{id}/Files`, `/s/{token}` (with
`/file`, `/img/…`, `/thumb.svg`), `/img/{id}` and `/thumb/{id}.svg` network-first and kept (80 at most); the document of the files opened
last (`GET /live/files/{id}`, also fetched when `/Design/{id}` is opened) network-first and kept (12 at most, cache `mf-docs`) – when
there is no network that address answers the kept copy (else 503 `{ error: "offline" }`). Never: `/api`, any other `/live/…`,
`/s/…/comments`, QR codes, anything but GET. A versioned static file kept drops the copies of its other versions. Signing out clears the kept pages
and documents; erasing the account (`/Account/Data`) clears them and the offline copies of the editor (`matfig:file:*` in localStorage) on the next page. What is kept of a link (`/s/{token}…`) stands
in for the network for 24 hours at most, and a 404/410 from the network for anything of that link deletes all of it (the owner switched it
off or renewed it; guests never sign out). The layouts carry the iOS metas (standalone,
status bar, title, touch icon), `viewport-fit=cover` and the theme colours of the look (`#e8e6f1` / `#16131c`); `app.css` keeps the
content clear of the safe areas and stops unwanted zoom (16 px fields on touch screens, `touch-action: manipulation`).

## Platform (`Platform/MatFigPlatform.cs`)

Consumes `identity.oidc`, `mail.smtp`, `ai.openai` (all optional). Launcher contributions: **New file**, **Recent files**, **All
projects**. Admin widgets: **Files** (count, edited this week), **Active users**.
