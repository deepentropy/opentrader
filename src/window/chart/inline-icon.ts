/*
 * Icons of src/assets/icons for the places that need the icon's own <svg> element, where the <Icon> component's
 * wrapper span would change the DOM the CSS and the code expect (a class or a selector on the svg itself, a parent
 * that lays out its svg child, a module constant that is one DOM node).
 */
import { iconMarkup } from "../../components/Icon";

/** The icon's <svg> element, with the given attributes added. A new node at each call. */
export function iconNode(name: string, attrs?: Record<string, string>): SVGSVGElement {
  const holder = document.createElement("template");
  holder.innerHTML = iconMarkup(name);
  // An unknown name gives an empty svg, as <Icon> gives an empty span.
  const svg = (holder.content.firstElementChild ?? document.createElementNS("http://www.w3.org/2000/svg", "svg")) as SVGSVGElement;
  for (const [k, v] of Object.entries(attrs ?? {})) svg.setAttribute(k, v);
  return svg;
}

/** The drawing inside the icon's <svg>, for the innerHTML of an <svg> that keeps its own attributes (reactive
 *  classes, styles). That <svg> takes the icon's viewBox: "0 0 width height" of the icon's own size. */
export function iconBody(name: string): string {
  return iconMarkup(name).replace(/^[\s\S]*?<svg\b[^>]*>/, "").replace(/<\/svg>\s*$/, "");
}
