import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HeaderMenuDef } from "../../header/header-menus/registry";

let open: string | null = null;
const done: string[] = [];
vi.mock("../app-dialogs", () => ({ openMenu: () => open, setTemplateNameDialogOpen: (v: boolean) => void done.push(`name dialog ${v}`) }));
vi.mock("../../../data/app-events", () => ({ emitAppEvent: (name: string, d: { action: string }) => void done.push(`${name} ${d.action}`) }));
vi.mock("../../../data/community/share", () => ({ requestShare: (o: object) => void done.push(`share ${Object.keys(o)[0]}`) }));
vi.mock("../../../data/indicator-favorites", () => ({ buildFavoriteIndicatorsMenu: () => ({ width: 1, sections: [] }) }));
vi.mock("../../../data/indicator-template-store", () => ({
  APPLY_TEMPLATE_PREFIX: "apply-indicator-template:",
  SAVE_TEMPLATE_ROW_ID: "indicator-templates-save",
  buildIndicatorTemplatesMenu: () => ({ width: 2, sections: [] }),
}));
vi.mock("../../../data/layout-store", () => ({
  layoutAutosave: () => true,
  buildSaveLoadMenu: (a: { activeId?: string; dirty: boolean }) => ({ width: 3, sections: [{ items: [{ id: `${a.activeId} ${a.dirty}`, label: "" }] }] }),
}));
vi.mock("../../chart/chart-types", () => ({ CHART_TYPE_IDS: new Set(["candle", "line"]) }));
vi.mock("../../chart/custom-intervals", () => ({ buildIntervalMenu: () => ({ width: 4, sections: [] }) }));
vi.mock("../../chart/layouts", () => ({ variantIdForLayout: (l: string) => `variant-${l}`, layoutFromVariantId: (v: string) => v.replace("variant-", "") }));

const { HEADER_MENUS } = await import("../../header/header-menus/registry");
const { createHeaderMenus, withoutCommunityRows } = await import("../header-menus");

function setup(embedded = false) {
  return createHeaderMenus({
    tabs: { activeTab: () => ({ savedLayoutId: "L1" }) } as never,
    chart: {
      interval: () => "60",
      setInterval: (v: string) => void done.push(`interval ${v}`),
      chartType: () => "candle",
      setChartType: (v: string) => void done.push(`type ${v}`),
      layout: () => "2h",
      setLayout: (v: string) => void done.push(`layout ${v}`),
    } as never,
    layouts: { layoutDirty: () => true, summaryOfLayout: () => "", onManageLayoutsSelect: (id: string) => void done.push(`layouts ${id}`) } as never,
    edits: { addIndicator: (id: string) => void done.push(`add ${id}`), applyIndicatorTemplate: (id: string) => void done.push(`apply ${id}`) } as never,
    embedded,
  });
}
const ids = (def: HeaderMenuDef | undefined) => def?.sections.flatMap((s) => s.items.map((i) => i.id));

describe("the header's dropdowns", () => {
  beforeEach(() => {
    open = null;
    done.length = 0;
  });

  it("no menu open: no rows, no current row, and a pick does nothing", () => {
    const menus = setup();
    expect(menus.openDef()).toBeUndefined();
    expect(menus.selectedRow()).toBeUndefined();
    menus.select("60");
    expect(done).toEqual([]);
  });

  it("the open menu gives its rows, its current row and what a pick does", () => {
    const menus = setup();
    open = "chart-interval";
    expect(menus.openDef()?.width).toBe(4);
    expect(menus.selectedRow()).toBe("60");
    menus.select("15");
    open = "layout-setup";
    expect(menus.openDef()).toBe(HEADER_MENUS["layout-setup"]);
    expect(menus.selectedRow()).toBe("variant-2h");
    menus.select("variant-4");
    open = "save-load-menu";
    expect(ids(menus.openDef())).toEqual(["L1 true"]);
    menus.select("open-layout:L2");
    open = "show-favorite-indicators";
    menus.select("rsi");
    expect(done).toEqual(["interval 15", "layout 4", "layouts open-layout:L2", "add rsi"]);
  });

  it("the chart type menu takes chart types only", () => {
    const menus = setup();
    open = "candles";
    expect(menus.selectedRow()).toBe("candle");
    menus.select("line");
    menus.select("settings-row");
    expect(done).toEqual(["type line"]);
  });

  it("the indicator templates menu saves under a name or applies a template", () => {
    const menus = setup();
    open = "indicator-templates";
    menus.select("indicator-templates-save");
    menus.select("apply-indicator-template:t7");
    menus.select("other");
    expect(done).toEqual(["name dialog true", "apply t7"]);
  });

  it("a menu the window does not fill shows the registry's rows", () => {
    const menus = setup();
    open = Object.keys(HEADER_MENUS).find((id) => !["chart-interval", "candles", "layout-setup", "save-load-menu", "take-a-snapshot", "show-favorite-indicators", "indicator-templates"].includes(id))!;
    expect(menus.openDef()).toBe(HEADER_MENUS[open]);
    expect(menus.selectedRow()).toBeUndefined();
  });

  it("the snapshot menu saves, copies, opens or shares the picture", () => {
    const menus = setup();
    open = "take-a-snapshot";
    expect(menus.openDef()).toBe(HEADER_MENUS["take-a-snapshot"]);
    for (const id of ["save-chart-image", "copy-chart-image", "open-image-in-new-tab", "share-to-community", "snapshot-to-community"]) menus.select(id);
    expect(done).toEqual(["chart-snapshot download", "chart-snapshot copy", "chart-snapshot open", "share attach", "share snapshotOnly"]);
  });

  it("an embedded chart's snapshot menu has no community row", () => {
    const menus = setup(true);
    open = "take-a-snapshot";
    const all = ids(HEADER_MENUS["take-a-snapshot"])!;
    expect(all.some((id) => id.includes("community"))).toBe(true);
    expect(ids(menus.openDef())).toEqual(all.filter((id) => !id.includes("community")));
  });
});

describe("a menu without its community rows", () => {
  it("drops the rows, and a section left empty", () => {
    const def: HeaderMenuDef = {
      width: 200,
      sections: [
        { header: "PICTURE", items: [{ id: "save-chart-image", label: "Save" }, { id: "share-to-community", label: "Share" }] },
        { header: "COMMUNITY", items: [{ id: "snapshot-to-community", label: "Post" }] },
      ] as HeaderMenuDef["sections"],
    };
    expect(withoutCommunityRows(def)).toEqual({ width: 200, sections: [{ header: "PICTURE", items: [{ id: "save-chart-image", label: "Save" }] }] });
  });
});
