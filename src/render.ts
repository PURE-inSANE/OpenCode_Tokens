/**
 * Gemeinsamer Renderer für den Token-Report.
 *
 * `report-db.ts` (SQLite) und `report.ts` (Client-API) erzeugen nur die
 * Datenstruktur (`ReportInput`); dieses Modul formatiert sie. Dadurch sind
 * beide TS-Pfade byte-identisch und `bin/token_usage.py` kann dieselbe
 * Ausgabe spiegeln.
 *
 * Formatierung: Zahlen, Prozentwerte, Datum und Uhrzeit laufen über
 * `Intl.NumberFormat`/`Intl.DateTimeFormat` mit der Locale `de` oder `en`
 * (Fallback `de`). Zeitstempel werden aus `formatToParts` zusammengesetzt,
 * damit ICU-Varianten (z. B. "24:00" oder "3:04:05 PM") die Ausgabe nicht
 * verändern. `fixed()` rundet wie Pythons `round()` (bankers rounding), damit
 * TS und Python bei exakten .5-Fällen dieselben Ziffern liefern.
 */

export type TokenCounts = {
  input: number
  output: number
  reasoning: number
  cacheRead: number
  cacheWrite: number
}

/** Eine Assistant-Nachricht (Spanne bereits auf das Fenster begrenzt). */
export type AnswerEntry = {
  start: number
  end: number
  firstToken: number | null
  tokens: TokenCounts
}

/** Ein Turn: erste Assistant-Nachricht bis Ende (bereits begrenzt). */
export type TurnEntry = {
  start: number
  end: number
  tokens: TokenCounts
}

export type SessionTimings = {
  wall: number
  compute: number
  idle: number
  share: number
  count: number
  average: number
}

export type ReportInput = {
  sessionID: string
  title: string
  /** Exakte Session-Kosten in USD; `null` mit Modellfilter (dann `-`). */
  cost: number | null
  totals: TokenCounts
  answers: AnswerEntry[]
  turns: TurnEntry[]
  timings: SessionTimings
  now?: Date
  /** Angezeigter Modellfilter (`id` oder `providerID/id`), `undefined` = alle. */
  model?: string
  /** Anzahl einbezogener Sessions; gesetzt, wenn Untersitzungen einbezogen sind. */
  sessionCount?: number
  /** `true`, wenn Untersitzungen einbezogen sind (steuert die Kopfzeile). */
  includeChildren?: boolean
  /** Gesetzt, wenn der Modellfilter keine Assistant-Nachricht gefunden hat. */
  noDataModel?: string
}

/** Preise des Session-Modells in USD pro 1 Mio. Tokens. */
export type Price = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export type ReportOptions = {
  locale?: string
  answers?: number
  /** Ohne Preis bleibt die Turn-Kostenspalte auf `-`. */
  price?: Price
  /**
   * Modellfilter: exakter, case-insensitiver Vergleich gegen `model.id` oder
   * `providerID/id`. Ohne Filter zählen alle Modelle.
   */
  model?: string
  /** Untersitzungen (`session_v2.parent_id`) einbeziehen. Default `false`. */
  includeChildren?: boolean
}

export type LocaleCode = "de" | "en"

export const DEFAULT_ANSWERS = 3
export const MAX_ANSWERS = 10

export function emptyTokens(): TokenCounts {
  return { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
}

export function addTokens(target: TokenCounts, source: TokenCounts): void {
  target.input += source.input
  target.output += source.output
  target.reasoning += source.reasoning
  target.cacheRead += source.cacheRead
  target.cacheWrite += source.cacheWrite
}

export function resolveLocale(value?: string): LocaleCode {
  const raw = (value ?? "").trim().toLowerCase()
  return raw.startsWith("en") ? "en" : "de"
}

/** `answers` klemmt auf 1..10, Default 3. */
export function resolveAnswers(value?: number): number {
  if (value === undefined || value === null) return DEFAULT_ANSWERS
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_ANSWERS
  const truncated = Math.trunc(n)
  if (truncated < 1) return 1
  if (truncated > MAX_ANSWERS) return MAX_ANSWERS
  return truncated
}

/** Pythons `round()` (banker's rounding) für exakte .5-Fälle. */
export function pyRound(value: number): number {
  if (!Number.isFinite(value)) return 0
  const floor = Math.floor(value)
  const diff = value - floor
  if (diff > 0.5) return floor + 1
  if (diff < 0.5) return floor
  return floor % 2 === 0 ? floor : floor + 1
}

/** Vereinigungslänge der Intervalle (Compute-Zeit). */
export function unionLength(intervals: ReadonlyArray<readonly [number, number]>): number {
  const sorted = intervals.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const merged: Array<[number, number]> = []
  for (const [start, end] of sorted) {
    const current = merged[merged.length - 1]
    if (current && start <= current[1]) {
      if (end > current[1]) current[1] = end
    } else {
      merged.push([start, end])
    }
  }
  return merged.reduce((sum, [start, end]) => sum + (end - start), 0)
}

/**
 * Compute = min(Vereinigung, Wall), Idle = max(0, Wall - Compute), Anteil <= 100 %.
 * `Ø Antwort` = Gesamtdauer aller Spannen / Anzahl der Spannen; Compute nutzt
 * die Vereinigung derselben begrenzten Spannen.
 */
export function summarize(spans: number[], wall: number, unionMs: number): SessionTimings {
  const safeWall = Math.max(0, wall)
  const compute = Math.min(Math.max(0, unionMs), safeWall)
  const idle = Math.max(0, safeWall - compute)
  const share = safeWall > 0 ? Math.min(100, pyRound((100 * compute) / safeWall)) : 0
  const count = spans.length
  const total = spans.reduce((sum, value) => sum + value, 0)
  const average = count > 0 ? total / count : 0
  return { wall: safeWall, compute, idle, share, count, average }
}

/**
 * Kennzahlen über mehrere Sessions (Untersitzungen). `wall` ist das Fenster der
 * Eltern-Session, `computeMs` die Summe der Vereinigungen je Session. Die
 * Kind-Sessions können parallel laufen, `Compute` ist daher nur eine Obergrenze
 * der Eltern-Wartezeit; `Wartezeit = max(0, Dauer - Compute)` bleibt trotzdem
 * >= 0, weil die Kinder in der Regel im Elternfenster liegen.
 *
 * Ohne Untersitzungen entspricht das Ergebnis `summarize(spans, wall, union)`.
 */
export function summarizeSessions(
  spans: number[],
  wall: number,
  computeMs: number,
): SessionTimings {
  const safeWall = Math.max(0, wall)
  const compute = Math.max(0, computeMs)
  const idle = Math.max(0, safeWall - compute)
  const share = safeWall > 0 ? Math.min(100, pyRound((100 * compute) / safeWall)) : 0
  const count = spans.length
  const total = spans.reduce((sum, value) => sum + value, 0)
  const average = count > 0 ? total / count : 0
  return { wall: safeWall, compute, idle, share, count, average }
}

type Labels = {
  session: string
  stand: string
  model: string
  all: string
  sessions: string
  childrenSuffix: string
  noModelData: string
  answers: string
  turns: string
  time: string
  duration: string
  firstToken: string
  input: string
  cacheRead: string
  reasoning: string
  output: string
  cacheWrite: string
  cr: string
  cost: string
  tokPerSec: string
  compute: string
  idle: string
  share: string
  answerCount: string
  avgAnswer: string
  total: string
  max: string
  turnCost: string
}

const LABELS: Record<LocaleCode, Labels> = {
  de: {
    session: "Sitzung",
    stand: "Stand",
    model: "Modell",
    all: "alle",
    sessions: "Sitzungen",
    childrenSuffix: "inkl. Untersitzungen",
    noModelData: "Keine Daten für Modell",
    answers: "Letzte Antworten",
    turns: "Letzte Runden",
    time: "Zeit",
    duration: "Dauer",
    firstToken: "bis 1. Token",
    input: "Input",
    cacheRead: "Cache-Read",
    reasoning: "Reasoning",
    output: "Output",
    cacheWrite: "Cache-Write",
    cr: "CR%",
    cost: "Kosten",
    tokPerSec: "tok/s",
    compute: "Aktivzeit",
    idle: "Wartezeit",
    share: "Aktivanteil",
    answerCount: "Antworten",
    avgAnswer: "Ø Antwort",
    total: "Summe",
    max: "max",
    turnCost: "≈ Kosten",
  },
  en: {
    session: "Session",
    stand: "As of",
    model: "Model",
    all: "all",
    sessions: "Sessions",
    childrenSuffix: "incl. sub-sessions",
    noModelData: "No data for model",
    answers: "Last answers",
    turns: "Last turns",
    time: "Time",
    duration: "Duration",
    firstToken: "to 1st token",
    input: "Input",
    cacheRead: "Cache-Read",
    reasoning: "Reasoning",
    output: "Output",
    cacheWrite: "Cache-Write",
    cr: "CR%",
    cost: "Cost",
    tokPerSec: "tok/s",
    compute: "Compute",
    idle: "Idle",
    share: "Compute share",
    answerCount: "Answers",
    avgAnswer: "Avg answer",
    total: "Total",
    max: "max",
    turnCost: "≈ Cost",
  },
}

/** Fußnoten am Report-Ende, eine Zeile pro Hinweis. */
type Footnotes = {
  rate: string
  cr: string
  cost: string
}

const FOOTNOTES: Record<LocaleCode, Footnotes> = {
  de: {
    rate:
      "tok/s: Input/Cache-Read über Prefill-Zeit (bis 1. Token), " +
      "Reasoning/Output über Generierungszeit.",
    cr: "CR%: Cache-Read / (Input + Cache-Read).",
    cost:
      '≈ Kosten: geschätzt aus Tokens × Modellpreis (USD pro 1 Mio); ' +
      '"-" wenn kein Preis bekannt.',
  },
  en: {
    rate:
      "tok/s: Input/Cache-Read over prefill time (to 1st token), " +
      "Reasoning/Output over generation time.",
    cr: "CR%: Cache-Read / (Input + Cache-Read).",
    cost:
      '≈ Cost: estimated from tokens × model price (USD per 1M); ' +
      '"-" when no price is known.',
  },
}

const LOCALE_TAG: Record<LocaleCode, string> = { de: "de-DE", en: "en-US" }

type Formatter = {
  int(value: unknown): string
  fixed(value: number, digits: number): string
  dur(ms: number | null | undefined): string
  time(ms: number): string
  span(start: number, end: number): string
  stamp(date: Date): string
  ratio(read: number, total: number): string
}

function toNumber(value: unknown): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function createFormatter(locale: LocaleCode): Formatter {
  const tag = LOCALE_TAG[locale]
  const intFmt = new Intl.NumberFormat(tag, { maximumFractionDigits: 0, useGrouping: true })
  const decimal =
    new Intl.NumberFormat(tag)
      .formatToParts(1.5)
      .find((part) => part.type === "decimal")?.value ?? (locale === "de" ? "," : ".")
  const timeFmt = new Intl.DateTimeFormat(tag, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  })
  const dateFmt = new Intl.DateTimeFormat(tag, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })

  const partOf = (date: Date, fmt: Intl.DateTimeFormat, type: Intl.DateTimeFormatPartTypes) =>
    fmt.formatToParts(date).find((part) => part.type === type)?.value ?? "00"

  const pad = (text: string) => (text.length >= 2 ? text : `0${text}`)
  const pad2 = (value: number) => String(Math.trunc(value)).padStart(2, "0")

  const fixed = (value: number, digits: number): string => {
    if (!Number.isFinite(value)) return digits > 0 ? `0${decimal}${"0".repeat(digits)}` : "0"
    const scale = 10 ** digits
    const units = pyRound(value * scale)
    const negative = units < 0
    const abs = Math.abs(units)
    const whole = Math.floor(abs / scale)
    const rest = Math.round(abs - whole * scale)
    if (digits <= 0) return (negative && whole > 0 ? "-" : "") + intFmt.format(whole)
    const head = `${intFmt.format(whole)}${decimal}${String(rest).padStart(digits, "0")}`
    return negative && (whole > 0 || rest > 0) ? `-${head}` : head
  }

  const dur = (ms: number | null | undefined): string => {
    if (ms === null || ms === undefined) return "-"
    const n = Number(ms)
    if (!Number.isFinite(n)) return "-"
    const s = Math.max(0, n) / 1000
    if (s < 60) return `${fixed(s, 1)} s`
    const m = Math.floor(s / 60)
    if (m < 60) return `${intFmt.format(m)} min ${pad2(Math.floor(s % 60))} s`
    const h = Math.floor(m / 60)
    return `${intFmt.format(h)} h ${pad2(m % 60)} min`
  }

  const time = (ms: number): string => {
    if (!Number.isFinite(ms)) return "-"
    const date = new Date(ms)
    const hour = pad(partOf(date, timeFmt, "hour"))
    const minute = pad(partOf(date, timeFmt, "minute"))
    const second = pad(partOf(date, timeFmt, "second"))
    return `${hour}:${minute}:${second}`
  }

  const stamp = (date: Date): string => {
    const day = pad(partOf(date, dateFmt, "day"))
    const month = pad(partOf(date, dateFmt, "month"))
    const year = partOf(date, dateFmt, "year")
    const datePart = locale === "de" ? `${day}.${month}.${year}` : `${month}/${day}/${year}`
    return `${datePart} ${time(date.getTime())}`
  }

  return {
    int: (value) => intFmt.format(Math.trunc(toNumber(value))),
    fixed,
    dur,
    time,
    span: (start, end) => `${time(start)}–${time(end)}`,
    stamp,
    ratio: (read, total) =>
      toNumber(total) > 0 ? `${fixed((100 * toNumber(read)) / toNumber(total), 1)} %` : "-",
  }
}

function tableRow(cells: string[]): string {
  return `| ${cells.join(" | ")} |`
}

function tableAlign(columns: number): string {
  const cells = Array.from({ length: columns }, (_, index) => (index === 0 ? "---" : "---:"))
  return tableRow(cells)
}

function dashRow(columns: number): string {
  return tableRow(Array.from({ length: columns }, () => "-"))
}

/** Unter dieser Generierungszeit ist `tok/s` nicht aussagekräftig. */
const MIN_RATE_MS = 200

/**
 * `tok/s` aus Output und Spanne. `null`, wenn die Spanne unter 200 ms liegt;
 * die Aufrufer verlangen zusätzlich einen bekannten Start (erster Token bzw.
 * Output > 0 bei Runden).
 */
function rateOf(output: number, start: number, end: number): number | null {
  const span = end - start
  if (!Number.isFinite(span) || span < MIN_RATE_MS) return null
  return (output / span) * 1000
}

function rateCell(value: number | null, f: Formatter): string {
  return value === null ? "-" : f.fixed(value, 1)
}

/** Ab dieser Rate entfällt die Dezimale (1000 statt 1.000,0). */
const RATE_DECIMAL_LIMIT = 100

function totalRate(value: number | null, f: Formatter): string {
  return value === null ? "-" : f.fixed(value, value >= RATE_DECIMAL_LIMIT ? 0 : 1)
}

/** Aggregat-Rate; `null`, wenn die Summe der Zeitbasis unter 200 ms liegt. */
function aggregateRate(tokens: number, ms: number): number | null {
  if (!Number.isFinite(ms) || ms < MIN_RATE_MS) return null
  return (tokens / ms) * 1000
}

type SessionRates = {
  input: number | null
  cacheRead: number | null
  reasoning: number | null
  output: number | null
}

/**
 * Raten der Sitzungs-Summenzeile über alle Antworten im Session-Fenster mit
 * bekanntem ersten Token: Input/Cache-Read über Σ (erstes Token − Start),
 * Reasoning/Output über Σ (Ende − erstes Token).
 */
function sessionRates(answers: AnswerEntry[]): SessionRates {
  let prefillInput = 0
  let prefillCache = 0
  let prefillMs = 0
  let reasoning = 0
  let output = 0
  let generationMs = 0
  for (const entry of answers) {
    const first = entry.firstToken
    if (first === null || first < entry.start || first > entry.end) continue
    prefillInput += entry.tokens.input
    prefillCache += entry.tokens.cacheRead
    prefillMs += first - entry.start
    reasoning += entry.tokens.reasoning
    output += entry.tokens.output
    generationMs += entry.end - first
  }
  return {
    input: aggregateRate(prefillInput, prefillMs),
    cacheRead: aggregateRate(prefillCache, prefillMs),
    reasoning: aggregateRate(reasoning, generationMs),
    output: aggregateRate(output, generationMs),
  }
}

function answerCells(entry: AnswerEntry, f: Formatter, write: boolean): string[] {
  const total = entry.tokens.input + entry.tokens.cacheRead
  const firstAt =
    entry.firstToken !== null && entry.firstToken >= entry.start && entry.firstToken <= entry.end
      ? entry.firstToken
      : null
  const first = firstAt === null ? "-" : f.dur(firstAt - entry.start)
  const rate = firstAt === null ? null : rateOf(entry.tokens.output, firstAt, entry.end)
  const cells = [
    f.time(entry.start),
    f.dur(entry.end - entry.start),
    first,
    f.int(entry.tokens.input),
    f.int(entry.tokens.cacheRead),
    f.int(entry.tokens.reasoning),
    f.int(entry.tokens.output),
    rateCell(rate, f),
    f.ratio(entry.tokens.cacheRead, total),
  ]
  if (write) cells.push(f.int(entry.tokens.cacheWrite))
  return cells
}

function turnCells(
  entry: TurnEntry,
  f: Formatter,
  write: boolean,
  price: Price | undefined,
): string[] {
  const total = entry.tokens.input + entry.tokens.cacheRead
  const rate =
    entry.tokens.output > 0 ? rateOf(entry.tokens.output, entry.start, entry.end) : null
  const cells = [
    f.span(entry.start, entry.end),
    f.dur(entry.end - entry.start),
    f.int(entry.tokens.input),
    f.int(entry.tokens.cacheRead),
    f.int(entry.tokens.reasoning),
    f.int(entry.tokens.output),
    rateCell(rate, f),
    f.ratio(entry.tokens.cacheRead, total),
  ]
  if (write) cells.push(f.int(entry.tokens.cacheWrite))
  const cost = turnCost(entry.tokens, price)
  cells.push(cost === null ? "-" : `≈ ${f.fixed(cost, 4)}`)
  return cells
}

/**
 * Grobe Turn-Kosten aus den Nachrichten-Tokens × Modellpreis (USD/1 Mio.).
 * `null` ohne Preis oder wenn alle Raten 0 sind.
 */
function turnCost(tokens: TokenCounts, price: Price | undefined): number | null {
  if (!price) return null
  const rates = [price.input, price.output, price.cacheRead, price.cacheWrite]
  if (!rates.some((rate) => Number.isFinite(rate) && rate > 0)) return null
  const total =
    tokens.input * price.input +
    tokens.output * price.output +
    tokens.cacheRead * price.cacheRead +
    tokens.cacheWrite * price.cacheWrite
  return total / 1_000_000
}

/** Längster Eintrag der übergebenen Liste (bei Gleichstand der früheste). */
function longestOf<T extends { start: number; end: number }>(entries: T[]): T {
  let longest = entries[0]
  for (const entry of entries) {
    if (entry.end - entry.start > longest.end - longest.start) longest = entry
  }
  return longest
}

/**
 * Rendert den kompletten Markdown-Report. `answers` begrenzt die Zeilen der
 * Abschnitte 1 und 2 (1..10, Default 3); die Session-Zahlen bleiben global.
 * Beide Abschnitte zeigen alle begrenzten Einträge inklusive der laufenden
 * Nachricht/Runde; `max` gilt über dieselbe Gesamtmenge.
 */
export function renderReport(input: ReportInput, options: ReportOptions = {}): string {
  const locale = resolveLocale(options.locale)
  const limit = resolveAnswers(options.answers)
  const f = createFormatter(locale)
  const L = LABELS[locale]
  // Mit Modellfilter ist kein Modellpreis eindeutig zuzuordnen; die
  // Turn-Schätzung entfällt dann ("-").
  const price = options.model ? undefined : options.price

  const answers = input.answers.slice(-limit).reverse()
  const turns = input.turns.slice(-limit).reverse()

  // `max` gilt global über alle Antworten/Turns im Session-Fenster,
  // nicht nur über die angezeigten Zeilen.
  const maxAnswer = input.answers.length > 0 ? longestOf(input.answers) : undefined
  const maxTurn = input.turns.length > 0 ? longestOf(input.turns) : undefined

  const lines: string[] = []
  lines.push(`${L.session}: ${input.title || "-"} (${input.sessionID})`)
  lines.push(`${L.stand}: ${f.stamp(input.now ?? new Date())}`)
  lines.push(`${L.model}: ${input.model && input.model.length > 0 ? input.model : L.all}`)
  if (input.includeChildren) {
    lines.push(`${L.sessions}: ${f.int(input.sessionCount ?? 1)} (${L.childrenSuffix})`)
  }
  if (input.noDataModel) lines.push(`${L.noModelData} ${input.noDataModel}`)
  lines.push("")

  // --- Abschnitt 1: letzte Antworten --------------------------------------
  lines.push(L.answers)
  lines.push("")
  const answerWrite = answers.some((entry) => entry.tokens.cacheWrite > 0)
  const answerHead = [
    L.time,
    L.duration,
    L.firstToken,
    L.input,
    L.cacheRead,
    L.reasoning,
    L.output,
    L.tokPerSec,
    L.cr,
  ]
  if (answerWrite) answerHead.push(L.cacheWrite)
  lines.push(tableRow(answerHead))
  lines.push(tableAlign(answerHead.length))
  if (answers.length === 0) {
    lines.push(dashRow(answerHead.length))
  } else {
    for (const entry of answers) lines.push(tableRow(answerCells(entry, f, answerWrite)))
    lines.push("")
    lines.push(`${L.max} · ${answerCells(maxAnswer!, f, answerWrite).join(" · ")}`)
  }
  lines.push("")

  // --- Abschnitt 2: letzte Turns ------------------------------------------
  lines.push(L.turns)
  lines.push("")
  const turnWrite = turns.some((entry) => entry.tokens.cacheWrite > 0)
  const turnHead = [
    L.time,
    L.duration,
    L.input,
    L.cacheRead,
    L.reasoning,
    L.output,
    L.tokPerSec,
    L.cr,
  ]
  if (turnWrite) turnHead.push(L.cacheWrite)
  turnHead.push(L.turnCost)
  lines.push(tableRow(turnHead))
  lines.push(tableAlign(turnHead.length))
  if (turns.length === 0) {
    lines.push(dashRow(turnHead.length))
  } else {
    for (const entry of turns) lines.push(tableRow(turnCells(entry, f, turnWrite, price)))
    lines.push("")
    lines.push(`${L.max} · ${turnCells(maxTurn!, f, turnWrite, price).join(" · ")}`)
  }
  lines.push("")

  // --- Abschnitt 3: Session -----------------------------------------------
  lines.push(L.session)
  lines.push("")
  const t = input.timings
  const timeHead = [L.duration, L.compute, L.idle, L.share, L.answerCount, L.avgAnswer]
  lines.push(tableRow(timeHead))
  lines.push(tableAlign(timeHead.length))
  if (t.count > 0 || t.compute > 0) {
    lines.push(
      tableRow([
        f.dur(t.wall),
        f.dur(t.compute),
        f.dur(t.idle),
        `${f.int(t.share)} %`,
        f.int(t.count),
        t.count > 0 ? f.dur(t.average) : "-",
      ]),
    )
  } else {
    lines.push(tableRow([f.dur(t.wall), "-", "-", "-", "0", "-"]))
  }
  lines.push("")

  const totals = input.totals
  const tokenWrite = totals.cacheWrite > 0
  const tokenHead = ["", L.input, L.cacheRead, L.reasoning, L.output, L.cr, L.cost]
  if (tokenWrite) tokenHead.push(L.cacheWrite)
  lines.push(tableRow(tokenHead))
  lines.push(tableAlign(tokenHead.length))
  const tokenCells = [
    L.total,
    f.int(totals.input),
    f.int(totals.cacheRead),
    f.int(totals.reasoning),
    f.int(totals.output),
    f.ratio(totals.cacheRead, totals.input + totals.cacheRead),
    input.cost === null ? "-" : `${f.fixed(toNumber(input.cost), 4)} USD`,
  ]
  if (tokenWrite) tokenCells.push(f.int(totals.cacheWrite))
  lines.push(tableRow(tokenCells))
  // Zweite Datenzeile: Raten über die Summen; CR%, Kosten und Cache-Write bleiben leer.
  const rates = sessionRates(input.answers)
  const rateCells = [
    L.tokPerSec,
    totalRate(rates.input, f),
    totalRate(rates.cacheRead, f),
    totalRate(rates.reasoning, f),
    totalRate(rates.output, f),
    "",
    "",
  ]
  if (tokenWrite) rateCells.push("")
  lines.push(tableRow(rateCells))
  lines.push("")

  // --- Fußnoten -----------------------------------------------------------
  const notes = FOOTNOTES[locale]
  lines.push(notes.rate)
  lines.push(notes.cr)
  // Der Kostenhinweis erscheint nur, wenn mindestens eine Turn-Zeile Kosten zeigt.
  if (turns.some((entry) => turnCost(entry.tokens, price) !== null)) lines.push(notes.cost)

  return lines.join("\n")
}
