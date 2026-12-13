<div align="center">

<img src="docs/logo/matfig-mark.svg" width="96" alt="MatFig" />

# MatFig

**Der Raumplaner im Browser: Grundrisse in 2D zeichnen, mit einem Tipp in 3D ansehen, einrichten, durch die Wohnung gehen – und Skizzen von der KI in Pläne verwandeln lassen.**

Ein App-Container und PostgreSQL. Port **7053**.

</div>

![Eine eingerichtete Wohnung im 3D-Puppenhaus](docs/images/editor-3d.png)

---

## Auf einen Blick

**Zeichnen wie auf Papier (2D)**
- **Räume** als Rechteck oder frei als Vieleck – die **Wände entstehen gleich mit**, ohne doppelte Wände an gemeinsamen Seiten
- **Wände** einzeln und als Kette, mit **exakter Länge** (Zahl tippen + Enter), Ecken und T-Stöße sauber verschnitten; verschiebt man eine Wand, wachsen angrenzende Wände und Räume mit
- **Türen** (einflügelig, doppelt, Schiebetür, Durchgang) und **Fenster** (auch bodentief) gleiten an der Wand entlang, Anschlag und Öffnungsrichtung umschaltbar
- **Möbelkatalog** mit rund 50 Stücken in 8 Gruppen (Wohnen, Essen, Schlafen, Küche, Bad, Arbeiten, Deko, Bauteile): antippen und in den Plan tippen oder hineinziehen – in Wandnähe stellt sich ein Möbel mit dem Rücken an die Wand; drehen, skalieren, Farbe
- **Bodenbeläge** (Eiche, Nussbaum, Esche, Fischgrät, Fliesen, Naturstein, Beton, Teppich, Vinyl) und **Wandfarben** pro Raum; **Fläche und Umfang** jedes Raums, **Wohnfläche** (Balkon zu einem Viertel, wie die WoFlV)
- Ausrichten an Raster, Wandenden und 15°-Winkeln (Umschalt = frei), Maßlinien, Messen, **Rückgängig / Wiederholen**, Mehrfachauswahl, Tastenkürzel
- **Skizze unterlegen**: ein Foto oder Scan liegt halbtransparent unter dem Plan zum Nachzeichnen, mit einstellbarem Maßstab

**Umschalten auf 3D**
- **Puppenhaus**-Ansicht mit weichen Schatten, Tageslicht und **Tageszeit-Regler** (Morgen- und Abendsonne), echten Bodentexturen, Fensterglas, offenen Türen
- **Begehen** in Augenhöhe (WASD/Pfeiltasten, ziehen zum Umsehen, Joystick am Touchscreen, Kollision mit Wänden), **von oben**, **Wände absenken** für den Blick in die Räume
- Ein Klick auf ein Möbel in 3D wählt es aus – die Eigenschaften stehen rechts

**KI** (optional, eigene Verbindung oder MatAi)
- **Aus der Skizze**: Handzeichnung, Foto eines Plans oder Makler-Grundriss → Wände, Türen, Fenster, Räume; die Skizze bleibt zum Vergleich unter dem Plan
- **Einrichten**: einen Raum im gewünschten Stil möblieren lassen (Skandinavisch, Modern, Gemütlich …), mit Laufwegen, passenden Farben, Wandfarbe und Boden
- **Ändern per Wunsch**: „Mach das Bad 50 cm breiter und setz ein Fenster in die Küche“
- Jede Änderung der KI landet im **Journal** und lässt sich **rückgängig** machen (die neueste zuerst); „**Vollständige Anweisung anzeigen**“ zeigt genau den Text, der an das Modell geht

**Ergebnisse schön zeigen**
- **Bilder aus 3D** in hoher Auflösung (2400 × 1500) in die **Galerie** des Projekts oder direkt aufs Gerät; ein Bild wird zum **Titelbild**
- **Exposé** je Projekt: Titelbild, Kennzahlen, je Geschoss der Grundriss und das **Raumbuch** (Raum, Bodenbelag, Fläche, Umfang, Summe) – **druckfertig**
- Grundriss als **PNG** oder **SVG** mit Maßen und Flächen
- **Link zum Ansehen** (2D, 3D, Raumbuch, auf Wunsch die Bilder; nie die Adresse des Projekts, nie die Skizzen), **QR-Code**, Teilen-Menü des Geräts, **per E-Mail** über MatSMTP

**Projekte und Geschosse**
- Vorlagen: **leer**, **ein Raum**, eine eingerichtete **Beispielwohnung** (≈ 75 m²) oder **aus einer Skizze**
- Mehrere **Geschosse** (Ebene, Raumhöhe, Wandstärke); ein neues Obergeschoss kann die **Wände des Geschosses darunter** übernehmen
- **Speichern von selbst**, mit Revision: wurde dasselbe Geschoss woanders geändert (anderer Tab, anderes Gerät), fragt MatFig, welcher Stand bleibt

**Oberfläche**
- Ein ruhiger, heller Planer wie eine native App: schwebende Glas-Bedienelemente, große Ziele, Inspektor rechts – am **Smartphone** Werkzeuge unten und der Inspektor als **Bottom Sheet**
- **Deutsch und Englisch**, **hell / dunkel**; Design von [MatDesign](https://github.com/Real-TTX/MatDesign) (MatUi 0.14, Optik *airy*), der Planer als eigene Oberfläche darauf
- **PWA**: installierbar; ein geöffneter Plan **funktioniert offline weiter** – die Änderungen bleiben auf dem Gerät und werden gespeichert, sobald das Netz zurück ist
- **Deine Daten (DSGVO)**: alles als JSON herunterladen und das Konto endgültig löschen. Das erste Konto ist der Administrator

## Screenshots

| Planer 2D | Raum mit Bodenbelag und Wandfarbe |
|---|---|
| ![Der Planer mit der Beispielwohnung](docs/images/editor-2d.png) | ![Ein ausgewählter Raum im Inspektor](docs/images/room.png) |

| Möbelkatalog | Begehen in Augenhöhe |
|---|---|
| ![Der Möbelkatalog](docs/images/catalog.png) | ![Der Blick in Augenhöhe](docs/images/walk.png) |

| Exposé | Mit KI einrichten |
|---|---|
| ![Das Exposé eines Projekts](docs/images/overview.png) | ![Die KI richtet das Wohnzimmer ein](docs/images/ai-furnish.png) |

| Projekte | Geteilter Link (3D) |
|---|---|
| ![Die Projekte als Galerie](docs/images/projects.png) | ![Die Seite eines geteilten Projekts](docs/images/shared-3d.png) |

| Planer am Smartphone | Katalog am Smartphone | 3D am Smartphone | Dunkel |
|---|---|---|---|
| <img src="docs/images/phone-editor.png" width="200" alt="Der Planer auf dem Smartphone"> | <img src="docs/images/phone-catalog.png" width="200" alt="Der Katalog als Bottom Sheet"> | <img src="docs/images/phone-3d.png" width="200" alt="3D auf dem Smartphone"> | ![Der Planer im dunklen Design](docs/images/editor-dark.png) |

## Starten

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

Ein Stack je Datei (`matfig`, `matfig-dev`, `matfig-local`); Volumes je Stack: `web-data` (Schlüssel der Sitzungen, verschlüsselte KI-Schlüssel und -Anmeldungen) und `db-data` (PostgreSQL 17), bei dev/local zusätzlich `pgadmin-data`. Die Compose-Dateien brauchen **keine** Variablen. Für den Betrieb im Internet das Datenbank-Passwort ändern und einen TLS-Proxy (Caddy, Traefik) davorsetzen, der `X-Forwarded-Proto` / `X-Forwarded-Host` setzt.

### KI einrichten

*Administration → KI → Profile*: beliebig viele benannte Verbindungen, genau eine ist aktiv.

- **API (OpenAI-kompatibel)**: OpenAI, **Mistral (EU)**, OpenRouter (auch kostenlose Modelle), DeepSeek oder ein eigener Server – Vorlage wählen, Schlüssel eintragen, „Modelle laden“. Für **Skizzen** braucht es ein Modell, das **Bilder** sieht.
- **ChatGPT-Konto**: Anmeldung per **Code** wie bei Codex (Adresse öffnen, anmelden, Code eingeben); der Zugang erneuert sich selbst.
- Ohne eigenes Profil nutzt MatFig **MatAi** über Mattiverse (`ai.openai`), falls verbunden – für Skizzen das virtuelle Modell `vision`.

Schlüssel und Anmeldungen liegen **nur verschlüsselt im Datenvolume**, nie in der Datenbank, einem Backup oder einer Seite. Die Anweisung an die KI hat Schichten: Vorgabe des Betreibers (`MATFIG_AI_OPERATOR`) plus Ergänzung je Aktion → Grundanweisung der Seite (leer = eingebauter Text) → fester Teil (Format, Katalog, Regeln) → die Lage (Geschoss, Plan, Raum, Wunsch). Name, Beschreibung und Adresse eines Projekts gehen **nur mit Schalter** an das Modell. Grenzen pro Person und Tag/Monat, für alle im Monat und pro Adresse und Minute (gespeichert wird nur ein täglich wechselnder Hash der Adresse). Bei Anbietern außerhalb der EU gehört die Übermittlung in die Datenschutzerklärung.

### Einstellungen (Umgebung)

Keine davon ist nötig; ohne sie läuft MatFig allein mit eigenen Konten, ohne E-Mails und mit der KI aus den eigenen Profilen. Mattiverse setzt sie, wenn es MatFig installiert.

| Variable | Bedeutung |
|---|---|
| `ConnectionStrings__Default` | Verbindung zu PostgreSQL (Standard im Image: `Host=db;Database=matfig;Username=matfig;Password=matfig`) |
| `MATFIG_ADMIN_PASSWORD` | Installation ohne Einrichten: solange es keinen Benutzer gibt, wird beim Start der Administrator `admin@matfig.local` mit diesem Passwort angelegt |
| `MATFIG_AI_OPERATOR` | Vorgabe des Betreibers an die KI (die äußerste Schicht der Anweisung) |
| `MAT_API_KEY` | Schlüssel für die Plattform-API `/api/*` (Header `X-Api-Key`) |
| `MAT_PUBLIC_URL` | öffentliche Adresse (für die Links, den QR-Code und die E-Mails); solange sie gesetzt ist, steht sie auf *Administration → System* fest |
| `MAT_FRAME_ANCESTORS` | Adressen, die MatFig in einem Frame zeigen dürfen (Mattiverse), durch Leerzeichen getrennt |
| `MATIDENTITY_AUTHORITY`, `MATIDENTITY_CLIENT_ID`, `MATIDENTITY_CLIENT_SECRET`, `MATIDENTITY_INTERNAL_URL` | Anmeldung über MatIdentity |
| `MATSMTP_HOST`, `MATSMTP_PORT`, `MATSMTP_USERNAME`, `MATSMTP_PASSWORD`, `MATSMTP_FROM`, `MATSMTP_TLS` | E-Mails über MatSMTP (ein Projekt per Mail teilen) |
| `MATAI_URL`, `MATAI_KEY`, `MATAI_MODEL` | die KI über MatAi, wenn kein eigenes Profil eingerichtet ist |

## Plattform (Mattiverse, MatIdentity, MatSMTP, MatAi)

MatFig erfüllt den Plattform-Vertrag 2 der Mat-Apps ([MatDesign `docs/PLATFORM.md`](https://github.com/Real-TTX/MatDesign/blob/main/docs/PLATFORM.md), das App-Modell in `docs/APP-MODEL.md`; Paket MatPlatform 2.5.0 in `src/MatFig/MatPlatform`, eine Kopie).

| Endpunkt | Inhalt | Zugriff |
|---|---|---|
| `GET /api` | Beschreibung: Seiten *Übersicht* und *Einstellungen*, Kacheln, Felder, Schaltflächen, Rollen `admin`/`user`, was MatFig nutzt (`consumes`) und einem Home-Screen hinzufügt (`contributes`) | anonym |
| `GET /api/health` | `ok` / `degraded` (kein aktiver Administrator) / `down` (Datenbank weg) | anonym |
| `GET /api/state[/{key}]` | Kacheln: aktive Benutzer, Projekte, Geschosse, Bilder aus 3D, geändert in 7 Tagen, KI-Läufe im Monat, Registrierung, letzte Änderung | Schlüssel oder Token |
| `GET`/`PUT /api/configure` | Registrierung offen, öffentliche Adresse (fest, solange `MAT_PUBLIC_URL` gesetzt ist) | Schlüssel oder Token |
| `POST /api/actions/cleanUp` | beendete Sitzungen und vor über 30 Tagen gelöschte Projekte endgültig entfernen | Schlüssel oder Token |
| `GET /api/connections` | dasselbe wie die Seite *Verbindungen*, als JSON | Schlüssel oder Token |

**Was MatFig nutzt** – alles optional: `identity.oidc` (Anmeldung über **MatIdentity**: OpenID Connect mit PKCE, Back-Channel-Logout; lokale Anmeldung unter `/Account/Login?local=1`), `mail.smtp` (Projekt per Mail über **MatSMTP**) und `ai.openai` (die KI über **MatAi**, wenn kein eigenes Profil aktiv ist). *Administration → Verbindungen* zeigt, was verbunden ist.

**Was MatFig einem Home-Screen hinzufügt**: das Symbol **MatFig** (`/Projects`) mit *Neues Projekt*, *Aus Skizze (KI)* und *Alle Projekte*; für Administratoren die Widgets **Projekte** und **Aktive Benutzer**.

## Entwicklung

- .NET 10, ASP.NET Core **Razor Pages**, EF Core + **PostgreSQL**, MatUi-Toolkit von MatDesign (kopiert nach `wwwroot/matui`), **three.js** 0.187 (kopiert nach `wwwroot/lib/three`), eigenes JavaScript als ES-Module ohne Build-Schritt, QR-Codes mit QRCoder
- Der Plan eines Geschosses ist **ein JSON-Dokument** ([docs/PLAN-FORMAT.md](docs/PLAN-FORMAT.md)), das der Server bei jedem Speichern prüft (`PlanContent`: Erlaubt-Listen, Wertebereiche, Bezüge); der Editor ist in [docs/EDITOR.md](docs/EDITOR.md) beschrieben
- Geschäftslogik in statischen Klassen mit Rechteprüfung in jeder Funktion (`Services/Projects`, `Services/Plans`, `Services/Ai`, `Services/Accounts`); keine Datenbankabfragen in Seiten
- `dotnet build MatFig.slnx`, `dotnet test` – mit `MATFIG_TEST_DB` (z. B. `Host=localhost;Port=7063;Username=matfig;Password=matfig;Database=postgres`) laufen auch die Datenbank-Tests, jeder in einer eigenen Datenbank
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

Ein Grundriss von oben – Außenwände, eine Innenwand, die offene Tür mit ihrem Schwung und ein Fenster – auf **Walnuss #8B5E3C** (weiße Schrift darauf: 5,6 : 1; die nächste App-Farbe, MatGits Bronze, liegt 0,56 entfernt). Das Favicon lässt Schwung, Fenster und Bodentöne weg, damit es bei 16 px lesbar bleibt.
