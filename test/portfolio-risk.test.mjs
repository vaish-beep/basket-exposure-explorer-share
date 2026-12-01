import test from "node:test";
import assert from "node:assert/strict";
import {
  benchmarkHistory,
  firstEventClose,
  historicalLoss,
  inspectScenario,
  lossStats,
  matchPeer,
  oneDayStress,
  profile,
  replay,
  riskMetrics,
  riskSample,
  simulate,
  stockFor,
} from "../public/risk-engine.js";
import { compareLink, projectGraph, valueBook } from "../public/portfolio.js";
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, a + " vs " + b);
function prices(returns) {
  const levels = [100];
  for (const r of returns) levels.push(levels.at(-1) * (1 + r));
  return levels;
}
function fixture() {
  const day = new Date("2024-01-02T00:00:00Z"),
    days = [];
  while (days.length < 330) {
    if (day.getUTCDay() > 0 && day.getUTCDay() < 6) days.push(day.toISOString().slice(0, 10));
    day.setUTCDate(day.getUTCDate() + 1);
  }
  const r = days.slice(1).map((_, i) => [-0.041, 0.013, 0.024, -0.01, 0.03][i % 5]),
    p = prices(r);
  const asset = (label) => ({
    label,
    tag: label.toLowerCase(),
    exchange: "NASD",
    price: [...p],
    total_return: [...p],
    volume: p.map(() => 200),
    number_of_shares: p.map(() => 20000),
    market_cap: p.map(() => 1e9),
  });
  return { days, asOf: days.at(-1), market: [...p], assets: [asset("AAA"), asset("BBB")] };
}
test("USD amounts, shares and cash use a common NAV and priced-close date", () => {
  const p = fixture(),
    entries = [
      { ticker: "AAA", weight: "60" },
      { ticker: "BBB", weight: "30" },
    ];
  const b = valueBook(entries, "dollars", "10", p);
  near(b.nav, 100);
  near(b.cash, 0.1);
  near(b.stocks[0].weight, 0.6);
  const pct = valueBook(entries, "weight", "10", p);
  near(pct.stocks[0].weight, 0.6);
  const shares = valueBook(
    entries.map((e) => ({ ...e, weight: String(+e.weight / p.assets[0].price.at(-1)) })),
    "shares",
    "10",
    p,
  );
  near(shares.nav, 100);
  near(shares.stocks[0].weight, 0.6);
  assert.equal(valueBook([], "dollars", "100", p).cash, 1);
  assert.ok(valueBook(entries, "weight", "100", p).issue);
  p.assets[1].price[p.days.length - 1] = null;
  assert.ok(valueBook(entries, "shares", "10", p).issue);
  assert.ok(
    valueBook(
      [
        { ticker: "AAA", weight: "1" },
        { ticker: "AAA@NASD", weight: "1" },
      ],
      "dollars",
      "0",
      p,
    ).issue,
  );
});
test("overlap uses full linked positions, explicit cash and uncovered holdings", () => {
  const hs = ["AAA", "BBB", "CCC"].map((label) => ({
    label,
    ticker: label,
    ref: "entity:" + label,
    status: "ok",
  }));
  const group = (label, idx) => ({
    label,
    key: label,
    type: "theme",
    members: idx.map((i) => ({ ticker: hs[i].ticker, holdingRef: hs[i].ref, rank: 1 })),
  });
  const raw = { holdings: hs, exposures: [group("China", [0, 2]), group("AI", [1, 2])] };
  const entries = hs.map((h) => ({ ticker: h.label, weight: "10000" }));
  const initial = projectGraph(raw, valueBook(entries, "dollars", 0));
  initial.exposures.forEach((g) => near(g.coveredWeight, 2 / 3));
  entries[2].weight = "8500";
  const trim = projectGraph(raw, valueBook(entries, "dollars", 1500));
  trim.exposures.forEach((g) => near(g.coveredWeight, 2 / 3 - 0.05));
  entries.push({ ticker: "NEW", weight: "30000" });
  const extra = projectGraph(raw, valueBook(entries, "dollars", 1500));
  near(extra.holdings.at(-1).weight, 0.5);
  near(extra.exposures[0].coveredWeight, 18500 / 60000);
  near(extra.cash, 0.025);
});
test("shared-stock correlations, conditional crashes, beta, and cash scaling", () => {
  const p = fixture(),
    b = [
      { label: "AAA", weight: 0.5 },
      { label: "BBB", weight: 0.5 },
    ],
    s = riskSample(p, b),
    m = riskMetrics(s, 0.03);
  near(m.pairs[0][1].correlation, 1);
  assert.equal(m.pairs[0][1].both, m.pairs[0][1].firstDown);
  assert.ok(m.pairs[0][1].both > 0);
  near(m.beta, 1);
  const half = riskSample(
    p,
    b.map((x) => ({ ...x, weight: x.weight / 2 })),
  );
  near(riskMetrics(half).volatility, m.volatility / 2);
  near(historicalLoss(half, 1, 0.95).stats.var, historicalLoss(s, 1, 0.95).stats.var / 2);
  p.assets[0].price[p.days.length - 12] = null;
  const gap = riskSample(p, b);
  assert.equal(gap.rows.length, s.rows.length - 2);
  assert.equal(riskMetrics(gap).drawdown, null);
  assert.equal(historicalLoss(gap, 5, 0.95).count, historicalLoss(s, 5, 0.95).count - 6);
});
test("benchmark performance compounds identical sessions and reconciles stock and cash contributions", () => {
  const panel = {
    days: ["2026-11-10", "2026-11-11", "2026-11-12"],
    market: prices([0.02, -0.01]),
    assets: [
      { label: "AAA", price: prices([0.1, -0.2]) },
      { label: "BBB", price: prices([-0.05, 0.1]) },
    ],
  };
  const book = valueBook(
    [
      { ticker: "AAA", weight: "600" },
      { ticker: "BBB", weight: "300" },
    ],
    "dollars",
    "100",
    panel,
  );
  const r = benchmarkHistory(panel, book, 2);
  near(r.basketReturn, 1.045 * 0.91 - 1);
  near(r.marketReturn, 1.02 * 0.99 - 1);
  near(r.gap, r.basketReturn - r.marketReturn);
  near(
    r.drivers.reduce((a, s) => a + s.gap, 0),
    r.gap,
  );
  near(r.drivers[0].gap, 0.6 * (0.1 + 1.045 * -0.2 - r.marketReturn));
  near(r.drivers[2].gap, -0.1 * r.marketReturn);
  near(r.beta, (0.045 + 0.09) / (0.02 + 0.01));
  near(r.path[0].basket, 1);
  near(r.path.at(-1).basket, 1 + r.basketReturn);
  const cash = benchmarkHistory(panel, valueBook([], "dollars", "100", panel), 2);
  near(cash.basketReturn, 0);
  near(cash.beta, 0);
  near(cash.gap, -r.marketReturn);
  panel.assets[0].price[1] = null;
  const gap = benchmarkHistory(panel, book, 2);
  assert.match(gap.issue, /AAA/);
  assert.equal(gap.basketReturn, undefined);
  assert.ok(gap.path.every((p) => p.basket === undefined));
  near(gap.marketReturn, r.marketReturn);
  assert.equal(benchmarkHistory(panel, book, 3).path.length, 0);
  panel.market[1] = null;
  assert.equal(benchmarkHistory(panel, book, 2).path.length, 0);
});

test("Monte Carlo preserves dependence, is reproducible, and matches explicit loss tail conventions", () => {
  const p = fixture(),
    s = riskSample(p, [
      { label: "AAA", weight: 0.6 },
      { label: "BBB", weight: 0.4 },
    ]);
  const a = simulate(s, { horizon: 20, confidence: 0.95, paths: 500, seed: 31 });
  assert.deepEqual(a, simulate(s, { horizon: 20, confidence: 0.95, paths: 500, seed: 31 }));
  near(a.stats.var, a.stocks[0].var);
  near(a.benchmark.stats.var, a.stats.var);
  near(a.benchmark.stats.es, a.stats.es);
  assert.equal(a.benchmark.ahead, 0);
  assert.equal(a.benchmark.tied, a.paths);
  a.bands.forEach((b, i) => near(a.benchmark.median[i], b[1]));
  near(a.stocks[0].es, a.stocks[1].es);
  assert.notDeepEqual(
    a.bands,
    simulate(s, { horizon: 20, confidence: 0.95, paths: 500, seed: 32 }).bands,
  );
  const outcomes = Array.from({ length: 40 }, (_, i) => -i / 100);
  const loss = lossStats(outcomes, 0.95);
  near(loss.var, 0.37);
  near(loss.es, 0.385);
  assert.equal(lossStats(outcomes, 0.99), null);
  const gaps = { ...s, rows: s.rows.filter((_, i) => !(i % 2)) };
  assert.equal(simulate(gaps, { horizon: 5, confidence: 0.95, paths: 100 }), null);
});
test("recorded draws reproduce VaR, expected shortfall and holding impacts for basket and stock paths", () => {
  const p = fixture();
  p.assets[1].price = prices(p.days.slice(1).map((_, i) => 0.024 * Math.cos(i * 0.67)));
  p.assets[1].price[260] = null;
  const sample = riskSample(p, [
    { label: "AAA", weight: 0.5 },
    { label: "BBB", weight: 0.3 },
  ]);
  for (const horizon of [1, 5, 20]) {
    for (const assetIndex of [-1, 1]) {
      const sim = simulate(sample, { horizon, assetIndex, paths: 120, confidence: 0.95, seed: 31 });
      const values = [];
      const counted = new Map();
      const traces = Array.from({ length: sim.paths }, (_, index) =>
        inspectScenario(sample, sim, index),
      );
      for (const path of traces) {
        values.push(path.return);
        near(path.blocks.reduce((wealth, b) => wealth * (1 + b.return), 1) - 1, path.return);
        near(
          assetIndex === -1
            ? path.contributions.reduce((a, b) => a + b, 0)
            : path.stockReturns[assetIndex],
          path.return,
        );
        assert.equal(path.blocks.length, Math.ceil(horizon / 5));
        for (const b of path.blocks) {
          const first = p.days.indexOf(b.from),
            last = p.days.indexOf(b.to);
          assert.equal(last - first + 1, b.length);
          assert.ok(last < 260 || first > 261, "blocks must skip missing single-session returns");
          counted.set(b.from, (counted.get(b.from) || 0) + 1);
        }
      }
      for (const { blocks } of traces)
        for (const b of blocks) {
          assert.equal(b.timesDrawn, counted.get(b.from));
          assert.equal(b.draws, sim.paths * Math.ceil(horizon / 5));
        }
      const displayed = assetIndex === -1 ? sim.stats : sim.stocks[assetIndex];
      assert.deepEqual(
        lossStats(
          traces.map((path) => path.marketReturn),
          0.95,
        ),
        sim.benchmark.stats,
      );
      assert.equal(
        sim.benchmark.ahead,
        traces.filter((path) => path.return - path.marketReturn > 1e-12).length,
      );
      for (const path of traces)
        near(path.blocks.reduce((b, block) => b * (1 + block.marketReturn), 1) - 1, path.marketReturn);
      assert.deepEqual(lossStats(values, 0.95), displayed);
      near(Math.max(0, -values[sim.sampling.varPath]), displayed.var);
      near(values[sim.sampling.worstPath], Math.min(...values));
      assert.equal(inspectScenario(sample, sim, 120), null);
    }
  }
});

test("custom one-day shocks use current position values and leave cash and other positions at zero", () => {
  const book = valueBook(
    [
      { ticker: "AAA", weight: "60000" },
      { ticker: "BBB", weight: "30000" },
    ],
    "dollars",
    "10000",
  );
  const changes = new Map([
    ["AAA", -10],
    ["BBB", -20],
  ]);
  const stress = oneDayStress(book.stocks, changes);
  assert.equal(stress.gap, undefined);
  near(oneDayStress(book.stocks, changes, -5).gap, -0.07);
  near(oneDayStress(book.stocks, changes, 0).gap, stress.return);
  assert.ok(oneDayStress(book.stocks, changes, -101).indexIssue);
  near(oneDayStress(book.stocks, changes, -101).return, stress.return);
  near(stress.return * book.nav, -12000);
  near(stress.impacts[0].contribution * book.nav, -6000);
  near(oneDayStress(book.stocks, new Map([["AAA", 10]])).return, 0.06);
  near(oneDayStress(book.stocks, new Map([["BBB", -100]])).return, -0.3);
  assert.ok(oneDayStress(book.stocks, new Map([["BBB", -101]])).issue);
  assert.ok(oneDayStress(book.stocks, new Map([["AAA", NaN]])).issue);
  assert.equal(oneDayStress([], changes).return, 0);
});

test("after-close earnings start on the next session and holding contributions reconcile", () => {
  const p = fixture(),
    date = p.days[210],
    t = firstEventClose(p.days, date + "T16:30:00-04:00");
  assert.equal(t, 211);
  const b = [
    { label: "AAA", weight: 0.6 },
    { label: "BBB", weight: 0.3 },
  ];
  const event = replay(p, b, t, 5);
  const vals = p.assets[0].total_return;
  let wealth = 1;
  for (let i = t; i < t + 5; i++) wealth *= 1 + 0.9 * (vals[i] / vals[i - 1] - 1);
  near(event.basket, wealth - 1);
  near(
    event.stocks.reduce((a, x) => a + x.contribution, 0),
    event.basket,
  );
  assert.ok(replay(p, b, p.days.length - 2, 5).issue);
  p.assets[0].total_return[t] = null;
  assert.ok(replay(p, b, t, 1).issue);
});
test("peer screening and raw measures use data available at the scoring date", () => {
  const p = fixture(),
    [a, b] = p.assets,
    start = 200;
  assert.equal(matchPeer(p, a, b, start).gap, 0);
  b.market_cap[start - 1] = 4e9;
  assert.ok(matchPeer(p, a, b, start).issue);
  b.market_cap[start - 1] = 1e9;
  b.market_cap[start] = 8e9;
  assert.equal(matchPeer(p, a, b, start).gap, 0);
  assert.ok(matchPeer(p, a, a, start).issue);
  const f = profile(p, a);
  near(f.turnover, 0.01);
  assert.equal(f.cap, 1e9);
  near(
    f.momentum,
    a.total_return[p.days.indexOf(f.momentumTo)] / a.total_return[p.days.indexOf(f.momentumFrom)] - 1,
  );
  assert.ok(f.momentumTo < p.asOf);
  assert.equal(profile(p, a, 5).momentum, null);
  assert.equal(
    stockFor(
      {
        ...p,
        assets: [
          { ...a, label: "AAA@NASD" },
          { ...b, label: "AAA@NYSE", exchange: "NYSE" },
        ],
      },
      "AAA",
    ),
    undefined,
  );
});
test("snapshot price drift, edits, graph membership and coverage add to the measured change", () => {
  const make = (w, prices, ids, dt) => ({
    cash: 1 - w.reduce((x, y) => x + y, 0),
    priceDate: dt,
    stocks: w.map((weight, j) => ({
      label: ["AAA", "BBB"][j],
      key: ["a", "b"][j],
      price: prices[j],
      weight,
      graphStatus: "ok",
    })),
    links: [{ key: "china", members: ids.map((id) => ({ id })) }],
  });
  const old = make([0.5, 0.5], [100, 100], ["a"], "2025-01-02");
  const next = make([0.6, 0.3], [120, 100], ["a", "b"], "2025-01-03");
  let diff = compareLink(old, next, "china");
  near(diff.before, 0.5);
  near(diff.after, 0.9);
  near(diff.drift, 0.6 / 1.1 - 0.5);
  near(diff.drift + diff.edits + diff.graph + diff.coverage, diff.delta);
  near(diff.graph, 0.3);
  next.stocks[1].graphStatus = "partial";
  diff = compareLink(old, next, "china");
  near(diff.graph, 0);
  near(diff.coverage, 0.3);
  next.stocks[1].price = null;
  assert.equal(compareLink(old, next, "china").drift, null);
  next.quotes = { b: 100 };
  assert.ok(Number.isFinite(compareLink(old, next, "china").drift));
});
