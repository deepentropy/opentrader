/*
 * The arrow and caret icons the alert dialog's views share (headers, links, steppers).
 */
import { IconSvg } from "../../../components/Icon";

/** `along`: the arrow points back or forward along the reading direction (turned around right to left). */
export const arrow = (name: string, along = false) => (
  <IconSvg name={name} class={along ? "ot-flip-rtl" : undefined} />
);
