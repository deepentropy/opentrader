/*
 * The sign of a closed listing of a symbol (data/symbol-name.ts closedListingOf): a struck circle and the listing's
 * last session, next to its ticker wherever the ticker alone would not tell it from the security using it now
 * (the symbol search, the watchlist, the chart's symbol button). Styles in closed-badge.css.
 */
import { closedDateText } from "../data/symbol-name";
import { translateWith } from "../i18n/translator";

export function ClosedBadge(props: { last: string; class?: string }) {
  const date = () => closedDateText(props.last);
  return (
    <span class={"ot-closed-badge" + (props.class ? ` ${props.class}` : "")} title={translateWith("Closed on {0}", date())}>
      <svg class="ot-closed-badge__icon" viewBox="0 0 14 14" width="12" height="12" aria-hidden="true">
        <circle cx="7" cy="7" r="5.5" fill="none" stroke="currentColor" stroke-width="1.3" />
        <path d="M3.1 10.9l7.8-7.8" stroke="currentColor" stroke-width="1.3" />
      </svg>
      <span class="ot-closed-badge__date ot-value" data-no-translate>{date()}</span>
    </span>
  );
}
