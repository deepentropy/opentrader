/*
 * Shown in every window once the market data server stops serving this
 * version (`updateRequired`, see src-tauri/src/app_update.rs): the charts and
 * quotes stay empty until the app is updated. Offers the update as far as it
 * got: relaunch when it is ready, its progress meanwhile, the download page
 * where the app cannot update itself (Linux, or a failed download).
 *
 * Also shown after an update that did not install (`installFailed`, #443): try
 * again when the update is ready, or the download page.
 *
 * Also shown when the server disabled this copy (`installDisabled`, a revoked
 * install, gateway#16): the support address and the code to quote, which can
 * be copied. Lifted on the server's side, the banner goes at the next call.
 */
import { Match, Show, Switch } from "solid-js";
import { openUrl } from "@tauri-apps/plugin-opener";
import { appUpdateStatus, dismissInstallFailure, installDisabled, installFailed, installUpdate, updateRequired } from "../../data/app-update";
import { translateWith } from "../../i18n/translator";

const SUPPORT = "support@opentrader.markets";

const DOWNLOAD_URL = "https://opentrader.markets";

const openDownloadPage = () => void openUrl(DOWNLOAD_URL).catch((e) => console.warn("[update] open download page failed", e));

export function UpdateRequiredBanner() {
  const state = () => appUpdateStatus().state;
  return (
    <>
    <Show when={installDisabled()}>
      {(code) => (
        <div class="ot-update-required" role="alert">
          <span>{translateWith("This copy of OpenTrader has been disabled. If you think this is a mistake, write to {0} with the code:", SUPPORT)}</span>
          <code>{code()}</code>
          <button type="button" onClick={() => void navigator.clipboard.writeText(code()).catch((e) => console.warn("[install] copy code failed", e))}>
            Copy code
          </button>
        </div>
      )}
    </Show>
    <Show when={updateRequired() && !installDisabled()}>
      <div class="ot-update-required" role="alert">
        <span>This version is no longer supported. Update to restore market data.</span>
        <Switch
          fallback={
            <button type="button" onClick={openDownloadPage}>
              Download update
            </button>
          }
        >
          <Match when={state() === "ready-to-install"}>
            <button type="button" onClick={installUpdate}>
              Relaunch to update
            </button>
          </Match>
          <Match when={state() === "checking" || state() === "downloading"}>
            <span>Downloading the update…</span>
          </Match>
          <Match when={state() === "installing"}>
            <span>Installing…</span>
          </Match>
        </Switch>
      </div>
    </Show>
    <Show when={!updateRequired() && !installDisabled() && installFailed()}>
      {(version) => (
        <div class="ot-update-required" role="alert">
          <span>{translateWith("The update to version {0} couldn't be installed.", version())}</span>
          <Show when={state() === "ready-to-install"}>
            <button type="button" onClick={installUpdate}>
              Try again
            </button>
          </Show>
          <button type="button" onClick={openDownloadPage}>
            Download update
          </button>
          <button type="button" class="ot-update-required-close" aria-label="Close" onClick={dismissInstallFailure}>
            ×
          </button>
        </div>
      )}
    </Show>
    </>
  );
}
