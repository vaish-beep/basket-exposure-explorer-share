import assert from "node:assert/strict";
import test from "node:test";
import { basketFactors, parseScoreFile } from "../public/morningstar.js";
import { valueBook } from "../public/portfolio.js";

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, a + " vs " + b);
const positions = [{ ticker: "AAA", weight: "60" }, { ticker: "BBB", weight: "20" }];
const select = (results, name) => results.find(r => r.factor.name === name);
function history() {
  const days = [];
  for (let t = Date.parse("2023-01-02"); t <= Date.parse("2025-01-10"); t += 86400000) {
    const d = new Date(t);
    if (d.getUTCDay() % 6 !== 0) days.push(d.toISOString().slice(0, 10));
  }
  // A single level change on June 3 produces both zero and log(1.2) annual returns.
  const levels = days.map(d => d < "2024-06-03" ? 100 : 120);
  const assets = ["AAA", "BBB"].map(label => ({
    label, tag: label.toLowerCase(), exchange: "NASD", price: levels, total_return: levels,
    volume: days.map(() => 200), number_of_shares: days.map(() => 2000), market_cap: days.map(() => 1e9),
  }));
  return { days, assets, asOf: days.at(-1) };
}

test("v1.3 input measures use their own transformations and full-NAV weights", () => {
  const panel = history();
  const book = valueBook(positions, "dollars", "20", panel);
  const report = basketFactors(book, panel, "raw");
  assert.equal(report.length, 11);
  for (const [factor, raw] of [["Momentum", Math.log(1.2)], ["Liquidity", Math.log(0.1)],
      ["Size", -Math.log(1e9)], ["Volatility", Math.log(1.2)]]) {
    const r = select(report, factor);
    near(r.rows[0].value, raw);
    near(r.rows[0].contribution, 0.6 * raw);
    near(r.subtotal, 0.8 * raw);
    near(r.coveredWeight, 0.8);
    near(r.missingWeight, 0);
  }
  assert.equal(select(report, "Financial Health").subtotal, null);
  panel.assets[1].volume[panel.days.length - 1] = null;
  panel.assets[1].total_return = [...panel.assets[1].total_return];
  panel.assets[1].total_return[panel.days.length - 1] = null;
  const partial = basketFactors(book, panel, "raw");
  near(select(partial, "Liquidity").subtotal, 0.6 * Math.log(0.1));
  near(select(partial, "Volatility").missingWeight, 0.2);
  near(select(partial, "Momentum").coveredWeight, 0.8); // The latest close is in the skip window.
  panel.assets[0].volume.fill(0);
  assert.equal(select(basketFactors(book, panel, "raw"), "Liquidity").subtotal, null);
});

test("dated score contributions respond to dollar, relative weight and share edits, including zero and missing scores", () => {
  const panel = history();
  const file = parseScoreFile('\ufeff"as_of","ticker","Momentum","Economic Moat"\r\n2025-01-10,AAA@NASD,1.5,0\r\n2025-01-10,BBB,-.5,\r\n');
  assert.equal(file.asOf, "2025-01-10");
  for (const basis of ["dollars", "weight", "shares"]) {
    const cash = basis === "shares" ? "2400" : "20";
    const book = valueBook(positions, basis, cash, panel);
    const report = basketFactors(book, panel, "scores", file);
    near(select(report, "Momentum").subtotal, 0.6 * 1.5 - 0.2 * 0.5);
    const moat = select(report, "Economic Moat");
    near(moat.subtotal, 0);
    near(moat.coveredWeight, 0.6);
    near(moat.missingWeight, 0.2);
    assert.equal(moat.rows[1].contribution, null);
  }
  const edited = valueBook([{ticker: "AAA", weight: "20"}, {ticker: "BBB", weight: "60"}], "dollars", "20", panel);
  near(select(basketFactors(edited, panel, "scores", file), "Momentum").subtotal, 0);
});

test("score files work without prices for dollar portfolios and never cross qualified exchanges", () => {
  const file = parseScoreFile("ticker,as_of,Size\nAAA@NASD,2025-01-10,1.7\nBBB,2025-01-10,0.2");
  const report = ticker => select(basketFactors(valueBook([{ticker, weight: "80"}], "dollars", "20"), undefined, "scores", file), "Size");
  near(report("AAA@NASD").subtotal, 1.36);
  near(report("BBB").subtotal, 0.16);
  assert.equal(report("AAA@NYSE").subtotal, null);
  assert.equal(report("AAA").subtotal, null);
  assert.equal(report("BBB@LSE").subtotal, null);
  assert.equal(select(basketFactors(valueBook(positions, "dollars", "20"), undefined, "raw", file), "Size").subtotal, null);
});

test("score imports reject mixed dates, impossible dates, ambiguous columns, duplicate listings and invalid values", () => {
  const header = "as_of,ticker,Momentum\n";
  for (const data of [
    header + "2025-01-10,AAA,1\n2025-01-09,BBB,0",
    header + "2025-02-30,AAA,1",
    header + "2025-01-10,AAA,1\n2025-01-10,aaa,0",
    header + "2025-01-10,AAA,NaN",
    header + "2025-01-10,AAA,20%",
    header + "2025-01-10,AAA,",
    "as_of,ticker,Momentum,momentum\n2025-01-10,AAA,1,2",
    "as_of,ticker,Revenue\n2025-01-10,AAA,1",
  ]) assert.throws(() => parseScoreFile(data));
});
