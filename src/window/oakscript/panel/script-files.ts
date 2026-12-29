/*
 * What the script menu's flows write, apart from the flows themselves: the name of an exported file and of an
 * imported script, the text of a post sharing a script, the question asked before a script is deleted.
 */
import { translatePlural, translateWith } from "../../../i18n/translator";

/** The file an exported script is saved as: its name without the characters a file name cannot have. */
export const exportFileName = (scriptName: string) => `${scriptName.replace(/[\\/:*?"<>|]/g, "_")}.js`;

/** The name of a script imported from a file: the file's, without its extension. */
export const importedScriptName = (fileName: string) => fileName.replace(/\.[^.]*$/, "") || "Imported script";

/** A Community post's text holding the script's code. */
export const sharePostBody = (source: string) => "```js\n" + source.trim() + "\n```\n";

/** Asked before a script is deleted: `charts` is the number of charts showing it. */
export function deleteScriptText(name: string, charts: number): string {
  return charts
    ? translatePlural(
        charts,
        {
          one: "\"{1}\" will be deleted with its source code, and removed from {0} chart. This cannot be undone.",
          other: "\"{1}\" will be deleted with its source code, and removed from {0} charts. This cannot be undone.",
        },
        charts,
        name,
      )
    : translateWith("\"{0}\" will be deleted with its source code. This cannot be undone.", name);
}
