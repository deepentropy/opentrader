/*
 * Notifications view of the alert dialog: how the alert notifies (desktop notification, toast, webhook, sound and
 * its duration) and when (the schedule presets and the custom schedule's editor). It edits the copy kept by the
 * dialog's notifications state (../alert-dialog-state), written back on Apply; the view's header is the dialog's.
 */
import { For, Show, type JSX } from "solid-js";
import { SOUND_DURATIONS, SOUND_GROUP, SOUND_OPTIONS, isAlertSoundPlaying, playAlertSound, stopAlertSound } from "../../../data/alert-sounds";
import { alertSettings } from "../../../data/alert-settings";
import { PRESET_SEGMENTS, PRESET_TITLES, localTimeZone, schedulePreset, scheduleTitle, segmentText, type SchedulePreset } from "../../../data/alert-schedule";
import type { createNotificationsState } from "../alert-dialog-state";
import { AdMenu, type MenuOption } from "./menus";
import { arrow } from "./icons";
import { Button } from "../../../components/Button";
import { CheckMarkBox } from "../../../components/form";

/** What the dialog gives the view: its notifications state, and the way back to its main view (Cancel, Apply). */
export type NotificationsCx = { notify: ReturnType<typeof createNotificationsState>; setView: (view: "main") => void };

export function notificationsPage(cx: NotificationsCx): JSX.Element {
  const { notify, setView } = cx;
  /** Play button of a sound row: plays it once, or stops it when it is the one playing. */
  const previewSound = (key: string) => {
    const was = isAlertSoundPlaying(key);
    stopAlertSound();
    if (!was) playAlertSound(key, { preview: true });
  };
  /** Schedule choices: the presets with their days and hours, then the custom schedule (reference). */
  const scheduleOptions = (): MenuOption[] => [
    ...(["24/7", "weekdays", "standard_working_hours"] as const).map((k) => ({ value: k, label: PRESET_TITLES[k], desc: segmentText(PRESET_SEGMENTS[k], localTimeZone()) })),
    {
      value: "custom",
      label: schedulePreset(notify.draft().schedule) === "custom" ? scheduleTitle(notify.draft().schedule) : PRESET_TITLES.custom,
      sep: true,
    },
  ];

  /** The box of a check row: the kit's drawn box (the dialogs' look) over the native check box, which keeps the keys
   *  and the click on the row's texts. */
  const checkBox = (checked: () => boolean, toggle: () => void) => (
    <CheckMarkBox variant="dialog" checked={checked()}>
      <input type="checkbox" checked={checked()} onChange={toggle} />
    </CheckMarkBox>
  );

  return (
    <>
      <div class="ad-body">
        <label class="ad-check">
          {checkBox(() => notify.draft().popup, () => notify.edit({ popup: !notify.draft().popup }))}
          <span class="ad-check-title">Show desktop notification</span>
          <span class="ad-check-desc">Displays a notification of the operating system when your alert triggers.</span>
        </label>
        <label class="ad-check">
          {checkBox(() => notify.draft().toast, () => notify.edit({ toast: !notify.draft().toast }))}
          <span class="ad-check-title">Show toast notification</span>
          <span class="ad-check-desc">Displays an onsite notification in the page corner.</span>
        </label>
        {/* Webhook — POSTs the fire payload as JSON (see data/alert-delivery). */}
        <label class="ad-check">
          {checkBox(() => notify.draft().webhookOn, () => notify.edit({ webhookOn: !notify.draft().webhookOn }))}
          <span class="ad-check-title">Webhook URL</span>
          <span class="ad-check-desc">Sends a POST request to your specified URL when your alert triggers.</span>
        </label>
        <Show when={notify.draft().webhookOn}>
          <input
            class="ad-input ad-indent"
            type="url"
            value={notify.draft().webhookUrl}
            onInput={(e) => notify.edit({ webhookUrl: e.currentTarget.value })}
            placeholder="https://example.com/alert-hook"
            aria-label="Webhook URL"
            aria-invalid={!notify.draftWebhookValid() || undefined}
            title={notify.draftWebhookValid() ? undefined : "Enter an http:// or https:// URL"}
          />
        </Show>
        <label class="ad-check">
          {checkBox(() => notify.draft().soundOn, () => notify.edit({ soundOn: !notify.draft().soundOn }))}
          <span class="ad-check-title">Play sound</span>
          <span class="ad-check-desc">Plays an audio cue when your alert triggers.</span>
        </label>
        <Show when={notify.draft().soundOn}>
          <div class="ad-pair ad-pair--sound ad-indent">
            <AdMenu variant="box" label="Sound" group={SOUND_GROUP} value={notify.draft().sound} options={SOUND_OPTIONS.filter((s) => s.key).map((s) => ({ value: s.key, label: s.label, play: () => previewSound(s.key) }))} onPick={(v) => notify.edit({ sound: v })} />
            <AdMenu variant="box" label="Sound duration" value={String(notify.draft().soundDuration)} options={SOUND_DURATIONS.map((d) => ({ value: String(d.value), label: d.label }))} onPick={(v) => notify.edit({ soundDuration: Number(v) })} />
          </div>
          <Show when={!alertSettings.soundEnabled()}>
            <div class="ad-hint ad-indent">Alert sounds are off in Settings: this alert fires without sound.</div>
          </Show>
        </Show>
        <div class="ad-divider ad-sched-divider" />
        <div class="ad-sched">
          <span class="ad-check-title">Notification schedule</span>
          <div class="ad-sched-control">
            <AdMenu variant="box" label="Notification schedule" value={schedulePreset(notify.draft().schedule)} options={scheduleOptions()} onPick={(v) => notify.pickSchedule(v as SchedulePreset)} />
            <Show when={notify.customSchedule()}>
              {(c) => (
                <div class="ad-sched-pop" role="dialog" aria-label="Custom schedule" data-name="custom-schedule-popover">
                  <div class="ad-sched-pop-head">
                    <button type="button" class="ad-icon-btn" aria-label="Back" onClick={() => notify.setCustomSchedule(null)}>
                      {arrow("ui-caret-left-18", true)}
                    </button>
                    <span class="ad-sched-pop-title">Custom schedule</span>
                  </div>
                  <div class="ad-sched-days">
                    <For each={[1, 2, 3, 4, 5, 6, 7]}>
                      {(d) => (
                        <button
                          type="button"
                          class="ad-sched-day"
                          classList={{ "is-on": c().days.includes(d) }}
                          aria-pressed={c().days.includes(d)}
                          onClick={() => notify.setCustomSchedule({ ...c(), days: c().days.includes(d) ? c().days.filter((x) => x !== d) : [...c().days, d].sort((a, b) => a - b) })}
                        >
                          {["", "Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"][d]}
                        </button>
                      )}
                    </For>
                  </div>
                  <div class="ad-sched-times">
                    <input class="ad-input" type="time" aria-label="From" value={c().from} onInput={(e) => notify.setCustomSchedule({ ...c(), from: e.currentTarget.value || "00:00" })} />
                    <span class="ad-suffix">—</span>
                    <input class="ad-input" type="time" aria-label="To" value={c().to} onInput={(e) => notify.setCustomSchedule({ ...c(), to: e.currentTarget.value || "00:00" })} />
                  </div>
                  <Button tone="primary" class="ad-sched-set" disabled={c().days.length === 0} onClick={() => notify.setCustom()}>
                    Set schedule
                  </Button>
                </div>
              )}
            </Show>
          </div>
        </div>
        <div class="ad-check-desc ad-sched-desc">Notifications are muted outside this schedule.</div>
      </div>
      <footer class="ad-footer">
        <span class="ad-spacer" />
        <Button onClick={() => setView("main")}>Cancel</Button>
        <Button
          tone="primary"
          aria-disabled={!notify.draftWebhookValid()}
          disabled={!notify.draftWebhookValid()}
          onClick={() => {
            if (notify.apply()) setView("main");
          }}
        >
          Apply
        </Button>
      </footer>
    </>
  );
}
