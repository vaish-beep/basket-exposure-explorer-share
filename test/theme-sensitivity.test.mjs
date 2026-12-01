import test from "node:test";
import assert from "node:assert/strict";
import { alignLevels, reading, themeFactor, themeSensitivity } from "../public/theme-engine.js";
import { graphThemes } from "../public/theme-view.js";
import { themeCompanies, themeInput } from "../theme-graph.mjs";

// Deterministic normal-ish noise.
function noise(seed) {
  let s = seed;
  return () => {
    let total = 0;
    for (let k = 0; k < 6; k++) { s = (s * 1664525 + 1013904223) % 4294967296; total += s / 4294967296; }
    return total - 3;
  };
}
const levels = moves => moves.reduce((path, r) => [...path, path.at(-1) * (1 + r)], [100]);

function world() {
  const n = 270, rm = noise(1), rt = noise(2), days = [];
  for (const d = new Date("2025-06-02T00:00Z"); days.length < n + 1; d.setUTCDate(d.getUTCDate() + 1))
    if (d.getUTCDay() % 6) days.push(d.toISOString().slice(0, 10));
  const market = [...Array(n)].map(() => 0.01 * rm()), shock = [...Array(n)].map(() => 0.012 * rt());
  const stock = (beta, themeBeta, seed) => {
    const e = noise(seed);
    return levels(market.map((m, i) => beta * m + themeBeta * shock[i] + 0.004 * e()));
  };
  // Theme members carry a 0.6 market beta plus the theme shock.
  const members = [...Array(6)].map((_, k) => ({ tag: "m" + k + "_nasd", label: "M" + k + "@NASD", name: "Member " + k, rank: k + 2, price: stock(0.6, 1, 10 + k) }));
  const panel = {
    days, asOf: days.at(-1), market: levels(market),
    assets: [
      { label: "AAA", tag: "aaa_nasd", price: stock(1.1, 1.5, 3) },
      { label: "BBB", tag: "bbb_nyse", price: stock(0.9, 0, 4) },
    ],
  };
  // AAA is also the theme's top-ranked company; it must not enter the factor.
  const constituents = [{ tag: "aaa_nasd", label: "AAA@NASD", name: "Triple A", rank: 1, price: panel.assets[0].price }, ...members];
  return { panel, constituents };
}
const near = (a, b, tol) => assert.ok(Math.abs(a - b) < tol, a + " vs " + b);
const book = { stocks: [{ label: "AAA", weight: 0.5 }, { label: "BBB", weight: 0.3 }], cash: 0.2, nav: 100000 };

test("theme betas recover each holding's sensitivity beyond the market and reconcile to the basket", () => {
  const { panel, constituents } = world();
  const fit = themeSensitivity(book, panel, { constituents, links: [{ ref: "entity:aaa_nasd", rank: 1 }] });
  assert.equal(fit.n, 252);
  const [a, b] = fit.rows;
  // The factor averages six members, so its idiosyncratic part is small; the true betas are 1.5 and 0.
  near(a.reading, 1.5, 0.15); near(b.reading, 0, 0.15);
  near(fit.value, 0.5 * a.reading + 0.3 * b.reading, 1e-12);
  assert.equal(a.key, "confirmed"); assert.ok(a.t > 10);
  assert.equal(b.rank, null); assert.notEqual(b.key, "hidden");
  near(fit.linkedWeight, 0.5, 1e-12);
  near(fit.factorMarketBeta, 0.6, 0.15);
  assert.ok(fit.partialR2 > 0.5 && fit.partialR2 <= 1);
  assert.equal(fit.factor.members.find(m => m.tag === "aaa_nasd").status, "in_basket");
  assert.equal(fit.factor.used, 6);
});

test("thin histories leave the factor, and too few companies stop the estimate", () => {
  const { panel, constituents } = world();
  for (const m of constituents.slice(1, 5)) m.price = m.price.map((v, i) => i % 3 ? v : null);
  const fit = themeSensitivity(book, panel, { constituents, links: [] });
  assert.equal(fit.factor.used, 2);
  assert.equal(fit.value, null);
  assert.match(fit.reason, /Only 2 theme companies/);
  near(fit.linkedWeight, 0, 1e-12);
  const factor = themeFactor(panel.days, constituents.slice(5), new Set());
  assert.equal(factor.need, 3);
  assert.ok(factor.returns.every(r => r === null));
});

test("a cash-only basket has zero theme beta and missing basket data asks for prices", () => {
  const { panel, constituents } = world();
  assert.equal(themeSensitivity({ stocks: [], cash: 1 }, panel, { constituents }).value, 0);
  assert.match(themeSensitivity(book, undefined, { constituents }).reason, /Load market data/);
});

test("reading separates confirmed, unpriced and hidden exposures", () => {
  assert.equal(reading(3, { reading: 0.8, se: 0.2 }).key, "confirmed");
  assert.equal(reading(3, { reading: 0.1, se: 0.2 }).key, "unpriced");
  assert.equal(reading(null, { reading: 0.9, se: 0.3 }).key, "hidden");
  assert.equal(reading(null, { reading: -0.9, se: 0.3 }).text, "Not linked, moves against the theme");
  assert.equal(reading(null, undefined).key, "none");
});

test("theme panels align by date and graph responses become unique priced listings", () => {
  assert.deepEqual(alignLevels(["d1", "d2", "d3"], ["d2", "d3", "d4"], [5, 6, 7]), [null, 5, 6]);
  const companies = themeCompanies({ relationships: [
    { rank: 1, target: { ref: "entity:nvda_nasd", label: "NVIDIA", ticker: "nvda", exchange: "nasd" } },
    { rank: 2, target: { ref: "entity:nvda_nasd", label: "NVIDIA" } },
    { rank: 3, target: { ref: "theme:not-a-company" } },
    { rank: 4, target: { ref: "entity:xyz_lse", label: "XYZ" } },
  ] });
  assert.deepEqual(companies.map(c => [c.tag, c.label, c.rank]), [["nvda_nasd", "NVDA@NASD", 1], ["xyz_lse", "xyz_lse", 4]]);
  assert.deepEqual(themeInput({ ref: "theme:cc0bb4ab-ed23-4098-8feb-6e28e770db45" }), { ref: "theme:cc0bb4ab-ed23-4098-8feb-6e28e770db45" });
  assert.deepEqual(themeInput({ query: "  Cloud computing " }), { query: "Cloud computing", kind: "theme" });
  for (const bad of [{ ref: "theme:robots" }, { query: "x" }, {}, null]) assert.throws(() => themeInput(bad));
});

test("graph theme suggestions keep theme refs and fall back to labels", () => {
  const graph = { exposures: [
    { key: "theme|theme:cc0bb4ab-ed23-4098-8feb-6e28e770db45", type: "theme", label: "AI", coveredWeight: 0.6, members: [{ ticker: "NVDA" }] },
    { key: "country|entity:us", type: "country", label: "United States", coveredWeight: 1, members: [] },
    { key: "macro_theme|macro:rates", type: "macro_theme", label: "Interest rates", coveredWeight: 0.4, members: [{ ticker: "JPM" }] },
  ] };
  assert.deepEqual(graphThemes(graph).map(t => [t.label, t.theme]), [
    ["AI", { ref: "theme:cc0bb4ab-ed23-4098-8feb-6e28e770db45" }], ["Interest rates", { query: "Interest rates" }]]);
});
