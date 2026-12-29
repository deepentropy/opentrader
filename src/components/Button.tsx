/*
 * Button — the app's text button: a label, with an optional icon before it (styles/button.css).
 *
 *   size      the height in px. Each height keeps the padding, corner radius and text size most of the buttons of
 *             that height had: 24 (12 px text), 28, 30 and 32 (13 px), 34 (16 px).
 *   textSize  the text size, where a place keeps another one than its height's (a 34 px button of a Settings dialog
 *             reads at 14 px, a 28 px one of a dialog footer too).
 *   tone      primary    the main action of a dialog: filled with the contrast colour
 *             outline    the action beside it: a border of the text colour
 *             secondary  a quiet action: a grey border
 *             ghost      no border, a fill only under the mouse (toolbars)
 *             soft       a grey fill (rows of the Settings)
 *             accent     filled blue
 *             success    filled green
 *             danger     filled red
 *   icon      drawn before the label, 4 px apart; the button's start padding is 4 px shorter.
 *   active    held down while what it opened is shown (a menu button): the look it has under the mouse.
 *
 * Everything else goes to the <button> as it is: `class` and `classList` (the place's own layout: width, margins,
 * flex), `ref`, `disabled`, `type` (a button by default), handlers, ARIA and data attributes. A button that is only
 * an icon is an IconButton.
 */
import { children, splitProps, type JSX } from "solid-js";

export type ButtonSize = 24 | 28 | 30 | 32 | 34;
export type ButtonTextSize = 12 | 13 | 14 | 16;
export type ButtonTone = "primary" | "outline" | "secondary" | "ghost" | "soft" | "accent" | "success" | "danger";

type Look = {
  size?: ButtonSize;
  textSize?: ButtonTextSize;
  tone?: ButtonTone;
  active?: boolean;
};

type Props = Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "class"> &
  Look & {
    icon?: JSX.Element;
    class?: string;
  };

/** The classes of a button. One class list, the caller's `class` and `classList` in it: a class attribute written
 *  again when the tone changes would drop the classes a class list had switched on. */
export function buttonClasses(
  look: Look & { hasIcon?: boolean },
  own?: { class?: string; classList?: Record<string, boolean | undefined> },
): Record<string, boolean | undefined> {
  return {
    "ot-btn": true,
    [`ot-btn--${look.size ?? 34}`]: true,
    [`ot-btn--${look.tone ?? "secondary"}`]: true,
    ...(look.textSize === undefined ? {} : { [`ot-btn--text${look.textSize}`]: true }),
    "ot-btn--icon": !!look.hasIcon,
    "is-active": !!look.active,
    ...(own?.class ? { [own.class]: true } : {}),
    ...own?.classList,
  };
}

export function Button(props: Props) {
  const [local, rest] = splitProps(props, ["size", "textSize", "tone", "active", "icon", "class", "classList", "children", "type"]);
  // Made once: read to know it is there, then to show it.
  const icon = children(() => local.icon);
  return (
    <button
      type={local.type ?? "button"}
      classList={buttonClasses(
        { size: local.size, textSize: local.textSize, tone: local.tone, active: local.active, hasIcon: !!icon() },
        { class: local.class, classList: local.classList },
      )}
      {...rest}
    >
      {icon()}
      {local.children}
    </button>
  );
}
