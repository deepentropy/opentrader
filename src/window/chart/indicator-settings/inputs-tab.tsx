/*
 * Inputs tab of the study Settings dialog: one row per input of the script (or one per inline group), under its
 * group title, with the control of its type: check box, number field, select (choices, sources, timeframes),
 * symbol button, text, text area, colour, time and session range. Then the caller's own rows, in the same grid.
 */
import { For, Show, type JSX } from "solid-js";
import type { InputConfig } from "lightweight-charts-indicators";
import { isInputActive } from "oakscriptjs";
import { CheckBox, ColorControl, NumberField, SelectControl } from "../../../components/form";
import { Icon } from "../../../components/Icon";
import { Tooltip } from "../../../components/Tooltip";
import { TimeInput } from "../../../components/TimeInput";
import { DateTimeInput } from "../DateTimeInput";
import { iconNode } from "../inline-icon";
import { timeframeChoices, timeframeLabel, timeframeValue } from "../timeframe-input";
import type { DialogInput, SettingsCx } from "./context";
import { inputRows, sessionParts } from "./input-rows";
import { selectWidth } from "./select-width";

// Price-source choices and their labels (reference order, volume after close). Values stay the PineScript names.
const SOURCE_OPTIONS = ["open", "high", "low", "close", "volume", "hl2", "hlc3", "ohlc4", "hlcc4"];
const SOURCE_LABELS: Record<string, string> = {
  open: "Open", high: "High", low: "Low", close: "Close", volume: "Volume",
  hl2: "(H + L)/2", hlc3: "(H + L + C)/3", ohlc4: "(O + H + L + C)/4", hlcc4: "(H + L + C + C)/4",
};

/** The edit mark of a symbol input's button. */
const Pencil = () => iconNode("glyph-pencil-18", { "aria-hidden": "true" });

/** (i) icon after a control, with the input tooltip. */
function InfoIcon(props: { text: string }) {
  return (
    <Tooltip text={props.text} side="top">
      <span class="ind3-info" aria-label={props.text}>
        <Icon name="st-settings-info" size={18} />
      </span>
    </Tooltip>
  );
}

export function inputsTab(cx: SettingsCx): JSX.Element {
  const { props, inputDraft, setInputDraft, istr, setSymbolSearch } = cx;
  const toggleInput = (id: string) => setInputDraft(id, (v: unknown) => !v);

  /** An input enabled only while another input has one value (profile "Custom session"), or while the script's
   *  `active` condition holds on the edited values (greyed out otherwise; it keeps its value). */
  const enabled = (cfg: DialogInput) =>
    (!cfg.enabledWhen || String(inputDraft[cfg.enabledWhen.id]) === cfg.enabledWhen.value) &&
    (cfg.active === undefined || isInputActive(cfg as InputConfig, inputDraft, props.inputConfig as InputConfig[]));
  const inputControl = (cfg: DialogInput) => {
    if (cfg.type === "session" && !cfg.options?.length) {
      // "HHMM-HHMM": two time fields. The days after the range (":23456") are kept as they are.
      const parts = () => {
        const p = sessionParts(istr(cfg.id));
        return p ? [p.from, p.to] : ["09:30", "16:00"];
      };
      const set = (i: 0 | 1, v: string) => {
        const p = parts();
        p[i] = v;
        setInputDraft(cfg.id, p.map((x) => x.replace(":", "")).join("-") + (sessionParts(istr(cfg.id))?.rest ?? ""));
      };
      return (
        <span class="ind3-session" classList={{ "is-disabled": !enabled(cfg) }}>
          <span class="ind3-time"><TimeInput value={parts()[0]} disabled={!enabled(cfg)} onChange={(v) => set(0, v)} /></span>
          <span class="ind3-session-dash">—</span>
          <span class="ind3-time"><TimeInput value={parts()[1]} disabled={!enabled(cfg)} onChange={(v) => set(1, v)} /></span>
        </span>
      );
    }
    if (cfg.type === "timeframe") {
      // The script's options, else the chart interval ("Chart") and the intervals; a value not listed: "Not selected".
      const items = () => timeframeChoices(cfg.options?.map(String));
      const shown = () => {
        const v = timeframeValue(istr(cfg.id));
        return items().includes(v) ? v : null;
      };
      return (
        <SelectControl
          value={shown() ?? ""}
          display={shown() === null ? "Not selected" : undefined}
          options={items()}
          labelOf={timeframeLabel}
          width={selectWidth([shown() === null ? "Not selected" : timeframeLabel(shown()!)])}
          disabled={!enabled(cfg)}
          onPick={(v) => setInputDraft(cfg.id, v)}
        />
      );
    }
    if (cfg.options?.length && cfg.type !== "source") {
      // A choice list (string, number, enum, symbol and session inputs with options); an enum shows its titles.
      const options = cfg.options;
      const titles = (cfg as { optionsTitles?: Record<string, string> }).optionsTitles;
      const label = (o: string | number) => titles?.[String(o)] ?? String(o);
      const current = () => options.find((o) => String(o) === istr(cfg.id));
      return (
        <SelectControl
          value={current() === undefined ? istr(cfg.id) : String(current())}
          options={options.map(String)}
          labelOf={(o) => label(options.find((x) => String(x) === o) ?? o)}
          // Profile studies: the reference's 100 px select (long values cut).
          width={props.profile ? 100 : selectWidth([label(current() ?? istr(cfg.id))])}
          disabled={!enabled(cfg)}
          onPick={(o) => setInputDraft(cfg.id, options.find((x) => String(x) === o) ?? o)}
        />
      );
    }
    if (cfg.type === "symbol") {
      // The symbol (else the default) on a button that opens the symbol search; empty: the chart symbol.
      return (
        <button type="button" class="cmp3-symbol ind3-symbol" disabled={!enabled(cfg)} onClick={() => setSymbolSearch(cfg.id)}>
          <span class="cmp3-symbol-text" data-no-translate>{istr(cfg.id) || String(cfg.defval ?? "")}</span>
          <span class="cmp3-symbol-icon"><Pencil /></span>
        </button>
      );
    }
    if (cfg.type === "text_area") {
      return (
        <textarea
          class="ind3-textarea"
          value={istr(cfg.id)}
          spellcheck={false}
          maxLength={40960}
          disabled={!enabled(cfg)}
          data-no-translate
          onInput={(e) => setInputDraft(cfg.id, e.currentTarget.value)}
        />
      );
    }
    if (cfg.type === "time") {
      return <DateTimeInput value={Number(inputDraft[cfg.id])} timeZone={props.strategy?.timeZone ?? props.timeZone ?? "UTC"} onChange={(ms) => setInputDraft(cfg.id, ms)} />;
    }
    if (cfg.type === "int" || cfg.type === "float" || cfg.type === "price") {
      // TPO "Ticks Per Row" with Auto rows: the computed size, disabled.
      const auto = props.tpo && cfg.id === "ticksPerRow" && !enabled(cfg);
      return (
        <NumberField
          value={auto ? String(props.tpo!.autoTicksPerRow) : istr(cfg.id)}
          disabled={!enabled(cfg)}
          num={{ min: cfg.min ?? -1e12, max: cfg.max ?? 1e12, step: cfg.step ?? 1, int: cfg.type === "int" }}
          onChange={(v) => {
            const n = parseFloat(v);
            if (Number.isFinite(n)) setInputDraft(cfg.id, cfg.type === "int" ? Math.round(n) : n);
          }}
        />
      );
    }
    if (cfg.type === "source") {
      // The price sources, then the other sources' outputs (study on study).
      const extra = props.sourceChoices ?? [];
      const values = [...SOURCE_OPTIONS, ...extra.map((c) => c.value)];
      const labels = [...SOURCE_OPTIONS.map((o) => SOURCE_LABELS[o]), ...extra.map((c) => c.label)];
      const shown = () => labels[values.indexOf(istr(cfg.id))] ?? SOURCE_LABELS[istr(cfg.id)] ?? istr(cfg.id);
      return (
        <SelectControl
          value={shown()}
          options={labels}
          width={selectWidth([shown()])}
          onPick={(label) => setInputDraft(cfg.id, values[labels.indexOf(label)] ?? label)}
        />
      );
    }
    if (cfg.type === "color") {
      return <ColorControl color={istr(cfg.id)} disabled={!enabled(cfg)} onChange={(p) => { if (p.color) setInputDraft(cfg.id, p.color); }} />;
    }
    return (
      <span class="cp3-number ind3-text" classList={{ "is-disabled": !enabled(cfg) }}>
        <input type="text" value={istr(cfg.id)} spellcheck={false} disabled={!enabled(cfg)} onInput={(e) => setInputDraft(cfg.id, e.currentTarget.value)} />
      </span>
    );
  };

  return (
    <Show
      when={props.inputConfig.length > 0 || props.extraRows}
      fallback={<div class="ot-empty-state ind3-empty">This indicator has no inputs.</div>}
    >
      <div class="ind3-grid">
        <For each={inputRows(props.inputConfig)}>
          {(row) => {
            if (row.kind === "group") return <div class={`cp3-section ind3-group${row.first ? " is-first" : ""}`}>{row.title}</div>;
            if (row.kind === "gap") return <div class="ind3-group-gap" />;
            const [first, ...rest] = row.items;
            const tip = [...row.items].reverse().find((c) => c.tooltip)?.tooltip;
            const info = () => (tip ? <InfoIcon text={tip} /> : null);
            const more = () => (
              <For each={rest}>
                {(cfg) => (
                  // Reference inline items: a check box with its title after it (an empty title still takes
                  // its 8 px gap), any other input its title (when it has one) 8 px before the control; an
                  // item with a title starts 12 px further.
                  <span class="ind3-inline-item" classList={{ "is-wide": !!cfg.title }}>
                    {cfg.type === "bool" ? (
                      <>
                        <CheckBox checked={!!inputDraft[cfg.id]} disabled={!enabled(cfg)} onToggle={() => toggleInput(cfg.id)} />
                        <span class="cp3-title" classList={{ "is-off": !enabled(cfg) }} onClick={() => enabled(cfg) && toggleInput(cfg.id)}>{cfg.title}</span>
                      </>
                    ) : (
                      <>
                        <Show when={cfg.title}>
                          <span class="cp3-title" classList={{ "is-off": !enabled(cfg) }}>{cfg.title}</span>
                        </Show>
                        {inputControl(cfg)}
                      </>
                    )}
                  </span>
                )}
              </For>
            );
            if (first.type === "bool") {
              // A check box alone is a 34 px row (reference "fill" cell); with inline controls a 50 px one.
              return (
                <div class={`cp3-cell cp3-label is-full${rest.length === 0 ? " ind3-check-row" : ""}`}>
                  <div class="cp3-label-inner">
                    <CheckBox checked={!!inputDraft[first.id]} disabled={!enabled(first)} onToggle={() => toggleInput(first.id)} />
                    <span class="cp3-title" classList={{ "is-off": !enabled(first) }} onClick={() => enabled(first) && toggleInput(first.id)}>{first.title ?? first.id}</span>
                    {more()}
                    {info()}
                  </div>
                </div>
              );
            }
            // Several inputs on one row: label and controls flow from the left (reference inline cells), not in
            // the controls column.
            if (rest.length > 0) {
              return (
                <div class="cp3-cell cp3-label is-full">
                  <div class="cp3-label-inner">
                    <span class="cp3-title" classList={{ "is-off": !enabled(first) }}>{first.title ?? first.id}</span>
                    {inputControl(first)}
                    {more()}
                    {info()}
                  </div>
                </div>
              );
            }
            if (first.type === "text_area") {
              // A text area takes the whole row, under its title (reference).
              return (
                <div class="cp3-cell cp3-label is-full ind3-textarea-row">
                  <div class="cp3-label-inner">
                    <span class="cp3-title" classList={{ "is-off": !enabled(first) }}>{first.title ?? first.id}</span>
                    {info()}
                  </div>
                  {inputControl(first)}
                </div>
              );
            }
            return (
              <>
                <div class="cp3-cell cp3-label"><div class="cp3-label-inner"><span class="cp3-title" classList={{ "is-off": !enabled(first) }}>{first.title ?? first.id}</span></div></div>
                <div class="cp3-cell cp3-controls">{inputControl(first)}{info()}</div>
              </>
            );
          }}
        </For>
        {props.extraRows?.()}
      </div>
    </Show>
  );
}
