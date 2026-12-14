<div align="center">

<img src="docs/logo/matfig-mark.svg" width="96" alt="MatFig" />

# MatFig

**Das Design-Werkzeug im Browser, selbst gehostet: Screens, Komponenten, Stile, Auto-Layout und Prototypen gestalten – und das Ergebnis per Link an den Kunden übergeben, der Maße, rote Abstandslinien, Farben, Schriften und fertigen Code sieht.**

Ein App-Container und PostgreSQL. Port **7053**.

</div>

![Der Editor: eine Banking-App mit vier Screens, die Kontokarte ausgewählt, rechts ihre Eigenschaften](docs/images/editor.png)

---

## Auf einen Blick

**Entwerfen**
- **Rahmen** (mit Geräte-Vorlagen wie iPhone, Android, Tablet, Desktop), **Rechteck, Ellipse, Linie, Pfeil, Polygon, Stern**, **Zeichenstift** mit Bézier-Punkten (Punkte verschieben, Griffe, Punkte einfügen und löschen), **Text** direkt auf der Fläche, **Bilder** (Hochladen, Ziehen, Einfügen)
- **Intelligente Hilfslinien** in Rot mit Abständen, gleiche Abstände, Einrasten an Kanten, Mitten, Layout-Raster und ganzen Pixeln; **Alt** zeigt die Abstände zu allem darum herum
- **Füllungen** (Farbe, linearer und radialer Verlauf, Bild), **Konturen**, **Effekte** (Schatten, innerer Schatten, Weichzeichner, Hintergrund-Unschärfe), Deckkraft, Mischmodi, Eckenradien, Drehen
- **Auto-Layout** (Shift+A): Richtung, Abstand, Innenabstände, Ausrichtung, Hug / Fill / Fest, Umbruch; **Constraints** und **Layout-Raster** für feste Rahmen
- **Ebenen** mit Umbenennen, Ausblenden, Sperren und Ziehen; **Seiten**; Rechnen in Zahlenfeldern (`100*2`, `+16`), Ziehen am Feldnamen, Tastenkürzel wie in den bekannten Werkzeugen, **Rückgängig / Wiederholen** über alles, Kopieren als PNG, SVG oder CSS
- **Speichern von selbst**, mit Revision: wurde die Datei woanders geändert (anderer Tab, anderes Gerät), fragt MatFig, welcher Stand bleibt

**Komponenten & Stile**
- **Komponenten und Instanzen** mit Overrides (Texte, Farben, Sichtbarkeit), Komponente tauschen, Ablösen; verschachtelte Instanzen
- **Farb-, Text- und Effektstile** als Designsystem der Datei; eine Ebene hängt an ihrem Stil, eine Änderung des Stils erreicht alle
- **Assets**: die Komponenten und Bilder der Datei zum Ziehen auf die Fläche, dazu ihre Stile; der Reiter *Übersicht* einer Datei zeigt alle Screens und das Designsystem

**Prototyp**
- **Verbindungen** (Klick, Hover, nach Zeit → Navigieren, Overlay, Schließen, Zurück, Adresse öffnen) mit Übergängen (Überblenden, Schieben, Einschieben) – als Pfeile auf der Fläche
- **Präsentieren** im Editor und auf dem Link: ein Screen nach dem anderen im Gerätrahmen, Hotspots, Rückweg, Liste der Screens, Vollbild

**Übergabe an Kunden: Inspect, Abstände, Code**
- Ein **Link** `/s/<token>` ohne Konto, nur lesend: **Ansehen**, **Inspect**, **Prototyp**, **Kommentare**, **Assets herunterladen** – jede Möglichkeit einzeln schaltbar, mit Ablaufdatum; ein neuer Link macht den alten ungültig; **QR-Code** (SVG, PNG), Teilen-Menü des Geräts, **per E-Mail** über MatSMTP
- **Inspect** auf dem Link und im Editor: Maße, **rote Abstandslinien** zur Auswahl beim Darüberfahren, Farben (HEX / RGB / HSL), Verläufe, Effekte, Typografie, Textinhalt
- **Code** der Auswahl: **CSS**, **HTML** (ein Rahmen mit Flexbox fürs Auto-Layout), **React (JSX)** und **Design-Tokens** – in px oder rem, zum Kopieren und Herunterladen
- **Export** von Ebenen und Screens als **PNG, JPG, SVG** (Exporteinstellungen je Ebene, mehrere Größen, ZIP), Design-Tokens als **CSS, JSON (W3C-Format) oder JS**, die ganze Datei als `.matfig.json` (mit Bildern) zum Importieren

**Kommentare & Versionen**
- **Kommentare** an Stellen im Design: nummerierte Pins, Threads, Antworten, erledigt / wieder offen, löschen – im Editor, auf dem Link (auch von Kunden ohne Konto, mit selbst gewähltem Namen) und im Reiter *Kommentare*
- **Versionen**: benannte und automatische Stände, Vorschau, Wiederherstellen (rückgängig machbar)

**KI** (optional, eigene Verbindung oder MatAi)
- **Neuer Screen**: „Ein Einstellungs-Screen für die Habit-App, mobil“ – gebaut aus den Stilen und Komponenten der Datei
- **Aus einem Bild**: Screenshot, Wireframe oder Skizze auf Papier → bearbeitbare Rahmen, Texte und Formen
- **Ändern**: „Übersetze die Auswahl ins Deutsche“, „Mach die Karten kompakter“ – nur in der Auswahl
- Jede Änderung der KI landet im **Verlauf** und lässt sich **rückgängig** machen (die neueste zuerst); „**Vollständige Anweisung an die KI anzeigen**“ zeigt genau den Text, der an das Modell geht

**Projekte, Oberfläche, PWA / Offline**
- **Projekte** als Ordner mit Farbe; **Dateien** aus Vorlagen (**leer**, **Mobil**, **Web**, die **Startvorlage** mit kleinem Designsystem, Login- und Home-Screen) oder importiert; **Zuletzt geöffnet**, **Geteilt**, Suche, Sortierung, Galerie oder Liste
- Je Datei die Reiter **Übersicht**, **Allgemein**, **Versionen**, **Kommentare**, **Teilen**, **Export**; ein Screen der Übersicht öffnet den Editor genau dort
- Ein ruhiger Editor wie ein natives Werkzeug: Ebenen links, Design / Prototyp / Untersuchen rechts, Werkzeuge oben – am **Smartphone** Werkzeuge unten und die Panels als **Bottom Sheet**; **Deutsch und Englisch**, **hell / dunkel**; Design von [MatDesign](https://github.com/Real-TTX/MatDesign) (MatUi 0.18, Optik *airy*)
- **PWA**: installierbar, eigene Offline-Seite, Safe Areas und Statusleiste auf iOS; eine einmal geöffnete Datei öffnet **offline** im Editor, Änderungen werden gespeichert, sobald das Netz zurück ist
- **Deine Daten (DSGVO)**: alles als JSON herunterladen und das Konto endgültig löschen. Das erste Konto ist der Administrator

**Mattiverse** (alles optional)
- **MatIdentity**: Anmeldung über OpenID Connect, ein Konto für alle Mat-Apps
- **MatSMTP**: den Link per E-Mail schicken
- **MatAi**: die KI ohne eigenes Profil
- Plattform-API (`/api`: Zustand, Einstellungen, Aktionen) und Beiträge zum Home-Screen – siehe [Plattform](#plattform-mattiverse-matidentity-matsmtp-matai)

## Screenshots

| Startseite | Dateien |
|---|---|
| ![Die Startseite vor der Anmeldung](docs/images/landing.png) | ![Die zuletzt geöffneten Dateien als Galerie](docs/images/files.png) |

| Auto-Layout | Untersuchen: Code im Editor |
|---|---|
| ![Eine Liste mit vertikalem Auto-Layout, rechts Richtung, Abstand und Innenabstände](docs/images/auto-layout.png) | ![Der Reiter Untersuchen mit dem CSS eines Buttons](docs/images/inspect.png) |

| Prototyp-Verbindungen | Kommentare |
|---|---|
| ![Die Verbindungen der vier Screens als Pfeile](docs/images/prototype.png) | ![Pins auf den Screens, rechts die Threads – auch der eines Kunden](docs/images/comments.png) |

| Link: Inspect mit roten Abständen | Link: Prototyp |
|---|---|
| ![Der Kunde misst die Abstände eines Textes zur Karte und sieht Typografie und Code](docs/images/link-inspect.png) | ![Der Prototyp auf dem Link im Gerätrahmen](docs/images/link-prototype.png) |

| Teilen | Mit KI gestalten |
|---|---|
| ![Der Link mit seinen Optionen und dem QR-Code](docs/images/share.png) | ![Der Dialog der KI: ein neuer Screen aus einem Satz](docs/images/ai-dialog.png) |

| Projekte | Dunkel |
|---|---|
| ![Die Projekte als Galerie](docs/images/projects.png) | ![Der Editor im dunklen Design](docs/images/editor-dark.png) |

| Editor am Smartphone | Link am Smartphone |
|---|---|
| <img src="docs/images/phone-editor.png" width="240" alt="Der Editor auf dem Smartphone"> | <img src="docs/images/phone-link.png" width="240" alt="Inspect auf dem Link am Smartphone"> |

Die Bilder macht `tests/e2e/screens.js` (siehe [Entwicklung](#entwicklung)) mit Demo-Inhalten: der Startvorlage „Orbit“, einer Website und der Banking-App „Lumio“ aus `tests/e2e/fixtures/lumio-banking.matfig.json`.

## Installation

```bash
docker compose up -d                                       # Release (Branch main, Image :latest)
docker compose -f docker-compose.dev.yml up -d             # Development (Branch dev, Image :nightly) mit pgAdmin auf 7054
docker compose -f docker-compose.local.yml up -d --build   # lokal aus dem Quellcode, mit pgAdmin (7054) und Postgres auf 7063
```

Dann **http://localhost:7053** öffnen und registrieren – das erste Konto ist Administrator. Danach ist die Registrierung **geschlossen**: weitere Konten legt ein Administrator an (*Administration → Benutzer*), oder er öffnet die Registrierung (*Administration → System*).

| Datei | Branch | Image | Dienste |
|---|---|---|---|
| `docker-compose.yml` | main | `ghcr.io/real-ttx/matfig:latest` | web, db |
| `docker-compose.dev.yml` | dev | `ghcr.io/real-ttx/matfig:nightly` | web, db, pgadmin |
| `docker-compose.local.yml` | – | lokal gebaut (`matfig:local`) | web, db, pgadmin |

Ein Stack je Datei (`matfig`, `matfig-dev`, `matfig-local`); Volumes je Stack: `web-data` (Schlüssel der Sitzungen, verschlüsselte KI-Schlüssel und -Anmeldungen) und `db-data` (PostgreSQL 17), bei dev/local zusätzlich `pgadmin-data`. Die Compose-Dateien brauchen **keine** Variablen. Für den Betrieb im Internet das Datenbank-Passwort ändern und einen TLS-Proxy (Caddy, Traefik) davorsetzen, der `X-Forwarded-For` / `-Proto` setzt; läuft er nicht in einem privaten Netz oder soll auch `X-Forwarded-Host` gelten, seine Adresse in `MATFIG_TRUSTED_PROXIES` eintragen.

### KI einrichten

*Administration → KI → Profile*: beliebig viele benannte Verbindungen, genau eine ist aktiv.

- **API (OpenAI-kompatibel)**: OpenAI, **Mistral (EU)**, OpenRouter (auch kostenlose Modelle), DeepSeek oder ein eigener Server – Vorlage wählen, Schlüssel eintragen, „Modelle laden“. Für **Screens aus Bildern** braucht es ein Modell, das **Bilder** sieht.
- **ChatGPT-Konto**: Anmeldung per **Code** wie bei Codex (Adresse öffnen, anmelden, Code eingeben); der Zugang erneuert sich selbst.
- Ohne eigenes Profil nutzt MatFig **MatAi** über Mattiverse (`ai.openai`), falls verbunden – für Bilder das virtuelle Modell `vision`.

Schlüssel und Anmeldungen liegen **nur verschlüsselt im Datenvolume**, nie in der Datenbank, einem Backup oder einer Seite. Die Anweisung an die KI hat Schichten: Vorgabe des Betreibers (`MATFIG_AI_OPERATOR`) plus Ergänzung je Aktion → Grundanweisung der Seite (leer = eingebauter Text) → fester Teil (Format, Regeln) → die Lage (Seite, Screens, Stile, Komponenten, Auswahl, Wunsch). Die Namen von Projekt und Datei gehen **nur mit Schalter** an das Modell. Grenzen pro Person und Tag/Monat, für alle im Monat und pro Adresse und Minute (gespeichert wird nur ein täglich wechselnder Hash der Adresse). Bei Anbietern außerhalb der EU gehört die Übermittlung in die Datenschutzerklärung.

### Einstellungen (Umgebung)

Keine davon ist nötig; ohne sie läuft MatFig allein mit eigenen Konten, ohne E-Mails und mit der KI aus den eigenen Profilen. Mattiverse setzt sie, wenn es MatFig installiert.

| Variable | Bedeutung |
|---|---|
| `ConnectionStrings__Default` | Verbindung zu PostgreSQL (Standard im Image: `Host=db;Database=matfig;Username=matfig;Password=matfig`) |
| `MATFIG_ADMIN_PASSWORD` | Installation ohne Einrichten: solange es keinen Benutzer gibt, wird beim Start der Administrator `admin@matfig.local` mit diesem Passwort angelegt |
| `MATFIG_AI_OPERATOR` | Vorgabe des Betreibers an die KI (die äußerste Schicht der Anweisung) |
| `MAT_API_KEY` | Schlüssel für die Plattform-API `/api/*` (Header `X-Api-Key`) |
| `MAT_PUBLIC_URL` | öffentliche Adresse (für die Links, den QR-Code und die E-Mails); solange sie gesetzt ist, steht sie auf *Administration → System* fest |
| `MAT_INTERNAL_URL` | interne Adresse, unter der Mattiverse MatFig erreicht |
| `MAT_FRAME_ANCESTORS` | Adressen, die MatFig in einem Frame zeigen dürfen (Mattiverse), durch Leerzeichen getrennt |
| `MATFIG_TRUSTED_PROXIES` | Adressen oder Netze (`10.0.0.5, 172.18.0.0/16`) des Reverse-Proxys, dessen `X-Forwarded-For/-Proto/-Host` gelten. Ohne: nur dieser Rechner und die privaten Netze (Docker, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), und nur Adresse und Schema. Alle Grenzen pro Adresse hängen daran |
| `MATIDENTITY_AUTHORITY`, `MATIDENTITY_CLIENT_ID`, `MATIDENTITY_CLIENT_SECRET`, `MATIDENTITY_INTERNAL_URL` | Anmeldung über MatIdentity |
| `MATSMTP_HOST`, `MATSMTP_PORT`, `MATSMTP_USERNAME`, `MATSMTP_PASSWORD`, `MATSMTP_FROM`, `MATSMTP_TLS` | E-Mails über MatSMTP (einen Link per Mail schicken) |
| `MATAI_URL`, `MATAI_KEY`, `MATAI_MODEL` | die KI über MatAi, wenn kein eigenes Profil eingerichtet ist |

## Plattform (Mattiverse, MatIdentity, MatSMTP, MatAi)

MatFig erfüllt den Plattform-Vertrag 2 der Mat-Apps ([MatDesign `docs/PLATFORM.md`](https://github.com/Real-TTX/MatDesign/blob/main/docs/PLATFORM.md), das App-Modell in `docs/APP-MODEL.md`; Paket MatPlatform 2.6.0 in `src/MatFig/MatPlatform`, eine Kopie).

| Endpunkt | Inhalt | Zugriff |
|---|---|---|
| `GET /api` | Beschreibung: Seiten *Übersicht* und *Einstellungen*, Kacheln, Felder, Schaltflächen, Rollen `admin`/`user`, was MatFig nutzt (`consumes`) und einem Home-Screen hinzufügt (`contributes`) | anonym |
| `GET /api/health` | `ok` / `degraded` (kein aktiver Administrator) / `down` (Datenbank weg) | anonym |
| `GET /api/state[/{key}]` | Kacheln: aktive Benutzer, Projekte, Dateien, bearbeitet in 7 Tagen, geteilte Dateien, Bilder, KI-Läufe im Monat, Registrierung, letzte Änderung | Schlüssel oder Token |
| `GET`/`PUT /api/configure` | Registrierung offen, öffentliche Adresse (fest, solange `MAT_PUBLIC_URL` gesetzt ist) | Schlüssel oder Token |
| `POST /api/actions/cleanUp` | beendete Sitzungen, vor über 30 Tagen gelöschte Projekte und Dateien, ungenutzte Bilder und alte automatische Versionen endgültig entfernen | Schlüssel oder Token |
| `GET /api/connections` | dasselbe wie die Seite *Verbindungen*, als JSON | Schlüssel oder Token |

**Was MatFig nutzt** – alles optional: `identity.oidc` (Anmeldung über **MatIdentity**: OpenID Connect mit PKCE, Back-Channel-Logout; lokale Anmeldung unter `/Account/Login?local=1`), `mail.smtp` (Links per Mail über **MatSMTP**) und `ai.openai` (die KI über **MatAi**, wenn kein eigenes Profil aktiv ist). *Administration → Verbindungen* zeigt, was verbunden ist.

**Was MatFig einem Home-Screen hinzufügt**: das Symbol **MatFig** (`/Files`) mit *Neue Datei*, *Zuletzt geöffnet* und *Alle Projekte*; für Administratoren die Widgets **Dateien** und **Aktive Benutzer**.

## Entwicklung

- .NET 10, ASP.NET Core **Razor Pages**, EF Core + **PostgreSQL**, MatUi-Toolkit von MatDesign (kopiert nach `wwwroot/matui`), eigenes JavaScript als ES-Module ohne Build-Schritt (`wwwroot/js/fig/`), QR-Codes mit QRCoder
- Eine Datei ist **ein JSON-Dokument** ([docs/FIG-FORMAT.md](docs/FIG-FORMAT.md)), das der Server bei jedem Speichern prüft (`FileContent.Normalize`: Erlaubt-Listen, Wertebereiche, Bezüge); Editor und Link sind in [docs/EDITOR.md](docs/EDITOR.md) beschrieben, Daten, Geschäftslogik, Endpunkte und Seiten in [docs/SERVER.md](docs/SERVER.md)
- Geschäftslogik in statischen Klassen mit Rechteprüfung in jeder Funktion (`Services/Designs`, `Services/Ai`, `Services/Accounts`); keine Datenbankabfragen in Seiten
- `dotnet build MatFig.slnx`, `dotnet test` – mit `MATFIG_TEST_DB` (z. B. `Host=localhost;Port=7063;Username=matfig;Password=matfig;Database=postgres`) laufen auch die Datenbank-Tests, jeder in einer eigenen Datenbank
- `node --test tests/js` – die Unit-Tests der JS-Module (Node 22+, ohne Pakete)
- `node tests/e2e/flow.js <adresse> <ordner>` (mit `playwright-core` über `NODE_PATH`, Playwrights Headless-Shell) – der ganze Ablauf im Browser gegen eine App mit leerer Datenbank: Editor, Link als Gast, KI mit `tests/e2e/fake-ai.js`, Smartphone, dunkel, offline
- `node tests/e2e/screens.js <adresse> [ordner]` – die Screenshots dieser Seite (Standard `docs/images`), ebenfalls gegen eine App mit leerer Datenbank: legt die Demo-Inhalte über die Oberfläche an (Import der Banking-App auf dem Reiter *Dateien* eines Projekts) und fotografiert Editor, Link, Smartphone und das dunkle Design
- `./scripts/redeploy.ps1` baut den Container neu und startet den lokalen Stack (`-Clean` = leere Datenbank)
- Migrationen: `dotnet ef migrations add <Name> -p src/MatFig -o Data/Migrations` (werden beim Start angewendet)
- Texte: `src/MatFig/Resources/Texts/*.json` (`{"en": …, "de": …}`); ein Test prüft, dass jeder benutzte Schlüssel in beiden Sprachen existiert
- Icons: `node tools/icons.js` rendert die PNG-Icons aus den SVG-Quellen, `node tools/app-icons.js <matui-iconlib.svg>` baut das App-Sprite aus der MatUi-Iconbibliothek
- Mehr zur Architektur in [CLAUDE.md](CLAUDE.md)

### Versionierung und Branches

| Branch | Kanal | Version | Image-Tags |
|---|---|---|---|
| `main` | Release | `0.1.<build>-<datum>` | `<version>`, `latest`, `release` |
| `dev` | Nightly | `nightly-<build>-<datum>` | `<version>`, `nightly` |
| andere / lokal | Local | `local-<datum>` | – |

Major/Minor stehen in `Directory.Build.props`; die GitHub Action `.github/workflows/build.yml` baut, testet und veröffentlicht die Images (amd64 + arm64) nach `ghcr.io/real-ttx/matfig`. Die Version steht unten im Menü und führt zur *Über*-Seite.

## Logo

| Favicon (16–32 px) | App-Icon | Maskable (PWA) | Logo hell | Logo dunkel | Einfarbig |
|---|---|---|---|---|---|
| <img src="docs/logo/matfig-favicon.svg" width="32"> | <img src="docs/logo/matfig-mark.svg" width="64"> | <img src="docs/logo/matfig-maskable.svg" width="64"> | <img src="docs/logo/matfig-logo.svg" width="200"> | <img src="docs/logo/matfig-logo-dark.svg" width="200"> | <img src="docs/logo/matfig-mono.svg" width="64"> |

Eine ausgewählte Zeichenfläche mit vier Anfassern, darauf ein Vektorpfad mit Ankerpunkt, Griff und Bézierkurve – auf **Orchidee #8F3FBF** (weiße Schrift darauf: 5,8 : 1; Links im dunklen Design #D3A6F0).
