// Where the shared drawing core is: the sibling repo deepentropy/lightweight-charts-drawing, read from source (its
// src/core, and src/runtime for the chart bridge) by the dev server, the builds and the tests, so edits there show
// here without a build. A checkout nested in another folder (a git worktree) finds it next to the nearest parent
// folder that has it. One rule for vite.config.ts and vitest.config.ts: a checkout's dev server resolves the drawing
// core as its tests do.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const NAME = "lightweight-charts-drawing";

function drawingRepo() {
  const project = fileURLToPath(new URL("..", import.meta.url));
  let dir = project;
  for (;;) {
    const candidate = join(dir, "..", NAME);
    if (existsSync(join(candidate, "src", "core"))) return candidate;
    const parent = dirname(dir);
    // Nowhere above: the sibling's place, which the error then names.
    if (parent === dir) return join(project, "..", NAME);
    dir = parent;
  }
}

const repo = drawingRepo();
export const drawingCore = join(repo, "src", "core");
export const drawingRuntime = join(repo, "src", "runtime");

/** `lightweight-charts-drawing/core/…` and `/runtime/…` imports, read from the checkout's source. */
export const drawingAliases = [
  { find: /^lightweight-charts-drawing\/core/, replacement: drawingCore },
  { find: /^lightweight-charts-drawing\/runtime/, replacement: drawingRuntime },
];
