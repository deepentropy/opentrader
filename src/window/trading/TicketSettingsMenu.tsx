/*
 * The order ticket's ⋯ menu (dock / undock, Trading settings, DOM and risk options), its field tips and the
 * collapsible sections (Exits, Extra settings).
 */
import { Show, createSignal, onCleanup, type JSX } from "solid-js";
import { createPopover } from "../../components/popover";
import { Portal } from "solid-js/web";
import { Tooltip } from "../../components/Tooltip";
import { CheckMarkBox } from "../../components/form";
import { emitAppEvent } from "../../data/app-events";
import { broker } from "../../data/trading/broker";
import { tradingUi } from "../../data/trading/trading-ui";
import { ChevronIcon } from "./icons";
import { Popup } from "./TicketMenus";
import { IconSvg } from "../../components/Icon";

const DotsIcon = () => (
  <IconSvg name="ui-dots-three-18" />
);
const SettingsIcon = () => (
  <IconSvg name="ui-settings-28" />
);

/** Undock: a window leaving the panel; dock: the panel at the right. */
const UndockIcon = () => (
  <IconSvg name="ui-arrow-square-out-28" />
);
const DockIcon = () => (
  <IconSvg name="ui-sidebar-right-28" />
);

/** ⋯ (tooltip "Settings"): Undock order ticket / Dock to right, Trading settings… (the chart Settings dialog on
 *  its Trading tab), "SL enables quantity in risk" and, for a broker that previews orders, "Show order
 *  confirmation". */
export function TicketSettingsMenu() {
  const [open, setOpen] = createSignal(false);
  const prices = tradingUi.domPrices;
  const docked = () => tradingUi.ticketMode() === "panel";
  /** The menu of the docked DOM (not of an order dialog over it). */
  const domTab = () => docked() && tradingUi.ticketTab() === "dom" && !tradingUi.orderDialog();
  let btn!: HTMLButtonElement;
  const button = (
    <button type="button" ref={btn} class="trd-icon-btn" classList={{ "is-active": open() }} aria-label="Settings" aria-haspopup="menu" aria-expanded={open()} onClick={() => setOpen(!open())}>
      <DotsIcon />
    </button>
  );
  return (
    <>
      <Tooltip text="Settings" side="bottom">
        {button}
      </Tooltip>
      <Show when={open()}>
        <Popup anchor={btn} alignEnd onClose={() => setOpen(false)} class="trd-menu-settings" label="Settings">
          <Show when={!tradingUi.orderDialog() && !domTab()}>
            <button
              type="button"
              class="trd-menu-row"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                tradingUi.setTicketMode(docked() ? "popup" : "panel");
              }}
            >
              <Show when={docked()} fallback={<DockIcon />}>
                <UndockIcon />
              </Show>
              <span class="trd-menu-title">{docked() ? "Undock order ticket" : "Dock to right"}</span>
            </button>
          </Show>
          <Show when={domTab()}>
            <div class="trd-menu-section">DOM panel settings</div>
            <CheckRow label="Show zero trade volume prices" on={prices().zeroVolume} onToggle={() => tradingUi.setDomPrices({ ...prices(), zeroVolume: !prices().zeroVolume })} />
            <CheckRow label="Show prices between the best bid/ask" on={prices().spread} onToggle={() => tradingUi.setDomPrices({ ...prices(), spread: !prices().spread })} />
            <div class="trd-menu-divider" />
          </Show>
          <button
            type="button"
            class="trd-menu-row"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              emitAppEvent("chart-open-settings", { tab: "trading" });
            }}
          >
            <SettingsIcon />
            <span class="trd-menu-title">Trading settings…</span>
          </button>
          <Show when={!domTab()}>
            <div class="trd-menu-divider" />
            <CheckRow label="SL enables quantity in risk" on={tradingUi.slEnablesRisk()} onToggle={() => tradingUi.setSlEnablesRisk(!tradingUi.slEnablesRisk())} />
          </Show>
          {/* Only for a broker that previews orders (reference). */}
          <Show when={!domTab() && broker.capabilities().orderPreview}>
            <CheckRow label="Show order confirmation" on={tradingUi.showOrderPreview()} onToggle={() => tradingUi.setShowOrderPreview(!tradingUi.showOrderPreview())} />
          </Show>
        </Popup>
      </Show>
    </>
  );
}

/** A tip under a ticket field (reference app: the tooltip under the field,
 *  as wide as the field less 12 px), until the next press anywhere. */
export function FieldTip(p: { anchor: HTMLElement | undefined; text: string; onClose: () => void }) {
  const [rect, setRect] = createSignal(p.anchor?.getBoundingClientRect() ?? null);
  // Any press closes the tip, from the next one: the press that shows it is still on its way.
  let shown = false;
  const t = window.setTimeout(() => (shown = true), 0);
  createPopover(undefined, { onClose: () => p.onClose(), active: () => shown, press: "mousedown", escape: "none", placement: false });
  const raf = { id: 0 };
  const track = () => {
    if (p.anchor) setRect(p.anchor.getBoundingClientRect());
    raf.id = requestAnimationFrame(track);
  };
  track();
  onCleanup(() => {
    clearTimeout(t);
    cancelAnimationFrame(raf.id);
  });
  return (
    <Show when={rect()}>
      {(r) => (
        <Portal mount={document.body}>
          <div role="tooltip" class="ot-tooltip ot-tooltip-bottom ot-tooltip-normal" style={{ left: `${r().left + r().width / 2}px`, top: `${r().bottom + 4}px`, "max-width": "none" }}>
            <span class="ot-tooltip-label" style={{ display: "block", width: `${Math.max(0, r().width - 12)}px`, "white-space": "normal" }}>
              {p.text}
            </span>
          </div>
        </Portal>
      )}
    </Show>
  );
}

/** A checkbox row of the ⋯ menu. */
function CheckRow(p: { label: string; on: boolean; onToggle: () => void }) {
  return (
    <button type="button" class="trd-menu-row" role="menuitemcheckbox" aria-checked={p.on} onClick={() => p.onToggle()}>
      <CheckMarkBox variant="ticket" checked={p.on} />
      <span class="trd-menu-title">{p.label}</span>
    </button>
  );
}

/** A collapsible part of the ticket, open at first: Exits, Extra settings. */
export function TicketSection(props: { title: string; class?: string; children: JSX.Element }) {
  const [open, setOpen] = createSignal(true);
  return (
    <div class={`trd-tk-section ${props.class ?? ""}`}>
      <button type="button" class="trd-tk-section-head" onClick={() => setOpen(!open())} aria-expanded={open()}>
        {props.title} <ChevronIcon open={open()} />
      </button>
      <Show when={open()}>{props.children}</Show>
    </div>
  );
}
