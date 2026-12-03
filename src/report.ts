/**
 * Token- und Zeit-Report, berechnet ausschließlich über die OpenCode-Client-API.
 *
 * Datenquellen (geprüft gegen OpenCode 2.4.x, `@opencode/client` 2.4.4 und
 * `GET /openapi.json` des laufenden Servers):
 *
 * - `session.get`      → `SessionInfo` mit
 *                        `tokens.input/output/reasoning`, `tokens.cache.read/write`,
 *                        `cost` und `time.created/updated/busy/idle`.
 * - `session.context`  → `SessionMessageInfo[]`; Assistant-Nachrichten liefern
 *                        `time.created`, `time.firstToken`, `time.streamed`,
 *                        `time.completed` sowie `tokens` und `cost`.
 *
 * Wichtig: `/api/session/{id}/context` liefert laut OpenAPI nur den *aktiven*
 * Kontext ("all messages after the last compaction"). Nach einer Kompaktion
 * fehlen ältere Assistant-Nachrichten, wodurch `Antworten`/`Compute` kleiner
 * ausfallen als im Python-Skript, das die komplette `session_message`-Tabelle
 * liest. Die Session-Summen stammen aus `session.get` und sind davon unberührt.
 *
 * Nicht (zuverlässig) über die Client-API verfügbar, daher „-“ bzw. Ersatz:
 * - `time.firstToken` ist optional → „bis 1. Token“ bleibt „-“.
 * - Ein separates `updated` je Nachricht fehlt → als Intervallende dient
 *   `time.completed`, sonst `time.streamed`, für die laufende letzte Antwort
 *   schließlich `now`.
 * - `time.idle` ist optional → Fallback auf `time.updated` (wie im Python-Skript).
 *
 * Das Layout erzeugt `src/render.ts` – identisch zum DB-Pfad.
 */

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

type MessageTime = {
  created?: number
  firstToken?: number
  streamed?: number
  completed?: number
}

type MessageTokens = {
  input?: number
  output?: number
  reasoning?: number
  cache?: {
    read?: number
    write?: number
  }
}

type MessageLike = {
  type?: string
  time?: MessageTime
  tokens?: MessageTokens
  cost?: number
}

type SessionTime = {
  created?: number
  updated?: number
  busy?: number
  idle?: number
}

type SessionLike = {
  title?: string
  cost?: number
  tokens?: MessageTokens
  time?: SessionTime
}

/**
 * Ausschnitt des Plugin-Kontexts, den der Report braucht. `Plugin.Context`
 * aus `@opencode/plugin` erfüllt diese Struktur; die lokale Definition hält
 * das Modul frei von Laufzeit- und GUI-Abhängigkeiten.
 */
export type ReportContext = {
  session: {
    get(input: { sessionID: string }): Promise<SessionLike>
    context(input: { sessionID: string }): Promise<ReadonlyArray<MessageLike>>
  }
}

type Span = [start: number, end: number]

function toNumber(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function messageTokens(tokens: MessageTokens | undefined): TokenCounts {
  const cache = tokens?.cache ?? {}
  return {
    input: toNumber(tokens?.input),
    output: toNumber(tokens?.output),
    reasoning: toNumber(tokens?.reasoning),
    cacheRead: toNumber(cache.read),
    cacheWrite: toNumber(cache.write),
  }
}

function clampSpan(start: unknown, end: unknown, from: number, to: number): Span | null {
  if (typeof start !== "number" || typeof end !== "number") return null
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null
  const s = Math.max(Math.trunc(start), from)
  const e = Math.min(Math.trunc(end), to)
  return e > s ? [s, e] : null
}

function isAssistant(message: MessageLike): boolean {
  return message.type === "assistant"
}

/**
 * Erzeugt den Markdown-Report für `sessionID` (sonst `OPENCODE_SESSION_ID`).
 *
 * Fehlende optionale API-Felder werden als „-“ ausgegeben:
 * `time.firstToken` (bis 1. Token), `time.idle` (Fallback `time.updated`) und
 * `time.completed` bei abgebrochenen Antworten (Fallback `time.streamed`).
 * Details im Modulkopf.
 */
export async function buildReport(
  ctx: ReportContext,
  sessionID?: string,
  options: ReportOptions = {},
): Promise<string> {
  const id = (sessionID ?? process.env.OPENCODE_SESSION_ID ?? "").trim()
  if (id.length === 0) throw new Error("Keine Session-ID verfügbar.")

  const [session, messages] = await Promise.all([
    ctx.session.get({ sessionID: id }),
    ctx.session.context({ sessionID: id }),
  ])

  const assistants = messages.filter(isAssistant)
  const now = Date.now()

  const totals = messageTokens(session.tokens)

  // --- Session-Fenster -----------------------------------------------------
  const lastTime = assistants.length > 0 ? assistants[assistants.length - 1].time : undefined
  const streaming = assistants.length > 0 && !lastTime?.completed

  let windowStart = session.time?.created ?? 0
  let windowEnd = streaming ? now : session.time?.idle || session.time?.updated || now
  if (!windowStart) windowStart = windowEnd
  if (windowEnd < windowStart) windowEnd = windowStart

  // --- Assistant-Nachrichten: begrenzte Spanne + Token --------------------
  type RawAnswer = {
    interval: Span | null
    firstToken: number | null
    tokens: TokenCounts
  }
  const rawAnswers: RawAnswer[] = []
  for (let i = 0; i < assistants.length; i++) {
    const message = assistants[i]
    const time = message.time ?? {}
    const isLast = i === assistants.length - 1
    const end = time.completed ?? time.streamed ?? (isLast && streaming ? now : undefined)
    const interval = clampSpan(time.created, end, windowStart, windowEnd)
    const rawFirst = toNumber(time.firstToken)
    rawAnswers.push({
      interval,
      firstToken: rawFirst > 0 && interval ? Math.max(rawFirst, interval[0]) : null,
      tokens: messageTokens(message.tokens),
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
  let assistantIndex = 0
  for (const message of messages) {
    if (message.type === "user") {
      closeTurn()
      turn = { start: null, end: null, tokens: emptyTokens() }
      continue
    }
    if (!isAssistant(message)) continue
    const answer = rawAnswers[assistantIndex++]
    if (!answer || !turn) continue
    addTokens(turn.tokens, answer.tokens)
    if (!answer.interval) continue
    if (turn.start === null) turn.start = answer.interval[0]
    turn.end = answer.interval[1]
  }
  closeTurn()

  const wall = Math.max(0, windowEnd - windowStart)
  const data: ReportInput = {
    sessionID: id,
    title: session.title ?? "",
    cost: toNumber(session.cost),
    totals,
    answers,
    turns,
    timings: summarize(spans, wall, unionLength(intervals)),
  }

  return renderReport(data, options)
}
