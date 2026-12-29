/*
 * Settings > Plugins (#313): the plugins installed on this computer (from the catalog or a file), their settings, the
 * files their installation copies into another application, and the local Plugin API they connect to
 * (src-tauri/src/plugins, plugins/PROTOCOL.md).
 */
import { createSignal, For, onCleanup, Show } from "solid-js";
import { CheckField, SelectControl, Switch } from "../../../components/form";
import { Icon } from "../../../components/Icon";
import { Tooltip } from "../../../components/Tooltip";
import type { CatalogEntry, InstallStep, PackagePreview, PluginInfo, PluginsStatus, SettingField } from "../../../bindings";
import { translate, translateWith } from "../../../i18n/translator";
import { openLink, plugins, type Result } from "./io";
import { ConfirmButton, Section } from "./parts";
import { Button } from "../../../components/Button";
import { PluginToastsSetting } from "./PluginToastsSetting";

const PROTOCOL = "https://github.com/deepentropy/opentrader/blob/main/plugins/PROTOCOL.md";
const capabilityLabel = (c: string) => (c === "broker" ? translate("Broker") : translate("Data"));
/** The pages of a plugin card, one open at a time. */
type Page = "setup" | "settings" | "symbols" | "logs";

export function PluginsTab() {
  const [st, setSt] = createSignal<PluginsStatus | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [port, setPort] = createSignal("");
  const [catalog, setCatalog] = createSignal<CatalogEntry[] | null>(null);
  const [preview, setPreview] = createSignal<PackagePreview | null>(null);
  const [busy, setBusy] = createSignal<string | null>(null);

  const refresh = () =>
    void plugins.status().then((s) => {
      setSt(s);
      if (document.activeElement?.getAttribute("data-name") !== "plugins-port") setPort(String(s.port));
    });
  refresh();
  let unlisten: (() => void) | undefined;
  void plugins.onChange(refresh).then((u) => (unlisten = u));
  onCleanup(() => unlisten?.());

  /** Runs a call that answers the new status; `what` marks the button busy meanwhile. */
  const take = async (what: string, p: Promise<Result<PluginsStatus>>) => {
    setBusy(what);
    setError(null);
    const r = await p;
    setBusy(null);
    if (r.status === "ok") setSt(r.data);
    else setError(r.error);
    return r.status === "ok";
  };
  const applyPort = () => {
    const n = Number(port());
    if (st() && n !== st()!.port) void take("port", plugins.setPort(n));
  };
  const loadCatalog = async () => {
    setBusy("catalog");
    setError(null);
    const r = await plugins.catalog();
    setBusy(null);
    if (r.status === "ok") setCatalog(r.data);
    else setError(r.error);
  };
  const pickFile = async () => {
    setError(null);
    const r = await plugins.pickFile();
    if (r.status === "error") setError(r.error);
    else setPreview(r.data);
  };
  const installed = (id: string) => st()?.plugins.find((p) => p.manifest.id === id);

  return (
    <div class="app-settings-network app-settings-plugins">
      <Section label="PLUGINS">
        <div class="app-settings-note app-settings-local-note">
          Plugins connect OpenTrader to other applications on this computer. A plugin runs with your rights: install only the ones you trust.
        </div>
      </Section>
      <Show when={st()}>
        {(s) => (
          <>
            <For each={s().plugins} fallback={<div class="app-settings-note app-settings-local-note">No plugin installed.</div>}>
              {(p) => <PluginCard plugin={p} busy={busy()} take={take} />}
            </For>
            <div class="app-settings-local-add">
              <Button size={32} tone="soft" class="app-settings-btn" data-name="plugins-catalog" disabled={busy() === "catalog"} onClick={() => void loadCatalog()}>
                {catalog() ? "Refresh catalog" : "Browse catalog"}
              </Button>
              <Button size={32} tone="soft" class="app-settings-btn" data-name="plugins-install-file" onClick={() => void pickFile()}>
                Install from file…
              </Button>
            </div>
            <Show when={preview()}>
              {(pv) => (
                <section class="app-settings-local-folder app-settings-plugin-preview" data-name="plugin-preview">
                  <div class="app-settings-local-head">
                    <span class="app-settings-local-path" data-no-translate>
                      {pv().manifest.name} {pv().manifest.version}
                    </span>
                    <Capabilities list={pv().manifest.provides} />
                  </div>
                  <Show when={pv().manifest.description}>
                    <div class="app-settings-local-status" data-no-translate>{pv().manifest.description}</div>
                  </Show>
                  <Show when={pv().replaces}>
                    {(v) => <div class="app-settings-local-status">{translateWith("Replaces the installed version {0}.", v())}</div>}
                  </Show>
                  <Show when={!pv().verified}>
                    <div class="app-settings-field-error">
                      This package is not signed by OpenTrader. Install it only if you trust where it comes from: a plugin runs on your computer with your
                      rights.
                    </div>
                  </Show>
                  <div class="app-settings-local-head">
                    <Button
                      size={32}
                      tone="soft"
                      class="app-settings-btn"
                      data-name="plugin-preview-install"
                      disabled={busy() === "file"}
                      onClick={() => void take("file", plugins.installFile(pv().path)).then((ok) => ok && setPreview(null))}
                    >
                      {pv().verified ? translate("Install") : translate("Install anyway")}
                    </Button>
                    <Button size={32} tone="soft" class="app-settings-btn" onClick={() => setPreview(null)}>
                      Cancel
                    </Button>
                  </div>
                </section>
              )}
            </Show>
            <Show when={catalog()}>
              {(list) => (
                <Section label="CATALOG">
                  <For each={list()} fallback={<div class="app-settings-note app-settings-local-note">The catalog is empty.</div>}>
                    {(e) => {
                      const have = () => installed(e.id);
                      const action = () => (!have() ? translate("Install") : have()!.manifest.version !== e.version ? translate("Update") : null);
                      return (
                        <div class="app-settings-plugin-entry" data-name="plugin-catalog-entry">
                          <div class="app-settings-plugin-entry-text">
                            <span class="app-settings-plugin-name" data-no-translate>
                              {e.name} {e.version}
                            </span>
                            <Capabilities list={e.provides} />
                            <Show when={e.description}>
                              <span class="app-settings-local-status" data-no-translate>{e.description}</span>
                            </Show>
                          </div>
                          <Show when={action()} fallback={<span class="app-settings-local-status">Installed</span>}>
                            {(a) => (
                              <Button size={32} tone="soft" class="app-settings-btn" disabled={busy() === `catalog:${e.id}`} onClick={() => void take(`catalog:${e.id}`, plugins.installCatalog(e.id))}>
                                {a()}
                              </Button>
                            )}
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </Section>
              )}
            </Show>
            <Show when={error()}>{(e) => <span class="app-settings-field-error">{e()}</span>}</Show>
            <PluginToastsSetting />
            <Section label="PLUGIN API">
              <div class="app-settings-plugin-api">
                <span class="app-settings-field-label">Port</span>
                <input
                  class="app-settings-input app-settings-plugin-port"
                  type="text"
                  inputmode="numeric"
                  data-name="plugins-port"
                  value={port()}
                  onInput={(e) => {
                    e.currentTarget.value = e.currentTarget.value.replace(/\D/g, "").slice(0, 5);
                    setPort(e.currentTarget.value);
                  }}
                  onBlur={applyPort}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") applyPort();
                  }}
                />
                <span class="app-settings-local-status">{s().listening ? translate("Listening on this computer") : translate("Listens while a plugin is enabled.")}</span>
                <a class="app-settings-plugin-link" href="#" onClick={(e) => { e.preventDefault(); openLink(PROTOCOL, "plugin protocol"); }}>
                  Protocol for developers
                </a>
              </div>
              <Show when={s().error}>{(e) => <span class="app-settings-field-error">{e()}</span>}</Show>
            </Section>
          </>
        )}
      </Show>
    </div>
  );
}

function Capabilities(props: { list: string[] }) {
  return (
    <span class="app-settings-plugin-badges">
      <For each={props.list}>{(c) => <span class="app-settings-plugin-badge">{capabilityLabel(c)}</span>}</For>
    </span>
  );
}

function PluginCard(props: { plugin: PluginInfo; busy: string | null; take: (what: string, p: Promise<Result<PluginsStatus>>) => Promise<boolean> }) {
  const p = () => props.plugin;
  const m = () => p().manifest;
  const hasSetup = () => !!m().setup || (m().install ?? []).length > 0;
  // A plugin enabled but not connected yet most likely needs its setup: that page opens first.
  const [open, setOpen] = createSignal<Page | null>(hasSetup() && p().supported && p().enabled && !p().connected ? "setup" : null);
  const [logs, setLogs] = createSignal<string[]>([]);
  const stateText = () => {
    if (!p().supported) return translate("Does not run on this computer");
    if (!p().enabled) return translate("Disabled");
    if (p().connected) return p().connectedVersion ? translateWith("Connected (version {0})", p().connectedVersion!) : translate("Connected");
    if (m().runtime.type === "process") return p().running ? translate("Starting…") : translate("Not running");
    return translate("Waiting for the plugin to connect");
  };
  let timer: number | undefined;
  const pick = (page: Page) => {
    window.clearInterval(timer);
    if (open() === page) return setOpen(null);
    setOpen(page);
    if (page !== "logs") return;
    const load = () => void plugins.logs(m().id).then(setLogs);
    load();
    timer = window.setInterval(load, 2000);
  };
  onCleanup(() => window.clearInterval(timer));
  const pages = (): { id: Page; label: string }[] => [
    ...(hasSetup() ? [{ id: "setup" as const, label: translate("Setup") }] : []),
    { id: "settings", label: translate("Settings") },
    ...(m().provides.includes("broker") ? [{ id: "symbols" as const, label: translate("Symbols") }] : []),
    { id: "logs", label: translate("Log") },
  ];
  return (
    <section class="app-settings-local-folder app-settings-plugin" data-name="plugin">
      <div class="app-settings-local-head">
        <span class={`app-settings-plugin-dot${p().connected ? " is-on" : p().enabled ? " is-waiting" : ""}`} />
        <span class="app-settings-local-path" data-no-translate title={m().description || m().id}>
          {m().name} {m().version}
        </span>
        <Capabilities list={m().provides} />
        <Show when={!p().verified}>
          <Tooltip text={translate("Not signed by OpenTrader")} side="top">
            <span class="app-settings-plugin-badge is-warning">
              Unverified
            </span>
          </Tooltip>
        </Show>
        <Show when={m().homepage}>
          {(url) => (
            <Tooltip text={translate("Website")} side="top">
              <button type="button" class="app-settings-plugin-icon" aria-label={translate("Website")} onClick={() => openLink(url(), "plugin homepage")}>
                <Icon name="oak-external-link" size={18} />
              </button>
            </Tooltip>
          )}
        </Show>
        <Show when={p().supported}>
          <span data-name="plugin-enabled">
            <Switch on={p().enabled} label={translate("Enabled")} onChange={(on) => void props.take(`enable:${m().id}`, plugins.setEnabled(m().id, on))} />
          </span>
        </Show>
      </div>
      <div class="app-settings-local-status" data-name="plugin-state">
        {stateText()}
        <Show when={m().publisher}>
          {" · "}
          <span data-no-translate>{m().publisher}</span>
        </Show>
      </div>
      <Show when={m().provides.length > 1 && p().enabled}>
        {/* A plugin that offers both: chart data and trading each on or off (one stays on). */}
        <div class="app-settings-plugin-uses" data-name="plugin-uses">
          <For each={m().provides}>
            {(c) => (
              <CheckField
                variant="settings"
                label={c === "broker" ? translate("Trading") : translate("Chart data")}
                disabled={!p().supported || (!(p().off ?? []).includes(c) && m().provides.filter((x) => !(p().off ?? []).includes(x)).length === 1)}
                checked={!(p().off ?? []).includes(c)}
                onChange={(on) => void props.take(`uses:${m().id}`, plugins.setCapability(m().id, c, on))}
              />
            )}
          </For>
        </div>
      </Show>
      <div class="app-settings-plugin-tabs" role="tablist">
        <For each={pages()}>
          {(pg) => (
            <button
              type="button"
              role="tab"
              class="app-settings-plugin-tab"
              classList={{ "is-active": open() === pg.id }}
              aria-selected={open() === pg.id}
              data-name={`plugin-tab-${pg.id}`}
              onClick={() => pick(pg.id)}
            >
              {pg.label}
            </button>
          )}
        </For>
        <span class="app-settings-plugin-tabs-end">
          <ConfirmButton size={28} label="Remove" confirmLabel="Remove the plugin" onConfirm={() => void props.take(`remove:${m().id}`, plugins.remove(m().id))} />
        </span>
      </div>
      <Show when={open() === "setup"}>
        <div class="app-settings-plugin-page" data-name="plugin-setup-page">
          <For each={m().install ?? []}>{(step, i) => <InstallStepRow plugin={p()} step={step} index={i()} take={props.take} />}</For>
          <Show when={m().setup}>
            <div class="app-settings-plugin-setup" data-no-translate>{m().setup}</div>
          </Show>
        </div>
      </Show>
      <Show when={open() === "settings"}>
        <PluginSettings plugin={p()} take={props.take} />
      </Show>
      <Show when={open() === "symbols"}>
        <SymbolMap plugin={p()} take={props.take} />
      </Show>
      <Show when={open() === "logs"}>
        <pre class="app-settings-code app-settings-plugin-log" data-no-translate>{logs().join("\n") || "—"}</pre>
      </Show>
    </section>
  );
}

/** An installation step: copy one file of the plugin into folders the user picks (suggested ones checked). */
function InstallStepRow(props: { plugin: PluginInfo; step: InstallStep; index: number; take: (what: string, p: Promise<Result<PluginsStatus>>) => Promise<boolean> }) {
  const id = () => props.plugin.manifest.id;
  const [folders, setFolders] = createSignal<string[]>([]);
  const [chosen, setChosen] = createSignal<Set<string>>(new Set());
  const [error, setError] = createSignal<string | null>(null);
  void plugins.folderCandidates(id(), props.index).then((r) => {
    if (r.status !== "ok") return;
    setFolders(r.data);
    setChosen(new Set(r.data));
  });
  const fileName = () => props.step.copy.split(/[\\/]/).pop() ?? props.step.copy;
  const isCopied = (folder: string) => props.plugin.copied.some((c) => c.toLowerCase().startsWith(folder.toLowerCase()) && c.toLowerCase().endsWith(fileName().toLowerCase()));
  const browse = async () => {
    const r = await plugins.pickFolder(props.step.to.title);
    if (r.status === "error") return setError(r.error);
    if (!r.data) return;
    const f = r.data;
    setFolders((l) => (l.includes(f) ? l : [...l, f]));
    setChosen((s) => new Set([...s, f]));
  };
  const copy = async () => {
    setError(null);
    const ok = await props.take(`copy:${id()}`, plugins.copyFiles(id(), props.index, [...chosen()]));
    if (!ok) setError(translate("The file was not copied."));
  };
  return (
    <div class="app-settings-plugin-step" data-name="plugin-install-step">
      <span class="app-settings-field-label" data-no-translate>{props.step.to.title}</span>
      <For each={folders()} fallback={<span class="app-settings-local-status">No folder found: choose it.</span>}>
        {(f) => (
          <div class="app-settings-plugin-folder">
            <CheckField
              variant="settings"
              checked={chosen().has(f)}
              onChange={(on) =>
                setChosen((s) => {
                  const n = new Set(s);
                  if (on) n.add(f);
                  else n.delete(f);
                  return n;
                })
              }
            />
            <span class="app-settings-plugin-folder-path" data-no-translate title={f}>{f}</span>
            <Show when={isCopied(f)}>
              <span class="app-settings-local-status">Copied</span>
            </Show>
          </div>
        )}
      </For>
      <div class="app-settings-local-head">
        <Button size={32} tone="soft" class="app-settings-btn" onClick={() => void browse()}>
          Choose folder…
        </Button>
        <Button size={32} tone="soft" class="app-settings-btn" data-name="plugin-copy" disabled={chosen().size === 0} onClick={() => void copy()}>
          {translateWith("Copy {0}", fileName())}
        </Button>
      </div>
      <Show when={error()}>{(e) => <span class="app-settings-field-error">{e()}</span>}</Show>
    </div>
  );
}

/** The plugin's own settings form (its manifest's fields); saved and sent to the plugin with Apply. A password is never
 *  read back: its field stays empty, says whether one is saved, and keeps it when left empty. */
function PluginSettings(props: { plugin: PluginInfo; take: (what: string, p: Promise<Result<PluginsStatus>>) => Promise<boolean> }) {
  const m = () => props.plugin.manifest;
  const initial = () => {
    const v: Record<string, string> = {};
    for (const f of m().settings ?? []) v[f.key] = f.type === "password" ? "" : props.plugin.settings[f.key] ?? f.default ?? "";
    return v;
  };
  const [values, setValues] = createSignal<Record<string, string>>(initial());
  const set = (k: string, v: string) => setValues((o) => ({ ...o, [k]: v }));
  /** Shown while each setting it depends on has one of the listed values. */
  const shown = (f: SettingField) => Object.entries(f.when ?? {}).every(([k, vs]) => (vs ?? []).includes(values()[k] ?? ""));
  const saved = (f: SettingField) => props.plugin.savedSecrets.includes(f.key);
  /** Saved passwords leave their fields: what is saved is not shown again. */
  const apply = async () => {
    if (!(await props.take(`settings:${m().id}`, plugins.setSettings(m().id, values())))) return;
    for (const f of m().settings ?? []) if (f.type === "password") set(f.key, "");
  };
  const control = (f: SettingField) => {
    switch (f.type) {
      case "password":
        return (
          <span class="app-settings-plugin-control">
            <input
              class="app-settings-input"
              type="password"
              autocomplete="off"
              placeholder={saved(f) ? translate("Saved") : ""}
              value={values()[f.key]}
              onInput={(e) => set(f.key, e.currentTarget.value)}
            />
            <Show when={saved(f)}>
              <Button size={32} tone="soft" class="app-settings-btn" data-name="plugin-forget-secret" onClick={() => void props.take(`forget:${m().id}`, plugins.forgetSecret(m().id, f.key))}>
                {translate("Forget")}
              </Button>
            </Show>
          </span>
        );
      case "bool":
        return <CheckField variant="settings" label="" checked={values()[f.key] === "true"} onChange={(on) => set(f.key, on ? "true" : "false")} />;
      case "select":
        return (
          <SelectControl
            value={values()[f.key]}
            options={(f.options ?? []).map((o) => o.value)}
            labelOf={(v) => (f.options ?? []).find((o) => o.value === v)?.label ?? v}
            width={240}
            onPick={(v) => set(f.key, v)}
          />
        );
      default:
        return (
          <input
            class="app-settings-input"
            type="text"
            inputmode={f.type === "number" ? "decimal" : undefined}
            value={values()[f.key]}
            onInput={(e) => set(f.key, e.currentTarget.value)}
          />
        );
    }
  };
  return (
    <div class="app-settings-plugin-page" data-name="plugin-settings">
      <div class="app-settings-plugin-form">
        <For each={m().settings ?? []}>
          {(f) => (
            <Show when={shown(f)}>
              <span class="app-settings-plugin-label" data-no-translate>
                {f.label}
                <Show when={f.help}>{(h) => <HelpIcon text={h()} data />}</Show>
              </span>
              <span class="app-settings-plugin-value" data-no-translate>{control(f)}</span>
            </Show>
          )}
        </For>
        <span class="app-settings-plugin-label">
          Token
          <HelpIcon text={translate("A new token makes the plugin connect again: the one it has stops working.")} />
        </span>
        <span class="app-settings-plugin-value">
          <ConfirmButton label="New token" confirmLabel="The plugin connects again" onConfirm={() => void props.take(`token:${m().id}`, plugins.newToken(m().id))} />
        </span>
      </div>
      <Show when={(m().settings ?? []).length > 0}>
        <div class="app-settings-local-head">
          <Button size={32} tone="soft" class="app-settings-btn" data-name="plugin-settings-apply" onClick={() => void apply()}>
            {translate("Apply")}
          </Button>
        </div>
      </Show>
    </div>
  );
}

/** (i) after a setting's name, its explanation in the tooltip; `data` when the plugin wrote it. */
function HelpIcon(props: { text: string; data?: boolean }) {
  return (
    <Tooltip text={props.text} side="top" width="wide" noTranslate={props.data}>
      <span class="ind3-info app-settings-plugin-help" tabindex="0">
        <Icon name="st-settings-info" size={18} />
      </span>
    </Tooltip>
  );
}

/** The mapping's example row (data, not interface text). */
const EXAMPLE = ["NASDAQ:AAPL", "AAPL.US"] as const;

/** A broker plugin's tickers for chart symbols the plugin does not find by itself ("NASDAQ:AAPL" → "AAPL.US"). */
function SymbolMap(props: { plugin: PluginInfo; take: (what: string, p: Promise<Result<PluginsStatus>>) => Promise<boolean> }) {
  const id = () => props.plugin.manifest.id;
  const initial = () => Object.entries(props.plugin.symbolMap ?? {}).map(([symbol, ticker]) => ({ symbol, ticker: ticker ?? "" }));
  const [rows, setRows] = createSignal<{ symbol: string; ticker: string }[]>(initial());
  const set = (i: number, k: "symbol" | "ticker", v: string) => setRows((r) => r.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const apply = () => {
    const map: Record<string, string> = {};
    for (const r of rows()) if (r.symbol.trim() && r.ticker.trim()) map[r.symbol.trim().toUpperCase()] = r.ticker.trim();
    void props.take(`symbols:${id()}`, plugins.setSymbolMap(id(), map));
  };
  return (
    <div class="app-settings-plugin-page" data-name="plugin-symbol-map">
      <div class="app-settings-local-status">The broker's ticker for a chart symbol the plugin does not find.</div>
      <For each={rows()}>
        {(r, i) => (
          <div class="app-settings-plugin-map-row">
            <input class="app-settings-input" placeholder={EXAMPLE[0]} value={r.symbol} onInput={(e) => set(i(), "symbol", e.currentTarget.value)} data-no-translate />
            <span aria-hidden="true">→</span>
            <input class="app-settings-input" placeholder={EXAMPLE[1]} value={r.ticker} onInput={(e) => set(i(), "ticker", e.currentTarget.value)} data-no-translate />
            <Button size={32} tone="soft" class="app-settings-btn" onClick={() => setRows((x) => x.filter((_, j) => j !== i()))}>
              Remove
            </Button>
          </div>
        )}
      </For>
      <div class="app-settings-local-head">
        <Button size={32} tone="soft" class="app-settings-btn" onClick={() => setRows((x) => [...x, { symbol: "", ticker: "" }])}>
          Add symbol
        </Button>
        <Button size={32} tone="soft" class="app-settings-btn" data-name="plugin-symbols-apply" onClick={apply}>
          {translate("Apply")}
        </Button>
      </div>
    </div>
  );
}
