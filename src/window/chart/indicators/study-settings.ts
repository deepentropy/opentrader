/*
 * What a chart keeps for each of its studies: the inputs and plot styles changed in the Settings dialog, the study
 * options (precision, labels, Visibility tab, pane, scale) and the legend eye. Kept by study id while a study is off
 * the chart ("Hide indicators" removes the layers), so the tweaks return when it is added again. IndicatorController
 * owns one and decides what to draw again after a change; nothing here draws.
 */
import type { IndicatorRegistryEntry } from 'lightweight-charts-indicators';
import type { IndicatorStyleOverrides } from './indicator-layer';
import {
  cloneIndicatorOptions,
  defaultIndicatorOptions,
  reviveIndicatorOptions,
  type IndicatorOptions,
  type StudyScale,
} from './indicator-options';

/** A study's stored inputs, styles and options (a restore point for settings previewed on the chart). */
export type StudySettingsSnapshot = { inputs?: Record<string, unknown>; styles?: IndicatorStyleOverrides; options?: IndicatorOptions };

/** A study's settings as the pane saves them (`indicatorSettings`). */
export type SavedStudySettings = { inputs?: Record<string, unknown>; styles?: IndicatorStyleOverrides; options?: unknown; hidden?: boolean };

/** Inputs, styles and options of a study as one comparable text (the order of their keys does not count). */
export function settingsKey(inputs: Record<string, unknown> | undefined, styles: IndicatorStyleOverrides | undefined, o: IndicatorOptions | undefined): string {
  const sorted = (v: unknown): unknown =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]))
      : v;
  return JSON.stringify(sorted({ i: inputs ?? {}, s: styles ?? {}, o: o ? reviveIndicatorOptions(o) : null }));
}

/** The pane a study's options give it (price pane, own pane, a group). */
export function placementKey(o: IndicatorOptions | undefined): string {
  return `${o?.paneGroup ?? ''}|${o?.ownPane ? 1 : 0}`;
}

/** The options place a study somewhere else than its default pane and scale. */
export function hasPlace(o: IndicatorOptions | undefined): o is IndicatorOptions {
  return !!o && !(o.paneGroup === undefined && !o.ownPane && o.scale === undefined);
}

/** `o` with the study back at its default place: its own pane / the price pane and its default scale. */
export function withoutPlace(o: IndicatorOptions): IndicatorOptions {
  const next = cloneIndicatorOptions(o);
  delete next.paneGroup;
  delete next.scale;
  next.ownPane = false;
  return next;
}

export class StudySettings {
  /** Per-study input overrides (legend gear → Settings). Merged over the
   *  registry `defaultInputs` at render time. Kept keyed by id even while a study
   *  is synced out (Hide-indicators removes the layers) so the tweaks return when
   *  it's re-added. */
  private inputs = new Map<string, Record<string, unknown>>();
  /** Per-study plot style overrides (legend gear → Settings → Style). Same
   *  lifetime rules as {@link inputs}. */
  private styles = new Map<string, IndicatorStyleOverrides>();
  /** Per-study Style-tab options + Visibility tab. Same lifetime rules as
   *  {@link inputs}. */
  private stored = new Map<string, IndicatorOptions>();
  /** Studies whose plots are toggled off via the legend eye. */
  private hidden = new Set<string>();

  /** The options stored for each study (none: it has the defaults), to read. */
  get options(): ReadonlyMap<string, IndicatorOptions> {
    return this.stored;
  }

  /** The study's options as they are stored, the defaults when it has none (not a copy: to read). */
  optionsOf(id: string): IndicatorOptions {
    return this.stored.get(id) ?? defaultIndicatorOptions();
  }

  /** The study's options (defaults when never edited). */
  getOptions(id: string): IndicatorOptions {
    return cloneIndicatorOptions(this.stored.get(id) ?? defaultIndicatorOptions());
  }

  setOptions(id: string, options: IndicatorOptions): void {
    this.stored.set(id, cloneIndicatorOptions(options));
  }

  /** Store the scale given to a study. */
  setScale(id: string, key: StudyScale): void {
    this.stored.set(id, { ...cloneIndicatorOptions(this.stored.get(id) ?? defaultIndicatorOptions()), scale: key });
  }

  /** The study's per-plot style overrides (empty = registry defaults). */
  stylesOf(id: string): IndicatorStyleOverrides {
    return this.styles.get(id) ?? {};
  }

  /** Registry defaults merged with any user input overrides for `id`. A copy either way: the Settings dialog edits
   *  what it is given, which must never be the registry's defaults (every chart's next study would take them). */
  effectiveInputs(id: string, entry: IndicatorRegistryEntry): Record<string, unknown> {
    const override = this.inputs.get(id);
    return override ? { ...entry.defaultInputs, ...override } : { ...entry.defaultInputs };
  }

  /** Hidden with its eye. */
  isHidden(id: string): boolean {
    return this.hidden.has(id);
  }

  setHidden(id: string, hidden: boolean): void {
    if (hidden) this.hidden.add(id); else this.hidden.delete(id);
  }

  /** The study's stored inputs, styles and options (a restore point for settings previewed on the chart). */
  snapshot(id: string): StudySettingsSnapshot {
    const inputs = this.inputs.get(id);
    const styles = this.styles.get(id);
    const options = this.stored.get(id);
    return {
      inputs: inputs && { ...inputs },
      styles: styles && JSON.parse(JSON.stringify(styles)),
      options: options && cloneIndicatorOptions(options),
    };
  }

  /** Put back a snapshot(). */
  restore(id: string, snap: StudySettingsSnapshot): void {
    if (snap.inputs) this.inputs.set(id, { ...snap.inputs }); else this.inputs.delete(id);
    if (snap.styles) this.styles.set(id, { ...snap.styles }); else this.styles.delete(id);
    if (snap.options) this.stored.set(id, cloneIndicatorOptions(snap.options)); else this.stored.delete(id);
  }

  /** The Settings dialog's values (the options stay when it gives none). */
  preview(id: string, inputs: Record<string, unknown>, styles: IndicatorStyleOverrides, options?: IndicatorOptions): void {
    this.inputs.set(id, { ...inputs });
    this.styles.set(id, { ...styles });
    if (options) this.stored.set(id, cloneIndicatorOptions(options));
  }

  /** Take a study's saved settings: only the parts `s` holds replace the stored ones. True when its eye changed. */
  seed(id: string, s: SavedStudySettings | undefined): boolean {
    if (s?.inputs) this.inputs.set(id, { ...s.inputs });
    if (s?.styles) this.styles.set(id, { ...s.styles });
    if (s?.options) this.stored.set(id, reviveIndicatorOptions(s.options));
    const eye = !!s?.hidden !== this.hidden.has(id);
    if (eye) {
      if (s?.hidden) this.hidden.add(id); else this.hidden.delete(id);
    }
    return eye;
  }

  /** Inputs, styles and options of a study as one comparable text. */
  settingsKey(id: string): string {
    return settingsKey(this.inputs.get(id), this.styles.get(id), this.stored.get(id));
  }

  /** The pane a study's options give it (price pane, own pane, a group). */
  placementKey(id: string): string {
    return placementKey(this.stored.get(id));
  }

  /** The study's options place it (a pane group, a pane of its own, a pinned scale). */
  hasPlace(id: string): boolean {
    return hasPlace(this.stored.get(id));
  }

  /** The study takes its default place: its own pane / the price pane and its default scale. */
  clearPlace(id: string): void {
    const o = this.stored.get(id);
    if (o) this.stored.set(id, withoutPlace(o));
  }
}
