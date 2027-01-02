import { describe, expect, it } from "vitest";
import production from "../../../../node_modules/lightweight-charts/dist/lightweight-charts.production.mjs?raw";
import development from "../../../../node_modules/lightweight-charts/dist/lightweight-charts.development.mjs?raw";
import renderer from "../../../../node_modules/lightweight-charts-indicators/dist/render.mjs?raw";
import { chart, eachBar, executeScript, indicator, polyline } from "oakscriptjs/script";

// scripts/patch-libraries.mjs (postinstall): ending a price-axis drag that never started leaves a chart drag's
// price-range snapshot alone (else every later chart drag throws "Value is null").
describe("chart library fix", () => {
  it("is in the release build", () => {
    expect(production).toContain("f_(){this.qe()||this.Fo()||null===this.Po||(this.Po=null,this.co=null)}");
  });

  it("is in the development build", () => {
    expect(development).toMatch(/_internal_endScale\(\) \{[^}]*\}\s*if \(this\._private__scaleStartPoint === null\) \{\s*return;/);
  });
});

// scripts/patch-libraries.mjs: a polyline's point can sit half-way between two bars (a step centred on its bar).
describe("script polylines between bars", () => {
  const bars = [100, 200, 300].map((time) => ({ time, open: 1, high: 2, low: 0, close: 1, volume: 0 }));

  it("gives a half bar index the time of the bar before it, also after the last bar", () => {
    const run = executeScript(() => {
      indicator("Steps", { overlay: true });
      eachBar((bar) => {
        if (bar.i === bar.n - 1) polyline.new([-0.5, 0, 0.5, 2.5, 3.5, 1.25].map((index) => chart.point.from_index(index, 7)));
      });
    }, bars);

    expect(run.result.polylines?.[0].points).toEqual([
      { time: 100, price: 7 },
      { time: 100, price: 7, half: true },
      { time: 300, price: 7, half: true },
      { time: 400, price: 7, half: true },
    ]);
  });

  it("is drawn half a bar further right", () => {
    expect(renderer).toContain("pts.push([p.half ? x + halfBar : x, y]);");
  });
});
