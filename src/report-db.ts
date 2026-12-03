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
  summarize,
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

function reportData(db: DatabaseHandle, sessionID: string): ReportInput | undefined {
  const session = db
    .prepare(
      "select title, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, time_created, time_updated, time_idle from session_v2 where id = ?",
    )
    .get(sessionID)
  if (!session) return undefined

  const title = typeof session.title === "string" ? session.title : ""
  const totals: TokenCounts = {
    input: toNumber(session.tokens_input),
    output: toNumber(session.tokens_output),
    reasoning: toNumber(session.tokens_reasoning),
    cacheRead: toNumber(session.tokens_cache_read),
    cacheWrite: toNumber(session.tokens_cache_write),
  }
  const tCreated = toNumber(session.time_created)
  const tUpdated = toNumber(session.time_updated)
  const tIdle = toNumber(session.time_idle)
  const now = Date.now()

  const messages = db
    .prepare(
      "select data, time_created, time_updated, seq from session_message where session_id = ? and type = 'assistant' order by seq",
    )
    .all(sessionID)

  const userMessages = db
    .prepare(
      "select data, time_created, seq from session_message where session_id = ? and type = 'user' order by seq",
    )
    .all(sessionID)

  const lastTime = messages.length > 0 ? messageTime(messages[messages.length - 1].data) : {}
  const streaming = messages.length > 0 && !lastTime.completed

  let windowStart = tCreated || 0
  let windowEnd = streaming ? now : tIdle || tUpdated || now
  if (!windowStart) windowStart = windowEnd
  if (windowEnd < windowStart) windowEnd = windowStart

  const clamp = (start: number, end: number): Span | null => {
    const s = Math.max(Math.trunc(start), windowStart)
    const e = Math.min(Math.trunc(end), windowEnd)
    return e > s ? [s, e] : null
  }

  // --- Assistant-Nachrichten: begrenzte Spanne + Token --------------------
  const rawAnswers: RawAnswer[] = []
  for (let index = 0; index < messages.length; index++) {
    const message = messages[index]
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
    rawAnswers.push({
      seq: toNumber(message.seq),
      interval,
      firstToken,
      tokens: messageTokens(parseJson(message.data)),
    })
  }

  const answers: AnswerEntry[] = []
  const spans: number[] = []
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

  // --- Turns: User-Nachricht bis zur letzten Antwort davor ----------------
  type TurnEvent = { seq: number; kind: "user" | "assistant"; at: number | null; answer?: RawAnswer }
  const events: TurnEvent[] = []
  for (const message of userMessages) {
    const time = messageTime(message.data)
    const rawStart = toNumber(time.created || message.time_created)
    events.push({ seq: toNumber(message.seq), kind: "user", at: rawStart || null })
  }
  for (const entry of rawAnswers) {
    events.push({ seq: entry.seq, kind: "assistant", at: null, answer: entry })
  }
  events.sort((a, b) => a.seq - b.seq)

  const turns: TurnEntry[] = []
  let turn: { start: number | null; end: number | null; tokens: TokenCounts } | null = null
  const closeTurn = () => {
    if (!turn) return
    if (turn.start !== null && turn.end !== null && turn.end > turn.start) {
      turns.push({
        start: turn.start,
        end: turn.end,
        tokens: turn.tokens,
      })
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

  const wall = Math.max(0, windowEnd - windowStart)
  const timings = summarize(spans, wall, unionLength(intervals))

  return {
    sessionID,
    title,
    cost: toNumber(session.cost),
    totals,
    answers,
    turns,
    timings,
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
 * Sprache (`de`/`en`), `options.answers` die Zeilen der Abschnitte 1 und 2.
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
    const data = reportData(db, id)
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
