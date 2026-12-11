/*
 * FavoritesToolbar — the "favorite drawing tools toolbar": a floating,
 * draggable horizontal strip holding the drawing tools the user has starred,
 * for one-click access. Solid port of the reference mock's FavoritesToolbar.
 *
 * Fidelity notes (`ot-floating-toolbar`):
 *   - shell: 38px tall, 6px radius, bg #1f1f1f, shadow 0 2px 4px rgba(0,0,0,.4)
 *     — identical tokens to the selected-drawing toolbar, so it reuses the
 *     `.selected-toolbar` shell styles.
 *   - drag handle: 24px wide, the 6-dot grip SVG (viewBox 0 0 8 12).
 *   - widgets: one 38×38 button per favourite, showing the tool's 28×28 icon;
 *     native `title` tooltip = tool name; click arms the tool.
 *   - default dock: top-centre of the chart pane; free-dragged anywhere after.
 *
 * Selection is routed through the left DrawingToolbar's pick path via a
 * `select-drawing-tool` app event, so cursor-mode / arming behaviour
 * stays in one place.
 *
 * Show/hide: right-click → "Hide Favorite Drawing Tools Toolbar" (the inverse
 * "Show …" lives on the left toolbar's context menu — see DrawingToolbar).
 */
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { Icon } from "../../components/Icon";
import {
  favoriteToolIds,
  favoritesToolbarPos,
  favoritesToolbarVisible,
  findToolMeta,
  railSelectedTool,
  setFavoritesToolbarPos,
  setFavoritesToolbarVisible,
  type FavoritesToolbarPos,
} from "./favorite-tools";
import { emitAppEvent } from "../../data/app-events";
import { createPopover } from "../../components/popover";

export function FavoritesToolbar() {
  // Until dragged the bar sits at its dock (top-centre of the chart area). Once dropped, its place is kept in window
  // coordinates (favorite-tools.ts, shared by every window) and drawn pulled inside the window, again on every resize
  // and width change: a smaller window, another monitor or a window with other panels never leaves it out of view,
  // and it goes back to the dropped place when there is room again. The pulled-in place is not saved.
  let drag: null | { startX: number; startY: number; baseX: number; baseY: number } = null;
  let root: HTMLDivElement | undefined;
  const [dragPos, setDragPos] = createSignal<FavoritesToolbarPos | null>(null);
  // Bumped when the window or the bar changes size, so the clamped place is computed again.
  const [layout, setLayout] = createSignal(0, { equals: false });
  const relayout = () => setLayout(0);
  window.addEventListener("resize", relayout);
  const sizeWatch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(relayout);
  onCleanup(() => { window.removeEventListener("resize", relayout); sizeWatch?.disconnect(); });

  // Right-click context menu (single item: "Hide …").
  const [menu, setMenu] = createSignal<{ x: number; y: number } | null>(null);

  // Keep the bar inside the window, with one carve-out: it may roam the whole window (chart, header, watchlist) but
  // never up onto the window tab bar above the header. A window narrower than the bar shows its start.
  const clampPos = (left: number, top: number): FavoritesToolbarPos => {
    const w = root?.offsetWidth ?? 0;
    const h = root?.offsetHeight ?? 0;
    const header = document.querySelector(".header-toolbar");
    const minTop = header ? header.getBoundingClientRect().top : 0;
    return {
      left: Math.max(0, Math.min(window.innerWidth - w, left)),
      top: Math.max(minTop, Math.min(window.innerHeight - h, top)),
    };
  };

  const shownPos = createMemo((): FavoritesToolbarPos | null => {
    layout();
    const p = dragPos() ?? favoritesToolbarPos();
    return p ? clampPos(p.left, p.top) : null;
  });

  const onDragDown = (e: PointerEvent) => {
    if (!root) return;
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    // Start from where the bar is drawn: its dock before the first drag, its pulled-in place after a resize.
    const r = root.getBoundingClientRect();
    drag = { startX: e.clientX, startY: e.clientY, baseX: r.left, baseY: r.top };
  };
  const onDragMove = (e: PointerEvent) => {
    if (!drag) return;
    setDragPos(clampPos(drag.baseX + (e.clientX - drag.startX), drag.baseY + (e.clientY - drag.startY)));
  };
  const onDragUp = (e: PointerEvent) => {
    drag = null;
    try { (e.currentTarget as Element).releasePointerCapture?.(e.pointerId); } catch { /* noop */ }
    // Saved once, on the drop.
    const dropped = dragPos();
    setDragPos(null);
    if (dropped) setFavoritesToolbarPos(dropped);
  };

  // Hide closes any open context menu too.
  createEffect(() => { if (!favoritesToolbarVisible()) setMenu(null); });

  // Outside-click + Escape dismiss the context menu.
  const menuRef = createPopover(undefined, {
    onClose: () => setMenu(null),
    placement: false,
    active: () => !!menu(),
    press: "mousedown",
    escape: "pass",
    on: { target: "document", capture: false },
  });

  // Resolve favourites to renderable tools, dropping any unknown id defensively.
  const tools = createMemo(() =>
    favoriteToolIds()
      .map((id) => ({ id, meta: findToolMeta(id) }))
      .filter((t): t is { id: string; meta: NonNullable<ReturnType<typeof findToolMeta>> } => t.meta !== null),
  );

  // Only render when shown AND there is ≥1 favourite (an empty favourites set
  // shows no bar).
  const show = () => favoritesToolbarVisible() && tools().length > 0;

  return (
    <Show when={show()}>
      <div
        ref={(el) => { root = el; sizeWatch?.observe(el); onCleanup(() => sizeWatch?.unobserve(el)); }}
        class="selected-toolbar favorites-toolbar"
        data-name="favorited-drawings-toolbar"
        aria-label="Favorite drawing tools toolbar"
        style={shownPos() ? { position: "fixed", left: `${shownPos()!.left}px`, top: `${shownPos()!.top}px`, transform: "none" } : undefined}
        onContextMenu={(e) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY }); }}
      >
        <div
          class="selected-toolbar-drag favorites-toolbar-drag"
          onPointerDown={onDragDown}
          onPointerMove={onDragMove}
          onPointerUp={onDragUp}
          aria-label="Drag"
        >
          {/* 6-dot grip, viewBox 0 0 8 12. */}
          <svg viewBox="0 0 8 12" width="8" height="12" fill="currentColor" aria-hidden="true">
            <rect width="2" height="2" rx="1" />
            <rect width="2" height="2" rx="1" y="5" />
            <rect width="2" height="2" rx="1" y="10" />
            <rect width="2" height="2" rx="1" x="6" />
            <rect width="2" height="2" rx="1" x="6" y="5" />
            <rect width="2" height="2" rx="1" x="6" y="10" />
          </svg>
        </div>
        <div class="selected-toolbar-content">
          <For each={tools()}>
            {({ id, meta }) => (
              <button
                type="button"
                class={"selected-toolbar-btn favorites-toolbar-btn" + (railSelectedTool() === id ? " active" : "")}
                data-name={`FavoriteToolbar-${id}`}
                title={meta.title}
                aria-label={meta.title}
                onClick={() => emitAppEvent("select-drawing-tool", { toolId: id })}
              >
                <Icon name={meta.iconName} size={28} />
              </button>
            )}
          </For>
        </div>

        <Show when={menu()}>
          {(m) => (
            <div
              ref={menuRef}
              class="ot-popover drawing-toolbar-context-menu"
              role="menu"
              style={{ position: "fixed", left: `${m().x}px`, top: `${m().y}px` }}
            >
              <button
                type="button"
                role="menuitem"
                class="drawing-tool-submenu-item"
                onClick={() => { setFavoritesToolbarVisible(false); setMenu(null); }}
              >
                <span class="drawing-tool-submenu-label">Hide Favorite Drawing Tools Toolbar</span>
              </button>
            </div>
          )}
        </Show>
      </div>
    </Show>
  );
}
