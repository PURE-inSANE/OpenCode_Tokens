# Changelog

Alle wichtigen Änderungen an diesem Projekt. Format nach
[Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionierung nach
[Semantic Versioning](https://semver.org/lang/de/).

## [Unreleased]

### Hinzugefügt

- Modellfilter (`model`/`TOKEN_USAGE_MODEL`, `tokens model:<id>`): exakter,
  case-insensitiver Vergleich gegen `model.id` oder `providerID/id`; im
  Desktop-Panel als Auswahlfeld, im TUI als Argument.
- Untersitzungen (`includeChildren`/`TOKEN_USAGE_CHILDREN`, `tokens sub`):
  rekursive Einbeziehung aller Sessions unter `session_v2.parent_id`, im Panel
  per Checkbox (Default an).
- RPC `TokenUsage.models` liefert die in der Session (optional inkl.
  Untersitzungen) vorkommenden Modelle.
- Kopfzeilen `Modell:` und `Sitzungen:`; Hinweis `Keine Daten für Modell <x>`,
  wenn der Filter nichts findet.

### Geändert

- Token-Summen, `CR%` und `tok/s` kommen aus den einbezogenen Nachrichten statt
  aus den Session-Spalten; bei Modellfilter entfällt die exakte Session-Kostenangabe.
- Zeitkennzahlen je Session geclamped; `Aktivzeit` ist mit Untersitzungen eine
  Obergrenze (parallele Kind-Sessions).
- Paritätstest deckt zusätzlich Modellfilter und Untersitzungen ab.

## [0.2.1] - 2026-12-03

### Geändert

- Projekt nach `C:\OpenCode\Public_Projects\OpenCode_Token-usage` verschoben.
- Python-Fallback in `bin/` gebündelt.
- GitHub-Metadaten und Installationsanleitung in den READMEs ergänzt.
- Screenshot des Desktop-Panels hinzugefügt.
- GitHub-Actions auf v5 aktualisiert.

### Hinzugefügt

- Paritätstest-Suite (`npm test`).
- CI über GitHub Actions, inklusive SKIP ohne Sessions/DB.
- `typescript` als devDependency.

## [0.2.0] - 2026-12-03

### Hinzugefügt

- Desktop-Panel `/tokens` mit echten HTML-Tabellen (fette Kopfzeilen, rechtsbündige Zahlen, Refresh-Button).
- Vergleichs-Panels über `/tokens neu` mit eigenem, zeitgestempeltem Report.
- Argumente `/tokens 1..10` (Zeilen pro Tabelle) und `/tokens ?` (Hilfe); ungültige Argumente erreichen nie das Modell.
- TUI-Dialog mit Scrolltasten `j`/`k`, `Space`/`b`, `g`/`G`, `Esc`.
- Datenquellen-Kette DB → API → Python-Skript, Datenbank schreibgeschützt.
- Labels, Zahlen und Datumsformate auf Deutsch und Englisch umschaltbar.
- Spalten `tok/s` (Durchsatz) und `≈ Kosten` (geschätzt).
- Dokumentation in Deutsch (`README.de.md`), Englisch (`README.md`) und Französisch (`README.fr.md`).

## [0.1.0] - 2026-12-03

### Hinzugefügt

- Erste interne Fassung: Panel, TUI-Dialog und Fallback-Kette (nicht separat veröffentlicht).
