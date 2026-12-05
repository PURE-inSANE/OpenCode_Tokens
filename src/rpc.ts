import { Rpc } from "@opencode/plugin/rpc"

/**
 * Contract zwischen Server-Part (`index.ts`) und GUI-Part (`src/gui.tsx`).
 *
 * `report` liefert die Markdown-Ausgabe des Python-Skripts. Der Aufruf ersetzt
 * den synthetischen Server-Command, damit in Desktop kein Modell-Turn entsteht.
 *
 * `locale` (Sprachteil, z. B. `de`/`en`), `answers` (Zeilen der Abschnitte
 * „Letzte Antworten“/„Letzte Turns“, 1..10), `model` (Filter gegen `model.id`
 * oder `providerID/id`, case-insensitiv) und `includeChildren` (Untersitzungen
 * einbeziehen) sind optional; der Server-Part fällt auf seine Plugin-Optionen
 * und danach auf `de`/3 bzw. „alle Modelle“ zurück.
 *
 * `models` listet die in der Session (optional inkl. Untersitzungen)
 * vorkommenden Modelle als `providerID/id` – Grundlage der Auswahl im Panel.
 */
export const TokenUsage = Rpc.define({
  id: "token-usage",
  methods: {
    report: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          locale: { type: "string" },
          answers: { type: "number" },
          model: { type: "string" },
          includeChildren: { type: "boolean" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
        additionalProperties: false,
      },
    },
    models: {
      input: {
        type: "object",
        properties: {
          sessionID: { type: "string" },
          includeChildren: { type: "boolean" },
        },
        required: ["sessionID"],
        additionalProperties: false,
      },
      output: {
        type: "object",
        properties: {
          models: { type: "array", items: { type: "string" } },
        },
        required: ["models"],
        additionalProperties: false,
      },
    },
  },
  events: {},
})
