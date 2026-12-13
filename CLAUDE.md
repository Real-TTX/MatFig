# CLAUDE.md

Guidance for working in this repository. Keep it in sync with the code: update it whenever architecture, interfaces or conventions change.

## What MatFig is

A room planner in the browser (an alternative to apps like 4Plan / RoomSketcher): a **project** has **floors**; a floor is a **plan** (one JSON document, docs/PLAN-FORMAT.md) of walls,
openings (doors, windows), rooms (polygons with type, flooring, wall colour) and furniture from a **catalog** (`Services/Plans/Catalog.cs`, ~50 kinds). The **planner** (`/Plan/{project}/{floor}`)
draws and edits it in **2D** (SVG) and shows it in **3D** (three.js: dollhouse, walk, top, sun, cutaway, pictures). The **AI** (optional) turns a **sketch** into a plan, **furnishes** a room or
**changes** the plan by a request; every AI change is in a **journal** and can be undone newest-first. Results: pictures of the 3D view (gallery, cover), an **exposé** with the room schedule
(prints), PNG/SVG of the plan, a read-only **link** `/s/<token>` (2D, 3D, schedule, optionally the pictures).
Part of the Mat family on **MatPlatform 2.5** (contract 2, the Mat app model, MatDesign `docs/APP-MODEL.md`): MatFig **consumes** `identity.oidc` (MatIdentity), `mail.smtp` (MatSMTP, a project by mail)
and `ai.openai` (MatAi, the AI relay when no own profile is active), all optional and set by their environment variables; it provides nothing. It **contributes** the launcher MatFig
(New project, From a sketch, All projects) and two admin widgets (Projects, Active users). MatFig works without any of the variables.

Stack: ASP.NET Core on **.NET 10**, C#, **Razor Pages**, EF Core + **PostgreSQL**, the **MatUi** toolkit of MatDesign (`wwwroot/matui`, **0.14.0**, bundled from the parts of the tag
`matui-v0.14.0`: never edit by hand), **three.js 0.187** (`wwwroot/lib/three` + `addons/`, copies of the npm package), QRCoder, plain JavaScript ES modules, no build step. Docker-first.
Web port **7053** (pgAdmin 7054, local Postgres 7063). UI languages: English and German (catalog in `Resources/Texts/*.json`). Accent: walnut `#8b5e3c` (white text 5.6:1; links in dark
mode `#e0b48c`). The look is `airy` (`data-look` on `<html>` in every layout, MatDesign rule COLOR-12); the planner's layout adds `data-theme-color="own"` (MatUi 0.14).

## Build / run / test

- **Build:** `dotnet build MatFig.slnx` (SDK 10, `global.json`). Expected: 0 warnings, 0 errors.
- **Tests:** `dotnet test`. The tests that need PostgreSQL run when `MATFIG_TEST_DB` is set (an administrator connection string, e.g.
  `Host=localhost;Port=7063;Username=matfig;Password=matfig;Database=postgres` while the local stack runs); each test creates, migrates and drops a database of its own (this tests the migrations too).
  Without the variable those tests are skipped. `TextCatalogTests` checks that every text key of the code exists in English and German (write keys as full literals: a quoted prefix like
  `'Js.X.' + k` is read as a key and fails), `IconTests` that every `Ui.Icon` / `icon('…')` name is in a sprite, `PlanContentTests` the check of a plan and the merges of the AI, `ProjectTests` the business layer.
- **Run / test the app: always rebuild the container** (`./scripts/redeploy.ps1`, `-Clean` for empty volumes). CSS, JS and cshtml are baked into the image. Without Docker: `dotnet run --project src/MatFig
  --no-launch-profile` with `ConnectionStrings__Default`, `DataDirectory` and `ASPNETCORE_URLS` (static files are then served from the source, Razor and C# need a restart).
- **Test account (always):** `admin@example.com` / `Start12345` – the first account of a fresh stack (it becomes the administrator).
- **Real tests are end to end in a browser**: Playwright (`playwright-core`) with **the headless shell** (`%LOCALAPPDATA%\ms-playwright\chromium_headless_shell-*`, args
  `--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist` for WebGL) – **never the installed Edge with a fresh profile** (each start costs the Windows account a failed sign-in).
  Register, a project from the sample flat, select a room, flooring and colour, the catalog, draw a wall, undo, 3D (orbit, walk, sun), a picture, reload (saved), the exposé, the link as a guest
  (2D + 3D), a phone (390 px), dark mode; collect console errors (the CSP shows up there). Screenshots of the planner with `caret: 'initial'`.
- **AI without a real provider:** a fake OpenAI-compatible server (Node: `/v1/models`, `/v1/chat/completions` answering by the situation: "The attached picture is the sketch" → walls/rooms,
  "The room to furnish" → items inside the outline, else `{ plan }`); profile address `http://localhost:<port>/v1` (or `host.docker.internal` from the container). Never a real key in CI.
- **Migrations:** `dotnet ef migrations add <Name> -p src/MatFig -o Data/Migrations` (local tool in `dotnet-tools.json`; a design-time factory exists). Applied at start-up.
- **Icons:** `node tools/icons.js` (needs `playwright-core` through `NODE_PATH` and the headless shell) renders the PNG icons from the SVG sources (`wwwroot/favicon.svg`, `img/logo/*`,
  `img/icon-maskable.svg`; copies in `docs/logo`). `node tools/app-icons.js <MatDesign src/MatUi/wwwroot/iconlib/matui-iconlib.svg>` builds `img/app-icons.svg` (MatFig's glyph + Lucide icons).
- **Updating MatUi:** concatenate the CSS parts of `src/MatUi/wwwroot/css` of the release tag in the order of `ToolkitFiles.CssParts` (MatDesign) with the header line; `matui.js`,
  `matui.boot.js`, `img/matui-icons.svg` as they are. **MatPlatform:** `node tools/matplatform-copy.js src/MatFig` of MatDesign.
- Write files with the editor tools, not with shell heredocs that contain apostrophes.

## Map

```
src/MatFig
  Program.cs                 composition root: services (AI singletons, HttpClient "ai"), cookie auth (+ MatIdentity), razor conventions (/Share anonymous, /Admin admins), rate limits (sign-in; /s 300/min), endpoints
  Infrastructure.cs          HealthCheck (--healthcheck), Database.MigrateWithRetry + SeedAdmin, SecurityHeaders (CSP: no inline script/style), MaintenanceService (every 6 h: housekeeping), EmptyStringBinderProvider
  Data/                      Entities.cs (User, UserSession, Project, Floor (Content jsonb, Revision), ProjectImage (Render/Sketch, bytes), PlanJournal (Before/After), AiProfile, AiRun, AiRunStep, SystemSetting), AppDbContext.cs, Migrations/
  Services/Plans/            Catalog (allow-lists: room types, floorings, openings, furniture with sizes; ClientJson for the editor, ForInstruction for the AI), PlanContent (Normalize = THE check of a plan; Summarize = rooms, areas, living area),
                             PlanTemplates (empty, room, flat, sketch), PlanSvg (the plan as SVG on the server: thumbnails, exposé, link, start page)
  Services/Projects/         THE business layer of projects, static classes (permission check in every function): ProjectAccess (+ Outcome<T>), ProjectService (list, create from a template, update, copy, delete soft,
                             share, new token, overview), FloorService (list, create (copy walls), update, delete (not the last), duplicate, SavePlanAsync with the revision → Stale on conflict, StoreAsync),
                             ImageService (upload: magic bytes PNG/JPEG/WebP, never SVG, 15 MB, 8000 px; owner and shared reads; cover), JournalService (record, list, undo newest-first),
                             ShareService (QR codes, mail through MatSMTP) + Links, PlanEndpoints (/live/floors/{id} GET/PUT, images, /img/{id}, thumbnails, /s/{token}/plans|plan.svg|img, /landing/plan.svg)
  Services/Ai/               AiTypes, ChatCompletionsClient (OpenAI-compatible, retries, parameter fallbacks), ChatGptAccount (device code like Codex), AiSecretStore (encrypted files in /data, never the DB), AiRateLimiter (daily address hash),
                             AiSettings (switch, site instruction, additions per action, SendProjectDetails, limits), AiAdmin (profiles, presets, models, ChatGPT sign-in, runs), AiService (one run: budgets before the call,
                             transport = profile → MatAi relay (ai.openai), one JSON object, two nudges at most, every step logged), AiInstructions (the layers: operator + action, site, fixed, situation),
                             PlanAssistant (sketch / furnish / edit: checks, situation, merges, stores, journal; Preview = the exact instruction), AiEndpoints
  Services/Accounts/          Profiles (own account), UserAdmin (accounts for administrators; the last administrator stays)
  Services/Mail/MailService  MatSMTP through MailKit, queued in the background; off unless MATSMTP_HOST is set
  Services/Auth/             CurrentUser, PasswordService, SessionService (sessions in the DB), AccountService, ExternalSignInService (MatIdentity), AccountDataService (GDPR export/erase)
  Services/                  Ui (icons, logo, numbers, Area, Length), MenuService, InstanceService (numbers, settings, housekeeping), ListModels (toolbar with views, pager), Dates, Assets
  MatPlatform/               copy of the shared package (MatDesign 2.5.0). Never edit here.
  Platform/                  MatFigPlatform (the description: tiles, settings, actions, consumes, launcher + quick actions, admin widgets), MatFigIdentityUsers
  Controls/                  ONE code base per control: <mr-field>, <mr-buttons>, <mr-table>, <mr-tabs>/<mr-tab>
  Pages/Projects/            Index (gallery/list, toolbar), New (template choice cards), Overview (tab: the exposé, prints), Edit (tab General), Floors (tab) + Floor (edit), Gallery (tab: renders, sketches, cover, upload), Share (tab: link, QR, mail)
  Pages/Plan/Index           the planner (_LayoutEditor: the whole window); writes #plan-data and #plan-catalog; _AiDialog (sketch / furnish / edit, instruction preview, journal)
  Pages/Share/Index          /s/{token}: the read-only page of a shared project (_LayoutPublic), viewer.js
  Pages/Admin/Ai/            Index (settings, layers, limits, the full instruction), Profiles (list, edit: presets, models, ChatGPT sign-in), Runs (list, details)
  Pages/Shared/              _Layout (shell), _LayoutEditor (planner), _LayoutPublic (link), _LayoutAuth, _Menu, _ProjectHead (tabs + planner button), _AiTabs, _AiDialog, _Toolbar, _Pager, _Empty
  Resources/Texts/           the text catalog (en + de): Projects (+ Floors, Images, Gallery, Overview, Share, ShareMail, Shared, Journal, Plan), Editor (+ Js.Editor, Js.Ai, Ai.Editor, Ai.Style, Ai.Assist), Catalog, Ai, JsPlan2d, JsPlan3d, Landing …
  wwwroot/js/plan/           model.js (format + geometry), store.js (state, undo, previews), texts.js, view2d.js + symbols2d.js (SVG editor), view3d.js + furniture3d.js (three.js), editor.js (the page), viewer.js (the link)
  wwwroot/css/               app.css (shell pages, exposé, link), editor.css (the planner: bar, tools, inspector, sheet on phones, AI dialog), plan2d.css, plan3d.css
  wwwroot/sw.js              service worker: versioned statics cache-first, modules network-first, the planner / projects / link / pictures kept for offline; never /api, /live, QR codes or a POST
tests/MatFig.Tests          PlanContentTests, ProjectTests (PostgreSQL), PlatformTests/PlatformAppTests, AccountTests, HeadlessInstallTests, TextCatalogTests, IconTests
docs/                        PLAN-FORMAT.md (the plan), EDITOR.md (the modules of the planner and their contracts), logo/, images/
```

## Conventions

**Database (PostgreSQL)**: tables PascalCase and singular, key always `Id` BIGINT, every record has `CreateDate/CreateUserId/UpdateDate/UpdateUserId` (filled by `AppDbContext.SaveChanges`),
`UpdateState` (0 deleted, 1 created, 2 updated) for soft delete (`User`, `Project`, `AiProfile`), a `Token` (uuid) for a security key (`UserSession.Token`, `Project.Token` = the link).
A plan is `Floor.Content` (jsonb); `Floor.Revision` goes up with every save (a save names the revision it started from; another one is a conflict). `FloorService.StoreAsync` writes with a
conditional `ExecuteUpdate` (revision = expected) and puts the new values into the tracked entity as current AND original values (setting the state to Unchanged would revert them).

**The plan is checked on the server, always**: `PlanContent.Normalize` for the editor, the AI and the templates – unknown fields dropped, numbers clamped, kinds from the allow-lists, colours `#rrggbb`,
ids unique (a renamed wall id is followed by its openings), an underlay only with a picture of the same project. The page embeds the plan as a JsonNode (the serializer escapes `<`).

**AI (the guideline "KI, Profile und ChatGPT-Anmeldung")**: one provider layer (`ChatCompletionsClient` + `ChatGptAccount`), transport profile → MatAi relay, the app works without the relay.
Profiles (one active), presets, "load models" (free only by the provider's word), secrets only encrypted in `/data` (never the DB, a page or a backup), the ChatGPT device code. The instruction in
layers (operator + action → site → fixed → situation) and "show the full instruction". Generous limits (16 000 tokens, 280 s), an empty answer is an error, one JSON object read leniently, two
nudges at most. The boundary is the code: `PlanContent`, the room outline for furniture, the floor of the person only, project details only with `SendProjectDetails`. Every run is logged
(`AiRun` + steps, status done / limit / stuck / error / cancelled), every change is a journal entry (undo newest-first). Budgets per person/day/month, all/month, per address/minute (a daily hash).

**Security**: every project query goes through `ProjectAccess` (an administrator has NO access to the projects of others); a project you may not see answers 404. The link reaches a project only
by its token, only while it is on, read-only; it never shows the address or the sketches (the underlay is removed from the plans of the link). Pictures by magic bytes, never SVG. The CSP forbids
inline script and style (scripts set styles through the CSSOM: custom properties like `--swatch`; SVG uses presentation attributes). The JSON endpoints take the antiforgery token in the header.

**UI (MatDesign rules)**: CRUD = list page (toolbar above, table or gallery, pager under it, actions left below) + separate edit page (Save, Back, space, Delete); a project has five **tabs**
(Overview, General, Floors, Gallery, Link) that are pages of their own, with the bar (planner button) under them. The planner is the app's special UI on the toolkit's tokens (glass panels,
segmented controls, the inspector; on phones tools at the bottom and the inspector as a sheet). Icons via `Ui.Icon` / `icon('…')` (toolkit sprite + `wwwroot/img/app-icons.svg`). Every `td` has
`data-label`. The version at the foot of the menu links to `/About`. No command palette.

**Code**: Microsoft C# guidelines, file-scoped namespaces, `.editorconfig`. The business layer is static classes taking the `AppDbContext` and the actor. No database queries in page models or views
beyond calling the business layer. English identifiers and comments, UI texts only in the catalog. JavaScript: ES modules, one owner per module (docs/EDITOR.md).

**Compose files**: no environment variables to set, no placeholders; a stack (`name:`) per file; `docker-compose.yml` (release), `.dev.yml` (nightly + pgAdmin), `.local.yml` (build + pgAdmin, subnet 10.253.53.0/24).

**Git**: commit under the user's name; never add a Claude/Anthropic co-author trailer or a "generated with" line (global rule of the user; it overrides any default). Branches: `main` = release, `dev` =
development. Versions: release `<major>.<minor>.<build>-<date>`, development `nightly-<build>-<date>`, local `local-<date>` (`Directory.Build.props`; `.github/workflows/build.yml` builds, tests and pushes the image).
