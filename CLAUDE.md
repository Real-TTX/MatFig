# CLAUDE.md

Guidance for working in this repository. Keep it in sync with the code: update it whenever architecture, interfaces or conventions change.

## What MatFig is

A self-hosted **design tool in the browser** (an alternative to the well-known collaborative interface design tools): a **project** holds **design files**; a file is one
JSON document (docs/FIG-FORMAT.md) with pages, frames, shapes, text, pictures, components and instances, colour/text/effect styles, auto layout, constraints, layout grids,
prototype links and export settings. The **editor** (`/Design/{id}`) draws and edits it (canvas with smart guides and red distances, layers, assets, inspector, prototype,
inspect, comments, versions, present). The **AI** (optional) generates a screen, rebuilds a screenshot or sketch as a screen, or changes the selection; every AI change is a
**journal** entry and can be undone newest-first. Results are handed over through a **link for the client** `/s/<token>` (view, **inspect** with sizes, red measuring lines,
colours, typography and CSS / HTML / React / design-token code, the **prototype**, comments, asset downloads), the file tabs (Overview, General, Versions, Comments, Share,
Export: `.matfig.json`, design tokens) and PNG/JPG/SVG exports of layers.
Part of the Mat family on **MatPlatform 2.6** (contract 2, the Mat app model, MatDesign `docs/APP-MODEL.md`): MatFig **consumes** `identity.oidc` (MatIdentity), `mail.smtp`
(MatSMTP: a link by mail) and `ai.openai` (MatAi, the AI relay when no own profile is active), all optional and set by their environment variables; it provides nothing. It
**contributes** the launcher MatFig (New file, Recent files, All projects) and two admin widgets (Files, Active users). MatFig works without any of the variables.

Stack: ASP.NET Core on **.NET 10**, C#, **Razor Pages**, EF Core + **PostgreSQL**, the **MatUi** toolkit of MatDesign (`wwwroot/matui`, **0.18.1**, bundled from the parts of
the tag `matui-v0.18.1`: never edit by hand), QRCoder, plain JavaScript ES modules (`wwwroot/js/fig/`), no build step, no CDN, no framework. Docker-first.
Web port **7053** (pgAdmin 7054, local Postgres 7063). UI languages: English and German (catalog in `Resources/Texts/*.json`). Accent: orchid `#8f3fbf` (white text 5.8:1;
links in dark mode `#d3a6f0`). The look is `airy` (`data-look` on `<html>` in every layout, MatDesign rule COLOR-12); the editor's layout adds `data-theme-color="own"`.

The contract of the modules is in `docs/`: **FIG-FORMAT.md** (the document, its limits, the templates), **EDITOR.md** (the JS modules of the editor and the viewer, their
APIs, saving, deep links, the canvas in detail), **SERVER.md** (entities, business layer, endpoints, pages, PWA). Change a contract there in the same breath as the code.

## Build / run / test

- **Build:** `dotnet build MatFig.slnx` (SDK 10, `global.json`). Expected: 0 warnings, 0 errors.
- **Tests (.NET):** `dotnet test`. The tests that need PostgreSQL run when `MATFIG_TEST_DB` is set (an administrator connection string, e.g.
  `Host=localhost;Port=7063;Username=matfig;Password=matfig;Database=postgres` while the local stack runs); each test creates, migrates and drops a database of its own (this tests
  the migrations too). Without the variable those tests are skipped. `TextCatalogTests` checks that every text key of the code exists in English and German (write keys as full
  literals, JS keys start with `Js.`: a quoted prefix like `'Js.X.' + k` is read as a key and fails), `IconTests` that every `Ui.Icon` / `icon('…')` name is in a sprite,
  `FileContentTests` the check of a document, `DesignTests` the business layer, `FileTransferTests` import/export, `DesignAssistantTests` the merges of the AI.
- **Tests (JS):** `node --test tests/js` (Node 22+, no packages): model, layout, store, inspect, export/prototype/comments, the canvas helpers, controls (tests/js/README.md).
- **End to end:** `tests/e2e/flow.js` against a running app on an **empty** database: `NODE_PATH=<folder with playwright-core> node tests/e2e/flow.js http://127.0.0.1:<port> <out>`.
  It registers `admin@example.com` / `Start12345`, works through the editor (drawing, snapping, inspector, auto layout, components, undo, pen, picture, Alt distances, layers,
  pages, prototype + present, comments, Inspect, exports, reload, deep links, conflict, versions, the AI with `tests/e2e/fake-ai.js`), the client link as a guest, a phone (390 px),
  dark mode and offline; console errors, page errors, CSP violations and failed requests count as failures. Screenshots go to `<out>`.
- **README screenshots:** `tests/e2e/screens.js` against a running app on an **empty** database (`NODE_PATH=… node tests/e2e/screens.js http://127.0.0.1:<port> [out]`,
  default `docs/images`): German demo content through the UI (a web file drawn through the store, the starter "Orbit", the banking app "Lumio" imported from
  `tests/e2e/fixtures/lumio-banking.matfig.json` on a project's Files tab, comments of the team and a guest, the fake AI as a profile) and the pictures the README shows.
  Look at every picture before committing it.
- **Browser:** Playwright (`playwright-core`) with **the headless shell** (`%LOCALAPPDATA%\ms-playwright\chromium_headless_shell-*`) – **never the installed Edge or Chrome**
  (`channel: 'msedge'`/`'chrome'`: on Windows each start with a fresh profile costs the account a failed sign-in). Screenshots of the editor with `caret: 'initial'`.
- **Run:** `./scripts/redeploy.ps1` rebuilds the container (CSS, JS and cshtml are baked into the image; `-Clean` for empty volumes). Without Docker:
  `dotnet run --project src/MatFig --no-launch-profile` with `ConnectionStrings__Default`, `DataDirectory`, `ASPNETCORE_URLS` and `MAT_PUBLIC_URL` (static files are then served
  from the source, Razor and C# need a restart).
- **Test account (always):** `admin@example.com` / `Start12345` – the first account of a fresh stack (it becomes the administrator).
- **AI without a real provider:** `node tests/e2e/fake-ai.js <port>` is an OpenAI-compatible fake (`/v1/models`, `/v1/chat/completions` answering generate / from a picture /
  edit by the situation); profile address `http://127.0.0.1:<port>/v1`. Never a real key in CI.
- **Migrations:** `dotnet ef migrations add <Name> -p src/MatFig -o Data/Migrations` (local tool in `dotnet-tools.json`; a design-time factory exists). Applied at start-up.
- **Icons:** `node tools/icons.js` (needs `playwright-core` through `NODE_PATH` and the headless shell) renders the PNG icons from the SVG sources (`wwwroot/favicon.svg`,
  `img/logo/*`, `img/icon-maskable.svg`; copies in `docs/logo`). `node tools/app-icons.js <MatDesign src/MatUi/wwwroot/iconlib/matui-iconlib.svg>` builds `img/app-icons.svg`.
- **Updating MatUi:** concatenate the CSS parts of `src/MatUi/wwwroot/css` of the release tag in the order of `ToolkitFiles.CssParts` (MatDesign) with the header line;
  `matui.js`, `matui.boot.js`, `img/matui-icons.svg` as they are. **MatPlatform:** `node tools/matplatform-copy.js src/MatFig` of MatDesign.
- Write files with the editor tools, not with shell heredocs that contain apostrophes.

## Map

```
src/MatFig
  Program.cs                 composition root: services (AI singletons, HttpClient "ai"), cookie auth (+ MatIdentity), razor conventions (/Design/{id}, /s/{token} anonymous, /Admin admins), rate limits, endpoints
  Infrastructure.cs          HealthCheck (--healthcheck), TrustedProxies (MATFIG_TRUSTED_PROXIES: who may set X-Forwarded-*), SharePaths, Database.MigrateWithRetry + SeedAdmin, SecurityHeaders (CSP: no inline script/style), MaintenanceService (housekeeping), EmptyStringBinderProvider
  Data/                      Entities.cs (User, UserSession, Project, DesignFile (Content jsonb, Revision, Token + Share*), DesignImage (bytes), DesignVersion, DesignComment, DesignJournal,
                             AiProfile, AiRun, AiRunStep, SystemSetting), AppDbContext.cs, Migrations/
  Services/Designs/          THE business layer of designs, static classes (permission check in every function, Outcome<T>): DesignAccess, ProjectService, FileService (save with the revision
                             → Stale on conflict, thumbnails, automatic versions), FileContent (Normalize = THE check of a document; Summarize), FileSvg (server pictures), FileTemplates (empty,
                             mobile, web, starter), FileTransfer (.matfig.json, tokens), TokenExport, StylePreview, ImageService, VersionService, CommentService, ShareService (QR, mail),
                             JournalService, DesignEndpoints (/live/files/…, /s/{token}/…, /img, /thumb)
  Services/Ai/               AiTypes, ChatCompletionsClient (OpenAI-compatible), ChatGptAccount (device code), AiSecretStore (encrypted files in /data), AiSettings, AiAdmin, AiService (one run,
                             budgets, transport = profile → MatAi relay), AiInstructions (layers), DesignAssistant (generate / fromImage / edit: checks, merges, store, journal), AiEndpoints
  Services/Accounts/, Auth/  Profiles, UserAdmin; CurrentUser, PasswordService, SessionService, AccountService, ExternalSignInService (MatIdentity), AccountDataService (GDPR)
  Services/                  Ui (icons, logo, numbers), MenuService, InstanceService, ListModels (toolbar, pager), Dates, Assets, Mail/MailService (MatSMTP)
  MatPlatform/               copy of the shared package (MatDesign). Never edit here.
  Platform/                  MatFigPlatform (the description: tiles, settings, actions, consumes, launcher + quick actions, admin widgets), MatFigIdentityUsers
  Controls/                  ONE code base per control: <mf-field>, <mf-buttons>, <mf-table>, <mf-tabs>/<mf-tab>
  Pages/Projects/            Index (gallery/list, toolbar), Edit, Files (the files of a project)
  Pages/Files/               Index (recent / shared / all), New (templates, import), Overview, Edit (General), Versions + VersionEdit, Comments, Share (link, options, QR, mail), Export
  Pages/Design/Index         the editor (_LayoutEditor: the whole window), editor.js; _AiDialog
  Pages/Share/Index          /s/{token}: the client link (_LayoutPublic), viewer.js
  Pages/Admin/               Ai (settings, profiles, runs), Users, Connections, System
  Pages/Shared/              _Layout, _LayoutEditor, _LayoutPublic, _LayoutAuth, _Menu, _FileHead (tabs + editor button), _FileTile/_FileCard, _Toolbar, _Pager, _Empty, _AiDialog …
  Resources/Texts/           the text catalog (en + de); Js*.json are the texts of the JS modules (ClientTexts writes them into the page)
  wwwroot/js/fig/            model.js (format, geometry), layout.js (text, auto layout, constraints, instances), store.js (state, undo, saving), render.js (SVG), viewport.js (pan/zoom),
                             canvas.js + canvas-*.js (tools, selection, snapping, pen, text), panels*.js + controls.js (layers, assets, inspector, prototype), inspect.js (measuring, code),
                             export.js, prototype.js (present), comments.js, ai.js, editor.js (the page), viewer.js (the link), texts.js
  wwwroot/css/               app.css (shell pages), editor.css, canvas.css, viewer.css, ai.css, ai-admin.css
  wwwroot/sw.js              service worker: versioned statics cache-first, modules network-first, the editor / files / link / documents kept for offline; never a POST
tests/MatFig.Tests          FileContentTests, DesignTests, FileTransferTests, DesignAssistantTests, AiAdminTests (PostgreSQL), MailQueueTests, PlatformTests, AccountTests, HeadlessInstallTests, TextCatalogTests, IconTests
tests/js                    node --test unit tests of the JS modules
tests/e2e                   flow.js (the end-to-end flow), screens.js (the README pictures), fake-ai.js, fixtures/ (lumio-banking.matfig.json)
docs/                       FIG-FORMAT.md, EDITOR.md, SERVER.md, images/ (README pictures), logo/
```

## Conventions

**Database (PostgreSQL)**: tables PascalCase and singular, key always `Id` BIGINT, every record has `CreateDate/CreateUserId/UpdateDate/UpdateUserId` (filled by
`AppDbContext.SaveChanges`), `UpdateState` (0 deleted, 1 created, 2 updated) for soft delete, a `Token` (uuid) for a security key (`UserSession.Token`, `DesignFile.Token` = the link).
A document is `DesignFile.Content` (jsonb); `DesignFile.Revision` goes up with every save (a save names the revision it started from; another one is a conflict → 409, the editor
offers Load theirs / Keep mine). The store writes with a conditional `ExecuteUpdate` (revision = expected).

**The document is checked on the server, always**: `FileContent.Normalize` for the editor, the import, the AI and the templates – unknown fields dropped, numbers clamped, types
and enums from allow-lists, colours checked, ids unique, references (components, styles, pictures, prototype targets) only to what exists. The page embeds the document as a
JsonNode (the serializer escapes `<`).

**AI (the guideline "KI, Profile und ChatGPT-Anmeldung")**: one provider layer (`ChatCompletionsClient` + `ChatGptAccount`), transport profile → MatAi relay, the app works
without the relay. Profiles (one active), presets, "load models", secrets only encrypted in `/data` (never the DB, a page or a backup), the ChatGPT device code. The instruction in
layers (operator + action → site → fixed → situation) and "show the full instruction". An empty answer is an error, one JSON object read leniently, two nudges at most. Every run
is logged (`AiRun` + steps), every change is a journal entry (undo newest-first). Budgets per person/day/month, all/month, per address/minute (a daily hash).

**Security**: every project/file query goes through `DesignAccess` (an administrator has NO access to the files of others); a file you may not see answers 404. The link reaches a
file only by its token, only while it is on and not expired, read-only, with only the options switched on (inspect, prototype, comments, export). Pictures by magic bytes, never
SVG. The CSP forbids inline script and style (JS sets styles through `el.style.setProperty` / custom properties; SVG uses presentation attributes). The JSON endpoints take the
antiforgery token in the header `RequestVerificationToken`.

**UI (MatDesign rules)**: CRUD = list page (toolbar above, table or gallery, pager under it, actions left below, delete with a gap) + separate edit page (Save, Back, space,
Delete); a file has **tabs** (Overview, General, Versions, Comments, Share, Export) that are pages of their own, with the editor button. The editor is the app's special UI on
the toolkit's tokens (on phones the tools at the bottom, the panels as sheets). Icons via `Ui.Icon` / `icon('…')` (toolkit sprite + `wwwroot/img/app-icons.svg`). Every `td` has
`data-label`. The version at the foot of the menu links to `/About`. No command palette. Prefix of the app's own tag helpers, ids and classes: `mf-`.

**Code**: Microsoft C# guidelines, file-scoped namespaces, `.editorconfig`. The business layer is static classes taking the `AppDbContext` and the actor. No database queries in
page models or views beyond calling the business layer. English identifiers, comments and docs; UI texts only in the catalog. JavaScript: ES modules, one owner per module
(docs/EDITOR.md).

**Compose files**: no environment variables to set, no placeholders; a stack (`name:`) per file; `docker-compose.yml` (release), `.dev.yml` (nightly + pgAdmin), `.local.yml`
(build + pgAdmin, subnet 10.253.53.0/24).

**Git**: commit under the user's name; never add a Claude/Anthropic co-author trailer or a "generated with" line (global rule of the user; it overrides any default). Branches:
`main` = release, `dev` = development. Versions: release `<major>.<minor>.<build>-<date>`, development `nightly-<build>-<date>`, local `local-<date>` (`Directory.Build.props`;
`.github/workflows/build.yml` builds, tests and pushes the image).
