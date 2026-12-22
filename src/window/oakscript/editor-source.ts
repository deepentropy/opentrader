/*
 * The text of a script's editor model against the stored script. A model stays for the life of the window (its undo
 * stack with it), while the script may be saved elsewhere: in the editor's own window, another chart window, or on
 * another computer (account sync). A model with no unsaved text takes that source; unsaved text is never replaced.
 */
import type { editor } from "monaco-editor";
import * as scripts from "../../data/oakscript-store";

type SourceModel = Pick<editor.ITextModel, "getValue" | "getFullModelRange" | "pushEditOperations">;

/** Per model: the stored source it last held, and its text then (monaco may have changed the line ends). */
const held = new WeakMap<SourceModel, { source: string; text: string }>();

/** `model` holds `source`, the stored one: it was made from it, or its text was saved. */
export function noteSource(model: SourceModel, source: string): void {
  held.set(model, { source, text: model.getValue() });
}

/** The stored source of script `id` put in `model`, as one edit the user can undo, when it was saved elsewhere and
 *  the model has no unsaved text. True when the model changed. */
export function takeStoredSource(model: SourceModel, id: string): boolean {
  const last = held.get(model);
  const source = scripts.loadScript(id)?.source;
  if (!last || source === undefined || source === last.source || model.getValue() !== last.text) return false;
  model.pushEditOperations([], [{ range: model.getFullModelRange(), text: source }], () => null);
  noteSource(model, source);
  return true;
}
