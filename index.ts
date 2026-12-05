import { Plugin } from "@opencode/plugin"
import { backendName, buildDbReport, sessionModel, sessionModels } from "./src/report-db.ts"
import { buildReport } from "./src/report.ts"
import { TokenUsage } from "./src/rpc.ts"
import { execFile } from "node:child_process"
import { appendFileSync, existsSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import type { Price, ReportOptions } from "./src/render.ts"

const TIMEOUT_MS = 15_000

/**
 * Wurzel des Plugins. Bun setzt `import.meta.dirname`; unter Node wird der
 * Pfad aus `import.meta.url` abgeleitet. Damit liegt das Python-Skript
 * unabhängig vom Installationsort unter `<plugin-root>/bin/token_usage.py`.
 */
const PLUGIN_ROOT = (() => {
  const meta = import.meta as ImportMeta & { dirname?: string }
  if (typeof meta.dirname === "string" && meta.dirname.length > 0) return meta.dirname
  return dirname(fileURLToPath(import.meta.url))
})()

const DEFAULT_SCRIPT = join(PLUGIN_ROOT, "bin", "token_usage.py")

type NodeRunError = {
  code?: number | string
  killed?: boolean
  signal?: string | null
  stdout?: unknown
  stderr?: unknown
  message?: string
}

const execFileAsync = promisify(execFile) as unknown as (
  file: string,
  args: readonly string[],
  options: {
    timeout: number
    maxBuffer: number
    windowsHide: boolean
    env: Record<string, string>
    encoding: "utf8"
  },
) => Promise<{ stdout: string; stderr: string }>

function pythonCommand(): string {
  const override = process.env.TOKEN_USAGE_PYTHON?.trim()
  if (override) return override
  return process.platform === "win32" ? "python" : "python3"
}

function scriptPath(): string {
  const override = process.env.TOKEN_USAGE_SCRIPT?.trim()
  return override && override.length > 0 ? override : DEFAULT_SCRIPT
}

function childEnv(
  sessionID: string | undefined,
  options: ReportOptions = {},
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[key] = value
  }
  // Reproduzierbare UTF-8-Ausgabe unabhängig von der Windows-Codepage.
  env.PYTHONIOENCODING = "utf-8"
  env.PYTHONUTF8 = "1"
  // Das Skript liest OPENCODE_SESSION_ID; im Serverprozess ist die Variable nicht
  // gesetzt, daher die Session des Commands explizit übergeben.
  if (sessionID) env.OPENCODE_SESSION_ID = sessionID
  // Filter und Untersitzungen spiegeln die TS-Engine; ohne RPC-Vorgabe gelten
  // die Plugin-Optionen bzw. die Umgebung des Serverprozesses.
  if (typeof options.model === "string" && options.model.trim().length > 0) {
    env.TOKEN_USAGE_MODEL = options.model.trim()
  }
  if (options.includeChildren !== undefined) {
    env.TOKEN_USAGE_CHILDREN = options.includeChildren === true ? "1" : "0"
  }
  return env
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

async function pythonReport(
  sessionID: string | undefined,
  options: ReportOptions = {},
): Promise<{ text: string; ok: boolean }> {
  const python = pythonCommand()
  const script = scriptPath()

  if (!existsSync(script)) {
    return {
      ok: false,
      text: [
        "**Token-Skript nicht gefunden.**",
        "",
        "```",
        script,
        "```",
        "",
        "Lege das Skript dort ab oder setze `TOKEN_USAGE_SCRIPT` auf seinen Pfad.",
      ].join("\n"),
    }
  }

  let stdout = ""
  let stderr = ""
  try {
    const result = await execFileAsync(python, [script], {
      timeout: TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
      windowsHide: true,
      env: childEnv(sessionID, options),
      encoding: "utf8",
    })
    stdout = result.stdout
    stderr = result.stderr
  } catch (error) {
    const failure = error as NodeRunError
    stderr = typeof failure.stderr === "string" ? failure.stderr.trim() : ""

    if (failure.code === "ENOENT") {
      return {
        ok: false,
        text: [
          "**Python nicht gefunden.**",
          "",
          `Aufruf: \`${python}\``,
          "",
          "Installiere Python 3 oder setze `TOKEN_USAGE_PYTHON` auf den vollständigen Pfad von `python.exe`.",
        ].join("\n"),
      }
    }

    if (failure.killed === true || failure.signal === "SIGTERM") {
      return {
        ok: false,
        text: [
          "**Zeitüberschreitung nach 15 s.**",
          "",
          "```",
          `${python} ${script}`,
          "```",
          "",
          "Der Report wurde abgebrochen. Prüfe, ob das Skript ohne Rückfrage durchläuft.",
        ].join("\n"),
      }
    }

    const code = typeof failure.code === "number" ? failure.code : "unbekannt"
    return {
      ok: false,
      text: [
        `**Token-Report fehlgeschlagen (Exitcode ${code}).**`,
        "",
        "```",
        `${python} ${script}`,
        "```",
        "",
        "stderr:",
        "",
        "```",
        stderr.length > 0 ? stderr : errorText(error),
        "```",
      ].join("\n"),
    }
  }

  const output = stdout.replace(/\r\n/g, "\n").trim()
  if (output.length === 0) {
    return {
      ok: false,
      text: [
        "**Der Token-Report hat keine Ausgabe erzeugt.**",
        "",
        "stderr:",
        "",
        "```",
        stderr.trim().length > 0 ? stderr.trim() : "(leer)",
        "```",
        "",
        "Prüfe `TOKEN_USAGE_SCRIPT` und ob das Skript ohne Argumente läuft.",
      ].join("\n"),
    }
  }

  return { text: output, ok: true }
}

function oneLine(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, " ").replace(/`/g, "'").trim()
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat
}

/**
 * Preise (USD pro 1 Mio. Tokens) des Session-Modells aus `ctx.model.list()`.
 * Der Basis-Tier (ohne `tier`) gilt für alle Kontextgrößen. Fehler und
 * fehlende Modelle führen zu `undefined` – dann zeigt der Report `-`.
 */
async function resolvePrice(ctx: Plugin.Context, sessionID: string): Promise<Price | undefined> {
  try {
    const ref = await sessionModel(sessionID)
    if (!ref) return undefined
    const models = await ctx.model.list()
    const entries = Array.isArray(models?.data) ? models.data : []
    const info = entries.find(
      (entry) => entry.providerID === ref.providerID && entry.modelID === ref.modelID,
    )
    if (!info || info.cost.length === 0) return undefined
    const tier = info.cost.find((entry) => !entry.tier) ?? info.cost[0]
    const price: Price = {
      input: Number(tier.input),
      output: Number(tier.output),
      cacheRead: Number(tier.cache?.read ?? 0),
      cacheWrite: Number(tier.cache?.write ?? 0),
    }
    const rates = [price.input, price.output, price.cacheRead, price.cacheWrite]
    if (!rates.every((rate) => Number.isFinite(rate))) return undefined
    return price
  } catch {
    return undefined
  }
}

/**
 * Sprache (`locale`) und Zeilenzahl (`answers`) aus den Plugin-Optionen
 * (`opencode.jsonc`). Unbrauchbare Werte bleiben `undefined`, damit
 * `render.ts` auf `de`/3 zurückfällt.
 */
function optionLocale(ctx: Plugin.Context): string | undefined {
  const value = ctx.options.locale
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

function optionAnswers(ctx: Plugin.Context): number | undefined {
  const value = ctx.options.answers
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

/**
 * Reihenfolge: direkte DB (schnell, vollständig) → Client-API → Python.
 * Ein Quellenhinweis erscheint nur, wenn alle drei Wege scheitern.
 * `overrides` (RPC-Eingabe) hat Vorrang vor den Plugin-Optionen.
 */
async function report(
  ctx: Plugin.Context,
  sessionID?: string,
  overrides: ReportOptions = {},
): Promise<string> {
  const id = (sessionID ?? process.env.OPENCODE_SESSION_ID ?? "").trim()
  const failures: string[] = []
  const options: ReportOptions = {}
  const configuredLocale = optionLocale(ctx)
  const configuredAnswers = optionAnswers(ctx)
  if (configuredLocale !== undefined) options.locale = configuredLocale
  if (configuredAnswers !== undefined) options.answers = configuredAnswers
  if (overrides.locale !== undefined) options.locale = overrides.locale
  if (overrides.answers !== undefined) options.answers = overrides.answers
  const filter = typeof overrides.model === "string" ? overrides.model.trim() : ""
  if (filter.length > 0) options.model = filter
  if (overrides.includeChildren !== undefined) {
    options.includeChildren = overrides.includeChildren === true
  }
  // Mit Modellfilter ist kein Modellpreis zuzuordnen; dann bleibt `≈ Kosten` leer.
  if (id.length > 0 && options.model === undefined) {
    const price = await resolvePrice(ctx, id)
    if (price) options.price = price
  }

  if (id.length > 0) {
    try {
      const text = (await buildDbReport(id, options))?.trim()
      if (text && text.length > 0) return text
    } catch (error) {
      failures.push(`DB: ${oneLine(errorText(error))}`)
    }
  }

  if (id.length > 0) {
    try {
      const text = (await buildReport(ctx, id, options)).trim()
      if (text.length > 0) return text
      throw new Error("leere Ausgabe")
    } catch (error) {
      failures.push(`Client-API: ${oneLine(errorText(error))}`)
    }
  }

  const fallback = await pythonReport(sessionID, options)
  if (fallback.ok) return fallback.text
  const sources = failures.length > 0 ? failures.join("; ") : "keine Session-ID"
  return [fallback.text, "", `_Quelle: Python-Fallback (${sources})_`].join("\n")
}

let runtimeLogged = false

/** Schreibt beim Setup je Plugin-Instanz Runtime und SQLite-Backend ins OpenCode-Log. */
function logRuntime(): void {
  if (runtimeLogged) return
  runtimeLogged = true

  const logPath = join(homedir(), ".local", "share", "opencode", "log", "opencode.log")
  void (async () => {
    try {
      const backend = await backendName()
      const bun = typeof (globalThis as { Bun?: unknown }).Bun
      const stamp = new Date().toISOString()
      const line =
        `timestamp=${stamp} level=INFO run=token-usage message="token-usage runtime" ` +
        `bun=${bun} node=${process.versions.node ?? "?"} ` +
        `bunVersion=${process.versions.bun ?? "none"} sqlite=${backend}\n`
      appendFileSync(logPath, line, "utf8")
    } catch {
      // Logging darf den Plugin-Start nicht beeinflussen.
    }
  })()
}

export default Plugin.define({
  id: "token-usage",
  async setup(ctx) {
    logRuntime()

    // RPC für den GUI-Part: liefert nur den Text, kein Modell-Turn.
    await ctx.rpc.register(TokenUsage, {
      report: async (input) => {
        const { sessionID, locale, answers, model, includeChildren } = input as {
          sessionID: string
          locale?: string
          answers?: number
          model?: string
          includeChildren?: boolean
        }
        return {
          text: await report(ctx, sessionID, { locale, answers, model, includeChildren }),
        }
      },
      models: async (input) => {
        const { sessionID, includeChildren } = input as {
          sessionID: string
          includeChildren?: boolean
        }
        return { models: await sessionModels(sessionID, includeChildren === true) }
      },
    })
  },
})
