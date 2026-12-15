/*
 * The sign of a closed listing of a symbol (data/symbol-name.ts closedListingOf): a struck circle and the listing's
 * last session, next to its ticker wherever the ticker alone would not tell it from the security using it now
 * (the symbol search, the watchlist, the chart's symbol button). Styles in closed-badge.css.
 */
import { closedDateText } from "../data/symbol-name";
import { translateWith } from "../i18n/translator";
import { IconSvg } from "./Icon";

export function ClosedBadge(props: { last: string; class?: string }) {
  const date = () => closedDateText(props.last);
  return (
    <span class={"ot-closed-badge" + (props.class ? ` ${props.class}` : "")} title={translateWith("Closed on {0}", date())}>
      <IconSvg name="ui-prohibit-12" class="ot-closed-badge__icon" />
      <span class="ot-closed-badge__date ot-value" data-no-translate>{date()}</span>
    </span>
  );
}
