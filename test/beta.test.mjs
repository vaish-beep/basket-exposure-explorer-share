import test from "node:test";
import assert from "node:assert/strict";
import { marketBeta, resolveBetaHolding } from "../beta.mjs";
import { parseBasket } from "../basket.mjs";

const end = new Date("2026-10-01T13:00:00Z");
const xs = Array.from({ length: 126 }, (_, i) => [-0.012, 0.008, -0.005, 0.018, 0.003][i % 5]);
const dates = [];
for (let time = Date.UTC(2026, 0, 5); dates.length <= xs.length; time += 86400000) {
  const day = new Date(time);
  if (![0, 6].includes(day.getUTCDay())) dates.push(day.toISOString());
}

function series(returns, currency = "USD") {
  let price = 100;
  return { currency, data: dates.map((index, i) => {
    if (i) price *= 1 + returns[i - 1];
    return { index, value: price };
  }) };
}

function example() {
  const holdings = parseBasket("A:3,B:1").map(h => ({ ...h, tag: h.ticker }));
  const data = new Map([
    ["spx", series(xs)], ["A", series(xs.map(x => 1.8 * x + 0.001))],
    ["B", series(xs.map(x => -0.6 * x + 0.002))],
  ]);
  return { holdings, data };
}

function near(actual, expected) { assert.ok(Math.abs(actual - expected) < 1e-10); }

test("constant-weight portfolio slope includes signed contributions and is independent of intercepts", () => {
  const { holdings, data } = example();
  const result = marketBeta(holdings, data, "6M", end);
  assert.equal(result.observations, 126);
  assert.equal(result.issue, null);
  near(result.rows[0].beta, 1.8);
  near(result.rows[1].contribution, -0.15);
  near(result.beta, 1.2);
  data.set("A", data.get("spx"));
  near(marketBeta([{ ...holdings[0], weight: 1 }], data, "6M", end).beta, 1);
});

test("all regressions use identical one-session intervals around stock and index gaps", () => {
  const { holdings, data } = example();
  data.get("A").data.splice(30, 1);
  data.get("spx").data[55].value = null;
  data.get("B").data.push({ ...data.get("B").data[70], value: 0 });
  const result = marketBeta(holdings, data, "6M", end);
  assert.equal(result.observations, 120);
  near(result.beta, 1.2);
});

test("missing listings, currency mismatches, and thin shared history withhold the whole-basket beta", () => {
  const { holdings, data } = example();
  data.delete("B");
  assert.equal(marketBeta(holdings, data, "6M", end).beta, null);
  data.set("B", series(xs, "GBP"));
  assert.match(marketBeta(holdings, data, "6M", end).rows[1].issue, /GBP/);
  data.set("B", series(xs));
  data.get("A").data.splice(10, 15);
  data.get("B").data.splice(40, 15);
  const thin = marketBeta(holdings, data, "6M", end);
  assert.ok(thin.rows.every(row => row.observations >= thin.minimum));
  assert.equal(thin.observations, 94);
  assert.equal(thin.beta, null);
  assert.equal(thin.minimum, 101);
});

test("window ends before the current New York date, irrespective of newer or unordered data", () => {
  const { holdings, data } = example();
  for (const value of data.values()) value.data.reverse();
  const asOf = dates[123].slice(0, 10);
  const result = marketBeta(holdings, data, "6M", new Date(asOf + "T19:00:00Z"));
  assert.equal(result.to, dates[122].slice(0, 10));
  assert.equal(result.observations, 122);
  near(result.beta, 1.2);
});

test("a missing or constant benchmark cannot produce a portfolio beta", () => {
  const { holdings, data } = example();
  data.set("spx", series(xs.map(() => 0)));
  assert.equal(marketBeta(holdings, data, "6M", end).beta, null);
  data.delete("spx");
  assert.match(marketBeta(holdings, data, "6M", end).issue, /S&P 500/);
});

test("ticker resolution accepts a unique exact candidate and preserves genuine listing ambiguity", () => {
  const [stock] = parseBasket("ABC");
  const listing = { ticker: "ABC", ref: "entity:abc_nyse", exchange: "nyse" };
  const other = { ticker: "ABCD", ref: "entity:abcd_nasd", exchange: "nasd" };
  const result = candidates => resolveBetaHolding(stock, { input: "ABC", status: "ambiguous", candidates });
  assert.equal(result([other, listing]).tag, "abc_nyse");
  assert.match(result([listing, { ...listing, exchange: "lse", ref: "entity:abc_lse" }]).issue, /ABC@NYSE or ABC@LSE/);
  assert.ok(resolveBetaHolding(stock, { input: "ABC", status: "resolved", selected: other }).issue);
});
