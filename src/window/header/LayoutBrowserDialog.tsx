/*
 * LayoutBrowserDialog — the "Open layout" action in the header "Manage layouts"
 * dropdown (hotkey "."). A modal picker over every saved chart layout with a
 * search filter; choosing one loads it into the active tab. Each row also
 * exposes a delete (trash) affordance, so this doubles as the layout manager.
 *
 * Local layout-manager window — see data/layout-store.ts
 * for the persistence model. Mirrors the watchlist OpenListDialog pattern.
 */
import { createSignal, For, onMount, Show } from "solid-js";
import type { SavedLayout } from "../../data/layout-store";
import { Dialog } from "../../components/Dialog";
import { confirmDelete } from "../../components/Dialogs";
import { translateWith } from "../../i18n/translator";
import { IconSvg } from "../../components/Icon";
import { Tooltip } from "../../components/Tooltip";

type Props = {
  layouts: SavedLayout[];
  activeId?: string;
  /** "SYMBOL, INTERVAL" summary of a layout's focused pane. */
  summaryOf: (l: SavedLayout) => string;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
  /** Star / unstar a layout (header favorite circles). */
  onToggleFavorite: (id: string) => void;
  onClose: () => void;
};

/** Coarse "x ago" label from an epoch-ms timestamp (no external dep). */
function timeAgo(ms: number): string {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d ago`;
  const mo = Math.round(d / 30);
  return mo < 12 ? `${mo}mo ago` : `${Math.round(mo / 12)}y ago`;
}

export function LayoutBrowserDialog(props: Props) {
  /** The trash asks first (reference rule). */
  const askDelete = (l: SavedLayout) =>
    confirmDelete({
      title: "Delete layout?",
      text: translateWith("The saved layout \"{0}\" will be deleted. This cannot be undone.", l.name),
      onConfirm: () => props.onDelete(l.id),
    });
  const [query, setQuery] = createSignal("");
  let input!: HTMLInputElement;

  const filtered = () => {
    const q = query().trim().toLowerCase();
    const sorted = [...props.layouts].sort((a, b) => b.updatedAt - a.updatedAt);
    if (!q) return sorted;
    return sorted.filter(
      (l) => l.name.toLowerCase().includes(q) || props.summaryOf(l).toLowerCase().includes(q),
    );
  };

  onMount(() => input.focus());

  const choose = (id: string) => {
    props.onOpen(id);
    props.onClose();
  };

  return (
    <Dialog look="layout-browser" layerClass="layout-browser-backdrop" backdrop="close" class="layout-browser" title="Open layout" onClose={props.onClose} keys={{ target: "document" }}>
      <div class="layout-browser-search">
        <input
          ref={input}
          class="layout-browser-input"
          type="text"
          placeholder="Search layouts"
          value={query()}
          spellcheck={false}
          autocomplete="off"
          onInput={(e) => setQuery(e.currentTarget.value)}
        />
      </div>
      <div class="layout-browser-list" role="listbox">
        <For
          each={filtered()}
          fallback={
            <div class="layout-browser-empty">
              {props.layouts.length ? "No layouts found" : "No saved layouts yet"}
            </div>
          }
        >
          {(l) => (
            <div
              role="option"
              aria-selected={l.id === props.activeId}
              class={`layout-browser-row${l.id === props.activeId ? " active" : ""}`}
            >
              {/* Load-layout dialog: star cell at the row start, shown
                  on row hover, kept (filled) when favorited. Icons are
                  18px star paths. */}
              <Tooltip text={l.favorite ? "Remove from favorites" : "Add to favorites"} side="bottom">
                <button
                  type="button"
                  class={`layout-browser-row-favorite${l.favorite ? " is-favorite" : ""}`}
                  data-name="list-item-favorite-button"
                  aria-label={l.favorite ? "Remove from favorites" : "Add to favorites"}
                  onClick={() => props.onToggleFavorite(l.id)}
                >
                  <Show
                    when={l.favorite}
                    fallback={
                      <IconSvg name="ui-star-18" />
                    }
                  >
                    <IconSvg name="ui-star-fill-18" />
                  </Show>
                </button>
              </Tooltip>
              <button type="button" class="layout-browser-row-main" onClick={() => choose(l.id)}>
                <span class="layout-browser-row-marker">{l.name.charAt(0).toUpperCase()}</span>
                <span class="layout-browser-row-text">
                  <span class="layout-browser-row-name">{l.name}</span>
                  <span class="layout-browser-row-sub">
                    {props.summaryOf(l)} · {timeAgo(l.updatedAt)}
                  </span>
                </span>
                <Show when={l.id === props.activeId}>
                  <span class="layout-browser-row-current">Current</span>
                </Show>
              </button>
              <Tooltip text="Delete layout" side="bottom">
                <button
                  type="button"
                  class="layout-browser-row-delete"
                  aria-label={`Delete ${l.name}`}
                  onClick={() => askDelete(l)}
                >
                  <IconSvg name="ui-trash-16" />
                </button>
              </Tooltip>
            </div>
          )}
        </For>
      </div>
    </Dialog>
  );
}
