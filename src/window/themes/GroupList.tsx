/*
 * The groups, on the left of the Themes screen: the tags under their category, or the week's price themes with the
 * strongest over 63 sessions first. Each with the number of companies it holds under the filters; a group that holds
 * none is left out. A category folds away its tags; a search shows every category open. A row's chart button opens
 * the group's basket on the chart.
 */
import { createEffect, createMemo, For, on, onMount, Show } from "solid-js";
import { Icon } from "../../components/Icon";
import { Tooltip } from "../../components/Tooltip";
import type { ThemeGroup, Themes } from "../../data/themes";
import { numberText } from "../../i18n/format";
import { moveClass, signedPercentText } from "../../i18n/format";

type Props = {
  themes: Themes;
  view: "tags" | "price";
  selected: ThemeGroup | undefined;
  counts: Map<string, number>;
  /** The groups a search keeps; null: all. */
  shown: Set<string> | null;
  /** The groups of the company whose ticker is typed. */
  marked: Set<string>;
  /** The categories folded. */
  collapsed: Set<string>;
  onPick: (id: string | undefined) => void;
  onFold: (id: string) => void;
  /** Opens the group's companies on the chart as one index (see basketFormula). */
  onOpenBasket: (group: ThemeGroup) => void;
};

export function GroupList(props: Props) {
  const count = (id: string) => props.counts.get(id) ?? 0;
  const listed = (g: ThemeGroup) => (count(g.id) > 0 && (!props.shown || props.shown.has(g.id))) || props.selected?.id === g.id;
  /** The tag whose micro-tags are open: the tag picked, or the tag of the micro-tag picked. */
  const openTag = () => (props.selected?.kind === "micro" ? props.selected.parent : props.selected?.kind === "tag" ? props.selected.id : undefined);
  const categories = createMemo(() =>
    props.themes.categories.map((category) => ({ category, tags: (props.themes.children.get(category.id) ?? []).filter(listed) })).filter((c) => c.tags.length > 0 || props.selected?.id === c.category.id),
  );
  const priceThemes = createMemo(() => [...props.themes.priceThemes].filter(listed).sort((a, b) => (b.ret63 ?? -Infinity) - (a.ret63 ?? -Infinity)));

  let list!: HTMLDivElement;
  /** The list opens on the group picked, else from its top. Moved by hand: scrollIntoView would move every scrollable
   *  ancestor too. */
  const reveal = () => {
    const el = list.querySelector<HTMLElement>(".themes-group.is-selected");
    // From the boxes: a category's row sits in its own (sticky) box, so its offsetTop is not the list's.
    const top = el ? el.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop : 0;
    list.scrollTop = el && top + el.offsetHeight > list.clientHeight ? Math.max(0, top - list.clientHeight / 3) : 0;
  };
  onMount(reveal);
  // The other list takes the place of this one: not at the place the first was left.
  createEffect(on(() => props.view, reveal, { defer: true }));

  const Row = (row: { group: ThemeGroup; class: string; active: boolean }) => {
    return (
      <button
        type="button"
        class={row.class}
        classList={{ "is-selected": row.active, "is-marked": props.marked.has(row.group.id) }}
        onClick={() => props.onPick(props.selected?.id === row.group.id ? undefined : row.group.id)}
      >
        <span class="themes-group-name" data-no-translate title={row.group.definition || row.group.name}>
          {row.group.name}
        </span>
        <Show when={row.group.kind === "price" && row.group.ret63 != null}>
          <span class={`themes-group-move ot-value ${moveClass(row.group.ret63)}`}>{signedPercentText(row.group.ret63, 1)}</span>
        </Show>
        <Tooltip text="Open the basket on the chart" side="top">
          <span
            role="button"
            class="themes-group-basket"
            aria-label="Open the basket on the chart"
            onClick={(e) => {
              e.stopPropagation();
              props.onOpenBasket(row.group);
            }}
          >
            <Icon name="desk-open-chart" size={16} />
          </span>
        </Tooltip>
        <span class="themes-group-count ot-value">{numberText(count(row.group.id))}</span>
      </button>
    );
  };

  return (
    <div class="themes-groups">
      <button type="button" class="themes-group themes-group--all" classList={{ "is-selected": !props.selected }} onClick={() => props.onPick(undefined)}>
        <span class="themes-group-name">All companies</span>
        <span class="themes-group-count ot-value">{numberText(props.themes.stocks.length)}</span>
      </button>
      <div class="themes-groups-list" ref={list}>
        <Show
          when={props.view === "tags"}
          fallback={
            <>
              <div class="themes-groups-head">
                <span>Price theme</span>
                <span class="themes-groups-head-end" title="Return over 63 sessions, and the number of stocks">
                  63 sessions
                </span>
              </div>
              <For each={priceThemes()} fallback={<div class="themes-hint">No price theme matches.</div>}>
                {(g) => <Row group={g} class="themes-group" active={props.selected?.id === g.id} />}
              </For>
            </>
          }
        >
          <For each={categories()} fallback={<div class="themes-hint">No group matches.</div>}>
            {(c) => {
              const open = () => !!props.shown || !props.collapsed.has(c.category.id);
              return (
                <>
                  <div class="themes-category" classList={{ "is-selected": props.selected?.id === c.category.id }}>
                    <Tooltip text={open() ? "Collapse" : "Expand"} side="top">
                      <button
                        type="button"
                        class="themes-category-fold"
                        classList={{ "is-folded": !open() }}
                        aria-expanded={open()}
                        aria-label={open() ? "Collapse" : "Expand"}
                        disabled={!!props.shown}
                        onClick={() => props.onFold(c.category.id)}
                      >
                        <Icon name="scr-caret-small" size={16} />
                      </button>
                    </Tooltip>
                    <Row group={c.category} class="themes-group themes-group--category" active={props.selected?.id === c.category.id} />
                  </div>
                  <Show when={open()}>
                    <For each={c.tags}>{(g) => <Row group={g} class="themes-group themes-group--tag" active={openTag() === g.id} />}</For>
                  </Show>
                </>
              );
            }}
          </For>
        </Show>
      </div>
    </div>
  );
}
