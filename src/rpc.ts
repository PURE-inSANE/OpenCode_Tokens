import { Rpc } from "@opencode/plugin/rpc"

/**
 * Contract zwischen Server-Part (`index.ts`) und GUI-Part (`src/gui.tsx`).
 *
 * `report` liefert die Markdown-Ausgabe des Python-Skripts. Der Aufruf ersetzt
 * den synthetischen Server-Command, damit in Desktop kein Modell-Turn entsteht.
 *
 * `locale` (Sprachteil, z. B. `de`/`en`) und `answers` (Zeilen der Abschnitte
 * „Letzte Antworten“/„Letzte Turns“, 1..10) sind optional; der Server-Part
 * fällt auf seine Plugin-Optionen und danach auf `de`/3 zurück.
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
  },
  events: {},
})
