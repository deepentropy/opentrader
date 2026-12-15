/*
 * Emoji button of a name field (reference app's input with an emoji select):
 * the field shows the name without its leading emoji; the button at its start
 * shows that emoji (a smiley when none) and opens the emoji picker below it
 * (tabs of the groups over one scrolling list, the first group the recently
 * used emojis led by "Remove selected emoji").
 */
import { For, Show, createSignal, onCleanup, onMount } from "solid-js";
import { Portal } from "solid-js/web";
import * as kv from "../data/kv";
import { Tooltip } from "./Tooltip";
import { EMOJI_GROUPS } from "./emoji-groups";
import { EmojiImage } from "./emoji-images";
import { createPopover } from "../components/popover";
import { startAlignedClamped } from "./reading-direction";
import { IconSvg } from "./Icon";

export { separateEmoji } from "./emoji-images";

/** Recently used emojis kept (reference app). */
export const MAX_RECENTLY_USED = 18;
const RECENT_KEY = "ot:emoji:recently-used";


function readRecent(current: string): string[] {
  try {
    const v = JSON.parse(kv.getItem(RECENT_KEY) ?? "null");
    if (Array.isArray(v)) return v.filter((e): e is string => typeof e === "string" && e !== "");
  } catch {
    /* default below */
  }
  return current ? [current] : [];
}

/** Smiley of the empty button. */
const AddEmojiIcon = () => (
  <IconSvg name="ui-smiley-18" />
);

/** "Remove selected emoji": a slashed circle. */
const NoEmojiIcon = () => (
  <IconSvg name="ui-prohibit-28" />
);

/** Tab icons: recently used, then one per group. */
const TAB_ICONS: Record<string, () => ReturnType<typeof AddEmojiIcon>> = {
  recent: () => (
    <IconSvg name="ui-emoji-recent-28" />
  ),
  smileys: () => (
    <IconSvg name="ui-emoji-smileys-28" />
  ),
  animals: () => (
    <IconSvg name="ui-emoji-animals-28" />
  ),
  food: () => (
    <IconSvg name="ui-emoji-food-28" />
  ),
  activity: () => (
    <IconSvg name="ui-emoji-activity-28" />
  ),
  travel: () => (
    <IconSvg name="ui-emoji-travel-28" />
  ),
  objects: () => (
    <IconSvg name="ui-emoji-objects-28" />
  ),
  symbols: () => (
    <IconSvg name="ui-emoji-symbols-28" />
  ),
  flags: () => (
    <IconSvg name="ui-emoji-flags-28" />
  ),
};

type Group = { id: string; title: string; emojis: string[] };
const GROUPS: Group[] = EMOJI_GROUPS.map((g) => ({ id: g.id, title: g.title, emojis: g.emojis.split(" ") }));

/** The emoji button at the start of a name field and its picker. `emoji` is
 *  the name's leading emoji ("" for none); picking "" removes it. */
export function EmojiSelect(props: { emoji: string; onSelect: (emoji: string) => void; onOpenChange?: (open: boolean) => void; onClose?: () => void }) {
  const [open, setOpen] = createSignal(false);
  const [recent, setRecent] = createSignal(readRecent(props.emoji));
  let wrap!: HTMLSpanElement;
  const close = () => {
    if (!open()) return;
    setOpen(false);
    props.onOpenChange?.(false);
    props.onClose?.();
  };
  const toggle = () => {
    if (open()) return close();
    // Told first: the picker takes the focus as it opens, and the name field's blur must know why.
    props.onOpenChange?.(true);
    setOpen(true);
  };
  const select = (e: string) => {
    if (e !== "") {
      const next = Array.from(new Set([e, ...recent()])).slice(0, MAX_RECENTLY_USED);
      kv.setItem(RECENT_KEY, JSON.stringify(next));
      setRecent(next);
    }
    props.onSelect(e);
    close();
  };
  return (
    <span ref={wrap} class="ot-emoji-select">
      <Tooltip text="Add emoji" side="top">
        <button
          type="button"
          class="ot-emoji-select-btn"
          classList={{ "is-open": open() }}
          aria-label="Add emoji"
          aria-haspopup="menu"
          aria-expanded={open()}
          data-name="emoji-picker"
          onMouseDown={(e) => e.preventDefault()}
          onClick={toggle}
        >
          <Show when={props.emoji} fallback={<AddEmojiIcon />}>
            <EmojiImage emoji={props.emoji} size={18} class="ot-emoji-select-glyph" />
          </Show>
        </button>
      </Tooltip>
      <Show when={open()}>
        <EmojiPicker anchor={wrap} recent={["", ...recent()].slice(0, MAX_RECENTLY_USED)} onSelect={select} onClose={close} />
      </Show>
    </span>
  );
}

/** The picker popup under `anchor`: the group tabs over one scrolling list. */
function EmojiPicker(props: { anchor: HTMLElement; recent: string[]; onSelect: (emoji: string) => void; onClose: () => void }) {
  const groups = (): Group[] => [{ id: "recent", title: "Recently used", emojis: props.recent }, ...GROUPS];
  const [active, setActive] = createSignal("recent");
  let box!: HTMLDivElement;
  let list!: HTMLDivElement;
  const titles = new Map<string, HTMLDivElement>();
  const r = props.anchor.getBoundingClientRect();
  const W = 354;
  const H = 330;
  const left = startAlignedClamped(r, W, window.innerWidth);
  const top = r.bottom + H <= window.innerHeight ? r.bottom : Math.max(0, r.top - H);
  // Scrolling marks the group at the top of the list; a tab click scrolls to its group.
  let jumping = false;
  const onScroll = () => {
    if (jumping) return;
    let id = "recent";
    for (const g of groups()) {
      const t = titles.get(g.id);
      if (t && t.offsetTop <= list.scrollTop + 1) id = g.id;
    }
    setActive(id);
  };
  const jump = (id: string) => {
    setActive(id);
    const t = titles.get(id);
    if (!t) return;
    jumping = true;
    list.scrollTop = t.offsetTop;
    requestAnimationFrame(() => (jumping = false));
  };
  const popover = createPopover(() => props.anchor, { onClose: () => props.onClose(), placement: false, press: "mousedown" });
  onMount(() => {
    box.focus({ preventScroll: true });
    // Scrolling the page (not the list) closes it.
    const scroll = (e: Event) => {
      if (!box.contains(e.target as Node)) props.onClose();
    };
    window.addEventListener("scroll", scroll, true);
    onCleanup(() => window.removeEventListener("scroll", scroll, true));
  });
  return (
    <Portal mount={document.body}>
      <div
        ref={(el) => { box = el; popover(el); }}
        class="ot-emoji-picker"
        role="menu"
        tabIndex={-1}
        data-qa-id="emojipicker-menu"
        style={{ left: `${left}px`, top: `${top}px` }}
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div class="ot-emoji-tabs">
          <For each={groups()}>
            {(g) => (
              <button type="button" class="ot-emoji-tab" classList={{ "is-active": active() === g.id }} aria-label={g.title} onClick={() => jump(g.id)}>
                <span class="ot-emoji-tab-icon">{TAB_ICONS[g.id]?.()}</span>
              </button>
            )}
          </For>
        </div>
        <div ref={list} class="ot-emoji-list" onScroll={onScroll}>
          <For each={groups()}>
            {(g) => (
              <>
                <div ref={(el) => titles.set(g.id, el)} class="ot-emoji-group-title">{g.title}</div>
                <div class="ot-emoji-grid">
                  <For each={g.emojis}>
                    {(e) =>
                      e === "" ? (
                        <Tooltip text="Remove selected emoji" side="top">
                          <button type="button" class="ot-emoji-cell is-clear" aria-label="Remove selected emoji" onClick={() => props.onSelect("")}>
                            <NoEmojiIcon />
                          </button>
                        </Tooltip>
                      ) : (
                        <button type="button" class="ot-emoji-cell" aria-label={e} onClick={() => props.onSelect(e)}>
                          <EmojiImage emoji={e} size={24} />
                        </button>
                      )
                    }
                  </For>
                </div>
              </>
            )}
          </For>
        </div>
      </div>
    </Portal>
  );
}
