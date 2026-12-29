/*
 * The filter popover of a pill of the script screener: title, Reset and remove, the condition, then what the column
 * is compared with (a value, a price, another value column, a range), or the number of bars of "True within".
 */
import { Show } from "solid-js";
import { Icon } from "../../components/Icon";
import { SelectButton } from "../../components/PopoverMenu";
import { FILTER_OPS } from "../../data/screener-catalog";
import { PRICE_TARGETS, SIGNAL_OPS, VALUE_OPS, filterComplete, type ScriptColumn, type ScriptFilter, type ScriptOp } from "../../data/script-screen";
import { ValueInput } from "./FilterEditor";

export function ScriptFilterEditor(props: {
  filter: ScriptFilter;
  column: ScriptColumn | undefined;
  /** The other value columns a value can be compared with. */
  valueColumns: ScriptColumn[];
  onChange: (f: ScriptFilter) => void;
  onRemove: () => void;
  onReset: () => void;
}) {
  const f = () => props.filter;
  const signal = () => props.column?.kind === "signal";
  const ops = (): ScriptOp[] => (signal() ? SIGNAL_OPS : VALUE_OPS);
  const range = () => f().op === "between" || f().op === "outside";
  const targets = () => [
    { value: "value", label: "Value" },
    ...PRICE_TARGETS.map((p, i) => ({ value: p.key, label: p.title, divider: i === 0 })),
    ...props.valueColumns.map((c, i) => ({ value: c.key, label: c.title, divider: i === 0 })),
  ];
  const targetLabel = () => (f().other ? targets().find((t) => t.value === f().other)?.label ?? f().other! : "Value");
  const setOp = (op: string) => {
    const next = op as ScriptOp;
    const wantRange = next === "between" || next === "outside";
    props.onChange({ ...f(), op: next, ...(wantRange ? { other: undefined } : {}), ...(next === "true" ? { value: null } : {}) });
  };
  return (
    <div class="scr-editor sscr-editor">
      <div class="scr-editor-header">
        <div class="scr-editor-title">{props.column?.title ?? f().key}</div>
        <div class="scr-editor-tools" role="toolbar">
          <button type="button" class="scr-text-btn" classList={{ "is-hidden": !filterComplete(f()) }} onClick={props.onReset}>
            Reset
          </button>
          <span class="scr-editor-tools-divider" classList={{ "is-hidden": !filterComplete(f()) }} />
          <button type="button" class="scr-text-btn scr-icon-only" aria-label="Remove" onClick={props.onRemove}>
            <Icon name="scr-trash" size={18} />
          </button>
        </div>
      </div>
      <div class="scr-manual">
        <SelectButton
          class="scr-select--stretch"
          label={f().op ? FILTER_OPS[f().op!].label : "Select condition"}
          options={ops().map((o) => ({ value: o, label: FILTER_OPS[o].label, icon: FILTER_OPS[o].icon ? `scr-op-lg-${FILTER_OPS[o].icon}` : undefined }))}
          value={f().op ?? ""}
          onChange={setOp}
        />
        <Show when={f().op === "trueWithin"}>
          <ValueInput value={f().value ?? null} placeholder="Bars" unit="bars" onValue={(v) => props.onChange({ ...f(), value: v === null ? null : Math.max(0, Math.round(v)) })} />
        </Show>
        <Show when={!signal()}>
          <Show when={!range()}>
            <SelectButton
              label={targetLabel()}
              options={targets()}
              value={f().other ?? "value"}
              onChange={(t) => props.onChange({ ...f(), other: t === "value" ? undefined : t })}
            />
          </Show>
          <Show
            when={range()}
            fallback={
              <Show when={!f().other}>
                <ValueInput value={f().value ?? null} placeholder="Enter value" unit={null} onValue={(v) => props.onChange({ ...f(), value: v })} />
              </Show>
            }
          >
            <div class="scr-range-values">
              <ValueInput value={f().value ?? null} placeholder="From" unit={null} onValue={(v) => props.onChange({ ...f(), value: v })} />
              <ValueInput value={f().value2 ?? null} placeholder="To" unit={null} onValue={(v) => props.onChange({ ...f(), value2: v })} />
            </div>
          </Show>
        </Show>
      </div>
    </div>
  );
}
