import {
  Command,
  Panel,
  Plugin,
  usePlugin,
  type PanelTab,
  type SessionRef,
} from "@opencode/plugin/gui"
import { For, Show, createEffect, createMemo, createResource, createSignal } from "solid-js"
import { TokenUsage } from "./rpc.ts"

type Align = "left" | "right" | "center"
type TableBlock = { kind: "table"; header: string[]; rows: string[][]; align: Align[] }
type TextBlock = { kind: "text"; text: string }
type Block = TableBlock | TextBlock

const BASE_TAB = "report"
const EXTRA_PREFIX = "report-"

/** Kleinste Zeilenzahl, falls die Plugin-Option `answers` fehlt oder unbrauchbar ist. */
const DEFAULT_ANSWERS = 3

/** Sprachteil aus `navigator.language` (`de-DE` → `de`), Fallback `de`. */
function uiLocale(): string {
  const raw = typeof navigator === "undefined" ? "" : (navigator.language ?? "")
  const base = raw.split("-")[0]?.trim().toLowerCase() ?? ""
  return base.length > 0 ? base : "de"
}

/** `answers` aus den Plugin-Optionen (`opencode.jsonc`), sonst 3. */
function pluginAnswers(options: { readonly [key: string]: unknown }): number {
  const value = options.answers
  return typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_ANSWERS
}

/** Nonce je Tab: nur das Panel, dessen Eintrag steigt, lädt neu. */
const [nonces, setNonces] = createSignal<Record<string, number>>({})

const nonceFor = (id: string): number => nonces()[id] ?? 0

const bump = (id: string): void => {
  setNonces((current) => ({ ...current, [id]: (current[id] ?? 0) + 1 }))
}

/** Höchste Zeilenzahl pro Tabelle (`tokens 10`). */
const MAX_ANSWERS = 10

/**
 * Zeilenanzahl je Tab, gesetzt über `/tokens <n>`. Ohne Eintrag gilt die
 * Plugin-Option `answers`, sonst 3; Zusatz-Panels bleiben beim Default.
 */
const [answersByTab, setAnswersByTab] = createSignal<Record<string, number>>({})

const answersFor = (id: string, fallback: number): number => answersByTab()[id] ?? fallback

/** Modellfilter je Tab (`""` = alle Modelle, sonst `providerID/id` bzw. `id`). */
const [modelByTab, setModelByTab] = createSignal<Record<string, string>>({})

const modelFor = (id: string): string => modelByTab()[id] ?? ""

/** Untersitzungen je Tab; Default an. */
const [childrenByTab, setChildrenByTab] = createSignal<Record<string, boolean>>({})

const childrenFor = (id: string): boolean => childrenByTab()[id] ?? true

/** Tab-Titel: `report` ohne, `report-…` mit Uhrzeit als Suffix. */
function tabTitle(id: string): string {
  if (id === BASE_TAB) return "Token-Verbrauch"
  const match = /^report-\d{8}-(\d{2})(\d{2})(\d{2})$/.exec(id)
  if (!match) return "Token-Verbrauch"
  return `Token-Verbrauch ${match[1]}:${match[2]}:${match[3]}`
}

/** Ein Tab-Objekt je ID: ein neues Objekt würde das Label neu rendern. */
const tabCache = new Map<string, PanelTab>()

/**
 * Zuletzt geladener Report je Tab. Der Host mountet das Panel beim Tab-Wechsel
 * neu; ohne Cache liefe `createResource` erneut. Gültig ist ein Eintrag nur bei
 * gleicher Session, Sprache, Zeilenzahl, gleichem Modell/Untersitzungs-Schalter
 * und gleichem Nonce – ein Bump erzwingt so den Neuabruf.
 */
const cache = new Map<
  string,
  {
    session: string
    nonce: number
    locale: string
    answers: number
    model: string
    children: boolean
    text: string
  }
>()

function tabFor(id: string): PanelTab {
  const known = tabCache.get(id)
  if (known) return known

  const tab: PanelTab = { id, title: tabTitle(id), closable: "compact" }
  tabCache.set(id, tab)
  return tab
}

/** `yyyyMMdd-HHmmss` in lokaler Zeit, Grundlage der ID eines Zusatz-Panels. */
function stamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0")
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}` +
    `-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  )
}

/** Eine Markdown-Tabellenzeile in Zellen zerlegen. */
function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim())
}

/** `| --- | :---: |` – die Trennerzeile zwischen Kopf und Rumpf. */
function isSeparator(line: string): boolean {
  const cells = splitRow(line)
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell))
}

/** Spaltenausrichtung aus der Trennerzeile (`---`, `---:`, `:---:`, `:---`). */
function columnAlign(separator: string): Align[] {
  return splitRow(separator).map((cell) => {
    const left = cell.startsWith(":")
    const right = cell.endsWith(":")

    if (left && right) return "center"
    if (right) return "right"
    return "left"
  })
}

/** Zahlen rechtsbündig setzen, Text linksbündig. */
function isNumeric(cell: string): boolean {
  const plain = cell.replace(/[*`_\s]/g, "")
  return plain.length > 0 && /^[-+]?[\d.,]+%?$/.test(plain)
}

function alignOf(block: TableBlock, column: number): Align {
  const declared = block.align[column] ?? "left"
  if (declared !== "left") return declared

  const cells = block.rows.map((row) => row[column] ?? "").filter((cell) => cell.length > 0)
  return cells.length > 0 && cells.every(isNumeric) ? "right" : "left"
}

function parseReport(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n")
  const blocks: Block[] = []
  let paragraph: string[] = []

  const flush = () => {
    const text = paragraph.join("\n").trim()
    if (text.length > 0) blocks.push({ kind: "text", text })
    paragraph = []
  }

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!
    if (line.trim().startsWith("|") && index + 1 < lines.length && isSeparator(lines[index + 1]!)) {
      flush()
      const header = splitRow(line)
      const align = columnAlign(lines[index + 1]!)
      const rows: string[][] = []
      index += 2
      while (index < lines.length && lines[index]!.trim().startsWith("|")) {
        rows.push(splitRow(lines[index]!))
        index++
      }
      index--
      blocks.push({ kind: "table", header, rows, align })
      continue
    }
    paragraph.push(line)
  }

  flush()
  return blocks
}

/** Textblock an Leerzeilen in Absätze teilen (nur Darstellung, kein Parsing). */
function paragraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
}

/** Abschnittsüberschriften des Reports (DE/EN), kleingeschrieben verglichen. */
const HEADINGS = new Set([
  "letzte antworten",
  "letzte runden",
  "letzte turns",
  "sitzung",
  "session",
  "last answers",
  "last turns",
])

/** Abschnitt, in dessen Zeile der Refresh-Button sitzt. */
const ANSWERS_HEADINGS = new Set(["letzte antworten", "last answers"])

function plainText(text: string): string {
  return text.replace(/\*\*/g, "").trim()
}

/** Abschnittsüberschriften bekommen mehr Luft nach oben und hervorgehobene Schrift. */
function isHeading(text: string): boolean {
  return HEADINGS.has(plainText(text).toLowerCase())
}

/** Überschrift „Letzte Antworten“/„Last answers“ – hier sitzt der Refresh-Button. */
function isAnswersHeading(text: string): boolean {
  return ANSWERS_HEADINGS.has(plainText(text).toLowerCase())
}

/** Kopflinie `Sitzung: <Titel> (<ID>)` (EN `Session: …`) – leicht fett, keine Abschnittsüberschrift. */
function isSessionHeader(text: string): boolean {
  return /^(sitzung|session):/i.test(plainText(text))
}

/** `max · …`-Zeile: eigener Absatz direkt unter der Tabelle (DE/EN/FR nutzen `max`). */
function isMaxLine(text: string): boolean {
  return /^max\s*·/.test(plainText(text).toLowerCase())
}

/** Fußnotenzeilen am Report-Ende (DE/EN), erkannt am Absatzanfang. */
const FOOTNOTE_PREFIXES = ["tok/s:", "cr%:", "≈ kosten:", "≈ cost:"]

function isFootnote(text: string): boolean {
  const plain = plainText(text).toLowerCase()
  return FOOTNOTE_PREFIXES.some((prefix) => plain.startsWith(prefix))
}

/** Fußnotenabsatz in Einzelzeilen zerlegen; der Report setzt je Fußnote eine Zeile. */
function footnoteEntries(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && isFootnote(line))
}

function paragraphStyle(paragraph: string, last: boolean): Record<string, string> {
  if (isHeading(paragraph)) {
    return {
      margin: "24px 0 8px",
      "font-weight": "600",
      "font-size": "1.15em",
      color: "inherit",
    }
  }
  if (isSessionHeader(paragraph)) return { margin: "0 0 4px", "font-weight": "600" }
  if (isMaxLine(paragraph)) return { margin: "0 0 8px", opacity: "0.85", "text-align": "center" }
  return { margin: last ? "0" : "0 0 8px" }
}

function ReportTable(props: { session: { readonly id: string }; tab: { readonly id: string } }) {
  const ctx = usePlugin()

  const locale = uiLocale()
  const optionAnswers = pluginAnswers(ctx.options)
  const answers = () => answersFor(props.tab.id, optionAnswers)
  const model = () => modelFor(props.tab.id)
  const children = () => childrenFor(props.tab.id)

  /**
   * Modell-Liste der Session (optional inkl. Untersitzungen). Wechselt der
   * Untersitzungs-Schalter, wird neu geladen; ein Modellwechsel nicht.
   */
  const [models] = createResource(
    () => `${props.session.id}|${children()}`,
    async () => {
      const result = await ctx.client.rpc(TokenUsage).models({
        sessionID: props.session.id,
        includeChildren: children(),
      })
      return (result as { models?: string[] }).models ?? []
    },
  )

  /** Stabiler Schlüssel: Tab-ID, Session-ID, Sprache, Zeilenzahl, Modell, Untersitzungen oder der Nonce dieses Tabs lösen neu aus. */
  const source = createMemo(
    () =>
      `${props.tab.id}|${props.session.id}|${locale}|${answers()}|${model()}|` +
      `${children()}|${nonceFor(props.tab.id)}`,
  )

  const [text] = createResource(source, async () => {
    const sessionID = props.session.id
    const nonce = nonceFor(props.tab.id)
    const limit = answers()
    const filter = model()
    const withChildren = children()
    const cached = cache.get(props.tab.id)
    if (
      cached &&
      cached.session === sessionID &&
      cached.nonce === nonce &&
      cached.locale === locale &&
      cached.answers === limit &&
      cached.model === filter &&
      cached.children === withChildren
    ) {
      return cached.text
    }

    const input: {
      sessionID: string
      locale: string
      answers: number
      includeChildren: boolean
      model?: string
    } = { sessionID, locale, answers: limit, includeChildren: withChildren }
    if (filter.length > 0) input.model = filter

    const result = await ctx.client.rpc(TokenUsage).report(input)
    const value = (result as { text: string }).text
    cache.set(props.tab.id, {
      session: sessionID,
      nonce,
      locale,
      answers: limit,
      model: filter,
      children: withChildren,
      text: value,
    })
    return value
  })

  const blocks = createMemo(() => parseReport(text() ?? ""))

  /** Block mit „Letzte Antworten“/„Last answers“; -1, wenn keiner vorhanden ist. */
  const headingBlock = createMemo(() =>
    blocks().findIndex(
      (block) => block.kind === "text" && paragraphs(block.text).some(isAnswersHeading),
    ),
  )

  /** Filterzeile über dem Report: Modellauswahl und Untersitzungs-Schalter. */
  const filterRow = () => (
    <div
      style={{
        display: "flex",
        "align-items": "center",
        gap: "12px",
        "flex-wrap": "wrap",
        "margin-bottom": "8px",
        "font-size": "12px",
      }}
    >
      <label style={{ display: "flex", "align-items": "center", gap: "6px" }}>
        <span style={{ opacity: 0.75 }}>Modell</span>
        <select
          ref={(element) => {
            // Nach dem Neu-Mounten (Tab-Wechsel) bleibt der Filter im Signal;
            // der Effekt zieht die Auswahl auf den aktuellen Wert nach.
            createEffect(() => {
              element.value = model()
            })
          }}
          value={model()}
          onChange={(event) =>
            setModelByTab((current) => ({ ...current, [props.tab.id]: event.currentTarget.value }))
          }
          style={{
            padding: "2px 6px",
            "font-size": "12px",
            "max-width": "260px",
            color: "inherit",
            background: "var(--surface, transparent)",
            border: "1px solid var(--border, #ddd)",
            "border-radius": "4px",
          }}
        >
          <option value="">Alle Modelle</option>
          <For each={models() ?? []}>{(entry) => <option value={entry}>{entry}</option>}</For>
        </select>
      </label>
      <label style={{ display: "flex", "align-items": "center", gap: "6px" }}>
        <input
          type="checkbox"
          checked={children()}
          onChange={(event) =>
            setChildrenByTab((current) => ({
              ...current,
              [props.tab.id]: event.currentTarget.checked,
            }))
          }
        />
        <span>Untersitzungen</span>
      </label>
    </div>
  )

  const refreshButton = () => (
    <button
      type="button"
      onClick={() => bump(props.tab.id)}
      title="Report dieses Panels neu laden"
      style={{
        padding: "2px 10px",
        "font-size": "12px",
        cursor: "pointer",
        color: "inherit",
        background: "var(--surface, transparent)",
        border: "1px solid var(--border, #ddd)",
        "border-radius": "4px",
      }}
    >
      Aktualisieren
    </button>
  )

  const loadingHint = () => (
    <Show when={text.loading}>
      <span style={{ opacity: 0.6, "font-size": "12px" }}>lädt …</span>
    </Show>
  )

  return (
    <div style={{ padding: "12px", overflow: "auto", "font-size": "13px", "line-height": "1.5" }}>
      {filterRow()}
      <Show when={!text.loading && headingBlock() < 0}>
        <div
          style={{
            display: "flex",
            "align-items": "center",
            "justify-content": "flex-start",
            gap: "8px",
            "margin-bottom": "8px",
          }}
        >
          {refreshButton()}
          {loadingHint()}
        </div>
      </Show>
      <Show when={text.error}>
        {(error) => <p style={{ color: "var(--danger, #d33)" }}>Token-Report fehlgeschlagen: {String(error())}</p>}
      </Show>
      <Show when={!text.loading} fallback={<p>Token-Report wird geladen …</p>}>
        <Show when={blocks().length > 0} fallback={<p>Kein Inhalt im Token-Report.</p>}>
          <For each={blocks()}>
            {(block, blockIndex) => (
              <div style={{ "margin-bottom": "12px" }}>
                {block.kind === "table" ? (
                  <table style={{ "border-collapse": "collapse", width: "100%", "margin-top": "4px" }}>
                    <thead>
                      <tr>
                        <For each={block.header}>
                          {(cell, column) => (
                            <th
                              style={{
                                "text-align": alignOf(block, column()),
                                "font-weight": "600",
                                padding: "4px 8px",
                                "border-bottom": "1px solid var(--border, #ddd)",
                                "white-space": "nowrap",
                              }}
                            >
                              {cell.replace(/\*\*/g, "")}
                            </th>
                          )}
                        </For>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={block.rows}>
                        {(row) => (
                          <tr>
                            <For each={block.header}>
                              {(_, column) => (
                                <td
                                  style={{
                                    "text-align": alignOf(block, column()),
                                    padding: "4px 8px",
                                    "border-bottom": "1px solid var(--border, #eee)",
                                    "white-space": "nowrap",
                                  }}
                                >
                                  {(row[column()] ?? "").replace(/\*\*/g, "")}
                                </td>
                              )}
                            </For>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                ) : (
                  (() => {
                    const parts = paragraphs(block.text)
                    const footnotes = parts.flatMap(footnoteEntries)
                    const body = parts.filter((part) => !isFootnote(part))
                    const inline = blockIndex() === headingBlock()

                    return (
                      <>
                        <For each={body}>
                          {(paragraph, index) => (
                            <Show
                              when={inline && isAnswersHeading(paragraph)}
                              fallback={
                                <p
                                  style={paragraphStyle(
                                    paragraph,
                                    index() === body.length - 1 && footnotes.length === 0,
                                  )}
                                >
                                  {paragraph}
                                </p>
                              }
                            >
                              <div
                                style={{
                                  display: "flex",
                                  "justify-content": "space-between",
                                  "align-items": "baseline",
                                  gap: "8px",
                                  margin: "24px 0 8px",
                                }}
                              >
                                <p
                                  style={{
                                    margin: "0",
                                    "font-weight": "600",
                                    "font-size": "1.15em",
                                    color: "inherit",
                                  }}
                                >
                                  {paragraph}
                                </p>
                                <div style={{ display: "flex", "align-items": "center", gap: "6px" }}>
                                  {loadingHint()}
                                  {refreshButton()}
                                </div>
                              </div>
                            </Show>
                          )}
                        </For>
                        <Show when={footnotes.length > 0}>
                          <p
                            style={{
                              margin: "12px 0 0",
                              "font-size": "0.85em",
                              opacity: 0.75,
                            }}
                          >
                            {footnotes.join(" · ")}
                          </p>
                        </Show>
                      </>
                    )
                  })()
                )}
              </div>
            )}
          </For>
        </Show>
      </Show>
    </div>
  )
}

export default Plugin.define({
  setup(ctx) {
    /** Eindeutige ID für ein Zusatz-Panel; Kollisionen im selben Moment rücken sekundenweise weiter. */
    const extraTabID = (session: SessionRef): string => {
      const stored = ctx.layout.stored(session)
      let at = new Date()

      for (;;) {
        const id = `${EXTRA_PREFIX}${stamp(at)}`
        if (!stored.includes(id) && !tabCache.has(id)) return id
        at = new Date(at.getTime() + 1000)
      }
    }

    const HELP_LINES = [
      "tokens (Alias: usage) — Panel öffnen bzw. aktualisieren",
      "tokens neu (new) — zusätzliches Panel mit Zeitstempel",
      "tokens 5 — Zeilen pro Tabelle für dieses Panel (1–10)",
      "tokens model:<id> — nur dieses Modell",
      "tokens sub — Untersitzungen ein/aus",
    ]

    /**
     * Hilfe-Dialog im Dialog-Frame der App (`Ui.Dialog`); `alert`/rohe `<div>`s
     * unter `dialogs.open` rendern dort keinen sichtbaren Inhalt. `invalid`
     * ergänzt das abgelehnte Argument. Kein Panel, kein RPC.
     */
    const showHelp = (invalid?: string): void => {
      ctx.dialogs.open((dialog) => (
        <ctx.ui.Dialog
          title="Token-Verbrauch — Hilfe"
          footer={<ctx.ui.Button onClick={() => dialog.close()}>Schließen</ctx.ui.Button>}
        >
          <div style={{ display: "flex", "flex-direction": "column", gap: "6px" }}>
            <Show when={invalid !== undefined}>
              <p style={{ margin: "0", color: "var(--danger, #d33)" }}>Ungültig: {invalid}</p>
            </Show>
            <p style={{ margin: "0" }}>{HELP_LINES[0]}</p>
            <p style={{ margin: "0" }}>{HELP_LINES[1]}</p>
            <p style={{ margin: "0" }}>{HELP_LINES[2]}</p>
            <p style={{ margin: "0" }}>{HELP_LINES[3]}</p>
            <p style={{ margin: "0" }}>{HELP_LINES[4]}</p>
          </div>
        </ctx.ui.Dialog>
      ))
    }

    /** `?`/`help` zeigt die Hilfe, `neu`/`new` öffnet ein Zusatz-Panel, eine Zahl setzt die Zeilen. */
    const open = (input?: string) => {
      const argument = (input ?? "").trim()
      const keyword = argument.toLowerCase()

      if (keyword === "?" || keyword === "help") {
        showHelp()
        return
      }

      const session = ctx.sessions.current()
      if (!session) return

      if (keyword === "neu" || keyword === "new") {
        ctx.layout.open(`${ctx.id}:${extraTabID(session)}`, session)
        return
      }

      if (argument.length > 0) {
        // Argumente: Zahl (Zeilen), `model:<id>` (Filter) und `sub`
        // (Untersitzungen umschalten) – auch kombiniert.
        let changed = false
        for (const token of argument.split(/\s+/)) {
          if (token.length === 0) continue
          const lower = token.toLowerCase()
          if (lower === "sub") {
            setChildrenByTab((current) => ({ ...current, [BASE_TAB]: !childrenFor(BASE_TAB) }))
            changed = true
            continue
          }
          if (lower.startsWith("model:")) {
            setModelByTab((current) => ({ ...current, [BASE_TAB]: token.slice(6).trim() }))
            changed = true
            continue
          }
          const parsed = /^\d+$/.test(token) ? Number(token) : Number.NaN
          if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_ANSWERS) {
            showHelp(token)
            return
          }
          setAnswersByTab((current) => ({ ...current, [BASE_TAB]: parsed }))
          changed = true
        }

        if (changed) bump(BASE_TAB)
        ctx.layout.open(`${ctx.id}:${BASE_TAB}`, session)
        return
      }

      if (ctx.layout.stored(session).includes(BASE_TAB)) bump(BASE_TAB)
      ctx.layout.open(`${ctx.id}:${BASE_TAB}`, session)
    }

    ctx.add(Command, (): Command => ({
      id: "tokens",
      title: "Token-Verbrauch",
      group: "Token",
      slash: { name: "tokens", arguments: true },
      enabled: !!ctx.sessions.current(),
      run: open,
    }))

    ctx.add(Command, (): Command => ({
      id: "usage",
      title: "Token-Verbrauch (Alias)",
      group: "Token",
      slash: { name: "usage", arguments: true },
      enabled: !!ctx.sessions.current(),
      run: open,
    }))

    ctx.add(Panel, {
      id: BASE_TAB,
      region: "side",
      // Breitere Session-Mindestbreite, damit die Tokenspalten ohne Umbruch passen.
      wide: true,
      list: (input) =>
        input.open.filter((id) => id === BASE_TAB || id.startsWith(EXTRA_PREFIX)).map(tabFor),
      render: (props) => <ReportTable session={props.session} tab={props.tab} />,
    })
  },
})
