/*
 * The second column of the Themes screen: what the group picked is, and the micro-tags it is made of (those of a
 * tag, or those a price theme gathers).
 */
import { For, Match, Show, Switch } from "solid-js";
import { Icon } from "../../components/Icon";
import { Tooltip } from "../../components/Tooltip";
import { listedMicros, type ThemeGroup, type Themes } from "../../data/themes";
import { numberText } from "../../i18n/format";
import { moveClass, signedPercentText } from "../../i18n/format";
import { corrText } from "./themes-format";

type Props = {
  themes: Themes;
  group: ThemeGroup | undefined;
  counts: Map<string, number>;
  /** The groups of the company whose ticker is typed. */
  marked: Set<string>;
  onPick: (id: string | undefined) => void;
  /** Opens the group's companies on the chart as one index (see basketFormula). */
  onOpenBasket: (group: ThemeGroup) => void;
};

export function MicroList(props: Props) {
  const count = (id: string) => props.counts.get(id) ?? 0;
  /** The tag whose micro-tags are listed. */
  const tag = (): ThemeGroup | undefined => {
    const g = props.group;
    return g?.kind === "tag" ? g : g?.kind === "micro" ? props.themes.groups.get(g.parent ?? "") : undefined;
  };
  const micros = (): ThemeGroup[] => {
    const g = props.group;
    // A price theme lists all it gathers (the purity filter, which the counts follow, is off for price themes).
    if (g?.kind === "price") return (g.micros ?? []).flatMap((id) => props.themes.groups.get(id) ?? []);
    return listedMicros(props.themes.children.get(tag()?.id ?? "") ?? [], props.counts, g?.id);
  };
  /** The group the column describes: the tag of a micro-tag, else the group itself. */
  const head = () => tag() ?? props.group;

  return (
    <div class="themes-micros">
      <Show when={head()} fallback={<div class="themes-hint">Pick a theme to see its subthemes, or a price theme to see what it gathers.</div>}>
        {(g) => (
          <>
            <div class="themes-micros-head">
              <div class="themes-micros-kind">
                <Switch>
                  <Match when={g().kind === "category"}>Category</Match>
                  <Match when={g().kind === "tag"}>Theme</Match>
                  <Match when={g().kind === "price"}>Price theme</Match>
                </Switch>
              </div>
              <div class="themes-micros-title" data-no-translate>
                {g().name}
              </div>
              <Show when={g().definition}>
                <div class="themes-micros-definition" data-no-translate>
                  {g().definition}
                </div>
              </Show>
              <Show when={g().kind === "price"}>
                <dl class="themes-facts">
                  <dt>Return over 63 sessions</dt>
                  <dd class={`ot-value ${moveClass(g().ret63)}`}>{signedPercentText(g().ret63, 1)}</dd>
                  <dt>Average correlation of its stocks</dt>
                  <dd class="ot-value">{corrText(g().avgCorr)}</dd>
                </dl>
              </Show>
            </div>
            <Show when={g().kind !== "category"} fallback={<div class="themes-hint">Pick one of its themes to see the subthemes.</div>}>
              <div class="themes-micros-list">
                <div class="themes-groups-head">
                  <span>Subtheme</span>
                  <span class="themes-groups-head-end">Companies</span>
                </div>
                <For each={micros()}>
                  {(m) => (
                    <button
                      type="button"
                      class="themes-group themes-group--micro"
                      classList={{ "is-selected": props.group?.id === m.id, "is-marked": props.marked.has(m.id) }}
                      onClick={() => props.onPick(props.group?.id === m.id ? m.parent : m.id)}
                    >
                      <span class="themes-group-name" data-no-translate title={m.definition || m.name}>
                        {m.name}
                      </span>
                      <Tooltip text="Open the basket on the chart" side="top">
                        <span
                          role="button"
                          class="themes-group-basket"
                          aria-label="Open the basket on the chart"
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onOpenBasket(m);
                          }}
                        >
                          <Icon name="desk-open-chart" size={16} />
                        </span>
                      </Tooltip>
                      <span class="themes-group-count ot-value">{numberText(count(m.id))}</span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
