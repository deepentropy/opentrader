/*
 * The window's side of the study workers (study-calc.ts, in backtest workers): a small pool of their own, each job to
 * the least busy worker. A job still running after JOB_TIMEOUT_MS ends its worker (the next job starts a new one) and
 * fails, so a study that never ends cannot hold the others.
 */
import studyWorkerUrl from "../../../backtester/worker?worker&url";
import type { StudyJob, StudyReply } from "./study-worker-types";
import { POOL_SIZE, WorkerPool, type WorkerEnded } from "../../../data/worker-pool";

const JOB_TIMEOUT_MS = 120_000;

const pool = new WorkerPool<StudyJob, StudyReply>({ url: studyWorkerUrl, where: "study", size: POOL_SIZE });

/** Studies can calculate off the window's thread here (not in tests, where there are no workers). */
export function studyWorkersAvailable(): boolean {
  return typeof Worker !== "undefined";
}

/** The error of a job whose worker ended under it. */
function endedMessage(end: WorkerEnded): string {
  return end.why === "timeout" ? "The calculation took too long." : "The calculation stopped.";
}

/** Calculate a study in a worker: `slot`, the one its jobs went to (it keeps the study's last result), else the
 *  least busy one. Never rejects: a failure comes back as the reply's error. */
export function calculateInWorker(job: Omit<StudyJob, "id" | "kind">, slot?: number): Promise<{ reply: StudyReply; slot: number }> {
  const index = slot !== undefined && slot < pool.size ? slot : pool.leastPending();
  const worker = pool.slot(index);
  const id = pool.nextId();
  return new Promise((resolve) => {
    pool.request(
      worker,
      { ...job, id, kind: "study" },
      JOB_TIMEOUT_MS,
      (reply) => resolve({ reply, slot: index }),
      // The job that took too long fails, the others it held back are asked again; a crash fails every job.
      (end) => resolve({ reply: end.why === "timeout" && !end.culprit ? { id, retry: true, missing: [], ms: 0 } : { id, error: endedMessage(end), missing: [], ms: 0 }, slot: index }),
    );
  });
}
