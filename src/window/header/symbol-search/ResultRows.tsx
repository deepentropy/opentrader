/*
 * Rows of the symbol search lists: a result (with the Local tab's rename / remove and the watchlist's add / remove
 * / go to), and the Compare dialog's rows with their placement buttons.
 */
import { IconSvg, iconMarkup } from "../../../components/Icon";
import { For, Show } from "solid-js";
import type { FilteredRow } from "../../../data/symbol-search";
import type { ComparePlacement } from "../../shell/tabs";
import { ClosedBadge } from "../../../components/ClosedBadge";
import { Tooltip } from "../../../components/Tooltip";
import { renderHighlighted, rowFlag } from "./parts";
import type { SymbolSearch } from "./search-model";
import type { SymbolSearchProps } from "./types";

/** What a row reads and does. */
export type RowContext = {
  s: SymbolSearch;
  props: SymbolSearchProps;
  flashed: () => string | null;
  commit: (row: FilteredRow, shift: boolean) => void;
  addRow: (row: FilteredRow) => void;
  afterAction: (shift: boolean) => void;
  addCompare: (symbolName: string, placement: ComparePlacement) => void;
  renameSeries: (name: string) => void;
  removeSeries: (name: string) => void;
  seriesHours: (name: string) => void;
};

/** Compare dialog row buttons. */
const COMPARE_BUTTONS: { placement: ComparePlacement; label: string }[] = [
  { placement: "percent", label: "Same % scale" },
  { placement: "scale", label: "New price scale" },
  { placement: "pane", label: "New pane" },
];

// Row action icons of the watchlist search dialog.
const ICON_ADD = iconMarkup("ui-plus-28");
const ICON_REMOVE = iconMarkup("ui-trash-28");
const ICON_GOTO = iconMarkup("ui-crosshair-28");

export function compareInfo(ticker: string, description: string, logo?: string | null, tr?: [number, number] | null, dr?: [number, number] | null, closed?: string) {
  return (
    <div class="symbol-search-cell cmp-search-info">
      <span class="symbol-search-logo" aria-hidden="true">
        <Show when={logo} fallback={<span class="symbol-search-logo-letter">{ticker[0]}</span>}>
          <img src={logo!} alt="" crossOrigin="anonymous" decoding="async" onError={(e) => ((e.currentTarget as HTMLImageElement).style.display = "none")} />
        </Show>
      </span>
      <div class="cmp-search-titles">
        <div class="cmp-search-ticker" data-name="list-item-title">
          {renderHighlighted(ticker, tr ?? null)}
          <Show when={closed}>{(last) => <ClosedBadge last={last()} class="symbol-search-closed" />}</Show>
        </div>
        <div class="cmp-search-desc">{renderHighlighted(description, dr ?? null)}</div>
      </div>
    </div>
  );
}
/** Compare result / recent row: click = Same % scale; hover shows the
 *  three placement buttons over the exchange cell. */
export function compareRow(ctx: RowContext, row: FilteredRow, i: () => number) {
  const { s } = ctx;
  return (
    <div
      data-name="symbol-search-dialog-content-item"
      data-role={s.compareHome() ? "recent-symbol-item" : "list-item"}
      data-symbol-name={row.symbolName}
      data-type={row.marketType}
      role="option"
      aria-selected={i() === s.highlightIdx()}
      class={"symbol-search-row cmp-search-row" + (i() === s.highlightIdx() ? " is-highlighted" : "")}
      onMouseMove={(e) => s.hoverRow(i(), e)}
      onClick={() => ctx.addCompare(row.symbolName, "percent")}
    >
      {compareInfo(row.ticker, row.description, row.logoSrc, row.titleHighlight, row.descriptionHighlight, row.closed)}
      <div class="cmp-search-buttons" data-name="compare-buttons-group">
        <For each={COMPARE_BUTTONS}>
          {(b) => (
            <button
              type="button"
              class="cmp-search-button"
              onClick={(e) => { e.stopPropagation(); ctx.addCompare(row.symbolName, b.placement); }}
            >
              {b.label}
            </button>
          )}
        </For>
      </div>
      <div class="symbol-search-cell symbol-search-exchange-cell cmp-search-exchange">
        <div class="symbol-search-market-type" data-i18n-sense="market">{row.marketType}</div>
        <div class="symbol-search-exchange-source">
          <span class="symbol-search-exchange" data-no-translate title={row.exchangeTooltip ?? row.exchange}>{row.exchange}</span>
        </div>
        <Show when={rowFlag(row)}>
          <span class="symbol-search-flag" aria-hidden="true">
            <img src={rowFlag(row)!} alt="" crossOrigin="anonymous" onError={(e) => ((e.currentTarget as HTMLImageElement).style.display = "none")} />
          </span>
        </Show>
      </div>
    </div>
  );
}

export function ResultRow(props: { ctx: RowContext; row: FilteredRow; i: () => number }) {
  const { ctx, row, i } = props;
  const { s, props: dlg } = ctx;
  const isActive = () => row.symbolName === dlg.activeSymbol;
  const isHighlighted = () => i() === s.highlightIdx();
  return (
    <div
      data-name="symbol-search-dialog-content-item"
      data-symbol-name={row.symbolName}
      data-type={row.marketType}
      role="option"
      aria-selected={isHighlighted()}
      class={
        "symbol-search-row" +
        (isActive() ? " is-active-symbol" : "") +
        (isHighlighted() ? " is-highlighted" : "") +
        (ctx.flashed() === row.symbolName ? " is-flashed" : "")
      }
      onMouseMove={(e) => s.hoverRow(i(), e)}
      onClick={(e) => ctx.commit(row, e.shiftKey)}
    >
      <div class="symbol-search-cell symbol-search-info-cell">
        <span class="symbol-search-marker" aria-hidden="true">
          <IconSvg name="ui-flag-14x12" />
        </span>
        <span class="symbol-search-logo" aria-hidden="true">
          <Show
            when={row.logoSrc}
            fallback={
              <span class="symbol-search-logo-letter">
                {row.ticker[0]}
              </span>
            }
          >
            <img
              src={row.logoSrc!}
              alt=""
              crossOrigin="anonymous"
              decoding="async"
              onError={(e) =>
                ((e.currentTarget as HTMLImageElement).style.display =
                  "none")
              }
            />
          </Show>
        </span>
        <div class="symbol-search-title-cell" data-no-translate>
          {renderHighlighted(row.ticker, row.titleHighlight)}
        </div>
        {/* A closed listing of the ticker: its own line, with the closed sign and its last session. */}
        <Show when={row.closed}>{(last) => <ClosedBadge last={last()} class="symbol-search-closed" />}</Show>
      </div>

      <div class="symbol-search-cell symbol-search-desc-cell" data-no-translate>
        {renderHighlighted(row.description, row.descriptionHighlight)}
      </div>

      <div class="symbol-search-cell symbol-search-exchange-cell">
        <div class="symbol-search-market-type" data-i18n-sense="market">
          {/* Economic series: no type label (reference). */}
          {row.marketType === "economic" ? "" : row.marketType}
        </div>
        <div class="symbol-search-exchange-source">
          <Show when={row.primaryExchange}>
            <Tooltip text="Primary exchange" side="bottom">
              <span class="symbol-search-primary-icon" aria-hidden="true">
                <IconSvg name="ui-crown-fill-14" />
              </span>
            </Tooltip>
          </Show>
          <span
            class="symbol-search-exchange"
            data-no-translate
            title={row.exchangeTooltip ?? row.exchange}
          >
            {row.exchange}
          </span>
        </div>
        <Show when={rowFlag(row)}>
          <span class="symbol-search-flag" aria-hidden="true">
            <img
              src={rowFlag(row)!}
              alt=""
              crossOrigin="anonymous"
              onError={(e) =>
                ((e.currentTarget as HTMLImageElement).style.display =
                  "none")
              }
            />
          </span>
        </Show>
      </div>

      <Show when={s.category() === "local" && !dlg.watchlist && !s.multiMode()}>
        <div class="symbol-search-cell symbol-search-actions-cell">
          <span class="symbol-search-local-actions">
            <Tooltip text="Rename" side="bottom">
              <button
                type="button"
                class="symbol-search-local-action"
                aria-label="Rename"
                onClick={(e) => {
                  e.stopPropagation();
                  ctx.renameSeries(row.ticker);
                }}
              >
                <IconSvg name="ui-pencil-18" />
              </button>
            </Tooltip>
            <Tooltip text="Trading hours" side="bottom">
              <button
                type="button"
                class="symbol-search-local-action"
                aria-label="Trading hours"
                data-name="trading-hours"
                onClick={(e) => {
                  e.stopPropagation();
                  ctx.seriesHours(row.ticker);
                }}
              >
                <IconSvg name="ui-clock-18" />
              </button>
            </Tooltip>
            <Tooltip text="Remove" side="bottom">
              <button
                type="button"
                class="symbol-search-local-action"
                aria-label="Remove"
                onClick={(e) => {
                  e.stopPropagation();
                  ctx.removeSeries(row.ticker);
                }}
              >
                <IconSvg name="ui-trash-18" />
              </button>
            </Tooltip>
          </span>
        </div>
      </Show>
      <Show when={!s.multiMode() && dlg.watchlist}>
        {(wl) => (
          <div class="symbol-search-cell symbol-search-actions-cell">
            <Show
              when={wl().has(row.symbolName)}
              fallback={
                <Tooltip text="Add to Watchlist" side="bottom">
                  <span
                    role="img"
                    class="symbol-search-action is-add"
                    aria-label="Add to Watchlist"
                    innerHTML={ICON_ADD}
                    onClick={(e) => {
                      e.stopPropagation();
                      ctx.addRow(row);
                      ctx.afterAction(e.shiftKey);
                    }}
                  />
                </Tooltip>
              }
            >
              <Tooltip text="Remove from Watchlist" side="bottom">
                <span
                  role="img"
                  class="symbol-search-action is-remove"
                  aria-label="Remove from Watchlist"
                  innerHTML={ICON_REMOVE}
                  onClick={(e) => {
                    e.stopPropagation();
                    wl().remove(row.symbolName);
                    ctx.afterAction(e.shiftKey);
                  }}
                />
              </Tooltip>
              <Tooltip text="Go to symbol" side="bottom">
                <span
                  role="img"
                  class="symbol-search-action is-goto"
                  aria-label="Go to symbol"
                  innerHTML={ICON_GOTO}
                  onClick={(e) => {
                    e.stopPropagation();
                    wl().goTo(row.symbolName);
                    dlg.onClose();
                  }}
                />
              </Tooltip>
            </Show>
          </div>
        )}
      </Show>
    </div>
  );
}
