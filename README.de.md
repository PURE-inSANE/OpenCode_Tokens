# opencode-token-usage

[English](README.md) · [Deutsch](README.de.md) · [Français](README.fr.md)

Token-, Zeit- und Kostenreport für die aktuelle OpenCode-Session – als natives
HTML-Panel in OpenCode Desktop oder als Dialog im Terminal-Client. Alles läuft
lokal: Es wird kein Prompt gesendet und kein Modell-Turn erzeugt.

## Funktionen

- **Desktop-Panel** – `/tokens` öffnet `Token-Verbrauch` mit HTML-Tabellen, fetten Kopfzeilen, rechtsbündigen Zahlen und Refresh-Button.
- **Vergleichs-Panels** – `/tokens neu` (oder `new`) öffnet ein zusätzliches Panel mit
  Zeitstempel; jedes Panel lädt seinen eigenen Report, sodass zwei Stände nebeneinander
  verglichen werden können.
- **TUI-Dialog** – `/tokens` öffnet einen großen, zentrierten Dialog mit
  Markdown-Ausgabe. `tokens 5` setzt die Zeilen pro Tabelle (1–10), `tokens ?`
  zeigt die Hilfe; ungültige Argumente zeigen nur die Hilfe und erreichen nie das
  Modell. Lange Reports scrollen im Dialog mit `↑`/`↓` oder `j`/`k` (eine
  Zeile), `Leertaste`/`b` (eine Seite) und `Pos1`/`Ende` oder `g`/`G`
  (Anfang/Ende); `Esc` schließt ihn. `PgUp`/`PgDn` werden nicht verwendet, weil
  der TUI-Host sie abfängt und den Dialog schließt. `/usage` wird bewusst nicht
  registriert – der Name gehört dem eingebauten OpenCode-Befehl. Builds ohne
  JSX-Dialog fallen auf `dialog.alert` zurück.
- **Keine Text-Befehle** – der Report läuft ausschließlich über das Desktop-Panel
  und die RPC `TokenUsage.report`. `/tokens-text` und `/usage-text` sind nicht
  registriert, weil sie synthetische Session-Nachrichten erzeugen würden.
- **Modellfilter** – das Panel hat ein Auswahlfeld (`Alle Modelle` plus die in der
  Session vorkommenden Modelle); `tokens model:<id>` filtert im TUI auf ein Modell
  (`id` oder `providerID/id`, exakt, Groß-/Kleinschreibung egal).
- **Untersitzungen** – Checkbox im Panel (Default an) bzw. `tokens sub` im TUI:
  einbezogen werden alle Sessions, die über `parent_id` unter der aktuellen hängen.
- **SQLite zuerst** – der Report kommt schreibgeschützt aus der lokalen OpenCode-Datenbank; Client-API und Python-Skript sind nur Fallbacks.
- **Deutsch/Englisch** – Beschriftungen, Zahlen und Datum folgen der gewählten Locale.

![Token usage panel](docs/screenshots/OpenCode_Token-usage_Panel_DE.png)

*Desktop-Panel (`/tokens`) mit Kennzahlen je Antwort, je Runde und für die Sitzung.*
![Token usage panel in the terminal](docs/screenshots/OpenCode_Token-usage_TUI-Panel_DE.png)

*Terminal-Client (`/tokens`) mit scrollbarem Report.*

## Voraussetzungen

- OpenCode Desktop 2.4+ für Panel und GUI-Commands oder der Terminal-Client für den
  TUI-Dialog. Der Server-Part läuft in beiden.
- Ein SQLite-Backend der Laufzeit: `bun:sqlite` unter Bun, sonst `node:sqlite` (Node >= 22).
- Die lokale Datenbank unter `~/.local/share/opencode/opencode.db` (Windows:
  `C:\Users\du\.local\share\opencode\opencode.db`), geöffnet im Read-only-Modus.
- **Python ist nicht nötig.** Python 3 und das mitgelieferte `bin/token_usage.py` im
  Plugin-Verzeichnis sind nur der letzte Fallback.

## Installation

Das Plugin ist ein Paketverzeichnis, zum Beispiel:

```text
C:\OpenCode\Public_Projects\OpenCode_Token-usage
```

Für Optionen registriere es explizit in `opencode.jsonc`; Einträge dürfen Objekte
mit `options` sein:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "C:\\OpenCode\\Public_Projects\\OpenCode_Token-usage",
      "options": { "answers": 3 }
    }
  ]
}
```

Windows-Pfade verwenden doppelte Backslashes; relative Pfade werden ab der
Konfigurationsdatei aufgelöst. Dieselben Optionen gelten für Server- und GUI-Part.
Der Python-Fallback liegt im Projekt unter `bin/token_usage.py` und wird relativ zum
Plugin-Verzeichnis aufgelöst; `TOKEN_USAGE_SCRIPT` überschreibt den Pfad.

### Nutzung von GitHub

Das npm-Paket ist noch nicht veröffentlicht. Klone stattdessen das Repository in einen
beliebigen Ordner:

```bash
git clone https://github.com/PURE-inSANE/OpenCode_Tokens.git
cd OpenCode_Tokens
npm install
npm run build
```

Dann referenziere den Ordner in `opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "file:///C:/OpenCode/Public_Projects/OpenCode_Token-usage",
      "options": { "answers": 3 }
    }
  ]
}
```

Der Pfad muss absolut sein und auf den Plugin-Ordner zeigen; der Ordner muss das gebaute
GUI-Bundle `dist/gui-experimental.cjs` enthalten (entsteht durch `npm run build`).

Nur für den Terminal-Client werden TUI-Plugins in `cli.json` konfiguriert:

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": ["C:\\OpenCode\\Public_Projects\\OpenCode_Token-usage"]
}
```

Starte OpenCode nach Konfigurationsänderungen neu; überwachte Konfigurationen werden automatisch neu geladen.

## Nutzung

| Befehl | Wirkung |
| --- | --- |
| `/tokens` | Hauptreport öffnen oder aktualisieren |
| `/tokens neu` / `/tokens new` | Zusätzliches Panel mit Zeitstempel (Desktop) |
| `/tokens 1` bis `/tokens 10` | Zeilen pro Tabelle (Desktop-Panel und TUI-Dialog) |
| `/tokens model:<id>` | Nur dieses Modell (`id` oder `providerID/id`, exakt); ohne Wert wieder alle |
| `/tokens sub` | Untersitzungen ein-/ausschalten (mit Zahl und Modell kombinierbar) |
| `/tokens ?` / `/tokens help` | Hilfe-Dialog, kein Panel/RPC-Aufruf und kein Modell-Turn (Desktop und TUI) |

Der Eintrag in der Befehlspalette heißt **Token-Verbrauch anzeigen** (Gruppe
`Token`). Der TUI-Befehl registriert nur `/tokens`: `/usage` ist von OpenCode
selbst belegt, deshalb gibt es keinen Kurz-Alias. Im Terminal-Client stammt die
Session aus `OPENCODE_SESSION_ID`, sonst aus der zuletzt aktualisierten Zeile von
`session_v2`; GUI-Panels nutzen die aktive Session.

Der Report läuft ausschließlich über das Desktop-Panel und die RPC
`TokenUsage.report`. Es gibt keine synthetischen Text-Befehle.

## Optionen und Umgebung

Optionen im Plugin-Eintrag von `opencode.jsonc`:

| Option | Standard | Bedeutung |
| --- | --- | --- |
| `answers` | `3` | Zeilen in „Letzte Antworten“ und „Letzte Runden“; geklemmt auf 1–10 |
| `locale` | `de` | Sprache und Zahlenformat (`de`/`en`); das GUI nutzt ohne Angabe den Sprachteil aus `navigator.language` |

Umgebungsvariablen:

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `OPENCODE_DB` | `~/.local/share/opencode/opencode.db` | Pfad zur SQLite-Datenbank (TUI und Server-Part) |
| `TOKEN_USAGE_LOCALE` | `de` | Sprache/Zahlenformat des Python-Reports |
| `TOKEN_USAGE_ANSWERS` | `3` | Zeilen für „Letzte Antworten“/„Letzte Runden“ (1–10), Python-Pfad |
| `TOKEN_USAGE_MODEL` | nicht gesetzt | Modellfilter des Python-Reports (exakt, `id` oder `providerID/id`) |
| `TOKEN_USAGE_CHILDREN` | `0` | `1` bezieht Untersitzungen in den Python-Report ein |
| `TOKEN_USAGE_PRICE` | nicht gesetzt | JSON-Preise in USD pro 1M Tokens für `≈ Kosten`, nur Python-Pfad |

Reihenfolge: RPC-Eingabe, dann Plugin-Optionen, dann Umgebung. Der Python-Fallback akzeptiert zusätzlich `TOKEN_USAGE_PYTHON` und `TOKEN_USAGE_SCRIPT`.

```powershell
$env:OPENCODE_DB = "D:\opencode\opencode.db"
$env:TOKEN_USAGE_LOCALE = "en"
$env:TOKEN_USAGE_PRICE = '{"input":0.27,"output":1.1,"cacheRead":0.07,"cacheWrite":0.27}'
```

## Aufbau des Reports

Der Report beginnt mit `Sitzung: Titel (ID)` (Sitzung = Session), `Stand: Datum Uhrzeit` und
`Modell: <Filter oder alle>`. Sind Untersitzungen einbezogen, folgt `Sitzungen: <n>
(inkl. Untersitzungen)`; findet der Filter keine Assistant-Nachricht, zusätzlich `Keine
Daten für Modell <x>` bei sonst leeren Tabellen.

### Letzte Antworten

Neueste zuerst, begrenzt auf `answers` Zeilen. Alle begrenzten
Assistant-Nachrichten im Session-Fenster erscheinen, also auch die noch laufende
Nachricht (ohne `completed`) und Tool-only-Schritte.

| Spalte | Bedeutung |
| --- | --- |
| `Zeit` | Startzeit der Antwort (`HH:MM:SS`) |
| `Dauer` | Ende minus Start |
| `bis 1. Token` | Start bis zum ersten gestreamten Token, `-` wenn unbekannt |
| `Input`, `Cache-Read`, `Reasoning`, `Output` | Token-Zahlen der Nachricht |
| `tok/s` | Output / (Ende − erster Token) in Sekunden, eine Dezimale; `-` bei unter 200 ms Generierungszeit oder fehlendem ersten Token/Ende |
| `CR%` | Cache-Read / (Input + Cache-Read), eine Dezimale |
| `Cache-Write` | Zusatzspalte nur, wenn ein angezeigter Wert größer als 0 ist |

Unter der Tabelle zeigt `max · ...` die längste Antwort der **gesamten Sitzung**, nicht nur der angezeigten Zeilen.

### Letzte Runden

Eine Runde (Turn) beginnt mit einer User-Nachricht und endet mit der letzten
Assistant-Antwort vor der nächsten User-Nachricht. Die Tabelle zeigt die letzten
`answers` Runden mit denselben Token-Spalten, summiert über alle
Assistant-Nachrichten der Runde; die laufende Runde mit der noch streamenden
Nachricht ist enthalten. Plus:

- `≈ Kosten` – Schätzung in USD mit vier Dezimalen (`≈ 0,0760`) aus den Tokens der Runde und dem Modellpreis; `-`, wenn Modell oder Preise unbekannt sind bzw. ein Modellfilter aktiv ist. Mit Untersitzungen gilt der Preis des Eltern-Modells.
- `tok/s` – Output aller Assistant-Nachrichten der Runde / Dauer der Runde (ab 200 ms), eine Dezimale; `-` bei Dauer unter 200 ms oder Output 0.
- `max · ...` – wieder die längste Runde der gesamten Sitzung; der Absatz enthält dieselben Spalten inklusive `tok/s`.

### Sitzung

`Dauer`, `Aktivzeit` (Compute), `Wartezeit` (Idle), `Aktivanteil`, `Antworten`, `Ø Antwort`, danach die
Token-Summen als Tabelle mit Label-Spalte: die Zeile `Summe` (`Input`, `Cache-Read`, `Reasoning`,
`Output`, `CR%`, `Kosten`) und die Zeile `tok/s` mit denselben Spalten. `Kosten` ist der exakte Wert
der Eltern-Sitzung in USD aus dem Datensatz der Sitzung, nicht die Schätzung – bei aktivem
Modellfilter entfällt er (`-`), weil er nicht zum Filter gehört. Die `tok/s`-Zeile zeigt Raten
über die Summen: `Input`/`Cache-Read` als Σ Tokens / Σ (`bis 1. Token` − Start), `Reasoning`/`Output`
als Σ Tokens / Σ (Ende − erster Token); `-` ohne Zeitbasis oder bei weniger als 200 ms Zeitbasis.
Werte ab 100 stehen ohne Dezimale, kleinere mit einer (`4.949`, `46,7`); `CR%` und `Kosten` bleiben in
dieser Zeile leer. `Aktivzeit` ist die Vereinigung aller Antwort-Spannen (begrenzt auf die Wall-Zeit),
`Wartezeit = Wall - Aktivzeit`, `Aktivanteil` höchstens 100 %. `Antworten` zählt alle
begrenzten Antwort-Spannen im Session-Fenster (Tool-only-Schritte und die laufende Antwort
eingeschlossen); `Ø Antwort` teilt die Summe aller begrenzten Antwort-Spannen durch diese
Anzahl, während `Aktivzeit` und `Wartezeit` dieselben begrenzten Spannen nutzen.

Die Token-Summen kommen aus den einbezogenen (und ggf. gefilterten) Assistant-Nachrichten. Mit
Untersitzungen werden die Spannen je Session auf deren eigenes Fenster
(`time_created`..`time_idle|time_updated`) begrenzt; `Dauer` ist das Fenster der Eltern-Session,
`Aktivzeit` die Summe der Vereinigungen je Session. Kind-Sessions können parallel laufen,
`Aktivzeit` ist daher eine Obergrenze der Eltern-Wartezeit (die Summe kann die Eltern-Dauer
überschreiten, `Wartezeit` bleibt aber mindestens 0).

Am Report-Ende stehen drei Fußnoten, eine pro Zeile: `tok/s` (Prefill- versus Generierungszeit),
`CR%` (Cache-Read / (Input + Cache-Read)) und `≈ Kosten` (Schätzung aus Tokens × Modellpreis in USD
pro 1 Mio, `-` ohne Preis). Der Kosten-Hinweis erscheint nur, wenn mindestens eine Turn-Zeile Kosten
zeigt.

## Datenquellen und Reihenfolge

Der Server-Part liefert den ersten nicht leeren Report:

1. **SQLite direkt** (`src/report-db.ts`) – `bun:sqlite`, wenn verfügbar, sonst
   `node:sqlite` (Node >= 22). Das Backend wird pro Prozess einmal erkannt und
   gecacht; die Datenbank wird schreibgeschützt geöffnet und im `finally` geschlossen.
2. **Client-API** (`src/report.ts`) – `session.get` für Session-Summen und
   `session.context` für Nachrichten. `/context` liefert nur den aktiven Kontext („alle
   Nachrichten seit der letzten Kompaktion“). Nach einer Kompaktion fehlen ältere
   Antworten, daher können `Antworten` und die `Aktivzeit` kleiner ausfallen als im
   SQLite- oder Python-Report; die Session-Summen aus `session.get` bleiben unberührt.
3. **Python** (`bin/token_usage.py` im Plugin-Verzeichnis) – letzter Fallback mit 15 s
   Timeout und UTF-8-Ausgabe. Nur wenn alle drei Wege scheitern, enthält die Antwort
   einen Quellenhinweis.

Der TUI-Part liest SQLite direkt (`buildDbReport`) und startet keinen Unterprozess; das GUI-Panel nutzt über `TokenUsage.report` dieselbe Reihenfolge.

## Entwicklung

```bash
npm install
npm run build
```

`npm run build` erzeugt `dist/gui-experimental.cjs`. Nach jeder Änderung an
`src/gui.tsx` neu bauen; Desktop lädt die neue Datei nach dem Rebuild. Typecheck (zwei
Befehle, weil GUI und TUI unterschiedliche JSX-Runtimes nutzen):

```bash
npx tsc --noEmit --skipLibCheck --allowImportingTsExtensions --module esnext --moduleResolution bundler --target es2022 --jsx preserve --jsxImportSource solid-js --types node index.ts src/gui.tsx src/rpc.ts src/render.ts src/report.ts src/report-db.ts
npx tsc --noEmit --skipLibCheck --allowImportingTsExtensions --module esnext --moduleResolution bundler --target es2022 --jsx preserve --jsxImportSource @opentui/solid --types node tui.tsx
```

`npm test` startet den Paritätstest in `test/parity.mjs`: echte Sessions werden
über die TypeScript-DB-Engine (`src/report-db.ts`) und über den Python-Fallback
(`bin/token_usage.py` im Projekt) mit identischer Umgebung gerendert; die
Markdown-Ausgabe wird für beide Locales (`de`, `en`) und `TOKEN_USAGE_ANSWERS`
1 und 3 sowie je Session mit Untersitzungen (`TOKEN_USAGE_CHILDREN=1`) und
einem Modellfilter (`TOKEN_USAGE_MODEL`) verglichen. Abweichungen werden als Diff
ausgegeben und lassen den Befehl fehlschlagen (Exitcode 1); `children`-Fälle
eines noch laufenden Session-Baums werden als `SKIP` gemeldet.

Voraussetzungen: Node >= 22.6 (Type-Stripping). Python ist optional - fehlt
`python` oder das Skript, werden die Vergleiche als `SKIP` gemeldet statt als
Fehlschlag. Die Sessions stammen aus `test/parity.sessions.json`,
`PARITY_SESSIONS` (kommagetrennt) oder den zwei zuletzt aktualisierten Sessions
mit mindestens fünf Assistant-Nachrichten. Die Datenbank wird über `OPENCODE_DB`
bzw. `~/.local/share/opencode/opencode.db` gelesen; `PARITY_PYTHON` /
`PARITY_PYTHON_SCRIPT` überschreiben Interpreter bzw. Skriptpfad.

## Veröffentlichen

```bash
npm pack
npm publish
```

Das Paket exportiert `.` (Server-Einstieg `index.ts`), `./tui` (`tui.tsx`), `./rpc`
(`src/rpc.ts`) und `./gui-experimental` (`dist/gui-experimental.cjs`).
`@opencode/plugin`, `@opentui/core`, `@opentui/solid` und `solid-js` sind
Peer-Dependencies und werden von OpenCode bereitgestellt. Vor dem Packen
`npm run build` ausführen, damit das GUI-Bundle enthalten ist. Aktuelle Version:
`0.2.0`; als `opencode-token-usage@0.2.0` pinnen oder einen Bereich verwenden. Nach
dem Veröffentlichen genügt der Paketname:

```jsonc
{ "plugins": ["opencode-token-usage"] }
```

## Continuous Integration

`.github/workflows/ci.yml` ist für GitHub Actions gedacht: Bei jedem Push und Pull
Request wird auf Node 22 und 24 mit `npm ci` installiert, danach laufen der
TypeScript-Typecheck, `npm run build`, `npm pack --dry-run` und `npm test`. Die
Paritätssuite überspringt sich selbst, wenn Python oder die Session-Datenbank fehlt.

Das kanonische Repository ist der Forgejo-Mirror unter
`https://jacs-nas.synology.me:8443/OpenCode/opencode-token-usage`; Forgejo
ignoriert den Workflow, bis dort ein Runner verfügbar ist.

## Fehlerbehebung

- **Panel oder Hilfe bleibt leer** – Desktop 2.4+ verwenden, Server-Part prüfen, dann **Settings → Extensions → Plugins** öffnen und neu laden oder Desktop neu starten. Der Hilfe-Dialog braucht den Dialog-Frame der App; rohe HTML-Dialoge bleiben leer.
- **„Keine Session gefunden“** – `OPENCODE_SESSION_ID` ist nicht gesetzt und die
  Datenbank enthält noch keine Session. Session öffnen oder anlegen bzw. die ID
  übergeben. Die Meldung nennt den Pfad.
- **Datenbank fehlt** – `~/.local/share/opencode/opencode.db` prüfen oder
  `OPENCODE_DB` setzen. Der Report nennt den versuchten Pfad.
- **Falsches Zahlen- oder Datumsformat** – `locale` (`de`/`en`) oder
  `TOKEN_USAGE_LOCALE` setzen. Deutsch nutzt `1.234,5` und `DD.MM.YYYY`, Englisch
  `1,234.5` und `MM/DD/YYYY`.
- **Kosten sind 0 oder `-`** – freie Modelle haben Null-Tarife, daher bleibt
  `≈ Kosten` bei `-` und die exakten Kosten der Sitzung sind `0,0000 USD`. Unbekannte
  Modelle oder fehlende Preise zeigen ebenfalls `-`.
