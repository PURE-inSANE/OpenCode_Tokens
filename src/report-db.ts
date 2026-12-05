/**
 * Token- und Zeit-Report direkt aus der lokalen OpenCode-SQLite-Datenbank.
 *
 * Die Berechnung ist eine 1:1-Portierung von `bin/token_usage.py`, damit beide
 * Wege dieselben Kennzahlen liefern. Als SQLite-Backend wird zur Laufzeit
 * zuerst `bun:sqlite` und danach `node:sqlite` (Node >= 22) versucht; das
 * Ergebnis wird pro Prozess gecacht. Ist keines der beiden verfügbar oder
 * fehlt die Datenbank, liefert `buildDbReport` `undefined` und der Aufrufer
 * fällt auf die Client-API bzw. das Python-Skript zurück. Der TUI-Part nutzt
 * `buildDbReport` direkt und ermittelt die Session über `latestSessionId`.
 *
 * `ReportOptions.model` filtert Assistant-Nachrichten exakt (case-insensitiv)
 * gegen `model.id` oder `providerID/id`; `ReportOptions.includeChildren` bezieht
 * alle Untersitzungen über eine rekursive CTE auf `session_v2.parent_id` ein.
 * `sessionModels` liefert die vorkommenden Modelle für die Auswahl im GUI.
 *
 * Das eigentliche Layout erzeugt `src/render.ts`; hier werden nur die
 * Datenstrukturen (`ReportInput`) aus den Datenbankzeilen gebaut.
 */

import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import {
  addTokens,
  emptyTokens,
  renderReport,
  summarizeSessions,
  unionLength,
  type AnswerEntry,
  type ReportInput,
  type ReportOptions,
  type TokenCounts,
  type TurnEntry,
} from "./render.ts"

export type BackendName = "bun:sqlite" | "node:sqlite"

type Row = Record<string, unknown>
type Statement = {
  get: (...params: unknown[]) => Row | undefined
  all: (...params: unknown[]) => Row[]
}
type DatabaseHandle = {
  prepare(sql: string): Statement
  close(): void
}
type Backend = {
  name: BackendName
  open(path: string): DatabaseHandle
}

let backendPromise: Promise<Backend | null> | null = null

async function tryBunSqlite(): Promise<Backend | null> {
  try {
    const specifier = "bun:sqlite"
    const mod = (await import(specifier)) as {
      Database?: new (path: string, options?: { readonly?: boolean }) => DatabaseHandle
    }
    const Database = mod.Database
    if (typeof Database !== "function") return null
    return { name: "bun:sqlite", open: (path) => new Database(path, { readonly: true }) }
  } catch {
    return null
  }
}

async function tryNodeSqlite(): Promise<Backend | null> {
  try {
    const specifier = "node:sqlite"
    const mod = (await import(specifier)) as {
      DatabaseSync?: new (path: string, options?: { readOnly?: boolean }) => DatabaseHandle
    }
    const DatabaseSync = mod.DatabaseSync
    if (typeof DatabaseSync !== "function") return null
    return { name: "node:sqlite", open: (path) => new DatabaseSync(path, { readOnly: true }) }
  } catch {
    return null
  }
}

/** Ermittelt das SQLite-Backend genau einmal pro Prozess. */
export function detectBackend(): Promise<Backend | null> {
  if (!backendPromise) {
    backendPromise = (async () => (await tryBunSqlite()) ?? (await tryNodeSqlite()))()
  }
  return backendPromise
}

/** Name des verfügbaren Backends (für das Log beim Start). */
export async function backendName(): Promise<BackendName | "none"> {
  const backend = await detectBackend()
  return backend ? backend.name : "none"
}

/** Pfad der OpenCode-Datenbank (`OPENCODE_DB` überschreibt den Standard). */
export function databasePath(): string {
  const override = process.env.OPENCODE_DB?.trim()
  return override && override.length > 0
    ? override
    : join(homedir(), ".local", "share", "opencode", "opencode.db")
}

function toNumber(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function parseJson(value: unknown): Record<string, unknown> {
  try {
    let text: string
    if (typeof value === "string") text = value
    else if (value instanceof Uint8Array) text = new TextDecoder().decode(value)
    else text = String(value)
    const parsed = JSON.parse(text) as unknown
    return isRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function messageTime(data: unknown): Record<string, unknown> {
  const time = parseJson(data).time
  return isRecord(time) ? time : {}
}

function messageTokens(msg: Record<string, unknown>): TokenCounts {
  const usage = isRecord(msg.tokens) ? msg.tokens : isRecord(msg.usage) ? msg.usage : {}
  const cache = isRecord(usage.cache) ? usage.cache : {}
  return {
    input: toNumber(usage.input),
    output: toNumber(usage.output),
    reasoning: toNumber(usage.reasoning),
    cacheRead: toNumber(cache.read),
    cacheWrite: toNumber(cache.write),
  }
}

type Span = [start: number, end: number]

type RawAnswer = {
  seq: number
  interval: Span | null
  firstToken: number | null
  tokens: TokenCounts
}

/** Felder einer Session, die der Report braucht (Eltern- und Kind-Sessions). */
type SessionMeta = {
  id: string
  title: string
  cost: number
  created: number
  updated: number
  idle: number
}

const SESSION_COLUMNS =
  "id, title, cost, time_created, time_updated, time_idle"

function readSession(db: DatabaseHandle, sessionID: string): SessionMeta | undefined {
  const row = db
    .prepare(`select ${SESSION_COLUMNS} from session_v2 where id = ?`)
    .get(sessionID)
  if (!row) return undefined
  return {
    id: typeof row.id === "string" ? row.id : sessionID,
    title: typeof row.title === "string" ? row.title : "",
    cost: toNumber(row.cost),
    created: toNumber(row.time_created),
    updated: toNumber(row.time_updated),
    idle: toNumber(row.time_idle),
  }
}

/**
 * IDs der Session selbst und – mit `includeChildren` – aller Untersitzungen
 * (rekursiv über `session_v2.parent_id`). Die Eltern-Session steht zuerst.
 */
function sessionTree(db: DatabaseHandle, sessionID: string, includeChildren: boolean): string[] {
  if (!includeChildren) return [sessionID]
  const rows = db
    .prepare(
      "with recursive tree(id) as (" +
        "select ? union all " +
        "select s.id from session_v2 s join tree t on s.parent_id = t.id" +
        ") select id from tree",
    )
    .all(sessionID)
  const ids: string[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    const id = typeof row.id === "string" ? row.id.trim() : ""
    if (id.length === 0 || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids.length > 0 ? ids : [sessionID]
}

/** `providerID/id` eines Modells, `undefined` wenn die Nachricht keins nennt. */
function messageModelKey(data: unknown): { key: string; id: string } | undefined {
  const model = parseJson(data).model
  if (!isRecord(model)) return undefined
  const id = typeof model.id === "string" ? model.id.trim() : ""
  if (id.length === 0) return undefined
  const providerID =
    typeof model.providerID === "string" ? model.providerID.trim() : ""
  return {
    key: providerID.length > 0 ? `${providerID}/${id}` : id,
    id,
  }
}

/**
 * Filtervergleich: exakt (case-insensitiv) gegen `providerID/id` oder `id`.
 * `target` ist bereits getrimmt und kleingeschrieben.
 */
function matchesModel(data: unknown, target: string): boolean {
  const model = messageModelKey(data)
  if (!model) return false
  return model.key.toLowerCase() === target || model.id.toLowerCase() === target
}

/** Fenster einer Session: `time_created` bis `time_idle|time_updated|now`. */
function sessionWindow(
  meta: SessionMeta,
  streaming: boolean,
  now: number,
): { start: number; end: number } {
  let start = meta.created || 0
  let end = streaming ? now : meta.idle || meta.updated || now
  if (!start) start = end
  if (end < start) end = start
  return { start, end }
}

/**
 * Baut den Report aus der Datenbank. `options.model` filtert Assistant-
 * Nachrichten nach Modell, `options.includeChildren` bezieht Untersitzungen ein
 * (rekursive CTE über `session_v2.parent_id`). Tokens und Runden stammen aus den
 * einbezogenen Nachrichten; `Dauer` ist das Fenster der Eltern-Session,
 * `Compute` die Summe der Vereinigungen je Session (Obergrenze, weil
 * Kind-Sessions parallel laufen können).
 */
function reportData(
  db: DatabaseHandle,
  sessionID: string,
  options: ReportOptions,
): ReportInput | undefined {
  const parent = readSession(db, sessionID)
  if (!parent) return undefined

  const includeChildren = options.includeChildren === true
  const filterText =
    typeof options.model === "string" && options.model.trim().length > 0
      ? options.model.trim()
      : undefined
  const target = filterText?.toLowerCase()
  const ids = sessionTree(db, sessionID, includeChildren)
  const now = Date.now()

  const totals = emptyTokens()
  const answers: AnswerEntry[] = []
  const turns: TurnEntry[] = []
  const spans: number[] = []
  let compute = 0
  let matched = 0
  let wall = 0

  const assistantStmt = db.prepare(
    "select data, time_created, time_updated, seq from session_message" +
      " where session_id = ? and type = 'assistant' order by seq",
  )
  const userStmt = db.prepare(
    "select data, time_created, seq from session_message" +
      " where session_id = ? and type = 'user' order by seq",
  )

  for (const id of ids) {
    const meta = id === sessionID ? parent : readSession(db, id)
    if (!meta) continue

    const messages = assistantStmt.all(id)
    const userMessages = userStmt.all(id)

    // Streaming wird an der letzten Nachricht der Session erkannt – unabhängig
    // vom Modellfilter, damit das Fenster dem echten Session-Zustand folgt.
    const lastTime =
      messages.length > 0 ? messageTime(messages[messages.length - 1].data) : {}
    const streaming = messages.length > 0 && !lastTime.completed
    const window = sessionWindow(meta, streaming, now)
    if (id === sessionID) wall = Math.max(0, window.end - window.start)

    const clamp = (start: number, end: number): Span | null => {
      const s = Math.max(Math.trunc(start), window.start)
      const e = Math.min(Math.trunc(end), window.end)
      return e > s ? [s, e] : null
    }

    // --- Assistant-Nachrichten: begrenzte Spanne + Token ------------------
    const rawAnswers: RawAnswer[] = []
    for (let index = 0; index < messages.length; index++) {
      const message = messages[index]
      if (target && !matchesModel(message.data, target)) continue
      matched++
      const time = messageTime(message.data)
      const rawStart = toNumber(time.created || message.time_created)
      const rawEnd = toNumber(
        time.completed ||
          message.time_updated ||
          (index === messages.length - 1 && streaming ? now : 0),
      )
      const interval = rawStart && rawEnd ? clamp(rawStart, rawEnd) : null
      const rawFirst = toNumber(time.firstToken)
      const firstToken = rawFirst > 0 && interval ? Math.max(rawFirst, interval[0]) : null
      const tokens = messageTokens(parseJson(message.data))
      addTokens(totals, tokens)
      rawAnswers.push({
        seq: toNumber(message.seq),
        interval,
        firstToken,
        tokens,
      })
    }

    const intervals: Span[] = []
    for (const entry of rawAnswers) {
      if (!entry.interval) continue
      answers.push({
        start: entry.interval[0],
        end: entry.interval[1],
        firstToken: entry.firstToken,
        tokens: entry.tokens,
      })
      spans.push(entry.interval[1] - entry.interval[0])
      intervals.push(entry.interval)
    }
    compute += unionLength(intervals)

    // --- Turns: User-Nachricht bis zur letzten Antwort davor ---------------
    type TurnEvent = {
      seq: number
      kind: "user" | "assistant"
      answer?: RawAnswer
    }
    const events: TurnEvent[] = []
    for (const message of userMessages) {
      events.push({ seq: toNumber(message.seq), kind: "user" })
    }
    for (const entry of rawAnswers) {
      events.push({ seq: entry.seq, kind: "assistant", answer: entry })
    }
    events.sort((a, b) => a.seq - b.seq)

    let turn: { start: number | null; end: number | null; tokens: TokenCounts } | null = null
    const closeTurn = () => {
      if (!turn) return
      if (turn.start !== null && turn.end !== null && turn.end > turn.start) {
        turns.push({ start: turn.start, end: turn.end, tokens: turn.tokens })
      }
      turn = null
    }
    for (const event of events) {
      if (event.kind === "user") {
        closeTurn()
        turn = { start: null, end: null, tokens: emptyTokens() }
        continue
      }
      if (!turn || !event.answer) continue
      const answer = event.answer
      addTokens(turn.tokens, answer.tokens)
      if (!answer.interval) continue
      if (turn.start === null) turn.start = answer.interval[0]
      turn.end = answer.interval[1]
    }
    closeTurn()
  }

  // Listen über alle einbezogenen Sessions chronologisch; das Limit greift im
  // Renderer auf die jeweils letzten Einträge.
  answers.sort((a, b) => a.start - b.start)
  turns.sort((a, b) => a.start - b.start)

  return {
    sessionID,
    title: parent.title,
    // Mit Modellfilter ist die Session-Kostenangabe nicht mehr zuordenbar.
    cost: target ? null : parent.cost,
    totals,
    answers,
    turns,
    timings: summarizeSessions(spans, wall, compute),
    model: filterText,
    includeChildren,
    sessionCount: ids.length,
    noDataModel: target && matched === 0 ? filterText : undefined,
  }
}

/**
 * ID der zuletzt aktualisierten Session (`session_v2`, sortiert nach
 * `time_updated`). `undefined`, wenn kein SQLite-Backend verfügbar ist, die
 * Datenbank fehlt oder keine Session existiert. Nur lesend.
 */
export async function latestSessionId(): Promise<string | undefined> {
  const backend = await detectBackend()
  if (!backend) return undefined

  const path = databasePath()
  if (!existsSync(path)) return undefined

  let db: DatabaseHandle | undefined
  try {
    db = backend.open(path)
    const row = db.prepare("select id from session_v2 order by time_updated desc limit 1").get()
    const id = row ? row.id : undefined
    if (typeof id !== "string") return undefined
    const trimmed = id.trim()
    return trimmed.length > 0 ? trimmed : undefined
  } catch {
    return undefined
  } finally {
    if (db) {
      try {
        db.close()
      } catch {
        // Ein fehlgeschlagenes Schließen darf das Ergebnis nicht überschreiben.
      }
    }
  }
}

/**
 * Modell, das in der Session hinterlegt ist (`session_v2.model`, JSON mit
 * `id`/`providerID`). `undefined`, wenn kein Backend verfügbar ist oder die
 * Session kein Modell gespeichert hat.
 */
export async function sessionModel(
  sessionID: string,
): Promise<{ providerID: string; modelID: string } | undefined> {
  const id = sessionID.trim()
  if (id.length === 0) return undefined

  const backend = await detectBackend()
  if (!backend) return undefined

  const path = databasePath()
  if (!existsSync(path)) return undefined

  let db: DatabaseHandle | undefined
  try {
    db = backend.open(path)
    const row = db.prepare("select model from session_v2 where id = ?").get(id)
    if (!row) return undefined
    const model = parseJson(row.model)
    const providerID = typeof model.providerID === "string" ? model.providerID.trim() : ""
    const modelID = typeof model.id === "string" ? model.id.trim() : ""
    if (providerID.length === 0 || modelID.length === 0) return undefined
    return { providerID, modelID }
  } catch {
    return undefined
  } finally {
    if (db) {
      try {
        db.close()
      } catch {
        // Ein fehlgeschlagenes Schließen darf das Ergebnis nicht überschreiben.
      }
    }
  }
}

/**
 * Liest den Report für `sessionID` direkt aus der OpenCode-Datenbank.
 * `undefined`, wenn kein SQLite-Backend verfügbar ist, die Datenbank fehlt
 * oder die Session (noch) nicht gespeichert ist. `options.locale` wählt die
 * Sprache (`de`/`en`), `options.answers` die Zeilen der Abschnitte 1 und 2,
 * `options.model` filtert auf ein Modell (`id` oder `providerID/id`) und
 * `options.includeChildren` bezieht Untersitzungen ein.
 */
export async function buildDbReport(
  sessionID: string,
  options: ReportOptions = {},
): Promise<string | undefined> {
  const id = sessionID.trim()
  if (id.length === 0) return undefined

  const backend = await detectBackend()
  if (!backend) return undefined

  const path = databasePath()
  if (!existsSync(path)) return undefined

  let db: DatabaseHandle | undefined
  try {
    db = backend.open(path)
    const data = reportData(db, id, options)
    return data ? renderReport(data, options) : undefined
  } catch {
    return undefined
  } finally {
    if (db) {
      try {
        db.close()
      } catch {
        // Ein fehlgeschlagenes Schließen darf den Report nicht überschreiben.
      }
    }
  }
}

/**
 * In der Session vorkommende Modelle als `providerID/id`, sortiert und
 * dedupliziert (case-insensitiv eindeutig). Mit `includeChildren` zählen auch
 * alle Untersitzungen. Liefert `[]`, wenn kein Backend, keine Datenbank oder
 * keine Modellangabe verfügbar ist.
 */
export async function sessionModels(
  sessionID: string,
  includeChildren = false,
): Promise<string[]> {
  const id = sessionID.trim()
  if (id.length === 0) return []

  const backend = await detectBackend()
  if (!backend) return []

  const path = databasePath()
  if (!existsSync(path)) return []

  let db: DatabaseHandle | undefined
  try {
    db = backend.open(path)
    const ids = sessionTree(db, id, includeChildren)
    const stmt = db.prepare(
      "select data from session_message where session_id = ? and type = 'assistant'",
    )
    const seen = new Map<string, string>()
    for (const child of ids) {
      for (const row of stmt.all(child)) {
        const model = messageModelKey(row.data)
        if (!model) continue
        const key = model.key.toLowerCase()
        if (!seen.has(key)) seen.set(key, model.key)
      }
    }
    return [...seen.values()].sort()
  } catch {
    return []
  } finally {
    if (db) {
      try {
        db.close()
      } catch {
        // Ein fehlgeschlagenes Schließen darf das Ergebnis nicht überschreiben.
      }
    }
  }
}
