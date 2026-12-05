"""Token and timing report for the current OpenCode session.

Reads the local OpenCode database (read-only) and prints token usage plus
wall-clock, compute and idle durations. All values are read fresh on every run.

Environment:
- OPENCODE_SESSION_ID: session to report (default: most recently updated).
- TOKEN_USAGE_LOCALE:  "de" (default) or "en".
- TOKEN_USAGE_ANSWERS: rows in "Letzte Antworten"/"Letzte Turns" (1..10, default 3).
- TOKEN_USAGE_MODEL:   model filter, exact (case-insensitive) against `model.id`
  or `providerID/id` of the assistant messages. Unset/empty = all models.
- TOKEN_USAGE_CHILDREN: "1"/"true" includes sub-sessions (`session_v2.parent_id`),
  otherwise only the session itself (default 0).
- TOKEN_USAGE_PRICE:   JSON prices for the turn cost column in USD per 1M
  tokens, e.g. {"input": 0.27, "output": 1.1, "cacheRead": 0.07,
  "cacheWrite": 0.27}. Without it the column shows "-".

Layout and formatting mirror `src/render.ts`; keep both in sync. "Letzte
Antworten" lists every bounded assistant span of the included sessions
(including the running message) and "Antworten" counts the same set; "Ø Antwort"
divides the summed span duration by that count. Tokens come from the included
(filtered) messages. "Dauer" is the parent session window, "Aktivzeit" the sum
of the per-session unions - with sub-sessions a compute upper bound, because
children may run in parallel. Compute/idle use all bounded spans.
"""
import json
import os
import sqlite3
import sys
import time as clock

DB = os.path.expanduser(r"~\.local\share\opencode\opencode.db")

DEFAULT_ANSWERS = 3
MAX_ANSWERS = 10
MIN_RATE_MS = 200

LABELS = {
    "de": {
        "session": "Sitzung",
        "stand": "Stand",
        "model": "Modell",
        "all": "alle",
        "sessions": "Sitzungen",
        "children_suffix": "inkl. Untersitzungen",
        "no_model_data": "Keine Daten für Modell",
        "answers": "Letzte Antworten",
        "turns": "Letzte Runden",
        "time": "Zeit",
        "duration": "Dauer",
        "first_token": "bis 1. Token",
        "input": "Input",
        "cache_read": "Cache-Read",
        "reasoning": "Reasoning",
        "output": "Output",
        "cache_write": "Cache-Write",
        "cr": "CR%",
        "cost": "Kosten",
        "tok_per_sec": "tok/s",
        "compute": "Aktivzeit",
        "idle": "Wartezeit",
        "share": "Aktivanteil",
        "answer_count": "Antworten",
        "avg_answer": "Ø Antwort",
        "total": "Summe",
        "max": "max",
        "turn_cost": "≈ Kosten",
    },
    "en": {
        "session": "Session",
        "stand": "As of",
        "model": "Model",
        "all": "all",
        "sessions": "Sessions",
        "children_suffix": "incl. sub-sessions",
        "no_model_data": "No data for model",
        "answers": "Last answers",
        "turns": "Last turns",
        "time": "Time",
        "duration": "Duration",
        "first_token": "to 1st token",
        "input": "Input",
        "cache_read": "Cache-Read",
        "reasoning": "Reasoning",
        "output": "Output",
        "cache_write": "Cache-Write",
        "cr": "CR%",
        "cost": "Cost",
        "tok_per_sec": "tok/s",
        "compute": "Compute",
        "idle": "Idle",
        "share": "Compute share",
        "answer_count": "Answers",
        "avg_answer": "Avg answer",
        "total": "Total",
        "max": "max",
        "turn_cost": "≈ Cost",
    },
}

DATE_PATTERN = {"de": "%d.%m.%Y %H:%M:%S", "en": "%m/%d/%Y %H:%M:%S"}

# Fußnoten am Report-Ende, eine Zeile pro Hinweis (Spiegel von FOOTNOTES in render.ts).
FOOTNOTES = {
    "de": {
        "rate": "tok/s: Input/Cache-Read über Prefill-Zeit (bis 1. Token), "
        "Reasoning/Output über Generierungszeit.",
        "cr": "CR%: Cache-Read / (Input + Cache-Read).",
        "cost": "≈ Kosten: geschätzt aus Tokens × Modellpreis (USD pro 1 Mio); "
        '"-" wenn kein Preis bekannt.',
    },
    "en": {
        "rate": "tok/s: Input/Cache-Read over prefill time (to 1st token), "
        "Reasoning/Output over generation time.",
        "cr": "CR%: Cache-Read / (Input + Cache-Read).",
        "cost": "≈ Cost: estimated from tokens × model price (USD per 1M); "
        '"-" when no price is known.',
    },
}

RATE_DECIMAL_LIMIT = 100


def resolve_locale():
    raw = (os.environ.get("TOKEN_USAGE_LOCALE") or "").strip().lower()
    return "en" if raw.startswith("en") else "de"


def resolve_answers():
    raw = (os.environ.get("TOKEN_USAGE_ANSWERS") or "").strip()
    try:
        value = int(float(raw))
    except (TypeError, ValueError):
        return DEFAULT_ANSWERS
    return max(1, min(MAX_ANSWERS, value))


def resolve_model():
    """Modellfilter (`id` oder `providerID/id`), None = alle Modelle."""
    raw = (os.environ.get("TOKEN_USAGE_MODEL") or "").strip()
    return raw or None


def resolve_children():
    """Untersitzungen einbeziehen (`TOKEN_USAGE_CHILDREN=1`), Default aus."""
    raw = (os.environ.get("TOKEN_USAGE_CHILDREN") or "").strip().lower()
    return raw in ("1", "true", "yes", "on")


def price_env():
    raw = (os.environ.get("TOKEN_USAGE_PRICE") or "").strip()
    if not raw:
        return None
    try:
        data = json.loads(raw)
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None

    def rate(key):
        try:
            return float(data.get(key, 0) or 0)
        except (TypeError, ValueError):
            return 0.0

    price = {
        "input": rate("input"),
        "output": rate("output"),
        "cache_read": rate("cacheRead"),
        "cache_write": rate("cacheWrite"),
    }
    if not any(value > 0 for value in price.values()):
        return None
    return price


class Fmt:
    """Locale-aware numbers, durations and timestamps (Python mirror of render.ts)."""

    def __init__(self, locale):
        self.locale = locale
        self.dec = "," if locale == "de" else "."
        self.thousands = "." if locale == "de" else ","

    def group(self, value):
        try:
            number = int(value)
        except (TypeError, ValueError, OverflowError):
            number = 0
        text = f"{number:,}"
        return text.replace(",", self.thousands) if self.thousands != "," else text

    def fixed(self, value, digits):
        try:
            number = float(value)
        except (TypeError, ValueError):
            number = 0.0
        if number != number or number in (float("inf"), float("-inf")):
            return ("0" + self.dec + "0" * digits) if digits > 0 else "0"
        scale = 10 ** digits
        units = round(number * scale)
        negative = units < 0
        absolute = abs(units)
        whole = absolute // scale
        rest = absolute - whole * scale
        if digits <= 0:
            return ("-" if negative and whole > 0 else "") + self.group(whole)
        head = self.group(whole) + self.dec + str(rest).rjust(digits, "0")
        negative = negative and (whole > 0 or rest > 0)
        return ("-" if negative else "") + head

    def int(self, value):
        return self.group(value)

    def dur(self, ms):
        if ms is None:
            return "-"
        try:
            value = float(ms)
        except (TypeError, ValueError):
            return "-"
        if value != value or value in (float("inf"), float("-inf")):
            return "-"
        seconds = max(0.0, value) / 1000.0
        if seconds < 60:
            return self.fixed(seconds, 1) + " s"
        minutes = int(seconds // 60)
        if minutes < 60:
            return self.group(minutes) + " min " + str(int(seconds % 60)).rjust(2, "0") + " s"
        hours = minutes // 60
        return self.group(hours) + " h " + str(minutes % 60).rjust(2, "0") + " min"

    def time(self, ms):
        try:
            return clock.strftime("%H:%M:%S", clock.localtime(int(ms) / 1000.0))
        except (TypeError, ValueError, OSError, OverflowError):
            return "-"

    def span(self, start, end):
        return self.time(start) + "\u2013" + self.time(end)

    def stamp(self):
        return clock.strftime(DATE_PATTERN[self.locale])

    def ratio(self, read, total):
        try:
            denominator = float(total)
            numerator = float(read)
        except (TypeError, ValueError):
            return "-"
        if denominator > 0:
            return self.fixed(100.0 * numerator / denominator, 1) + " %"
        return "-"


def row(cells):
    return "| " + " | ".join(cells) + " |"


def align(columns):
    return row(["---" if index == 0 else "---:" for index in range(columns)])


def dash_row(columns):
    return row(["-"] * columns)


def empty_tokens():
    return {"input": 0.0, "output": 0.0, "reasoning": 0.0, "cache_read": 0.0, "cache_write": 0.0}


def add_tokens(target, source):
    for key in target:
        target[key] += source[key]


def session_id(con):
    sid = os.environ.get("OPENCODE_SESSION_ID", "").strip()
    if sid:
        return sid
    row_ = con.execute(
        "select id from session_v2 order by time_updated desc limit 1"
    ).fetchone()
    return row_[0] if row_ else ""


def msg_json(raw):
    try:
        value = json.loads(raw)
    except (TypeError, ValueError):
        return {}
    return value if isinstance(value, dict) else {}


def msg_time(raw):
    value = msg_json(raw).get("time")
    return value if isinstance(value, dict) else {}


def msg_tokens(raw):
    msg = msg_json(raw)
    usage = msg.get("tokens") or msg.get("usage") or {}
    if not isinstance(usage, dict):
        usage = {}
    cache = usage.get("cache") or {}
    if not isinstance(cache, dict):
        cache = {}

    def number(value):
        try:
            return float(value)
        except (TypeError, ValueError):
            return 0.0

    return {
        "input": number(usage.get("input")),
        "output": number(usage.get("output")),
        "reasoning": number(usage.get("reasoning")),
        "cache_read": number(cache.get("read")),
        "cache_write": number(cache.get("write")),
    }


def session_tree(con, sid, include_children):
    """Session selbst und – optional – alle Untersitzungen (rekursive CTE)."""
    if not include_children:
        return [sid]
    rows = con.execute(
        "with recursive tree(id) as ("
        "select ? union all "
        "select s.id from session_v2 s join tree t on s.parent_id = t.id"
        ") select id from tree",
        (sid,),
    ).fetchall()
    ids = []
    seen = set()
    for (raw,) in rows:
        value = raw.strip() if isinstance(raw, str) else ""
        if not value or value in seen:
            continue
        seen.add(value)
        ids.append(value)
    return ids or [sid]


def session_meta(con, sid):
    """Titel, Kosten und Zeitfenster einer Session; None wenn unbekannt."""
    row = con.execute(
        "select id, title, cost, time_created, time_updated, time_idle"
        " from session_v2 where id=?",
        (sid,),
    ).fetchone()
    if not row:
        return None
    return {
        "id": row[0],
        "title": row[1],
        "cost": row[2],
        "created": row[3],
        "updated": row[4],
        "idle": row[5],
    }


def model_key(raw):
    """`providerID/id` und `id` einer Nachricht; None ohne Modellangabe."""
    model = msg_json(raw).get("model")
    if not isinstance(model, dict):
        return None
    mid = model.get("id")
    mid = mid.strip() if isinstance(mid, str) else ""
    if not mid:
        return None
    provider = model.get("providerID")
    provider = provider.strip() if isinstance(provider, str) else ""
    return (provider + "/" + mid if provider else mid, mid)


def matches_model(raw, target):
    """Exakter, case-insensitiver Vergleich gegen `providerID/id` oder `id`."""
    entry = model_key(raw)
    if not entry:
        return False
    key, mid = entry
    return key.lower() == target or mid.lower() == target


def turn_cost(tokens, price):
    if not price:
        return None
    if not any(price[key] > 0 for key in price):
        return None
    total = (
        tokens["input"] * price["input"]
        + tokens["output"] * price["output"]
        + tokens["cache_read"] * price["cache_read"]
        + tokens["cache_write"] * price["cache_write"]
    )
    return total / 1000000.0


def rate_of(output, start, end):
    """`tok/s` aus Output und Spanne; None unter 200 ms Generierungszeit."""
    span = end - start
    if span < MIN_RATE_MS:
        return None
    return (output / span) * 1000.0


def rate_cell(value, fmt):
    return "-" if value is None else fmt.fixed(value, 1)


def total_rate(value, fmt):
    """Ratenzelle der Summenzeile: ab 100 ohne Dezimale, sonst eine."""
    if value is None:
        return "-"
    return fmt.fixed(value, 0 if value >= RATE_DECIMAL_LIMIT else 1)


def aggregate_rate(tokens, ms):
    """Aggregat-Rate; None, wenn die Summe der Zeitbasis unter 200 ms liegt."""
    if ms < MIN_RATE_MS:
        return None
    return (tokens / ms) * 1000.0


def session_rates(answers):
    """Raten über alle Antworten mit bekanntem ersten Token (Spiegel von sessionRates)."""
    prefill_input = 0.0
    prefill_cache = 0.0
    prefill_ms = 0.0
    reasoning = 0.0
    output = 0.0
    generation_ms = 0.0
    for entry in answers:
        first = entry["first"]
        if first is None or not (entry["start"] <= first <= entry["end"]):
            continue
        prefill_input += entry["tokens"]["input"]
        prefill_cache += entry["tokens"]["cache_read"]
        prefill_ms += first - entry["start"]
        reasoning += entry["tokens"]["reasoning"]
        output += entry["tokens"]["output"]
        generation_ms += entry["end"] - first
    return (
        aggregate_rate(prefill_input, prefill_ms),
        aggregate_rate(prefill_cache, prefill_ms),
        aggregate_rate(reasoning, generation_ms),
        aggregate_rate(output, generation_ms),
    )


def answer_cells(entry, fmt, write):
    tokens = entry["tokens"]
    first = entry["first"]
    if first is not None and entry["start"] <= first <= entry["end"]:
        first_at = first
        first_text = fmt.dur(first - entry["start"])
    else:
        first_at = None
        first_text = "-"
    rate = None if first_at is None else rate_of(tokens["output"], first_at, entry["end"])
    cells = [
        fmt.time(entry["start"]),
        fmt.dur(entry["end"] - entry["start"]),
        first_text,
        fmt.int(tokens["input"]),
        fmt.int(tokens["cache_read"]),
        fmt.int(tokens["reasoning"]),
        fmt.int(tokens["output"]),
        rate_cell(rate, fmt),
        fmt.ratio(tokens["cache_read"], tokens["input"] + tokens["cache_read"]),
    ]
    if write:
        cells.append(fmt.int(tokens["cache_write"]))
    return cells


def turn_cells(entry, fmt, write, price):
    tokens = entry["tokens"]
    rate = (
        rate_of(tokens["output"], entry["start"], entry["end"])
        if tokens["output"] > 0
        else None
    )
    cells = [
        fmt.span(entry["start"], entry["end"]),
        fmt.dur(entry["end"] - entry["start"]),
        fmt.int(tokens["input"]),
        fmt.int(tokens["cache_read"]),
        fmt.int(tokens["reasoning"]),
        fmt.int(tokens["output"]),
        rate_cell(rate, fmt),
        fmt.ratio(tokens["cache_read"], tokens["input"] + tokens["cache_read"]),
    ]
    if write:
        cells.append(fmt.int(tokens["cache_write"]))
    cost = turn_cost(tokens, price)
    cells.append("-" if cost is None else "\u2248 " + fmt.fixed(cost, 4))
    return cells


def longest_of(entries):
    longest = entries[0]
    for entry in entries:
        if entry["end"] - entry["start"] > longest["end"] - longest["start"]:
            longest = entry
    return longest


def main():
    locale = resolve_locale()
    limit = resolve_answers()
    model_filter = resolve_model()
    include_children = resolve_children()
    target = model_filter.lower() if model_filter else None
    # Mit Modellfilter ist kein Modellpreis eindeutig zuzuordnen.
    price = None if target else price_env()
    labels = LABELS[locale]
    fmt = Fmt(locale)

    if not os.path.exists(DB):
        print(f"Keine OpenCode-Datenbank gefunden: {DB}")
        return 1
    con = sqlite3.connect("file:" + DB + "?mode=ro", uri=True)
    sid = session_id(con)
    if not sid:
        print("Keine Session gefunden.")
        return 1

    parent = session_meta(con, sid)
    if not parent:
        print(f"Session nicht in der Datenbank: {sid}")
        return 1
    title = parent["title"]
    cost = parent["cost"]
    now = int(clock.time() * 1000)

    ids = session_tree(con, sid, include_children)

    totals = empty_tokens()
    answers = []
    turns = []
    spans = []
    compute = 0
    matched = 0
    wall = 0

    for current in ids:
        meta = parent if current == sid else session_meta(con, current)
        if meta is None:
            continue

        msgs = con.execute(
            "select data, time_created, time_updated, seq from session_message"
            " where session_id=? and type='assistant' order by seq",
            (current,),
        ).fetchall()

        user_msgs = con.execute(
            "select data, time_created, seq from session_message"
            " where session_id=? and type='user' order by seq",
            (current,),
        ).fetchall()

        # --- session window -----------------------------------------------
        # Streaming wird an der letzten Nachricht der Session erkannt – auch
        # mit Modellfilter, damit das Fenster dem echten Zustand folgt.
        last_t = msg_time(msgs[-1][0]) if msgs else {}
        streaming = bool(msgs) and not last_t.get("completed")
        window_start = meta["created"] or 0
        window_end = now if streaming else (meta["idle"] or meta["updated"] or now)
        if not window_start:
            window_start = window_end
        if window_end < window_start:
            window_end = window_start
        if current == sid:
            wall = max(0, window_end - window_start)

        def clamp(start, end, ws=window_start, we=window_end):
            """Begrenzt eine Spanne auf das Session-Fenster; None wenn leer."""
            try:
                s = max(int(start), ws)
                e = min(int(end), we)
            except (TypeError, ValueError):
                return None
            return (s, e) if e > s else None

        # --- assistant messages: clamped span + tokens --------------------
        raw = []
        last_index = len(msgs) - 1
        for idx, (data, mc, mu, seq) in enumerate(msgs):
            if target and not matches_model(data, target):
                continue
            matched += 1
            t = msg_time(data)
            start = t.get("created") or mc
            end = t.get("completed") or mu or (now if idx == last_index and streaming else 0)
            interval = clamp(start, end) if start and end else None
            try:
                raw_first = int(t.get("firstToken") or 0)
            except (TypeError, ValueError):
                raw_first = 0
            tokens = msg_tokens(data)
            add_tokens(totals, tokens)
            raw.append(
                {
                    "seq": seq or 0,
                    "interval": interval,
                    "first": max(raw_first, interval[0]) if raw_first > 0 and interval else None,
                    "tokens": tokens,
                }
            )

        intervals = []
        for entry in raw:
            if not entry["interval"]:
                continue
            start, end = entry["interval"]
            answers.append(
                {
                    "start": start,
                    "end": end,
                    "first": entry["first"],
                    "tokens": entry["tokens"],
                }
            )
            spans.append(end - start)
            intervals.append(entry["interval"])

        # Compute je Session; Kind-Sessions können parallel laufen, die Summe
        # ist daher eine Obergrenze der Eltern-Wartezeit.
        merged = []
        for s, e in sorted(intervals):
            if merged and s <= merged[-1][1]:
                if e > merged[-1][1]:
                    merged[-1][1] = e
            else:
                merged.append([s, e])
        compute += sum(e - s for s, e in merged)

        # --- turns: user message up to the last answer before it ----------
        events = []
        for data, mc, seq in user_msgs:
            t = msg_time(data)
            events.append((seq or 0, 0, t.get("created") or mc, None))
        for entry in raw:
            events.append((entry["seq"], 1, None, entry))
        events.sort(key=lambda item: item[0])

        turn = None

        def close_turn():
            nonlocal turn
            if turn is None:
                return
            if turn["start"] is not None and turn["end"] is not None and turn["end"] > turn["start"]:
                turns.append(turn)
            turn = None

        for _seq, kind, _at, entry in events:
            if kind == 0:
                close_turn()
                turn = {"start": None, "end": None, "tokens": empty_tokens()}
                continue
            if turn is None or entry is None:
                continue
            add_tokens(turn["tokens"], entry["tokens"])
            if not entry["interval"]:
                continue
            if turn["start"] is None:
                turn["start"] = entry["interval"][0]
            turn["end"] = entry["interval"][1]
        close_turn()

    # Listen über alle einbezogenen Sessions chronologisch; das Limit greift
    # beim Rendern auf die jeweils letzten Einträge.
    answers.sort(key=lambda entry: entry["start"])
    turns.sort(key=lambda entry: entry["start"])

    compute = max(0, compute)
    idle = max(0, wall - compute)
    share = min(100, round(100.0 * compute / wall)) if wall > 0 else 0
    # `Antworten` zählt alle begrenzten Spannen; `Ø Antwort` nutzt dieselbe Basis.
    count = len(spans)
    average = (sum(spans) / count) if count else 0

    out = []
    out.append(f"{labels['session']}: {title or '-'} ({sid})")
    out.append(f"{labels['stand']}: {fmt.stamp()}")
    out.append(labels["model"] + ": " + (model_filter or labels["all"]))
    if include_children:
        out.append(
            labels["sessions"]
            + ": "
            + fmt.int(len(ids))
            + " ("
            + labels["children_suffix"]
            + ")"
        )
    if target and matched == 0:
        out.append(labels["no_model_data"] + " " + model_filter)
    out.append("")

    # --- section 1: last answers ------------------------------------------
    # Alle begrenzten Antworten (inkl. laufender) erscheinen in der Liste;
    # `max` gilt global über alle Zeilen (nicht nur `limit`).
    shown = list(reversed(answers[-limit:]))
    max_answer = longest_of(answers) if answers else None
    out.append(labels["answers"])
    out.append("")
    write = any(entry["tokens"]["cache_write"] > 0 for entry in shown)
    head = [
        labels["time"],
        labels["duration"],
        labels["first_token"],
        labels["input"],
        labels["cache_read"],
        labels["reasoning"],
        labels["output"],
        labels["tok_per_sec"],
        labels["cr"],
    ]
    if write:
        head.append(labels["cache_write"])
    out.append(row(head))
    out.append(align(len(head)))
    if not shown:
        out.append(dash_row(len(head)))
    else:
        for entry in shown:
            out.append(row(answer_cells(entry, fmt, write)))
        out.append("")
        out.append(labels["max"] + " · " + " · ".join(answer_cells(max_answer, fmt, write)))
    out.append("")

    # --- section 2: last turns --------------------------------------------
    # Alle Runden (inkl. laufender) erscheinen in der Liste; `max` gilt global.
    shown_turns = list(reversed(turns[-limit:]))
    max_turn = longest_of(turns) if turns else None
    out.append(labels["turns"])
    out.append("")
    write = any(entry["tokens"]["cache_write"] > 0 for entry in shown_turns)
    head = [
        labels["time"],
        labels["duration"],
        labels["input"],
        labels["cache_read"],
        labels["reasoning"],
        labels["output"],
        labels["tok_per_sec"],
        labels["cr"],
    ]
    if write:
        head.append(labels["cache_write"])
    head.append(labels["turn_cost"])
    out.append(row(head))
    out.append(align(len(head)))
    if not shown_turns:
        out.append(dash_row(len(head)))
    else:
        for entry in shown_turns:
            out.append(row(turn_cells(entry, fmt, write, price)))
        out.append("")
        out.append(
            labels["max"]
            + " · "
            + " · ".join(turn_cells(max_turn, fmt, write, price))
        )
    out.append("")

    # --- section 3: session -----------------------------------------------
    out.append(labels["session"])
    out.append("")
    head = [
        labels["duration"],
        labels["compute"],
        labels["idle"],
        labels["share"],
        labels["answer_count"],
        labels["avg_answer"],
    ]
    out.append(row(head))
    out.append(align(len(head)))
    if count > 0 or compute > 0:
        out.append(
            row(
                [
                    fmt.dur(wall),
                    fmt.dur(compute),
                    fmt.dur(idle),
                    fmt.int(share) + " %",
                    fmt.int(count),
                    fmt.dur(average) if count else "-",
                ]
            )
        )
    else:
        out.append(row([fmt.dur(wall), "-", "-", "-", "0", "-"]))
    out.append("")

    write = totals["cache_write"] > 0
    head = [
        "",
        labels["input"],
        labels["cache_read"],
        labels["reasoning"],
        labels["output"],
        labels["cr"],
        labels["cost"],
    ]
    if write:
        head.append(labels["cache_write"])
    out.append(row(head))
    out.append(align(len(head)))
    cells = [
        labels["total"],
        fmt.int(totals["input"]),
        fmt.int(totals["cache_read"]),
        fmt.int(totals["reasoning"]),
        fmt.int(totals["output"]),
        fmt.ratio(totals["cache_read"], totals["input"] + totals["cache_read"]),
        "-" if target else fmt.fixed(cost or 0, 4) + " USD",
    ]
    if write:
        cells.append(fmt.int(totals["cache_write"]))
    out.append(row(cells))
    # Zweite Datenzeile: Raten über die Summen; CR%, Kosten und Cache-Write bleiben leer.
    rate_input, rate_cache, rate_reason, rate_output = session_rates(answers)
    rate_cells = [
        labels["tok_per_sec"],
        total_rate(rate_input, fmt),
        total_rate(rate_cache, fmt),
        total_rate(rate_reason, fmt),
        total_rate(rate_output, fmt),
        "",
        "",
    ]
    if write:
        rate_cells.append("")
    out.append(row(rate_cells))
    out.append("")

    # --- footnotes --------------------------------------------------------
    notes = FOOTNOTES[locale]
    out.append(notes["rate"])
    out.append(notes["cr"])
    # Der Kostenhinweis erscheint nur, wenn mindestens eine Turn-Zeile Kosten zeigt.
    if any(turn_cost(entry["tokens"], price) is not None for entry in shown_turns):
        out.append(notes["cost"])

    print("\n".join(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
