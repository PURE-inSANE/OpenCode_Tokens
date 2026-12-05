import { Plugin } from "@opencode/plugin/tui"
import { SyntaxStyle, type ScrollBoxRenderable } from "@opentui/core"
import { createSignal } from "solid-js"
import { buildDbReport, databasePath, latestSessionId } from "./src/report-db.ts"
import { DEFAULT_ANSWERS, MAX_ANSWERS } from "./src/render.ts"

/** `answers` aus den Plugin-Optionen (`opencode.jsonc`), sonst 3. */
function optionAnswers(options: { readonly [key: string]: unknown }): number {
  const value = options.answers
  return typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_ANSWERS
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function unavailableReport(): string {
  return [
    `**Docs-/Session-DB nicht verfügbar: \`${databasePath()}\`.**`,
    "",
    "Prüfe `OPENCODE_DB` und ob die Datenbank existiert.",
  ].join("\n")
}

async function runReport(
  answers: number,
  model: string | undefined,
  includeChildren: boolean,
): Promise<string> {
  let sessionID = (process.env.OPENCODE_SESSION_ID ?? "").trim()
  if (sessionID.length === 0) {
    try {
      sessionID = ((await latestSessionId()) ?? "").trim()
    } catch {
      sessionID = ""
    }
  }

  if (sessionID.length === 0) {
    return [
      "**Keine Session gefunden.**",
      "",
      "`OPENCODE_SESSION_ID` ist nicht gesetzt und die Session-DB enthält keine Session.",
      "",
      `DB: \`${databasePath()}\``,
    ].join("\n")
  }

  try {
    const text = (
      await buildDbReport(sessionID, { answers, model, includeChildren })
    )
      ?.replace(/\r\n/g, "\n")
      .trim()
    if (!text || text.length === 0) return unavailableReport()
    return text
  } catch (error) {
    return [
      "**Token-Report fehlgeschlagen.**",
      "",
      "```",
      errorText(error),
      "```",
      "",
      `Session: \`${sessionID}\``,
    ].join("\n")
  }
}

export default Plugin.define({
  id: "token-usage",
  setup(context) {
    const style = SyntaxStyle.fromStyles(
      { default: { fg: context.theme.text.base } },
      context.renderer.nativeScene,
    )

    let running = false
    // OpenCode-Builds mit JSX-Dialog bieten `dialog.show`; ältere Builds nur `alert`.
    const hasJsxDialog = typeof context.ui.dialog.show === "function"

    // Scrollbox-Referenz und Offen-Zustand für die dialog-eigene Tastenbelegung.
    const [scrollBox, setScrollBox] = createSignal<ScrollBoxRenderable>()
    const [dialogOpen, setDialogOpen] = createSignal(false)

    const showReport = async (text: string) => {
      if (hasJsxDialog) {
        // Eigener JSX-Dialog mit Markdown-Rendering in einer Scrollbox. PgUp/PgDn
        // greift der TUI-Host ab und schließt den Dialog, deshalb scrollen eigene
        // Tasten (↑/↓ bzw. j/k, Pos1/Ende bzw. g/G, Leertaste/b) über die
        // ScrollBox-Methoden; Esc schließt den Dialog.
        setDialogOpen(true)
        context.ui.dialog.show(
          () => (
            <box flexDirection="column" height="100%">
              {/* Scrollbox bleibt flexibel (flexGrow), damit die Hinweiszeile
                  darunter immer genau eine Zeile Platz behält. */}
              <scrollbox
                focused
                scrollY
                ref={setScrollBox}
                style={{ width: "100%", flexGrow: 1 }}
              >
                <markdown content={text} syntaxStyle={style} />
              </scrollbox>
              <text
                style={{ height: 1, flexShrink: 0 }}
                fg={context.theme.text.muted}
              >
                ↑/↓ · Pos1/Ende · j/k · Leertaste/b · g/G · Esc
              </text>
            </box>
          ),
          () => {
            setDialogOpen(false)
            setScrollBox(undefined)
          },
        )
        context.ui.dialog.set({ size: "large", centered: true })
        return
      }

      // Variante 2: Fallback für Builds ohne JSX-Dialog (Markdown bleibt Rohtext).
      await context.ui.dialog.alert({ title: "Token-Verbrauch", message: text })
    }

    // Hilfezeilen des TUI-Dialogs: kein `neu` (Zusatz-Panels gibt es nur im GUI)
    // und kein `usage`-Alias.
    const HELP_LINES = [
      "tokens — Report anzeigen",
      "tokens 5 — Zeilen pro Tabelle (1–10)",
      "tokens model:<id> — nur dieses Modell",
      "tokens sub — Untersitzungen ein/aus",
      "tokens ? — diese Hilfe",
    ]

    // Modellfilter und Untersitzungen gelten für folgende Reports; `sub`
    // schaltet um, `model:` (ohne Wert) hebt den Filter wieder auf.
    let modelFilter: string | undefined
    let includeChildren = true

    /** Hilfe-Dialog; `invalid` ergänzt das abgelehnte Argument. Kein Modell-Turn. */
    const showHelp = async (invalid?: string): Promise<void> => {
      const message =
        invalid === undefined
          ? HELP_LINES.join("\n")
          : `Ungültig: ${invalid}\n\n${HELP_LINES.join("\n")}`
      await context.ui.dialog.alert({ title: "Token-Verbrauch — Hilfe", message })
    }

    // Nur solange der Dialog offen ist und die Scrollbox den Fokus hat.
    context.keymap.layer(() => ({
      mode: "global",
      priority: 20,
      enabled: () => dialogOpen(),
      target: () => scrollBox() ?? null,
      commands: [
        {
          title: "Eine Zeile nach unten",
          bind: "j",
          run: () => scrollBox()?.scrollBy(1, "step"),
        },
        {
          title: "Eine Zeile nach oben",
          bind: "k",
          run: () => scrollBox()?.scrollBy(-1, "step"),
        },
        {
          title: "Eine Seite nach unten",
          bind: "space",
          run: () => scrollBox()?.scrollBy(1, "viewport"),
        },
        {
          title: "Eine Seite nach oben",
          bind: "b",
          run: () => scrollBox()?.scrollBy(-1, "viewport"),
        },
        {
          title: "Zum Anfang",
          bind: "g",
          run: () => scrollBox()?.scrollTo(0),
        },
        {
          title: "Zum Ende",
          bind: "shift+g",
          run: () => scrollBox()?.scrollTo(Number.POSITIVE_INFINITY),
        },
      ],
    }))

    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "token-usage.show",
          title: "Token-Verbrauch anzeigen",
          group: "Token",
          palette: true,
          // Kein `usage`-Alias: `/usage` gehört dem eingebauten OpenCode-Befehl.
          slash: { name: "tokens", arguments: true },
          run: async (input) => {
            // Manche Hosts übergeben den rohen Prompt inkl. `/tokens`; das Präfix
            // entfernen, damit nur das Argument ausgewertet wird.
            const argument = (input ?? "").trim().replace(/^\/?tokens\b/i, "").trim()
            const keyword = argument.toLowerCase()

            // `?`/`help` zeigt die Hilfe, eine Zahl setzt die Zeilen; alles andere
            // bleibt im TUI und erzeugt keinen Modell-Turn.
            if (keyword === "?" || keyword === "help") {
              await showHelp().catch(() => {})
              return
            }

            let answers = optionAnswers(context.options)
            // Argumente: Zahl (Zeilen), `model:<id>` (Filter) und `sub`
            // (Untersitzungen umschalten) – auch kombiniert.
            for (const token of argument.split(/\s+/)) {
              if (token.length === 0) continue
              const lower = token.toLowerCase()
              if (lower === "sub") {
                includeChildren = !includeChildren
                continue
              }
              if (lower.startsWith("model:")) {
                const value = token.slice(6).trim()
                modelFilter = value.length > 0 ? value : undefined
                continue
              }
              const parsed = /^\d+$/.test(token) ? Number(token) : Number.NaN
              if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_ANSWERS) {
                await showHelp(token).catch(() => {})
                return
              }
              answers = parsed
            }

            if (running) {
              context.ui.toast.show({ message: "Token-Report läuft bereits" })
              return
            }
            running = true
            try {
              const text = await runReport(answers, modelFilter, includeChildren)
              await showReport(text)
            } catch (error) {
              const message = errorText(error)
              await Promise.resolve(
                context.ui.dialog.alert({ title: "Token-Verbrauch", message }),
              ).catch(() => {})
            } finally {
              running = false
            }
          },
        },
      ],
      bindings: ["token-usage.show"],
    }))

    return () => {
      context.renderer.idle().then(() => style.destroy()).catch(() => {})
    }
  },
})
