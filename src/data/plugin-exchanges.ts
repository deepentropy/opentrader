/* The exchanges the connected data plugins serve now, and who serves each. */
import { createSignal } from "solid-js";
import { commands, events, type PluginInfo } from "../bindings";

/** The exchanges (upper case) of `plugins`: enabled and connected data plugins whose chart data is on. */
export function exchangesOf(plugins: readonly PluginInfo[]): Set<string> {
  const out = new Set<string>();
  for (const p of plugins) {
    if (!p.enabled || !p.connected || !p.manifest.provides.includes("datafeed") || (p.off ?? []).includes("datafeed")) continue;
    for (const e of [p.manifest.exchange, ...(p.manifest.exchanges ?? [])]) if (e) out.add(e.toUpperCase());
  }
  return out;
}

export async function servedExchanges(): Promise<ReadonlySet<string>> {
  return exchangesOf((await commands.pluginsStatus()).plugins);
}

/** Where each exchange's symbols go now: `owner` names the plugin of each exchange a plugin serves (the others go to
 *  the app's own source); `named` holds every exchange an installed data plugin names, served now or not. */
export interface ExchangeOwners {
  owner: ReadonlyMap<string, string>;
  named: ReadonlySet<string>;
}

export function ownersOf(plugins: readonly PluginInfo[]): ExchangeOwners {
  const owner = new Map<string, string>();
  const named = new Set<string>();
  for (const p of plugins) {
    for (const e of p.serving ?? []) owner.set(e.toUpperCase(), p.manifest.id);
    if (!p.manifest.provides.includes("datafeed")) continue;
    for (const e of [p.manifest.exchange, ...(p.manifest.exchanges ?? [])]) if (e) named.add(e.toUpperCase());
  }
  return { owner, named };
}

const exchangeOf = (symbol: string) => (symbol.includes(":") ? symbol.slice(0, symbol.indexOf(":")).toUpperCase() : "");

/** Who serves `symbol` now: its exchange's plugin, "" for the app's own source. */
export function sourceOf(owners: ExchangeOwners, symbol: string): string {
  return owners.owner.get(exchangeOf(symbol)) ?? "";
}

/** Whether `symbol`, picked when `source` served it (undefined: not known, saved before sources were kept), is still
 *  served as it was: by the same plugin, or by the app's own source again. Without a known source, a symbol is only
 *  dropped when its exchange is a data plugin's that serves it no more (the plugin was turned off). */
export function servedAsBefore(owners: ExchangeOwners, symbol: string, source: string | undefined): boolean {
  if (source !== undefined) return sourceOf(owners, symbol) === source;
  const exchange = exchangeOf(symbol);
  return owners.owner.has(exchange) || !owners.named.has(exchange);
}

const [owners, setOwners] = createSignal<ExchangeOwners | null>(null);

/** Who serves each exchange now (reactive); null until read, and outside the desktop app. */
export const exchangeOwners = owners;

let listening = false;
function listen(): void {
  if (listening || typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
  listening = true;
  const read = () => void commands.pluginsStatus().then((s) => setOwners(ownersOf(s.plugins)), () => undefined);
  void events.pluginsChanged.listen(read);
  read();
}
listen();
