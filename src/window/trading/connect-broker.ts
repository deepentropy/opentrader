/*
 * Leaving Bar Replay to trade through a broker (#156): "Connect to broker…" in the Trade menu and "Trade through
 * broker" at the end of a session. And what an order asked with no broker does: the broker selection opens.
 */
import { closeReplay, forgetSavedReplay, replayEnabled, replayFinished } from "../../data/replay";
import { pluginBroker } from "../../data/trading/plugin-broker";
import { tradingUi } from "../../data/trading/trading-ui";

/** Bar Replay closes without asking (reference app), then the broker selection opens. Off replay the charts trade
 *  through the broker connected; a finished replay is not offered again, as when the replay is exited. */
export function leaveReplayForBroker() {
  if (replayFinished()) forgetSavedReplay();
  closeReplay();
  tradingUi.setBrokerPicker(true);
}

/** A broker takes orders: the replay broker in Bar Replay, else the broker plugin connected. */
export const canTrade = (): boolean => replayEnabled() || !!pluginBroker.status()?.active;

/** An order asked from the chart menu or a trading hotkey: `open` with a broker; the broker selection without one
 *  (the reference app's Buy / Sell / Add order rows, Shift+B / Shift+S / Alt+Shift+B / Alt+Shift+S / Shift+D). */
export function tradeOrConnect(open: () => void) {
  if (canTrade()) open();
  else tradingUi.setBrokerPicker(true);
}
