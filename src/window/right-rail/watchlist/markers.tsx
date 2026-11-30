/*
 * Watchlist markers: a row's colour flag and a saved list's marker (flag,
 * emoji or initial).
 */
import { Show } from "solid-js";
import { FLAG_HEX, type FlagColor } from "../../../data/watchlist";
import { WL_ICONS } from "./ui";
import { EmojiImage } from "../../../components/emoji-images";

/** Start-edge colour flag (turned around right to left). The SVG markup is WL_ICONS.flag; CSS `color` does
 *  the tint. */
export function FlagMarker(props: { flag: FlagColor }) {
  return (
    <span
      class="watchlist-flag ot-flip-rtl"
      aria-hidden="true"
      style={{ color: FLAG_HEX[props.flag] }}
      innerHTML={WL_ICONS.flag}
    />
  );
}

/** A saved list's marker: its colour flag, else its emoji, else its initial —
 *  used in the header title and the quick-switch toolbar. */
export function ListMarker(props: { flag: FlagColor | null; emoji: string | null; name: string }) {
  return (
    <Show
      when={props.flag}
      fallback={
        props.emoji
          ? <EmojiImage emoji={props.emoji} size={14} class="watchlist-name-emoji" />
          : <span class="watchlist-tab-initial">{props.name.charAt(0).toUpperCase()}</span>
      }
    >
      {(f) => <FlagMarker flag={f()} />}
    </Show>
  );
}

/** The emoji of a flagged list, drawn after its flag (a list with no flag shows its emoji as its marker). */
export function FlaggedListEmoji(props: { flag: FlagColor | null; emoji: string | null; size?: number }) {
  return (
    <Show when={props.flag && props.emoji}>
      {(e) => <EmojiImage emoji={e() as string} size={props.size ?? 14} class="watchlist-name-emoji" />}
    </Show>
  );
}
