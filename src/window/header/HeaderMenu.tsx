/*
 * HeaderMenu — popup dropdown rendered when HeaderToolbar's onMenuOpen fires.
 *
 * Looks up its contents in HEADER_MENUS (1400-line static registry).
 * Positioned below the opener's bounding rect; closes on Escape, on mousedown outside, or when
 * the parent unmounts it (e.g. opener clicked twice).
 *
 * Rendering + selection; App's onMenuSelect runs the picked row (chart
 * interval, chart type, layout, favourite indicators, snapshot, layouts).
 */
import { createEffect, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { Tooltip } from "../../components/Tooltip";
import { Icon, IconSvg } from "../../components/Icon";
import { SwitchMark } from "../../components/form";
import { Menu, MenuItem, MenuSeparator, MenuTitle } from "../../components/Menu";
import { favoriteIntervals, toggleFavoriteInterval } from "../chart/interval-favorites";
import { favoriteChartTypes, toggleFavoriteChartType } from "../chart/chart-type-favorites";
import { CHART_TYPE_IDS, type ChartTypeId } from "../chart/chart-types";
import {
  addCustomInterval,
  customIntervals,
  intervalMenuHas,
  isSectionFolded,
  lastAddedInterval,
  removeCustomInterval,
  sectionOf,
  setLastAddedInterval,
  setSectionFolded,
} from "../chart/custom-intervals";
import { AddCustomIntervalDialog } from "./AddCustomIntervalDialog";
import { LAYOUT_SYNC_ITEMS, layoutSync, toggleLayoutSync } from "../chart/layout-sync";
import { isChartableResolution } from "../../data/datafeed";
import { isFavoriteIndicator, toggleFavoriteIndicator } from "../../data/indicator-favorites";
import {
  APPLY_TEMPLATE_PREFIX,
  getIndicatorTemplate,
  removeIndicatorTemplate,
  toggleFavoriteIndicatorTemplate,
} from "../../data/indicator-template-store";
import { getLayout, OPEN_LAYOUT_PREFIX, toggleFavoriteLayout } from "../../data/layout-store";
import type { HeaderMenuDef } from "./header-menus/registry";
import { createPopover } from "../../components/popover";
import { isRtl } from "../../components/reading-direction";

type Props = {
  /** Whether the active symbol has bars on an interval row (false: greyed; an economic series below D). */
  intervalAvailable?: (id: string) => boolean;
  /** Whether the active symbol can be drawn with a chart type row (false: greyed; a close-only symbol). */
  chartTypeAvailable?: (id: string) => boolean;
  menu: HeaderMenuDef;
  menuId?: string;
  anchor: DOMRect;
  onClose: () => void;
  /** Overrides the registry's static `checked` — rows matching this id render selected. */
  selectedRowId?: string;
  /** Fires before onClose when a row is clicked. */
  onSelect?: (rowId: string) => void;
  /** The layout picker's "Sync in layout" switches (default shown; a Scalping Desk chart window's charts always
   *  show its symbol and have none). */
  layoutSync?: boolean;
};

function StarIcon(props: { filled: boolean }) {
  return (
    <IconSvg name={props.filled ? "ui-star-fill-14" : "ui-star-14"} />
  );
}

export function HeaderMenu(props: Props) {
  const [pos, setPos] = createSignal<{ top: number; left: number }>({ top: 0, left: 0 });
  // "Add custom interval…" opens its dialog over the open interval menu; the
  // menu stays open behind it and shows the added row.
  const [addIntervalOpen, setAddIntervalOpen] = createSignal(false);

  // Per-menu icon-size override mirrors the mock: candles uses 28px (preview
  // chart-style glyphs); layout-setup uses 36px (layout thumbnails); other
  // menus use the 24px action-row size.
  const iconSize = () =>
    props.menuId === "candles" || props.menuId === "chart-interval" ? 28 : props.menuId === "layout-setup" ? 36 : 24;

  // Positioning — below the anchor, horizontally flipped if it would overflow
  // the viewport's right edge (buttons at x > 1300 with a 428px-wide menu).
  // Right to left the same, mirrored: right edges aligned, flipped at the
  // viewport's left edge.
  // The registry width is a minimum: a longer translation widens the menu (measured once shown).
  const [shownWidth, setShownWidth] = createSignal(0);
  let menuEl: HTMLDivElement | undefined;
  onMount(() => requestAnimationFrame(() => menuEl && setShownWidth(menuEl.offsetWidth)));
  createEffect(() => {
    const a = props.anchor;
    const w = Math.max(props.menu.width, shownWidth());
    const margin = 4;
    if (isRtl()) {
      let right = a.right;
      if (right - w - margin < 0) right = Math.min(window.innerWidth - margin, a.left + w);
      setPos({ top: a.bottom + 2, left: right - w });
      return;
    }
    let left = a.left;
    const overflow = left + w - window.innerWidth + margin;
    if (overflow > 0) left = Math.max(margin, a.right - w);
    setPos({ top: a.bottom + 2, left });
  });

  // The custom interval dialog opened from the menu keeps it open under it.
  const popover = createPopover(undefined, {
    onClose: () => props.onClose(),
    placement: false,
    active: () => !addIntervalOpen(),
    press: "mousedown",
    escape: "pass",
    on: { target: "document", capture: false },
  });
  onCleanup(() => setLastAddedInterval(null));
  // The interval menu is a list to choose from: rows as pills, the chosen one inverted. The others are flat.
  const isIntervalMenu = () => props.menuId === "chart-interval";

  return (
    <Portal mount={document.body}>
      <Menu
        ref={(el) => {
          menuEl = el;
          popover(el);
        }}
        look={isIntervalMenu() ? "rounded" : undefined}
        rowHeight={isIntervalMenu() ? undefined : 36}
        class="header-menu"
        data-menu-id={props.menuId}
        role="menu"
        style={{
          top: `${pos().top}px`,
          left: `${pos().left}px`,
          // The interval menu sizes to its rows, like the reference menu
          // (header-menu.css); the others keep their registry width.
          ...(props.menuId === "chart-interval" ? {} : { width: "max-content", "min-width": `${props.menu.width}px`, "max-width": "calc(100vw - 8px)" }),
        }}
      >
        <For each={props.menu.sections}>
          {(section, si) => {
            // Interval menu: every section has a title row that folds it
            // (state kept per section, all open by default).
            const fold = () =>
              props.menuId === "chart-interval" && section.header && section.items[0]
                ? sectionOf(section.items[0].id)
                : null;
            const folded = () => {
              const f = fold();
              return f ? isSectionFolded(f) : false;
            };
            return (
            <>
              <Show when={si() > 0 && (!section.header || fold())}>
                <MenuSeparator role="separator" />
              </Show>
              <Show when={section.header && !fold()}>
                <MenuTitle>{section.header}</MenuTitle>
              </Show>
              <Show when={fold()}>
                {(f) => (
                  <button
                    type="button"
                    class="header-menu-fold-title"
                    data-name={`section-${f()}`}
                    aria-label={section.header ?? ""}
                    aria-expanded={!folded()}
                    onClick={() => setSectionFolded(f(), !folded())}
                  >
                    <span class="header-menu-fold-label">{section.header}</span>
                    <IconSvg name={folded() ? "ui-caret-down-18-xs" : "ui-caret-up-18-xs"} class="header-menu-fold-chevron" />
                  </button>
                )}
              </Show>
              <Show when={!folded()}>
              <For each={section.items}>
                {(row) => {
                  const hasVariants = !!(row.variants && row.variants.length);
                  const isChecked = () =>
                    props.selectedRowId != null
                      ? props.selectedRowId === row.id
                      : !!row.checked;
                  // Chart-interval rows are the text-only (no icon) rows.
                  const isIntervalRow = () => props.menuId === "chart-interval" && !row.iconName;
                  // Gate the picker to what the feed can actually serve: an
                  // interval the datafeed doesn't support (ticks, ranges)
                  // renders greyed + non-selectable rather than silently
                  // loading daily bars. Mirrors getBars' validation.
                  const disabled = () =>
                    !!row.disabled || (isIntervalRow() && (!isChartableResolution(row.id) || props.intervalAvailable?.(row.id) === false)) ||
                    (props.menuId === "candles" && props.chartTypeAvailable?.(row.id) === false);
                  // Custom interval rows carry a Remove button (also on a
                  // greyed row, so the row is not natively disabled).
                  const isCustomRow = () => isIntervalRow() && customIntervals().includes(row.id);
                  const isAddIntervalRow = () =>
                    props.menuId === "chart-interval" && row.id === "add-custom-interval-button";
                  const signaling = () => isIntervalRow() && lastAddedInterval() === row.id;
                  // Rows with a live, interactive star: interval rows, chart
                  // type rows, the favourite-indicators rows, and saved
                  // indicator-template rows. Other menus keep the static
                  // `favorited` flag (cosmetic only).
                  const isChartTypeRow = () => props.menuId === "candles" && CHART_TYPE_IDS.has(row.id as ChartTypeId);
                  const isFavIndicatorRow = () =>
                    props.menuId === "show-favorite-indicators" && !row.disabled;
                  const isTemplateRow = () =>
                    props.menuId === "indicator-templates" && row.id.startsWith(APPLY_TEMPLATE_PREFIX);
                  const templateId = () => row.id.slice(APPLY_TEMPLATE_PREFIX.length);
                  // Saved-layout rows of Manage layouts: the recent rows
                  // carry a favorite star (shown on hover, kept when starred).
                  const isLayoutRow = () =>
                    props.menuId === "save-load-menu" && row.id.startsWith(OPEN_LAYOUT_PREFIX);
                  const layoutId = () => row.id.slice(OPEN_LAYOUT_PREFIX.length);
                  const favoritable = () =>
                    (isIntervalRow() && !disabled()) || (isChartTypeRow() && !disabled()) || isFavIndicatorRow() || isTemplateRow() || isLayoutRow();
                  const isFav = () => {
                    if (isIntervalRow() && !disabled()) return favoriteIntervals().includes(row.id);
                    if (isChartTypeRow()) return favoriteChartTypes().includes(row.id as ChartTypeId);
                    if (isFavIndicatorRow()) return isFavoriteIndicator(row.id);
                    if (isTemplateRow()) return !!getIndicatorTemplate(templateId())?.favorite;
                    if (isLayoutRow()) return !!getLayout(layoutId())?.favorite;
                    return !!row.favorited;
                  };
                  // The star tooltip shows on interval, chart type, template
                  // and layout rows; the favourite-indicators star has none.
                  const starTip = () => (isFav() ? "Remove from favorites" : "Add to favorites");
                  const star = () => (
                    <span
                      class="header-menu-star"
                      role="button"
                      aria-label={starTip()}
                      onClick={(e) => {
                        // Toggle the favourite without selecting the row /
                        // closing the menu.
                        e.stopPropagation();
                        toggleStar();
                      }}
                    >
                      <StarIcon filled={isFav()} />
                    </span>
                  );
                  const toggleStar = () => {
                    if (isIntervalRow()) toggleFavoriteInterval(row.id);
                    else if (isChartTypeRow()) toggleFavoriteChartType(row.id as ChartTypeId);
                    else if (isFavIndicatorRow()) toggleFavoriteIndicator(row.id);
                    else if (isTemplateRow()) toggleFavoriteIndicatorTemplate(templateId());
                    else if (isLayoutRow()) toggleFavoriteLayout(layoutId());
                  };
                  if (hasVariants) {
                    // Rows with tile-variants (layout-setup picker): label
                    // on the left, mini-tile buttons on the right. The row
                    // itself isn't clickable; each variant tile is.
                    return (
                      <div class="header-menu-row has-variants" data-name={row.id} role="presentation">
                        <span class="header-menu-label">{row.label}</span>
                        <div class="header-menu-variants">
                          <For each={row.variants!}>
                            {(v) => {
                              const variantChecked = () =>
                                props.selectedRowId != null
                                  ? props.selectedRowId === v.id
                                  : !!v.checked;
                              return (
                                <button
                                  type="button"
                                  role="menuitem"
                                  data-name={v.id}
                                  aria-selected={variantChecked() || undefined}
                                  aria-label={v.label}
                                  class={
                                    "header-menu-variant" +
                                    (variantChecked() ? " is-checked" : "")
                                  }
                                  onClick={() => {
                                    props.onSelect?.(v.id);
                                    props.onClose();
                                  }}
                                >
                                  <Show when={v.iconName}>
                                    <Icon name={v.iconName!} size={22} />
                                  </Show>
                                </button>
                              );
                            }}
                          </For>
                        </div>
                      </div>
                    );
                  }
                  // What follows the label: a custom interval's Remove, the star, a template's Remove.
                  const hasEnd = () => isCustomRow() || favoritable() || isTemplateRow();
                  return (
                    <MenuItem
                      ref={(el) => {
                        // The just-added custom row scrolls into view.
                        createEffect(() => {
                          if (signaling()) el.scrollIntoView({ block: "nearest" });
                        });
                      }}
                      role="menuitem"
                      data-name={row.id}
                      aria-selected={isChecked() || undefined}
                      aria-disabled={disabled() || undefined}
                      disabled={disabled() && !isCustomRow()}
                      class="header-menu-row"
                      classList={{ "is-favorited": isFav(), "is-signaling": signaling() }}
                      icon={row.iconName ? <Icon name={row.iconName} size={iconSize()} /> : undefined}
                      // The interval rows are text alone; in the other menus every row keeps the icon's place, so the
                      // labels start on one line.
                      iconSpace={!isIntervalMenu()}
                      shortcut={row.hotkey ?? undefined}
                      selected={isChecked()}
                      trailing={
                        hasEnd() ? (
                          <>
                            <Show when={isCustomRow()}>
                              <Tooltip text="Remove" side="bottom">
                                <span
                                  class="header-menu-star"
                                  role="button"
                                  aria-label="Remove"
                                  data-name="remove-interval-button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    removeCustomInterval(row.id);
                                  }}
                                >
                                  <IconSvg name="ui-x-14-9" />
                                </span>
                              </Tooltip>
                            </Show>
                            <Show when={favoritable()}>
                              <Show when={!isFavIndicatorRow()} fallback={star()}>
                                <Tooltip text={starTip()} side="bottom">
                                  {star()}
                                </Tooltip>
                              </Show>
                            </Show>
                            <Show when={isTemplateRow()}>
                              <Tooltip text="Remove" side="bottom">
                                <span
                                  class="header-menu-star"
                                  role="button"
                                  aria-label="Remove"
                                  onClick={(e) => {
                                    // Delete without closing (hover Remove).
                                    e.stopPropagation();
                                    removeIndicatorTemplate(templateId());
                                  }}
                                >
                                  <IconSvg name="ui-x-14-9" />
                                </span>
                              </Tooltip>
                            </Show>
                          </>
                        ) : undefined
                      }
                      onClick={() => {
                        if (disabled()) return;
                        if (isAddIntervalRow()) {
                          setAddIntervalOpen(true);
                          return;
                        }
                        props.onSelect?.(row.id);
                        props.onClose();
                      }}
                    >
                      <span class={`header-menu-label${isTemplateRow() ? "" : " apply-overflow-tooltip"}`}>{row.label}</span>
                    </MenuItem>
                  );
                }}
              </For>
              </Show>
            </>
            );
          }}
        </For>
        <Show when={addIntervalOpen()}>
          <AddCustomIntervalDialog
            exists={intervalMenuHas}
            onAdd={(id) => {
              addCustomInterval(id);
              // The added row's section opens; its row flashes for 1.6 s.
              const s = sectionOf(id);
              if (s) setSectionFolded(s, false);
              setLastAddedInterval(id);
              window.setTimeout(() => {
                if (lastAddedInterval() === id) setLastAddedInterval(null);
              }, 1600);
            }}
            onClose={() => setAddIntervalOpen(false)}
          />
        </Show>
        {/* "Sync in layout" — only on the layout picker. Toggles mirror an
            aspect (symbol / interval / crosshair / time / date range) across
            every pane of the active multi-chart layout. Clicking flips the
            switch without closing the menu. */}
        <Show when={props.menuId === "layout-setup" && props.layoutSync !== false}>
          <MenuSeparator role="separator" />
          {/* Sentence-case "Sync in layout" title. */}
          <div class="header-menu-sync-title">Sync in layout</div>
          <For each={LAYOUT_SYNC_ITEMS}>
            {(item) => (
              <MenuItem
                role="menuitemcheckbox"
                data-name={`sync-${item.key}`}
                aria-checked={layoutSync()[item.key]}
                trailing={<SwitchMark variant="header" on={layoutSync()[item.key]} />}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleLayoutSync(item.key);
                }}
              >
                <span class="header-menu-sync-label">
                  {item.label}
                  {/* Info icon (ⓘ) carrying the per-toggle tooltip. */}
                  <Tooltip text={item.tip} side="bottom">
                    <span class="header-menu-sync-info" aria-label={item.tip}>
                      <IconSvg name="ui-info-fill-16" />
                    </span>
                  </Tooltip>
                </span>
              </MenuItem>
            )}
          </For>
        </Show>
      </Menu>
    </Portal>
  );
}
