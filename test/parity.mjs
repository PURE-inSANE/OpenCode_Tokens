#!/usr/bin/env node
/**
 * Paritätstest: TS-DB-Engine (`src/report-db.ts`) gegen Python-Fallback
 * (`<plugin-root>/bin/token_usage.py`).
 *
 * Für jede Session × Locale (`de`, `en`) × answers (1, 3) werden beide Wege
 * mit identischen Umgebungsvariablen ausgeführt und die Ausgaben verglichen –
 * zusätzlich je Session mit Untersitzungen (`TOKEN_USAGE_CHILDREN=1`) und mit
 * einem Modellfilter (`TOKEN_USAGE_MODEL`, erstes gefundenes `providerID/id`).
 * Vor dem Vergleich wird nur die `Stand:`/`As of:`-Zeile entfernt, CRLF
 * normalisiert und Trailing-Whitespace je Zeile getrimmt – alles andere muss
 * exakt übereinstimmen.
 *
 * Sessions:
 * 1. `test/parity.sessions.json` (Array von IDs oder `{ "sessions": [...] }`),
 * 2. sonst `PARITY_SESSIONS` (kommagetrennt),
 * 3. sonst die zwei zuletzt aktualisierten Sessions mit mindestens fünf
 *    Assistant-Nachrichten (read-only über `node:sqlite`).
 *
 * Aktuell laufende Sessions (letzte Assistant-Nachricht ohne
 * `time.completed`) werden übersprungen: Dort hängt "Dauer" an `Date.now()`,
 * ein Vergleich wäre zwangsläufig flaky. Dasselbe gilt für die
 * `children`-Fälle, wenn irgendeine Untersitzung noch streamt; sie werden dann
 * als `SKIP` gemeldet. Die automatische Auswahl bevorzugt abgeschlossene
 * Session-Bäume.
 *
 * Fehlt `python` oder das Skript, werden alle Fälle übersprungen (`SKIP`),
 * das ist kein Fehlschlag. Exitcode 0 = kein FAIL, 1 = mindestens ein FAIL.
 *
 * Ohne Sessions und ohne OpenCode-DB (z. B. auf einem CI-Runner) endet der
 * Lauf mit `SKIP` und Exitcode 0. Existiert die DB, enthält aber keine
 * passende Session, ebenfalls Exitcode 0 (`SKIP`). Nur wenn explizit
 * angegebene Sessions vorhanden sind, aber keine davon in der DB existiert,
 * gibt es Exitcode 1.
 */

import { spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const PYTHON = process.env.PARITY_PYTHON?.trim() || "python"
const PYTHON_SCRIPT =
  process.env.PARITY_PYTHON_SCRIPT?.trim() || join(HERE, "..", "bin", "token_usage.py")
const DB_PATH =
  process.env.OPENCODE_DB?.trim() || join(homedir(), ".local", "share", "opencode", "opencode.db")

const PRICE = { input: 0.27, output: 1.1, cacheRead: 0.07, cacheWrite: 0.27 }
const LOCALES = ["de", "en"]
const ANSWERS = [1, 3]
const MIN_ASSISTANT = 5
const AUTO_LIMIT = 2
const MAX_DIFF_LINES = 40

/** Entfernt Zeitstempel-Zeile, CRLF und Trailing-Whitespace. */
function normalize(text) {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !/^\s*(Stand|As of):/.test(line))
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .trimEnd()
}

/** erste N abweichende Zeilen (paarweise nach Index). */
function diff(tsLines, pyLines) {
  const out = []
  const max = Math.max(tsLines.length, pyLines.length)
  for (let i = 0; i < max && out.length < MAX_DIFF_LINES; i++) {
    if (tsLines[i] === pyLines[i]) continue
    if (i < tsLines.length) out.push(`  - ${i + 1} TS:     ${JSON.stringify(tsLines[i])}`)
    if (i < pyLines.length) out.push(`  + ${i + 1} Python: ${JSON.stringify(pyLines[i])}`)
  }
  if (out.length === 0 && tsLines.length !== pyLines.length) {
    out.push(`  Zeilenzahl TS ${tsLines.length}, Python ${pyLines.length}`)
  }
  return out
}

function loadSessionsFile() {
  const file = join(HERE, "parity.sessions.json")
  if (!existsSync(file)) return undefined
  try {
    const data = JSON.parse(readFileSync(file, "utf8"))
    const list = Array.isArray(data) ? data : Array.isArray(data?.sessions) ? data.sessions : []
    const ids = list.map((entry) => String(entry).trim()).filter((id) => id.length > 0)
    return ids.length > 0 ? ids : undefined
  } catch (error) {
    console.error(`test/parity.sessions.json ist kein gültiges JSON: ${error.message}`)
    process.exit(1)
  }
}

function sessionsFromEnv() {
  const raw = process.env.PARITY_SESSIONS?.trim()
  if (!raw) return undefined
  const ids = raw
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0)
  return ids.length > 0 ? ids : undefined
}

function messageTime(data) {
  try {
    let text
    if (typeof data === "string") text = data
    else if (data instanceof Uint8Array) text = new TextDecoder().decode(data)
    else text = String(data ?? "")
    const parsed = JSON.parse(text)
    const time = parsed?.time
    return time && typeof time === "object" ? time : {}
  } catch {
    return {}
  }
}

/** Liest die letzten Sessions (read-only) und filtert auf abgeschlossene. */
async function sessionsFromDb() {
  if (!existsSync(DB_PATH)) return { ids: [], reason: `Datenbank fehlt: ${DB_PATH}` }
  let DatabaseSync
  try {
    ;({ DatabaseSync } = await import("node:sqlite"))
  } catch {
    return { ids: [], reason: "node:sqlite nicht verfügbar" }
  }
  let db
  try {
    db = new DatabaseSync(DB_PATH, { readOnly: true })
    const rows = db
      .prepare(
        "select s.id as id, (select count(1) from session_message m where m.session_id = s.id and m.type = 'assistant') as n from session_v2 s order by s.time_updated desc",
      )
      .all()
    const ids = []
    const fallback = []
    const treeComplete = (root) => {
      const tree = db
        .prepare(
          "with recursive tree(id) as (select ? union all select s.id from session_v2 s join tree t on s.parent_id = t.id) select id from tree",
        )
        .all(root)
      for (const child of tree) {
        const last = db
          .prepare(
            "select data from session_message where session_id = ? and type = 'assistant' order by seq desc limit 1",
          )
          .get(String(child.id))
        if (last && !messageTime(last.data).completed) return false
      }
      return true
    }
    for (const row of rows) {
      const id = typeof row.id === "string" ? row.id.trim() : ""
      if (id.length === 0 || Number(row.n) < MIN_ASSISTANT) continue
      const last = db
        .prepare(
          "select data from session_message where session_id = ? and type = 'assistant' order by seq desc limit 1",
        )
        .get(id)
      if (!last) continue
      if (!messageTime(last.data).completed) continue
      // Abgeschlossene Bäume zuerst, damit die `children`-Fälle vergleichbar sind.
      if (treeComplete(id)) ids.push(id)
      else fallback.push(id)
      if (ids.length >= AUTO_LIMIT) break
    }
    for (const id of fallback) {
      if (ids.length >= AUTO_LIMIT) break
      ids.push(id)
    }
    return { ids, reason: undefined }
  } catch (error) {
    return { ids: [], reason: `DB-Lesefehler: ${error.message}` }
  } finally {
    if (db) {
      try {
        db.close()
      } catch {
        // ignorieren
      }
    }
  }
}

/** Prüft, welche der angegebenen IDs in der DB existieren (undefined = nicht prüfbar). */
async function findMissingInDb(ids) {
  if (!existsSync(DB_PATH)) return { missing: ids, reason: `Datenbank fehlt: ${DB_PATH}` }
  let DatabaseSync
  try {
    ;({ DatabaseSync } = await import("node:sqlite"))
  } catch {
    return undefined
  }
  let db
  try {
    db = new DatabaseSync(DB_PATH, { readOnly: true })
    const stmt = db.prepare("select 1 as ok from session_v2 where id = ?")
    const missing = ids.filter((id) => !stmt.get(id))
    return { missing, reason: undefined }
  } catch (error) {
    return { missing: [], reason: `DB-Lesefehler: ${error.message}` }
  } finally {
    if (db) {
      try {
        db.close()
      } catch {
        // ignorieren
      }
    }
  }
}

let buildDbReport

async function loadEngine() {
  try {
    const mod = await import("../src/report-db.ts")
    buildDbReport = mod.buildDbReport
    return true
  } catch (error) {
    console.error("TS-Engine konnte nicht geladen werden (Node mit Type-Stripping nötig):")
    console.error(`  ${error.message}`)
    console.error('  Aufruf: node --experimental-strip-types test/parity.mjs  (bzw. "npm test")')
    return false
  }
}

/**
 * Zusatzdaten einer Session für die Kombinationen: die vorkommenden Modelle
 * (`providerID/id`, sortiert) und ob alle Sessions im Baum abgeschlossen sind.
 * Nur bei abgeschlossenen Bäumen sind die `children`-Fälle reproduzierbar,
 * weil eine laufende Nachricht `Date.now()` ins Fenster zieht.
 */
async function sessionFacts(sessionID) {
  let DatabaseSync
  try {
    ;({ DatabaseSync } = await import("node:sqlite"))
  } catch {
    return { models: [], complete: false }
  }
  if (!existsSync(DB_PATH)) return { models: [], complete: false }
  let db
  try {
    db = new DatabaseSync(DB_PATH, { readOnly: true })
    const ids = db
      .prepare(
        "with recursive tree(id) as (select ? union all select s.id from session_v2 s join tree t on s.parent_id = t.id) select id from tree",
      )
      .all(sessionID)
      .map((row) => String(row.id))
    const models = new Set()
    const counts = new Map()
    let complete = true
    for (const id of ids) {
      const rows = db
        .prepare("select data from session_message where session_id = ? and type = 'assistant' order by seq")
        .all(id)
      if (rows.length > 0 && !messageTime(rows[rows.length - 1].data).completed) complete = false
      for (const row of rows) {
        const model = messageModel(row.data)
        if (!model) continue
        models.add(model)
        counts.set(model, (counts.get(model) ?? 0) + 1)
      }
    }
    let primary
    for (const [model, count] of counts) {
      if (primary === undefined || count > (counts.get(primary) ?? 0)) primary = model
    }
    return { models: [...models].sort(), primary, complete }
  } catch {
    return { models: [], complete: false }
  } finally {
    if (db) {
      try {
        db.close()
      } catch {
        // ignorieren
      }
    }
  }
}

/** `providerID/id` einer Assistant-Nachricht; undefined ohne Modellangabe. */
function messageModel(data) {
  try {
    let text
    if (typeof data === "string") text = data
    else if (data instanceof Uint8Array) text = new TextDecoder().decode(data)
    else text = String(data ?? "")
    const model = JSON.parse(text)?.model
    if (!model || typeof model !== "object") return undefined
    const id = typeof model.id === "string" ? model.id.trim() : ""
    if (id.length === 0) return undefined
    const provider = typeof model.providerID === "string" ? model.providerID.trim() : ""
    return provider.length > 0 ? `${provider}/${id}` : id
  } catch {
    return undefined
  }
}

function runPython(sessionID, locale, answers, model, children) {
  const env = {
    ...process.env,
    OPENCODE_SESSION_ID: sessionID,
    TOKEN_USAGE_LOCALE: locale,
    TOKEN_USAGE_ANSWERS: String(answers),
    TOKEN_USAGE_PRICE: JSON.stringify(PRICE),
    TOKEN_USAGE_CHILDREN: children ? "1" : "0",
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1",
  }
  if (model) env.TOKEN_USAGE_MODEL = model
  else delete env.TOKEN_USAGE_MODEL
  const result = spawnSync(PYTHON, [PYTHON_SCRIPT], { env, encoding: "utf8" })
  if (result.error) {
    const code = result.error.code
    return { skipped: true, reason: code === "ENOENT" ? `python nicht gefunden (${PYTHON})` : result.error.message }
  }
  if (result.status !== 0) {
    const err = (result.stderr || "").trim().split("\n").slice(-3).join(" | ")
    return { error: `Python-Exit ${result.status}${err ? `: ${err}` : ""}`, stdout: result.stdout ?? "" }
  }
  return { output: result.stdout ?? "" }
}

const tsLinesCache = new Map()

async function runTs(sessionID, locale, answers, model, children) {
  const key = `${sessionID}|${locale}|${answers}|${model ?? ""}|${children ? 1 : 0}`
  if (tsLinesCache.has(key)) return tsLinesCache.get(key)
  const text = await buildDbReport(sessionID, {
    locale,
    answers,
    price: PRICE,
    model,
    includeChildren: children,
  })
  const value = typeof text === "string" ? normalize(text) : undefined
  tsLinesCache.set(key, value)
  return value
}

async function main() {
  if (!process.env.TOKEN_USAGE_PRICE) process.env.TOKEN_USAGE_PRICE = JSON.stringify(PRICE)

  const explicit = loadSessionsFile() ?? sessionsFromEnv()
  let sessions = explicit

  if (!sessions) {
    if (!existsSync(DB_PATH)) {
      console.log(
        `SKIP: keine Sessions und keine OpenCode-DB (${DB_PATH}) – ` +
          "setze PARITY_SESSIONS, OPENCODE_DB oder test/parity.sessions.json",
      )
      process.exit(0)
    }
    const auto = await sessionsFromDb()
    sessions = auto.ids
    if (!sessions || sessions.length === 0) {
      console.log(`SKIP: keine passende Session in ${DB_PATH}`)
      process.exit(0)
    }
  } else {
    const check = await findMissingInDb(sessions)
    if (check && check.missing.length === sessions.length) {
      const reason = check.reason ? ` (${check.reason})` : ""
      console.error(
        `Keine der angegebenen Sessions existiert in ${DB_PATH}${reason}: ${check.missing.join(", ")}`,
      )
      process.exit(1)
    }
  }

  if (!(await loadEngine())) process.exit(1)

  const pythonMissing = !existsSync(PYTHON_SCRIPT)
  const pythonReason = pythonMissing
    ? `Python-Skript fehlt: ${PYTHON_SCRIPT}`
    : undefined
  const pythonProbe = pythonMissing ? { skipped: true, reason: pythonReason } : undefined

  let passed = 0
  let total = 0
  let skipped = 0
  const failures = []

  for (const sessionID of sessions) {
    const facts = pythonProbe
      ? { models: [], complete: false }
      : await sessionFacts(sessionID)
    // Fälle: allein, inkl. Untersitzungen und – falls bekannt – ein konkretes
    // Modell (Filter gegen `providerID/id`), jeweils mit und ohne Kinder.
    const cases = [
      { model: undefined, children: false },
      { model: undefined, children: true },
    ]
    if (facts.primary) {
      cases.push({ model: facts.primary, children: false })
      cases.push({ model: facts.primary, children: true })
    }

    for (const locale of LOCALES) {
      for (const answers of ANSWERS) {
        for (const testCase of cases) {
          const label =
            `${sessionID} ${locale} answers=${answers}` +
            ` model=${testCase.model ?? "alle"} children=${testCase.children ? 1 : 0}`
          if (testCase.children && !facts.complete) {
            skipped++
            console.log(`SKIP ${label} (Session-Baum läuft noch)`)
            continue
          }

          const ts = await runTs(
            sessionID,
            locale,
            answers,
            testCase.model,
            testCase.children,
          )

          if (ts === undefined) {
            skipped++
            console.log(`SKIP ${label} (kein DB-Report für diese Session)`)
            continue
          }

          const py =
            pythonProbe ?? runPython(sessionID, locale, answers, testCase.model, testCase.children)
          if (py.skipped) {
            skipped++
            console.log(`SKIP ${label} (${py.reason})`)
            continue
          }
          if (py.error) {
            total++
            failures.push({ label, lines: [`  ${py.error}`] })
            console.log(`FAIL ${label}`)
            continue
          }

          total++
          const tsLines = ts.split("\n")
          const pyLines = normalize(py.output).split("\n")
          if (ts === pyLines.join("\n")) {
            passed++
            console.log(`PASS ${label}`)
          } else {
            const lines = diff(tsLines, pyLines)
            failures.push({ label, lines })
            console.log(`FAIL ${label}`)
          }
        }
      }
    }
  }

  for (const failure of failures) {
    console.log("")
    console.log(`--- Diff ${failure.label} ---`)
    for (const line of failure.lines) console.log(line)
  }

  console.log("")
  const skipNote = skipped > 0 ? ` (${skipped} übersprungen)` : ""
  console.log(`${passed}/${total} Vergleiche bestanden${skipNote}`)
  process.exit(failures.length === 0 ? 0 : 1)
}

await main()
