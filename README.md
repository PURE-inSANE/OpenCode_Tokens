# opencode-token-usage

[English](README.md) · [Deutsch](README.de.md) · [Français](README.fr.md)

Token, time and cost report for the current OpenCode session, available as a native
HTML panel in OpenCode Desktop or a dialog in the terminal client. Everything runs
locally: no prompt is sent, no model turn is created.

## Features

- **Desktop panel** – `/tokens` opens the `Token-Verbrauch` panel with real HTML tables, bold headers, right-aligned numbers and a refresh button.
- **Comparison panels** – `/tokens neu` (or `new`) opens a timestamped second panel;
  each panel loads its own report, so two states can be compared side by side.
- **TUI dialog** – `/tokens` opens a large centered dialog with Markdown
  output. `tokens 5` sets the rows per table (1–10), `tokens ?` shows the help;
  invalid arguments only show the help and never reach the model. Long reports
  scroll inside the dialog with `↑`/`↓` or `j`/`k` (one line), `Space`/`b`
  (one page) and `Home`/`End` or `g`/`G` (start/end); `Esc` closes it.
  `PgUp`/`PgDn` are not used because the TUI host intercepts them and closes the
  dialog. `/usage` is deliberately not registered, because that name belongs to
  the built-in OpenCode command. Builds without a JSX dialog fall back to
  `dialog.alert`.
- **No text commands** – the report is delivered only through the Desktop panel
  and the `TokenUsage.report` RPC. `/tokens-text` and `/usage-text` are not
  registered, because they would create synthetic session messages.
- **Model filter** – the panel offers a dropdown (`All models` plus the models that
  occur in the session); `tokens model:<id>` filters the TUI to one model (`id` or
  `providerID/id`, exact, case-insensitive).
- **Sub-sessions** – checkbox in the panel (on by default) or `tokens sub` in the
  TUI: includes every session attached below the current one via `parent_id`.
- **SQLite first** – the report is computed read-only from the local OpenCode
  database; the client API and a Python script are fallbacks only.
- **German/English** – labels, numbers and dates follow the selected locale.

![Token usage panel](docs/screenshots/OpenCode_Token-usage_Panel_DE.png)

*Desktop panel (`/tokens`) with per-answer, per-turn and session metrics.*
![Token usage panel in the terminal](docs/screenshots/OpenCode_Token-usage_TUI-Panel_DE.png)

*Terminal client (`/tokens`) with scrollable report.*

## Requirements

- OpenCode Desktop 2.4+ for the panel and GUI commands, or the terminal client for
  the TUI dialog. The server part runs in both.
- A runtime SQLite backend: `bun:sqlite` under Bun, otherwise `node:sqlite` (Node >= 22).
- The local database at `~/.local/share/opencode/opencode.db` (Windows:
  `C:\Users\you\.local\share\opencode\opencode.db`), opened read-only.
- **No Python installation is required.** Python 3 and the bundled
  `bin/token_usage.py` inside the plugin directory are only the last fallback.

## Installation

The plugin is a package directory, for example:

```text
C:\OpenCode\Public_Projects\OpenCode_Token-usage
```

Register it explicitly in `opencode.jsonc`; entries can be objects with `options`:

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

Windows paths use doubled backslashes; relative paths resolve from the config file.
The same options apply to the server part and the GUI part. The Python fallback
lives in the project at `bin/token_usage.py` and is resolved relative to the
plugin directory; `TOKEN_USAGE_SCRIPT` overrides it.

### Using it from GitHub

The npm package is not published yet. Clone the repository into any folder instead:

```bash
git clone https://github.com/PURE-inSANE/OpenCode_Tokens.git
cd OpenCode_Tokens
npm install
npm run build
```

Then reference that folder in `opencode.jsonc`:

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

The path must be absolute and point to the plugin folder; it has to contain the
built GUI bundle `dist/gui-experimental.cjs` (created by `npm run build`).

For the terminal client only, TUI plugins are configured in `cli.json`:

```json
{
  "$schema": "https://opencode.ai/v2/cli.json",
  "plugins": ["C:\\OpenCode\\Public_Projects\\OpenCode_Token-usage"]
}
```

Restart OpenCode after changing configuration; a config under a watched directory is
reloaded automatically.

## Usage

| Command | Effect |
| --- | --- |
| `/tokens` | Open or refresh the main report |
| `/tokens neu` / `/tokens new` | Additional panel with a timestamp (Desktop) |
| `/tokens 1` to `/tokens 10` | Rows per table (Desktop panel and TUI dialog) |
| `/tokens model:<id>` | Only this model (`id` or `providerID/id`, exact); empty value shows all again |
| `/tokens sub` | Toggle sub-sessions (combinable with a row count and a model) |
| `/tokens ?` / `/tokens help` | Help dialog, no panel/RPC call and no model turn (Desktop and TUI) |

The command palette entry is **Token-Verbrauch anzeigen** (group `Token`). The TUI
command registers only `/tokens`: `/usage` is reserved by OpenCode itself, so no
short alias is offered. In the terminal client the session comes from
`OPENCODE_SESSION_ID`, otherwise the most recently updated row of `session_v2` is
used. GUI panels use the active session.

The report is delivered exclusively through the Desktop panel and the
`TokenUsage.report` RPC. No synthetic text commands are registered.

## Options and environment

Options in the `opencode.jsonc` plugin entry:

| Option | Default | Meaning |
| --- | --- | --- |
| `answers` | `3` | Rows in "Last answers" and "Last turns"; clamped to 1–10 |
| `locale` | `de` | Language and number format (`de`/`en`); the GUI uses the language part of `navigator.language` when unset |

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `OPENCODE_DB` | `~/.local/share/opencode/opencode.db` | Path to the SQLite database (TUI and server part) |
| `TOKEN_USAGE_LOCALE` | `de` | Language/number format of the Python report |
| `TOKEN_USAGE_ANSWERS` | `3` | Rows for "Last answers"/"Last turns" (1–10), Python path |
| `TOKEN_USAGE_MODEL` | unset | Model filter of the Python report (exact, `id` or `providerID/id`) |
| `TOKEN_USAGE_CHILDREN` | `0` | `1` includes sub-sessions in the Python report |
| `TOKEN_USAGE_PRICE` | unset | JSON prices in USD per 1M tokens for `≈ Cost`, Python path only |

Precedence: RPC input, then plugin options, then environment. The Python fallback also accepts `TOKEN_USAGE_PYTHON` and `TOKEN_USAGE_SCRIPT`.

```powershell
$env:OPENCODE_DB = "D:\opencode\opencode.db"
$env:TOKEN_USAGE_LOCALE = "en"
$env:TOKEN_USAGE_PRICE = '{"input":0.27,"output":1.1,"cacheRead":0.07,"cacheWrite":0.27}'
```

## Report sections

The report starts with `Session: title (id)`, `As of: date time` and
`Model: <filter or all>`. With sub-sessions included, a `Sessions: <n> (incl.
sub-sessions)` line follows; if the filter matches no assistant message, the
report adds `No data for model <x>` and keeps the tables empty.

### Last answers

Newest first, limited to `answers` rows. Every bounded assistant message in the
session window is listed, including the still-running one (no `completed`) and
tool-only steps.

| Column | Meaning |
| --- | --- |
| `Time` | Answer start (`HH:MM:SS`) |
| `Duration` | End minus start |
| `to 1st token` | Start until the first streamed token, `-` if unknown |
| `Input`, `Cache-Read`, `Reasoning`, `Output` | Message token counts |
| `tok/s` | Output / (end − first token) in seconds, one decimal; `-` under 200 ms of generation or when the first token/end is unknown |
| `CR%` | Cache-Read / (Input + Cache-Read), one decimal |
| `Cache-Write` | Extra column only when a shown value is greater than 0 |

Below the table, `max · ...` shows the longest answer of the **whole session**, not just the displayed rows.

### Last turns

A turn starts at a user message and ends with the last assistant answer before the
next user message. The table shows the last `answers` turns with the same token
columns summed over all assistant messages of the turn; the running turn with the
still-streaming message is included. Plus:

- `≈ Cost` – estimate in USD with four decimals (`≈ 0.0760`), from the turn tokens
  and the session model price. `-` when the model or its prices are unknown or a model
  filter is active; with sub-sessions the parent model price applies.
- `tok/s` – output of all assistant messages of the turn / turn duration (from 200 ms), one decimal; `-` under 200 ms or with 0 output.
- `max · ...` – again the longest turn of the whole session; the line has the same columns, including `tok/s`.

### Session

`Duration`, `Compute`, `Idle`, `Compute share`, `Answers`, `Avg answer`, followed by the token
totals in a table with a label column: the `Total` row (`Input`, `Cache-Read`, `Reasoning`, `Output`,
`CR%`, `Cost`) and the `tok/s` row with the same columns. `Cost` is the exact cost of the parent
session in USD from the session record, not the estimate – an active model filter drops it (`-`),
because it does not belong to the filtered set. The `tok/s` row shows rates over the totals:
`Input`/`Cache-Read` as Σ tokens / Σ (`to 1st token` − start), `Reasoning`/`Output` as Σ tokens /
Σ (end − first token); `-` without a time basis or below 200 ms of time basis. Values from 100 show
no decimal, smaller ones one (`4,949`, `46.7`); `CR%` and `Cost` stay empty in this row. `Compute`
is the union of all answer spans (capped at wall time), `Idle = wall - compute`, and
`Compute share` is at most 100 %. `Answers` counts every bounded assistant span in the
session window (tool-only steps and the running answer included) and `Avg answer` divides
the summed duration of all bounded answer spans by that count; `Compute` and `Idle` use the
same bounded spans.

The token totals come from the included (and possibly filtered) assistant messages. With
sub-sessions every span is clamped to its own session window
(`time_created`..`time_idle|time_updated`); `Duration` is the window of the parent session and
`Compute` the sum of the per-session unions. Child sessions may run in parallel, so `Compute` is
an upper bound of the parent idle time (`Idle` is still at least 0 even when the sum exceeds the
parent duration).

Three footnotes close the report, one per line: `tok/s` (prefill versus generation time), `CR%`
(Cache-Read / (Input + Cache-Read)) and `≈ Cost` (estimate from tokens × model price in USD per
1M, `-` without a price). The cost note appears only when at least one turn row shows a cost.

## Data sources and order

The server part returns the first non-empty report:

1. **SQLite directly** (`src/report-db.ts`) – `bun:sqlite` when available, otherwise
   `node:sqlite` (Node >= 22). The backend is detected once per process and cached;
   the database is opened read-only and closed in `finally`.
2. **Client API** (`src/report.ts`) – `session.get` for session totals and
   `session.context` for messages. `/context` only returns the active context ("all
   messages after the last compaction"). After a compaction, older answers are
   missing, so `Answers` and `Compute` can be lower than in the SQLite or Python
   report; session totals from `session.get` are unaffected.
3. **Python** (`bin/token_usage.py` in the plugin directory) – last fallback with a
   15 s timeout and UTF-8 output. Only if all three paths fail does the answer
   include a source note.

The TUI part reads SQLite directly (`buildDbReport`) and starts no subprocess. The GUI
panel calls the server part through `TokenUsage.report`, so it uses the same order.

## Development

```bash
npm install
npm run build
```

`npm run build` produces `dist/gui-experimental.cjs`. Rebuild after every change to
`src/gui.tsx`; Desktop loads the new file after the rebuild. Typecheck (two commands
because GUI and TUI use different JSX runtimes):

```bash
npx tsc --noEmit --skipLibCheck --allowImportingTsExtensions --module esnext --moduleResolution bundler --target es2022 --jsx preserve --jsxImportSource solid-js --types node index.ts src/gui.tsx src/rpc.ts src/render.ts src/report.ts src/report-db.ts
npx tsc --noEmit --skipLibCheck --allowImportingTsExtensions --module esnext --moduleResolution bundler --target es2022 --jsx preserve --jsxImportSource @opentui/solid --types node tui.tsx
```

`npm test` runs the parity suite in `test/parity.mjs`: it renders real sessions
through the TypeScript database engine (`src/report-db.ts`) and through the
Python fallback (`bin/token_usage.py` in the project) with identical
environment and compares the Markdown output for both locales (`de`, `en`),
`TOKEN_USAGE_ANSWERS` 1 and 3, and per session with sub-sessions
(`TOKEN_USAGE_CHILDREN=1`) and a model filter (`TOKEN_USAGE_MODEL`). Deviations
are printed as a diff and make the command fail (exit code 1); `children` cases
of a still-running session tree are reported as `SKIP`.

Prerequisites: Node >= 22.6 (type stripping). Python is optional - if `python`
or the script is missing, the comparisons are reported as `SKIP` instead of a
failure. Sessions come from `test/parity.sessions.json`, `PARITY_SESSIONS`
(comma separated) or the two most recently updated sessions with at least five
assistant messages. The database is read from `OPENCODE_DB` or
`~/.local/share/opencode/opencode.db`; set `PARITY_PYTHON` /
`PARITY_PYTHON_SCRIPT` to override the interpreter or script path.

## Publishing

```bash
npm pack
npm publish
```

The package exports `.` (server entry `index.ts`), `./tui` (`tui.tsx`), `./rpc`
(`src/rpc.ts`) and `./gui-experimental` (`dist/gui-experimental.cjs`).
`@opencode/plugin`, `@opentui/core`, `@opentui/solid` and `solid-js` are peer
dependencies supplied by OpenCode. Run `npm run build` before packing so the GUI
bundle is included. Current version: `0.2.0`; pin it as
`opencode-token-usage@0.2.0` or follow a range. After publishing, the package name is
enough:

```jsonc
{ "plugins": ["opencode-token-usage"] }
```

## Continuous integration

`.github/workflows/ci.yml` is meant for GitHub Actions: on every push and pull
request it installs with `npm ci` on Node 22 and 24, then runs the TypeScript
typecheck, `npm run build`, `npm pack --dry-run` and `npm test`. The parity suite
skips itself when Python or the session database is unavailable.

The canonical repository is the Forgejo mirror at
`https://jacs-nas.synology.me:8443/OpenCode/opencode-token-usage`; Forgejo ignores
the workflow until a runner is available there.

## Troubleshooting

- **Panel or help stays empty** – use Desktop 2.4+, make sure the server part is loaded, then open **Settings → Extensions → Plugins** and reload or restart Desktop. The help dialog must use the app dialog frame; raw HTML dialogs render blank.
- **"Keine Session gefunden"** – `OPENCODE_SESSION_ID` is unset and the database has
  no session yet. Open or create a session, or pass the ID. The message shows the path.
- **Database missing** – check `~/.local/share/opencode/opencode.db` or set
  `OPENCODE_DB`. The report states the path it tried.
- **Wrong number or date format** – set `locale` (`de`/`en`) or
  `TOKEN_USAGE_LOCALE`. German uses `1.234,5` and `DD.MM.YYYY`, English uses
  `1,234.5` and `MM/DD/YYYY`.
- **Cost is 0 or `-`** – free models have zero rates, so `≈ Cost` stays `-` and the
  exact session cost is `0.0000 USD`. Unknown models or missing pricing also show `-`.
