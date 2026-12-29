/*
 * What fits in the assistant model's context: 8192 tokens (local_model.rs), its prompt taking about 2100 of them. A
 * request longer than that is refused whole, so the results known to be long are written shorter (shortResult), and a
 * long chat goes without its oldest parts (fitMessages). The chat on screen keeps everything.
 */

export type WireMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
};

/** Tokens (as `tokens` counts them) for the chat: the context less the prompt, about 700 for the answer, and what the
 *  count can miss (up to 15% on long results). */
export const CHAT_ROOM = 4600;

/** About how many tokens a text takes: the model reads digits and characters outside ASCII one by one, and the rest
 *  about three characters at a time. */
export function tokens(s: string): number {
  let single = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 127 || (c >= 48 && c <= 57)) single++;
  }
  return Math.ceil(single + (s.length - single) / 3);
}

const size = (m: WireMessage) =>
  8 + tokens(m.content ?? "") + (m.tool_calls ?? []).reduce((n, c) => n + 16 + tokens(c.function.name) + tokens(c.function.arguments), 0);
const total = (ms: WireMessage[]) => ms.reduce((n, m) => n + size(m), 0);

/** Takes the place of a result left out. */
export const LEFT_OUT = "(Left out, the chat is long: call the tool again if you need it.)";

/** `s` cut to about `room` tokens, the cut said. */
function cutTo(s: string, room: number): string {
  if (tokens(s) <= room) return s;
  const said = (kept: string) => `${kept}\n…(cut: ${s.length - kept.length} more characters)`;
  let [low, high] = [0, s.length];
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (tokens(said(s.slice(0, mid))) <= room) low = mid;
    else high = mid - 1;
  }
  return said(s.slice(0, low));
}

/** The messages (without the system prompt) in at most `room` tokens. What goes first: the results of earlier
 *  questions, then those questions whole, then the earlier results of the question under way; what is still too long
 *  (the latest results, a long text pasted by the user) is cut. */
export function fitMessages(messages: WireMessage[], room: number): WireMessage[] {
  let ms = messages.map((m) => ({ ...m }));
  const asked = () => ms.map((m) => m.role).lastIndexOf("user");
  /** Leaves out the results in [from, to), the oldest first, until the chat fits. */
  const leaveOut = (from: number, to: number) => {
    for (let i = from; i < to && total(ms) > room; i++) {
      if (ms[i].role === "tool" && (ms[i].content ?? "").length > LEFT_OUT.length) ms[i].content = LEFT_OUT;
    }
  };
  leaveOut(0, asked());
  while (total(ms) > room && asked() > 0) {
    const next = ms.findIndex((m, i) => i > 0 && m.role === "user");
    ms = ms.slice(next);
  }
  const lastTurn = ms.map((m) => m.role).lastIndexOf("assistant");
  leaveOut(0, lastTurn);
  // What is left to cut: the longest text first.
  for (let n = 0; n < ms.length && total(ms) > room; n++) {
    const long = ms.reduce((a, b) => (tokens(b.content ?? "") > tokens(a.content ?? "") ? b : a));
    const other = ms.filter((m) => m !== long && (m.role === "tool" || m.role === "user"));
    // Down to the next longest at most, so two long results share the room.
    const nextLongest = Math.max(0, ...other.map((m) => tokens(m.content ?? "")));
    const fits = tokens(long.content ?? "") - (total(ms) - room);
    long.content = cutTo(long.content ?? "", Math.max(fits, Math.min(nextLongest, Math.floor(room / 3)), 100));
  }
  return ms;
}

/** Results longer than this are written shorter where a shorter form is known. */
const LONG = 4000;
type Pane = { index: number; symbol: string; interval: string; studies: { id: string }[] };

/** A tool's answer as the local model gets it (coding agents get it whole): the long ones in a shorter form. */
export function shortResult(name: string, value: unknown): unknown {
  if (!value || typeof value !== "object" || JSON.stringify(value).length <= LONG) return value;
  if (name === "list_screener_fields") {
    // Hundreds of fields: their ids alone say what they are (RSI, EMA50, Perf.W).
    const { fields } = value as { fields: { field: string; kind: string }[] };
    const ids = (text: boolean) => fields.filter((f) => (f.kind === "text") === text).map((f) => f.field).join(" ");
    return { numberFields: ids(false), textFields: ids(true) };
  }
  if (name === "get_chart") {
    // The tools act on the focused pane: the others by what they show.
    const v = value as { focusedPane: number; panes: Pane[] };
    return {
      ...v,
      panes: v.panes.map((p) => (p.index === v.focusedPane ? p : { index: p.index, symbol: p.symbol, interval: p.interval, studies: p.studies.map((s) => s.id) })),
    };
  }
  if (name === "get_bars" || name === "get_chart_data") {
    // Oldest first: the latest rows are the ones to keep.
    const v = value as { rows: unknown[] };
    let keep = v.rows.length;
    while (keep > 1 && tokens(JSON.stringify(v.rows.slice(-keep))) > CHAT_ROOM * 0.7) keep = Math.floor(keep * 0.9);
    return keep < v.rows.length ? { ...v, note: `The latest ${keep} rows: ${v.rows.length - keep} older ones left out.`, rows: v.rows.slice(-keep) } : value;
  }
  return value;
}
