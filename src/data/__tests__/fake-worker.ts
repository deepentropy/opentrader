/**
 * Workers for the tests of the code that hosts workers (there are none in the test environment): each keeps what was
 * posted to it, and the test says how and when a message is answered.
 */
import { vi } from "vitest";

export class FakeWorker<M> {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  readonly posted: M[] = [];
  terminated = false;
  /** Set by fakeWorkers: what the worker does with a message. */
  answer: (msg: M) => void = () => {};

  /** `index`: its rank among the workers made. */
  constructor(readonly index: number) {}

  postMessage(msg: M): void {
    this.posted.push(msg);
    this.answer(msg);
  }

  terminate(): void {
    this.terminated = true;
  }

  /** A message from the worker. A terminated one still gives it: the test decides whether it answers then. */
  reply(data: unknown): void {
    this.onmessage?.({ data });
  }

  /** The worker's script throws: an error event that carries its message, as a crash's does. */
  crash(message = "Uncaught Error: crashed"): void {
    this.onerror?.(Object.assign(new Event("error"), { message }));
  }
}

/**
 * Replaces `Worker` with fake ones, listed in `workers` in the order they are made. `behaviour` is called once per
 * worker and returns what it does with each message posted to it (what a worker keeps between messages lives in that
 * call); without it the workers answer nothing and the test replies by hand.
 */
export function fakeWorkers<M>(behaviour?: (worker: FakeWorker<M>) => (msg: M) => void): { workers: FakeWorker<M>[] } {
  const workers: FakeWorker<M>[] = [];
  vi.stubGlobal(
    "Worker",
    class extends FakeWorker<M> {
      constructor() {
        super(workers.length);
        workers.push(this);
        if (behaviour) this.answer = behaviour(this);
      }
    },
  );
  return { workers };
}
