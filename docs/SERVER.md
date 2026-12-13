# Server: data, business layer, endpoints, pages

MatFig is a design tool in the browser (an alternative to the well-known collaborative interface design tools): **projects** hold
**design files**; a file is one document (docs/FIG-FORMAT.md) with pages, frames, shapes, text, images, components, styles and
prototype links. The editor is `/Design/{fileId}` (docs/EDITOR.md). Results are shown and handed over through a **link for the
client** (`/s/{token}`): view, **inspect** (sizes, distances, colours, typography, CSS/code), **prototype**, comments, asset export.

## Data (`Data/Entities.cs`, PostgreSQL, PascalCase singular tables, `Id` BIGINT, Create/Update columns on every record)

| Entity | Fields | Notes |
| --- | --- | --- |
| `User`, `UserSession`, `SystemSetting`, `AiProfile`, `AiRun`, `AiRunStep` | as in the scaffold | unchanged |
| `Project` (SoftEntity) | `OwnerId`, `Name` ≤ 200, `Description` ≤ 2000, `Color` `#rrggbb` (tile tint) | a folder of files |
| `DesignFile` (SoftEntity) | `ProjectId`, `Name` ≤ 200, `Content` jsonb, `Revision` (long), `ThumbnailSvg` (text, server-made), `LastOpenedDate`, `Token` (uuid, the client link), `ShareOn` bool, `ShareInspect` bool, `ShareComments` bool, `ShareExport` bool, `SharePrototype` bool, `ShareExpires` DateTime? | the document |
| `DesignImage` | `FileId`, `Name`, `ContentType`, `Width`, `Height`, `Bytes` (bytea), `Size` | PNG/JPEG/WebP/GIF by magic bytes, never SVG, ≤ 15 MB, ≤ 8000 px |
| `DesignVersion` | `FileId`, `Name` ≤ 200, `Description`, `Content` jsonb, `Revision`, `IsAuto` | named versions + automatic ones (one per hour of editing at most, the newest 50 automatic kept) |
| `DesignComment` (SoftEntity) | `FileId`, `ParentId?`, `PageId`, `NodeId?` (a top-level frame), `X`, `Y` (relative to the frame or the page), `Text` ≤ 5000, `AuthorUserId?`, `GuestName` ≤ 80 (from the link), `GuestHash` (daily hash of the address, never the IP), `ResolvedDate?`, `ResolvedUserId?` | threads: a root has `ParentId` null |
| `DesignJournal` | `FileId`, `RunId?`, `Label`, `Before` jsonb, `After` jsonb, `UndoneDate?` | AI changes, undo newest-first |

## Business layer (`Services/Designs/`, static classes, permission check in every function, `Outcome<T>`)

- `DesignAccess`: a project and its files belong to its owner. An administrator has **no** access to others' projects. Not visible → 404.
- `ProjectService`: list (search, sort, paging), create, update, delete (soft, with its files), overview (files with thumbnails).
- `FileService`: list (of a project, or all recent of the person: "Recent"), create from a template (`FileTemplates`), rename/move,
  duplicate, delete (soft), `SaveAsync(actor, fileId, expectedRevision, doc, force)` → `Normalize` → conditional update
  (revision = expected, else `Stale`) → new thumbnail → maybe an automatic version; `Open` (stamps `LastOpenedDate`).
- `FileContent`: **Normalize** (THE check, docs/FIG-FORMAT.md "Limits"), `Summarize` (pages, frames, node count, components, styles).
- `FileSvg`: the first top-level frame (or the page) as a small SVG on the server for thumbnails (rects, ellipses, lines, paths, text as
  simple `<text>`, solid/gradient fills, images as a grey box) – only what `FileContent` allowed, attributes escaped.
- `FileTemplates`: `empty`, `mobile`, `web`, `starter` (docs/FIG-FORMAT.md "Templates").
- `ImageService`: upload, read (owner; via token when the file is shared and on), delete unused (housekeeping).
- `VersionService`: list, create named, restore (makes the current state an automatic version first, then replaces), delete.
- `CommentService`: list (with replies), add (user or guest through the link when `ShareComments`), reply, resolve/reopen, delete (own, or file owner).
- `ShareService`: switch on/off, options, new token (the old link dies), expiry, QR code (QRCoder, SVG + PNG), mail through MatSMTP.
- `JournalService`: record, list, undo newest-first.

## Endpoints (`Services/Designs/DesignEndpoints.cs`; JSON endpoints take the antiforgery token in the header `RequestVerificationToken`)

| Route | What |
| --- | --- |
| `GET /live/files/{id}` | `{ revision, doc, name }` |
| `PUT /live/files/{id}` | `{ revision, doc, force? }` → `{ revision, doc? }`; 409 `{ revision }` when stale; 413 when too big |
| `POST /live/files/{id}/images` | multipart `file` → `{ id, width, height, name }` |
| `GET /img/{id}` | an image of a file you may see (cache: private, immutable by id) |
| `GET /live/files/{id}/versions`, `POST …/versions` `{ name, description }`, `POST …/versions/{vid}/restore` → `{ revision, doc }` | versions |
| `GET /live/files/{id}/comments`, `POST …/comments` `{ pageId, nodeId, x, y, text, parentId? }`, `POST …/comments/{cid}/resolve` `{ resolved }`, `DELETE …/comments/{cid}` | comments |
| `GET /thumb/{fileId}.svg` | the thumbnail (owner) |
| `GET /s/{token}/file` | the shared document (only while on and not expired) |
| `GET /s/{token}/img/{id}` | an image of the shared file |
| `GET /s/{token}/comments`, `POST /s/{token}/comments` `{ name, pageId, nodeId, x, y, text, parentId? }` | guests (when `ShareComments`; rate limited 10/min per address hash) |
| `GET /s/{token}/thumb.svg` | for the link preview |
| `/api/ai/...` | AI (see the scaffold's `AiEndpoints`), actions `generate`, `fromImage`, `edit` on a file |

## Pages (Razor Pages, MatUi, MatDesign rules)

- `/` landing (signed out) → `/Files` (signed in): **Recent** files gallery (thumbnails), toolbar (search, sort, view gallery/list), pager.
- `/Projects` list (toolbar, gallery/table, pager, actions left below: New project) · `/Projects/Edit/{id?}` (Save, Back, space, Delete).
- A project has **tabs** (pages of their own): **Files** (`/Projects/{id}/Files`: gallery of files with thumbnails, New file → template
  cards, open, duplicate, delete) · **General** (`/Projects/Edit/{id}`).
- A file has **tabs**: **Overview** (`/Files/{id}`: big preview, summary, Open in editor) · **General** (`/Files/Edit/{id}`: name,
  project, Save, Back, Delete) · **Versions** (`/Files/{id}/Versions`) · **Comments** (`/Files/{id}/Comments`) · **Share**
  (`/Files/{id}/Share`: switch, options Inspect/Comments/Export/Prototype, expiry, link, QR, mail, new link) · **Export**
  (`/Files/{id}/Export`: design tokens and the file as JSON download).
- `/Design/{id}` the editor (`_LayoutEditor`: the whole window).
- `/s/{token}` the viewer (`_LayoutPublic`, anonymous).
- `/Admin/...` users, AI (profiles, runs, settings), connections, system – as in the scaffold.
- `/About` reached from the version at the foot of the menu.

## Platform (`Platform/MatFigPlatform.cs`)

Consumes `identity.oidc`, `mail.smtp`, `ai.openai` (all optional). Launcher contributions: **New file**, **Recent files**, **All
projects**. Admin widgets: **Files** (count, edited this week), **Active users**.
