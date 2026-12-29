/*
 * OpenListDialog — the watchlist "Open list…" action: the Watchlists manager
 * (840×638 dialog, left sidebar
 * "My watchlists", a SYMBOLS column, and lists split into "Flagged
 * lists" (those with a colour flag), "Created lists" (the rest) and "Other"
 * ("Deleted symbols", once it exists)). Each row leads with a favourite
 * star, then the flag marker + name + an inline rename pencil, and reveals
 * copy / delete on hover; the "Deleted symbols" row has its name, its count
 * and copy only. Choosing a row switches lists. The rename field starts with
 * the emoji button (reference app): the emoji picked shows before the name,
 * in place of the initial (after the flag of a flagged list). A row dragged
 * onto another one of its section moves the list there (our own addition:
 * the reference sorts the lists by name).
 *
 * Each data plugin that sends watchlists (#381) gets a sidebar tab of its
 * name listing them; choosing one opens it. An opened plugin list shows under
 * "Plugin lists" in "My watchlists": no rename (the plugin names it), copy
 * and delete as any list.
 */
import { createSignal, For, onMount, Show } from "solid-js";
import { FLAG_HEX } from "../../data/watchlist";
import { Button } from "../../components/Button";
import { WL_ICONS } from "./watchlist/ui";
import { EmojiImage } from "../../components/emoji-images";
import { EmojiSelect } from "../../components/EmojiSelect";
import { Icon } from "../../components/Icon";
import { isColorListId, isDeletedList, isPluginList, watchlistStore, type WatchList } from "../../data/watchlist-store";
import { itemCount, listRows, openPluginList, pluginWatchlists } from "../../data/plugin-watchlists";
import { promptCopyWatchlist } from "./watchlist-prompts";
import { Dialog } from "../../components/Dialog";
import { Tooltip } from "../../components/Tooltip";
import { translateWith } from "../../i18n/translator";

type Props = {
  lists: WatchList[];
  activeId: string;
  onSelect: (id: string) => void;
  onClose: () => void;
};

function Marker(props: { list: WatchList }) {
  return (
    <Show
      when={props.list.flag}
      fallback={
        props.list.emoji
          ? <EmojiImage emoji={props.list.emoji} size={18} class="wl-dialog-emoji" />
          : <span class="wl-dialog-initial">{props.list.name.charAt(0).toUpperCase()}</span>
      }
    >
      {(f) => <span class="watchlist-menu-flag" style={{ color: FLAG_HEX[f()] }} innerHTML={WL_ICONS.flag} />}
    </Show>
  );
}

/** A section of "My watchlists": a list is dragged only inside its own. */
type Section = "flagged" | "created" | "plugin";

export function OpenListDialog(props: Props) {
  const [query, setQuery] = createSignal("");
  // "My watchlists", or the lists of a data plugin (its id).
  const [tab, setTab] = createSignal<string>("mine");
  const pluginSet = () => pluginWatchlists().find((p) => p.plugin === tab());
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [draft, setDraft] = createSignal("");
  const [draftEmoji, setDraftEmoji] = createSignal("");
  // The emoji picker takes the focus from the name field: its blur then does not end the rename.
  const [pickingEmoji, setPickingEmoji] = createSignal(false);
  let renameInput: HTMLInputElement | undefined;
  // The list in flight and where it lands: before or after the row under the pointer, in its section.
  const [dragged, setDragged] = createSignal<{ id: string; section: Section } | null>(null);
  const [dropAt, setDropAt] = createSignal<{ id: string; after: boolean } | null>(null);
  const [confirmingId, setConfirmingId] = createSignal<string | null>(null);
  let input!: HTMLInputElement;

  const filtered = () => {
    const q = query().trim().toLowerCase();
    return q ? props.lists.filter((l) => l.name.toLowerCase().includes(q)) : props.lists;
  };
  const count = (l: WatchList) => l.groups.reduce((n, g) => n + g.rows.length, 0) + l.extras.length;
  // "Flagged lists": the colour lists (symbols flagged with that colour);
  // the Red list always, the others when they hold symbols (or are open).
  // "Created lists": the user's lists.
  const isColorList = (l: WatchList) => isColorListId(l.id);
  const flagged = () => filtered().filter((l) => isColorList(l) && (l.flag === "red" || count(l) > 0 || l.id === props.activeId));
  const created = () => filtered().filter((l) => !isColorList(l) && !isDeletedList(l.id) && !isPluginList(l));
  const fromPlugins = () => filtered().filter(isPluginList);
  const pluginLists = () => {
    const q = query().trim().toLowerCase();
    const lists = pluginSet()?.lists ?? [];
    return q ? lists.filter((l) => l.name.toLowerCase().includes(q)) : lists;
  };
  const other = () => filtered().filter((l) => isDeletedList(l.id));

  onMount(() => input.focus());
  // Escape first leaves a delete confirmation or a rename, then closes.
  const escape = () => {
    if (confirmingId()) setConfirmingId(null);
    else if (editingId()) setEditingId(null);
    else props.onClose();
  };

  const choose = (id: string) => { props.onSelect(id); props.onClose(); };
  const startRename = (l: WatchList) => { setDraft(l.name); setDraftEmoji(l.emoji ?? ""); setEditingId(l.id); };
  const commitRename = () => {
    const id = editingId();
    if (id) {
      watchlistStore.renameList(id, draft());
      watchlistStore.setListEmoji(id, draftEmoji());
    }
    setEditingId(null);
  };

  const endDrag = () => { setDragged(null); setDropAt(null); };
  const dragOver = (e: DragEvent, l: WatchList, section: Section) => {
    const d = dragged();
    if (!d || d.section !== section) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
    if (d.id === l.id) return setDropAt(null);
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    setDropAt({ id: l.id, after: e.clientY >= r.top + r.height / 2 });
  };
  const onDrop = (e: DragEvent) => {
    const d = dragged();
    const t = dropAt();
    if (d && t) {
      e.preventDefault();
      watchlistStore.moveList(d.id, t.id, t.after);
    }
    endDrag();
  };

  const Row = (section: Section | null) => (l: WatchList) => {
    const busy = () => editingId() === l.id || confirmingId() === l.id;
    const drop = () => dropAt()?.id === l.id ? dropAt() : null;
    return (
      <div
        role="option"
        tabindex={0}
        class={`wl-lm-row${l.id === props.activeId ? " active" : ""}`}
        classList={{ dragging: dragged()?.id === l.id, "drop-before": drop()?.after === false, "drop-after": drop()?.after === true }}
        aria-selected={l.id === props.activeId}
        draggable={!!section && !busy()}
        onDragStart={(e) => {
          if (!section) return;
          setDragged({ id: l.id, section });
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", l.name);
          }
        }}
        onDragOver={(e) => section && dragOver(e, l, section)}
        onDrop={onDrop}
        onDragEnd={endDrag}
        onClick={() => !busy() && choose(l.id)}
        onKeyDown={(e) => { if (e.key === "Enter" && !busy()) choose(l.id); }}
      >
        <Show when={confirmingId() !== l.id} fallback={
          <span class="wl-lm-confirm" onClick={(e) => e.stopPropagation()}>
            <span class="wl-dialog-confirm-text">{translateWith("Delete “{0}”?", l.name)}</span>
            <Button size={24} tone="danger" onClick={() => { watchlistStore.deleteList(l.id); setConfirmingId(null); }}>Delete</Button>
            <Button size={24} onClick={() => setConfirmingId(null)}>Cancel</Button>
          </span>
        }>
          <Show when={!isDeletedList(l.id)} fallback={<span class="wl-lm-star-plug" />}>
          <Tooltip text={l.favorite ? "Remove from favorites" : "Add to favorites"} side="top">
            <button
              type="button"
              class={`wl-lm-star${l.favorite ? " is-on" : ""}`}
              aria-label={l.favorite ? "Remove from favorites" : "Add to favorites"}
              aria-pressed={l.favorite}
              onClick={(e) => { e.stopPropagation(); watchlistStore.toggleFavorite(l.id); }}
            >
              <Icon name={l.favorite ? "draw-remove-from-favorites" : "draw-add-to-favorites"} size={16} />
            </button>
          </Tooltip>
          <Show when={editingId() !== l.id || l.flag}>
            <span class="wl-lm-marker"><Marker list={l} /></span>
          </Show>
          </Show>
          <Show
            when={editingId() === l.id}
            fallback={
              <>
                <Show when={l.flag ? l.emoji : null}>{(e) => <EmojiImage emoji={e()} size={18} class="wl-dialog-emoji" />}</Show>
                <span class="wl-lm-name">{l.name}</span>
              </>
            }
          >
            <span class="wl-lm-rename-box" onClick={(e) => e.stopPropagation()}>
              <EmojiSelect emoji={draftEmoji()} onSelect={setDraftEmoji} onOpenChange={setPickingEmoji} onClose={() => renameInput?.focus()} />
              <input
                class="wl-lm-rename-input"
                value={draft()}
                maxLength={128}
                onInput={(e) => setDraft(e.currentTarget.value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  const el = e.currentTarget;
                  if (e.key === "Enter") commitRename();
                  else if (e.key === "Escape") setEditingId(null);
                  // Backspace at the start removes the emoji.
                  else if (e.key === "Backspace" && el.selectionStart === 0 && el.selectionEnd === 0 && draftEmoji()) {
                    e.preventDefault();
                    setDraftEmoji("");
                  }
                }}
                onBlur={() => { if (!pickingEmoji()) commitRename(); }}
                ref={(el) => { renameInput = el; queueMicrotask(() => el.focus()); }}
              />
            </span>
          </Show>
          <Show when={editingId() !== l.id && !isDeletedList(l.id) && !isPluginList(l)}>
            <Tooltip text="Rename" side="top">
              <button type="button" class="wl-lm-action wl-lm-rename" aria-label="Rename" onClick={(e) => { e.stopPropagation(); startRename(l); }}>
                <Icon name="menu-manage-layouts-rename" size={16} />
              </button>
            </Tooltip>
          </Show>
          <Show when={l.unsent}>
            <span class="wl-lm-note" title="The plugin no longer sends this list. It is shown as it was.">Not sent</span>
          </Show>
          {/* The rename field reaches the count (reference). */}
          <Show when={editingId() !== l.id}><span class="wl-lm-spacer" /></Show>
          <span class="wl-lm-count">{count(l)}</span>
          <span class="wl-lm-actions" onClick={(e) => e.stopPropagation()}>
            <Tooltip text="Make a copy" side="top">
              <button type="button" class="wl-lm-action" aria-label="Make a copy" onClick={() => promptCopyWatchlist(`${l.name} copy`, (name) => watchlistStore.copyList(l.id, name))}>
                <Icon name="wl-copy" size={16} />
              </button>
            </Tooltip>
            <Show when={!isColorList(l) && !isDeletedList(l.id)}>
              <Tooltip text="Delete" side="top">
                <button type="button" class="wl-lm-action wl-lm-action-danger" aria-label="Delete" disabled={props.lists.length <= 1} onClick={() => setConfirmingId(l.id)}>
                  <Icon name="draw-trash" size={16} />
                </button>
              </Tooltip>
            </Show>
          </span>
        </Show>
      </div>
    );
  };

  return (
    <Dialog
      look="watchlist"
      layerClass="wl-dialog-backdrop"
      backdrop="close"
      class="wl-dialog wl-dialog--lists"
      title="Watchlists"
      onClose={props.onClose}
      onEscape={escape}
      keys={{ target: "document" }}
    >
      <div class="wl-dialog-search">
        <input ref={input} class="wl-dialog-input" type="text" placeholder="Search lists" value={query()} onInput={(e) => setQuery(e.currentTarget.value)} />
      </div>
      <div class="wl-lm-body">
        <nav class="wl-lm-sidebar" aria-label="Watchlist groups">
          <button type="button" class={`wl-lm-tab${!pluginSet() ? " active" : ""}`} onClick={() => setTab("mine")}>My watchlists</button>
          <For each={pluginWatchlists().filter((p) => p.lists.length)}>
            {(p) => (
              <button type="button" class={`wl-lm-tab${tab() === p.plugin ? " active" : ""}`} data-no-translate onClick={() => setTab(p.plugin)}>
                {p.pluginName}
              </button>
            )}
          </For>
        </nav>
        <div class="wl-lm-main">
          <Show when={!pluginSet()}>
            <div class="wl-lm-colhead"><span class="wl-lm-colhead-symbols">Symbols</span></div>
            <div class="wl-lm-list" role="listbox">
              <Show when={filtered().length} fallback={<div class="wl-dialog-empty">No lists found</div>}>
                <Show when={flagged().length}>
                  <div class="wl-lm-section">Flagged lists</div>
                  <For each={flagged()}>{Row("flagged")}</For>
                </Show>
                <Show when={created().length}>
                  <div class="wl-lm-section">Created lists</div>
                  <For each={created()}>{Row("created")}</For>
                </Show>
                <Show when={fromPlugins().length}>
                  <div class="wl-lm-section">Plugin lists</div>
                  <For each={fromPlugins()}>{Row("plugin")}</For>
                </Show>
                <Show when={other().length}>
                  <div class="wl-lm-section">Other</div>
                  <For each={other()}>{Row(null)}</For>
                </Show>
              </Show>
            </div>
          </Show>
          <Show when={pluginSet()}>
            {(set) => (
              <>
                <div class="wl-lm-colhead"><span class="wl-lm-colhead-symbols">Symbols</span></div>
                <div class="wl-lm-list" role="listbox">
                  <Show when={pluginLists().length} fallback={<div class="wl-dialog-empty">No lists found</div>}>
                    <For each={pluginLists()}>
                      {(l) => {
                        const opened = () => watchlistStore.pluginList({ plugin: set().plugin, list: l.id });
                        const open = () => { openPluginList(set().plugin, l); props.onClose(); };
                        return (
                          <div
                            role="option"
                            tabindex={0}
                            class={`wl-lm-row${opened()?.id === props.activeId ? " active" : ""}`}
                            aria-selected={opened()?.id === props.activeId}
                            onClick={open}
                            onKeyDown={(e) => { if (e.key === "Enter") open(); }}
                          >
                            <span class="wl-lm-star-plug" />
                            <span class="wl-lm-marker"><span class="wl-dialog-initial">{l.name.charAt(0).toUpperCase()}</span></span>
                            <span class="wl-lm-name" data-no-translate>{l.name}</span>
                            <span class="wl-lm-spacer" />
                            <span class="wl-lm-count">{itemCount(l)}</span>
                            <span class="wl-lm-actions" onClick={(e) => e.stopPropagation()}>
                              <Tooltip text="Make a copy" side="top">
                                <button
                                  type="button"
                                  class="wl-lm-action"
                                  aria-label="Make a copy"
                                  onClick={() => promptCopyWatchlist(`${l.name} copy`, (name) => {
                                    const { groups, extras } = listRows(l);
                                    watchlistStore.importList(name, groups, extras);
                                    props.onClose();
                                  })}
                                >
                                  <Icon name="wl-copy" size={16} />
                                </button>
                              </Tooltip>
                            </span>
                          </div>
                        );
                      }}
                    </For>
                  </Show>
                </div>
              </>
            )}
          </Show>
        </div>
      </div>
    </Dialog>
  );
}
