/*
 * The script screener's scan as a state machine, with no view: one scan at a time over a list of symbols, its rows
 * taken in steps, its progress, the marks it met, Stop, and the notice over the table ("Scan completed", "Rescan to
 * update the results"). The runner is given: the real one reads bars and runs the indicator, the tests give a fake.
 *
 * It holds signals only; the component that makes it ends it (`dispose`) and tells it when what is set changes
 * (`keyChanged`).
 */
import { batch, createSignal, type Accessor } from "solid-js";
import type { ScriptColumn, ScriptRow } from "../../data/script-screen";
import type { ScanEvents } from "../../data/script-screener";

/** The notice over the table: a scan just ended, or the results are no longer those of what is set. */
export type ScanToast = "done" | "rescan" | null;

export type ScanJob = {
  symbols: string[];
  /** What the results are computed for (indicator, inputs, interval, source): `keyChanged` compares with it. */
  key: string;
  /** Scans the symbols, reporting through the events; over when every symbol is done or the scan is not wanted. */
  run: (events: ScanEvents) => Promise<void>;
};

export type ScriptScan = {
  /** The rows scanned so far, by symbol. */
  results: Accessor<Map<string, ScriptRow>>;
  scanning: Accessor<boolean>;
  progress: Accessor<{ done: number; total: number }>;
  toast: Accessor<ScanToast>;
  /** The key of the scan the results come from; null before any scan. */
  resultsKey: Accessor<string | null>;
  /** The marks met by the scan: columns to offer beyond the declared ones. */
  marks: Accessor<ScriptColumn[]>;
  /** Starts a scan (the caller checks none is running); resolves when it ends or is stopped. */
  start: (job: ScanJob) => Promise<void>;
  stop: () => void;
  /** Another indicator: the scan is dropped and its results forgotten. */
  clear: () => void;
  /** What is set changed to `key`: asks for a rescan when the results are another key's. */
  keyChanged: (key: string) => void;
  showToast: (t: ScanToast) => void;
  /** The view is gone: a running scan is no longer wanted. */
  dispose: () => void;
};

export function createScriptScan(): ScriptScan {
  const [results, setResults] = createSignal<Map<string, ScriptRow>>(new Map());
  const [scanning, setScanning] = createSignal(false);
  const [progress, setProgress] = createSignal({ done: 0, total: 0 });
  const [toast, setToast] = createSignal<ScanToast>(null);
  const [resultsKey, setResultsKey] = createSignal<string | null>(null);
  const [marks, setMarks] = createSignal<ScriptColumn[]>([]);
  // A scan is wanted while it is the newest one: Stop, another indicator and the end of the view move on.
  let gen = 0;
  let toastTimer: number | undefined;
  const showToast = (t: ScanToast) => {
    window.clearTimeout(toastTimer);
    setToast(t);
    if (t === "done") toastTimer = window.setTimeout(() => setToast((x) => (x === "done" ? null : x)), 3000);
  };

  const start = async (job: ScanJob) => {
    const my = ++gen;
    const list = job.symbols;
    batch(() => {
      setScanning(true);
      setProgress({ done: 0, total: list.length });
      setMarks([]);
      showToast(null);
    });
    const next = new Map<string, ScriptRow>();
    let pending: ScriptRow[] = [];
    let flushTimer: number | undefined;
    const flush = () => {
      flushTimer = undefined;
      if (my !== gen) return;
      for (const r of pending) next.set(r.symbol, r);
      pending = [];
      batch(() => {
        setResults(new Map(next));
        setProgress({ done: next.size, total: list.length });
      });
    };
    setResults(new Map());
    setResultsKey(job.key);
    try {
      await job.run({
        wanted: () => my === gen,
        onRow: (row) => {
          pending.push(row);
          flushTimer ??= window.setTimeout(flush, 100);
        },
        onMark: (k, title) => {
          if (!marks().some((m) => m.key === k)) setMarks([...marks(), { key: k, title, kind: "signal" }]);
        },
      });
    } finally {
      if (my === gen) {
        window.clearTimeout(flushTimer);
        flush();
        setScanning(false);
        showToast("done");
      }
    }
  };

  return {
    results,
    scanning,
    progress,
    toast,
    resultsKey,
    marks,
    start,
    stop: () => {
      gen++;
      setScanning(false);
    },
    clear: () => {
      gen++;
      batch(() => {
        setScanning(false);
        setResults(new Map());
        setResultsKey(null);
        setMarks([]);
        showToast(null);
      });
    },
    keyChanged: (k) => {
      const done = resultsKey();
      if (done !== null && done !== k && !scanning()) showToast("rescan");
      else if (done === k && toast() === "rescan") showToast(null);
    },
    showToast,
    dispose: () => {
      gen++;
      window.clearTimeout(toastTimer);
    },
  };
}
