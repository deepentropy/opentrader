/*
 * The console of the script editor: what the editor did with the script (opened, compiling, compiled, an error and
 * where), newest last, the oldest dropped past a cap. Whether it is shown is saved.
 */
import { createSignal } from "solid-js";
import { savedSwitch } from "./panel-shell";

const CONSOLE_KEY = "ot:oakscript:consoleOpen";
const MAX_LOG_ENTRIES = 200;

export type LogEntry = {
  time: string;
  kind: "info" | "error";
  text: string;
  loc?: { line: number; col: number };
};

export type ScriptLog = (kind: LogEntry["kind"], text: string, loc?: LogEntry["loc"]) => void;

export function createScriptConsole() {
  const [consoleOpen, setConsoleOpen] = savedSwitch(CONSOLE_KEY);
  const [logs, setLogs] = createSignal<LogEntry[]>([]);

  function log(kind: LogEntry["kind"], text: string, loc?: LogEntry["loc"]): void {
    const time = new Date().toLocaleTimeString("en-GB", { hour12: false });
    setLogs((l) => [...l.slice(-(MAX_LOG_ENTRIES - 1)), { time, kind, text, loc }]);
  }

  return { consoleOpen, setConsoleOpen, logs, log };
}
