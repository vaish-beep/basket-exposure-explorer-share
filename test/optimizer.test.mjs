import test from "node:test";
import assert from "node:assert/strict";
import {
  blackLitterman,
  cholesky,
  efficientFrontier,
  exposureRange,
  exposures,
  factorModel,
  factorTarget,
  jamesStein,
  ledoitWolf,
  meanVariance,
  minCVaR,
  optimizerInputs,
  portfolioMoments,
  riskContributions,
  scenarioReturns,
  solveQP,
  tailLoss,
} from "../public/optimizer-engine.js";
import { lossStats } from "../public/risk-engine.js";

const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, a + " vs " + b);
const row = (idx, val) => ({ idx: Int32Array.from(idx), val: Float64Array.from(val) });
function rng(seed) {
  let s = seed >>> 0;
  const u = () => ((s = (s * 1664525 + 1013904223) >>> 0) + 0.5) / 4294967296;
  return () => Math.sqrt(-2 * Math.log(u())) * Math.cos(2 * Math.PI * u());
}
const two = (w0 = [0.5, 0.5]) => ({ n: 2, w0: Float64Array.from(w0), equity: w0[0] + w0[1] });

test("interior-point QP solves an equality-constrained least-squares problem", () => {
  // min (x−1)² + (y−2)²  s.t. x + y = 1, x, y ≥ 0  →  (0, 1)
  const r = solveQP({
    nHead: 2,
    P: [Float64Array.of(2, 0), Float64Array.of(0, 2)],
    q: Float64Array.of(-2, -4),
    A: [Float64Array.of(1, 1)],
    b: [1],
    G: [row([0], [-1]), row([1], [-1])],
    h: Float64Array.of(0, 0),
  });
  assert.equal(r.status, "optimal");
  // degenerate optimum (zero multiplier on an active bound): interior point converges to ~1e-5
  close(r.x[0], 0, 1e-4);
  close(r.x[1], 1, 1e-4);
});

test("interior-point QP solves a linear program and reports infeasibility", () => {
  const lp = solveQP({ nHead: 2, q: Float64Array.of(-1, -1), G: [row([0], [1]), row([1], [1]), row([0], [-1]), row([1], [-1])], h: Float64Array.of(1, 2, 0, 0) });
  assert.equal(lp.status, "optimal");
  close(lp.x[0], 1);
  close(lp.x[1], 2);
  const bad = solveQP({ nHead: 1, q: Float64Array.of(1), G: [row([0], [1]), row([0], [-1])], h: Float64Array.of(-1, 0) });
  assert.notEqual(bad.status, "optimal");
});

const sigma = [Float64Array.of(0.04, 0.006), Float64Array.of(0.006, 0.09)];

test("minimum variance matches the closed form Σ⁻¹1 / 1ᵀΣ⁻¹1", () => {
  const out = meanVariance(two(), sigma, null);
  close(out.weights[0], 0.084 / 0.118, 1e-6);
  close(out.weights[1], 0.034 / 0.118, 1e-6);
});

test("weight caps and the turnover limit bind", () => {
  close(meanVariance(two(), sigma, null, { maxWeight: 0.6 }).weights[0], 0.6);
  // one-way limit: buy at most 10% of the basket (and sell the same)
  const slow = meanVariance(two(), sigma, null, { turnover: 0.1 });
  close(slow.weights[0], 0.6);
  close(slow.weights[1], 0.4);
  assert.ok(meanVariance(two(), sigma, null, { maxWeight: 0.4 }).issue);
});

test("cash is preserved: the equity sleeve keeps its starting total", () => {
  const out = meanVariance(two([0.3, 0.5]), sigma, null);
  close(out.weights[0] + out.weights[1], 0.8, 1e-9);
});

test("higher risk aversion lowers volatility along the frontier", () => {
  const mu = Float64Array.of(0.05, 0.12);
  const frontier = efficientFrontier(two(), sigma, mu);
  for (let i = 1; i < frontier.length; i++) assert.ok(frontier[i].vol <= frontier[i - 1].vol + 1e-9);
  const minVar = portfolioMoments(meanVariance(two(), sigma, null).weights, sigma).vol;
  close(frontier.at(-1).vol, minVar, 5e-3);
});

test("minimum CVaR equals a brute-force search over the expected shortfall", () => {
  const g = rng(11),
    scenarios = Array.from({ length: 200 }, () => Float64Array.of(0.02 * g() + 0.001, 0.04 * g() - 0.01 * Math.max(0, -g())));
  const out = minCVaR(two(), scenarios, 0.95);
  let best = Infinity;
  for (let a = 0; a <= 1000; a++) {
    const w = Float64Array.of(a / 1000, 1 - a / 1000);
    best = Math.min(best, tailLoss(w, scenarios, 0.95).es);
  }
  close(tailLoss(out.weights, scenarios, 0.95).es, best, 2e-5);
  close(out.cvar, lossStats(scenarios.map((R) => R[0] * out.weights[0] + R[1] * out.weights[1]), 0.95).es, 1e-6);
});

test("Ledoit-Wolf returns a symmetric positive-definite blend with intensity in [0, 1]", () => {
  const g = rng(3),
    rows = Array.from({ length: 252 }, () => {
      const m = g();
      return [0.01 * (m + g()), 0.01 * (m + g()), 0.012 * g(), 0.008 * (m + 0.5 * g())];
    });
  const lw = ledoitWolf(rows);
  assert.ok(lw.shrinkage >= 0 && lw.shrinkage <= 1);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) close(lw.sigma[i][j], lw.sigma[j][i], 1e-15);
  assert.doesNotThrow(() => cholesky(lw.sigma));
  const js = jamesStein(rows);
  assert.ok(js.intensity >= 0 && js.intensity <= 1);
});

test("Black-Litterman returns the prior without views and moves to a confident view", () => {
  const w0 = Float64Array.of(0.5, 0.5),
    none = blackLitterman(sigma, w0, []);
  close(none.mu[0], 2.5 * (0.04 * 0.5 + 0.006 * 0.5));
  const sure = blackLitterman(sigma, w0, [{ index: 1, value: 0.2, confidence: 0.99 }]);
  assert.ok(Math.abs(sure.mu[1] - 0.2) < 0.01);
  assert.ok(sure.mu[0] > none.mu[0]); // correlated asset is pulled up with the view
});

function panelFixture() {
  const g = rng(5),
    days = [],
    day = new Date("2024-01-02T00:00:00Z");
  while (days.length < 300) {
    if (day.getUTCDay() > 0 && day.getUTCDay() < 6) days.push(day.toISOString().slice(0, 10));
    day.setUTCDate(day.getUTCDate() + 1);
  }
  const mkt = [100],
    fac = [100],
    a = [100],
    b = [100],
    c = [100];
  for (let i = 1; i < days.length; i++) {
    const m = 0.01 * g(),
      f = 0.01 * g();
    mkt.push(mkt.at(-1) * (1 + m));
    fac.push(fac.at(-1) * (1 + f));
    a.push(a.at(-1) * (1 + 1.2 * m + 0.8 * f + 0.004 * g()));
    b.push(b.at(-1) * (1 + 0.9 * m - 0.2 * f + 0.004 * g()));
    c.push(c.at(-1) * (1 + 1.0 * m + 0.1 * f + 0.004 * g()));
  }
  const asset = (label, price) => ({ label, price, total_return: price });
  return {
    panel: { days, asOf: days.at(-1), market: mkt, assets: [asset("AAA", a), asset("BBB", b), asset("CCC", c)] },
    factor: { id: "theme", label: "Theme", returns: (i) => fac[i] / fac[i - 1] - 1 },
  };
}
const book = { cash: 0.1, nav: 1e6, stocks: [{ label: "AAA", weight: 0.3 }, { label: "BBB", weight: 0.3 }, { label: "CCC", weight: 0.3 }] };

test("joint factor regression recovers betas and the factor optimizer hits a target band", () => {
  const { panel, factor } = panelFixture();
  const inputs = optimizerInputs(panel, book, 252);
  assert.equal(inputs.issue, undefined);
  const model = factorModel(inputs, panel, [factor]);
  // factor betas are unchanged by market-adjusting the factor (Frisch-Waugh-Lovell)
  close(model.beta[0][1], 0.8, 0.05);
  close(model.beta[1][1], -0.2, 0.05);
  // the market beta equals the plain one-factor market beta once other factors are market-adjusted
  const plain = factorModel(inputs, panel, []);
  inputs.labels.forEach((_, i) => close(model.beta[i][0], plain.beta[i][0], 1e-9));
  const before = exposures(inputs.w0, model)[1].value;
  const out = factorTarget(inputs, model, [{ factor: 1, lo: -0.05, hi: 0.05 }], { maxWeight: 0.8 });
  const after = exposures(out.weights, model)[1].value;
  assert.ok(before > 0.15);
  assert.ok(after <= 0.05 + 1e-6 && after >= -0.05 - 1e-6);
  close(out.weights.reduce((s, v) => s + v, 0), 0.9, 1e-9);
  // the reachable range brackets the current exposure
  const range = exposureRange(inputs, Float64Array.from(model.shrunk, (b) => b[1]), { maxWeight: 0.8 });
  assert.ok(range.lo <= before && before <= range.hi && range.lo < -0.05);
  // no binding target → no change
  const same = factorTarget(inputs, model, [{ factor: 0, lo: -5, hi: 5 }]);
  inputs.w0.forEach((v, i) => close(same.weights[i], v, 1e-5));
});

test("historical windows feed min-CVaR and risk contributions sum to one", () => {
  const { panel } = panelFixture();
  const inputs = optimizerInputs(panel, book, 252);
  const scenarios = scenarioReturns(inputs.sample, 5);
  assert.equal(scenarios.length, inputs.T - 4);
  const out = minCVaR(inputs, scenarios, 0.95, { maxWeight: 0.6 });
  assert.ok(tailLoss(out.weights, scenarios, 0.95).es <= tailLoss(inputs.w0, scenarios, 0.95).es + 1e-9);
  const lw = ledoitWolf(inputs.sample.rows.map((r) => r.r));
  close(riskContributions(out.weights, lw.sigma).reduce((s, v) => s + v, 0), 1, 1e-9);
});

test("with a Black-Litterman prior at the same risk aversion and no views, mean-variance keeps the current basket", () => {
  const w0 = Float64Array.of(0.3, 0.6);
  const mu = blackLitterman(sigma, w0, [], { delta: 2 * 5 }).mu;
  const out = meanVariance(two([0.3, 0.6]), sigma, mu, { riskAversion: 5 });
  close(out.weights[0], 0.3, 1e-5);
  close(out.weights[1], 0.6, 1e-5);
});
