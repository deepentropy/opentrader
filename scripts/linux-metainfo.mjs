// Release history for the Linux packages' AppStream file (release.yml, before the Linux bundles): the newest
// version releases with their notes, written into the <releases> of src-tauri/linux/com.opentrader.app.metainfo.xml.
// Software stores show them as the app's release details once it is installed.
//
//   node scripts/linux-metainfo.mjs <tag>
//
// Reads the releases with the gh command (GH_TOKEN): the draft of <tag> is listed too.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SHOWN = 10;
const file = fileURLToPath(new URL("../src-tauri/linux/com.opentrader.app.metainfo.xml", import.meta.url));
const tag = process.argv[2];
if (!/^v\d+\.\d+\.\d+$/.test(tag ?? "")) {
  console.error("usage: node scripts/linux-metainfo.mjs v<version>");
  process.exit(1);
}

const repo = process.env.GITHUB_REPOSITORY || "deepentropy/opentrader";
let releases = [];
try {
  const out = execFileSync("gh", ["api", `repos/${repo}/releases?per_page=50`], { encoding: "utf8" });
  releases = JSON.parse(out).filter((r) => /^v\d+\.\d+\.\d+$/.test(r.tag_name));
} catch (e) {
  console.error(`releases not read (${e.message.split("\n")[0]}): only ${tag} is listed`);
}
// The tag being released heads the list, even before its release exists.
if (!releases.some((r) => r.tag_name === tag)) releases.unshift({ tag_name: tag, body: "", created_at: new Date().toISOString() });
// Newest first; a release made later for an older line (or a newer one being drafted) is not shown with this tag.
const parts = (t) => t.slice(1).split(".").map(Number);
const compare = (a, b) => parts(a).reduce((d, n, i) => d || n - parts(b)[i], 0);
releases = releases
  .filter((r) => compare(r.tag_name, tag) <= 0)
  .sort((a, b) => compare(b.tag_name, a.tag_name))
  .slice(0, SHOWN);

const xml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// The notes' Markdown (release-notes.mjs): headings and lines become paragraphs, bullets a list. Stores show
// text only, so code marks and links keep their words.
const plain = (s) => s.replace(/`/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\*\*?/g, "").trim();
function description(body) {
  const blocks = [];
  let list = null;
  for (const line of (body || "").split(/\r?\n/)) {
    const item = /^\s*[-*] (.*)$/.exec(line);
    if (item) {
      if (!list) blocks.push((list = []));
      list.push(`<li>${xml(plain(item[1]))}</li>`);
      continue;
    }
    list = null;
    const text = plain(line.replace(/^#+\s*/, ""));
    if (text && !/^See the assets below/i.test(text)) blocks.push(`<p>${xml(text)}</p>`);
  }
  return blocks.map((p) => (Array.isArray(p) ? `<ul>${p.join("")}</ul>` : p)).join("");
}

const entries = releases.map((r) => {
  const date = (r.published_at || r.created_at).slice(0, 10);
  const url = `https://github.com/${repo}/releases/tag/${r.tag_name}`;
  const desc = description(r.body);
  return [
    `    <release version="${r.tag_name.slice(1)}" date="${date}">`,
    ...(desc ? [`      <description>${desc}</description>`] : []),
    `      <url type="details">${url}</url>`,
    "    </release>",
  ].join("\n");
});

const text = readFileSync(file, "utf8");
const next = text.replace(/^  <releases>[\s\S]*?^  <\/releases>/m, `  <releases>\n${entries.join("\n")}\n  </releases>`);
if (!/^  <releases>/m.test(text)) throw new Error(`no <releases> in ${file}`);
writeFileSync(file, next);
console.log(`${entries.length} releases written to ${file}`);
