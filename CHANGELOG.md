# Changelog

Alle wichtigen Änderungen an diesem Projekt. Format nach
[Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionierung nach
[Semantic Versioning](https://semver.org/lang/de/).

## [Unreleased]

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
