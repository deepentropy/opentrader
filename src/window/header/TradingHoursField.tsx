/*
 * Trading hours of imported series (#450): those their bars show, or an open and a close the user sets. Future bars
 * of intraday charts follow them, and the bars built from finer ones start at the open (data/local-series).
 * Used by the Import CSV dialog and by the Local tab's "Trading hours" button.
 */
import { Show } from "solid-js";
import { ALL_DAY } from "../../data/local-series";
import { translate, translateWith } from "../../i18n/translator";
import { SelectControl } from "../../components/form";

/** "09:15" of "0915". */
const clock = (hhmm: string) => `${hhmm.slice(0, 2)}:${hhmm.slice(2, 4)}`;

/** "09:15–15:30" of "0915-1530". */
export function hoursText(hours: string): string {
  return `${clock(hours.slice(0, 4))}–${clock(hours.slice(5, 9))}`;
}

/** The open and close the user sets (`value`), or those of the bars (null; `found`: what they show, null all day,
 *  undefined not known). */
export function TradingHoursField(props: {
  value: string | null;
  found?: string | null;
  disabled?: boolean;
  onChange: (hours: string | null) => void;
}) {
  const fromBarsText = () =>
    props.found === undefined
      ? translate("From the bars")
      : props.found === null
        ? translate("From the bars (all day)")
        : translateWith("From the bars ({0})", hoursText(props.found));
  /** One end ("HH:MM" from the input) changed: the hours with it. */
  const setEnd = (end: 0 | 1, time: string) => {
    const m = /^(\d\d):(\d\d)/.exec(time);
    if (!m || props.value === null) return;
    const parts = [props.value.slice(0, 4), props.value.slice(5, 9)];
    parts[end] = m[1] + m[2];
    props.onChange(parts.join("-"));
  };
  return (
    <div class="ls-hours" data-name="trading-hours-field">
      <SelectControl
        class="tj-select-ctl"
        value={props.value === null ? "bars" : "set"}
        options={["bars", "set"]}
        disabled={props.disabled}
        data
        labelOf={(v) => (v === "bars" ? fromBarsText() : translate("Custom"))}
        onPick={(v) => props.onChange(v === "bars" ? null : (props.found ?? ALL_DAY))}
      />
      <Show when={props.value}>
        {(v) => (
          <span class="ls-hours-times">
            <input class="tj-input" type="time" aria-label="Opens at" value={clock(v().slice(0, 4))} disabled={props.disabled} onChange={(e) => setEnd(0, e.currentTarget.value)} />
            <span>—</span>
            <input class="tj-input" type="time" aria-label="Closes at" value={clock(v().slice(5, 9))} disabled={props.disabled} onChange={(e) => setEnd(1, e.currentTarget.value)} />
          </span>
        )}
      </Show>
    </div>
  );
}
