import test from "node:test";
import assert from "node:assert/strict";
import { compareFactors, fixedReference, spxReference } from "../public/risk-engine.js";
import { restoreBenchmarkSelection } from "../public/benchmark-view.js";
import { marketPanel } from "../market-panel.mjs";

const panel = {days:["2026-11-18"], asOf:"2026-11-18", assets:[
  {label:"AAA", tag:"aaa_nasd", exchange:"NASD", market_cap:[Math.exp(10)]},
  {label:"BBB", tag:"bbb_nys", exchange:"NYS", market_cap:[Math.exp(8)]},
]};
const book = (pairs, cash = 0) => ({stocks:pairs.map(([label,weight])=>({label,weight})),cash});
const size = (b,r) => compareFactors(b,r,panel).find(item=>item.factor.name==="Size");
const near = (x,y) => assert.ok(Math.abs(x-y)<1e-9, x+" vs "+y);

test("selectable measures and signed contributions include reference-only holdings and resolved aliases", () => {
  const b=book([["AAA",.8]],.2), r=book([["AAA@NASD",.3],["BBB",.7]]);
  const all=compareFactors(b,r,panel);
  assert.deepEqual(all.map(x=>x.factor.name), ["Momentum","Liquidity","Size","Volatility","Market beta",
    "Downside deviation","Short-term reversal","Analyst target midpoint gap","Analyst target spread"]);
  const s=size(b,r);
  near(s.portfolio.value,-8); near(s.benchmark.value,-8.6);
  near(s.rows.find(x=>x.label==="AAA").contribution,-5);
  near(s.rows.find(x=>x.label==="BBB").contribution,5.6);
  near(s.rows.reduce((n,x)=>n+x.contribution,0),s.gap);
  near(s.portfolio.coverage,.8); assert.equal(s.partial,false);
  const edited=size(book([["AAA",1]]),r); near(edited.benchmark.value,s.benchmark.value); near(edited.gap,-1.4);
  near(size(r,r).gap,0);
});

function yearOfReturns() {
  const days = [];
  for (const d = new Date("2025-01-02T00:00Z"); days.length < 253; d.setUTCDate(d.getUTCDate() + 1))
    if (d.getUTCDay() % 6) days.push(d.toISOString().slice(0, 10));
  function levels(dailyReturn) {
    const path = [100];
    for (let i = 1; i < days.length; i++) path.push(path.at(-1) * (1 + dailyReturn(i)));
    return path;
  }
  const index = i => i % 2 ? -0.01 : 0.01;
  const assets = ["AAA","BBB"].map(label => {
    const a = label === "AAA";
    const price = levels(i => index(i) * (a ? 2 : 0.5));
    return {label, tag: label.toLowerCase(), price,
      total_return: levels(i => a ? (i % 2 ? -0.03 : 0.01) : 0.005),
      ibes_target_price_high: price.map(v => v * (a ? 1.2 : 1.1)),
      ibes_target_price_low: price.map(v => v * (a ? 0.9 : 1.1))};
  });
  return {days, asOf: days.at(-1), market: levels(index), assets};
}

test("each additional measure reconciles to signed holding contributions and reprices after a weight edit", () => {
  const history = yearOfReturns();
  const basket = book([["AAA",0.6],["BBB",0.2]],0.2), reference = book([["AAA",0.3],["BBB",0.7]]);
  const reports = compareFactors(basket, reference, history);
  const edited = compareFactors(book([["AAA",0.5],["BBB",0.3]],0.2), reference, history);
  const expected = {
    "Market beta": [2, 0.5],
    "Downside deviation": [Math.sqrt(252 * 0.03 ** 2 / 2), 0],
    "Short-term reversal": [1 - 1.01 ** 11 * 0.97 ** 10, 1 - 1.005 ** 21],
    "Analyst target midpoint gap": [0.05, 0.10],
    "Analyst target spread": [0.30, 0],
  };
  for (const [name,[a,b]] of Object.entries(expected)) {
    const r = reports.find(r => r.factor.name === name), next = edited.find(r => r.factor.name === name);
    near(r.portfolio.coverage, 0.8); near(r.benchmark.coverage, 1); assert.equal(r.partial, false);
    near(r.rows.find(h => h.label === "AAA").value, a); near(r.rows.find(h => h.label === "BBB").value, b);
    near(r.portfolio.value, 0.6*a + 0.2*b); near(r.benchmark.value, 0.3*a + 0.7*b);
    near(r.gap, 0.3*a - 0.5*b); near(r.gap, r.rows.reduce((total,h) => total + h.contribution, 0));
    near(next.benchmark.value, r.benchmark.value); near(next.gap - r.gap, 0.1*(b-a));
  }
});

test("history gaps, a flat index, and absent or invalid targets affect only the relevant measures", () => {
  const history = yearOfReturns(), [a,b] = history.assets, last = history.days.length - 1;
  const compare = () => Object.fromEntries(compareFactors(book([["AAA",0.6],["BBB",0.4]]), book([["AAA",1]]), history)
    .map(r => [r.factor.name,r]));
  b.price[last - 10] = null;
  b.total_return[last - 21] = null;
  b.ibes_target_price_low[last] = null;
  for (const name of ["Market beta","Downside deviation","Short-term reversal","Analyst target midpoint gap","Analyst target spread"]) {
    const r = compare()[name]; near(r.portfolio.coverage, 0.6); near(r.portfolio.missing, 0.4);
    assert.equal(r.partial, true); assert.equal(r.rows.find(h => h.label === "BBB").contribution, null);
    near(r.gap, -0.4 * r.benchmark.value);
  }
  history.market.fill(100);
  assert.equal(compare()["Market beta"].gap, null);
  assert.ok(Number.isFinite(compare()["Downside deviation"].gap));
  a.ibes_target_price_high[last] = a.ibes_target_price_low[last] - 1;
  assert.equal(compare()["Analyst target spread"].gap, null);
  a.ibes_target_price_high[last] = a.ibes_target_price_low[last];
  near(compare()["Analyst target spread"].benchmark.value, 0);
  a.ibes_target_price_low[last] = 0;
  assert.equal(compare()["Analyst target midpoint gap"].gap, null);
  const short = {days: history.days.slice(0,21), assets:[a], market:history.market.slice(0,21)};
  const r = compareFactors(book([["AAA",1]]),book([],1),short);
  for (const name of ["Market beta","Downside deviation","Short-term reversal"])
    assert.equal(r.find(f => f.factor.name === name).gap, null);
});

test("the market panel retains only same-day USD target quotes, including in older sessions without estimates", () => {
  const points = (currency, entries) => ({currency, data: entries.map(([day,value]) => ({index: day + "T00:00:00Z", value}))});
  const days = ["2026-11-17","2026-11-18","2026-11-19"];
  const series = new Map([
    ["spx.price",points("USD",days.map(d=>[d,4500]))],
    ["aaa.price",points("USD",days.map(d=>[d,100]))],
    ["aaa.ibes_target_price_high",points("USD",[[days[0],120],[days[2],160]])],
    ["aaa.ibes_target_price_low",points("EUR",[[days[1],90]])],
  ]);
  const [asset] = marketPanel([{label:"AAA",tag:"aaa"}],series,"test",new Date("2026-11-19T17:00Z")).assets;
  assert.deepEqual(asset.ibes_target_price_high,[120,null]); assert.equal(asset.ibes_target_price_low, undefined);
});

test("new factors appear by default and a returning user's explicit subset or empty choice survives", () => {
  const original = "Momentum,Liquidity,Size,Volatility";
  assert.equal(restoreBenchmarkSelection(null,null).size, 9);
  assert.equal(restoreBenchmarkSelection(null,original).size, 9);
  assert.deepEqual([...restoreBenchmarkSelection(null,"Momentum,Size")], ["Momentum","Size"]);
  assert.deepEqual([...restoreBenchmarkSelection("Market beta,Analyst target spread",original)], ["Market beta","Analyst target spread"]);
  assert.equal(restoreBenchmarkSelection(original,null).size, 4);
  assert.equal(restoreBenchmarkSelection("",original).size, 0);
});

test("partial coverage retains weights, missing data never becomes a zero measure, cash scores zero",()=>{
  const b=book([["AAA",.6],["UNKNOWN",.4]]), r=book([["BBB",1]]);
  const s=size(b,r); near(s.portfolio.value,-6); near(s.portfolio.missing,.4); near(s.gap,2); assert.equal(s.partial,true);
  assert.equal(s.rows.find(x=>x.label==="UNKNOWN").contribution,null);
  assert.equal(size(book([["UNKNOWN",1]]),r).gap,null);
  const matched = size(book([["AAA",.6],["UNKNOWN",.4]]), book([["BBB",.6],["UNKNOWN",.4]]));
  near(matched.portfolio.coverage,.6); near(matched.gap,-1.2); assert.equal(matched.partial,false);
  near(size(book([["UNKNOWN",1]]),book([["UNKNOWN",1]])).gap, 0);
  near(size(book([],1),r).gap,8);
  const stale=book([["AAA",1]]); stale.stocks[0].tag="aaa_other_exchange";
  assert.equal(size(stale,r).portfolio.value,null);
  assert.equal(fixedReference.stocks.length,3);
});

test("the S&P 500 benchmark is one index holding measured from the panel's SPX series", () => {
  const history = yearOfReturns(), end = history.days.length - 1;
  const basket = book([["AAA",0.6],["BBB",0.2]],0.2);
  const reports = Object.fromEntries(compareFactors(basket, spxReference, history).map(r => [r.factor.name, r]));
  const beta = reports["Market beta"];
  near(beta.benchmark.value, 1); near(beta.benchmark.coverage, 1);
  near(beta.portfolio.value, 0.6*2 + 0.2*0.5); near(beta.gap, beta.portfolio.value - 1);
  const index = beta.rows.find(r => r.label === "S&P 500");
  near(index.benchmark, 1); near(index.active, -1); near(index.contribution, -1);
  near(reports["Short-term reversal"].benchmark.value, 1 - history.market[end] / history.market[end - 21]);
  near(reports["Short-term reversal"].gap, reports["Short-term reversal"].rows.reduce((t,r) => t + r.contribution, 0));
  for (const name of ["Liquidity","Size","Analyst target midpoint gap","Analyst target spread"]) {
    const r = reports[name];
    assert.equal(r.benchmark.value, null); assert.equal(r.gap, null); assert.equal(r.partial, true);
  }
  assert.equal(compareFactors(basket, spxReference, {...history, market: undefined})
    .find(r => r.factor.name === "Market beta").benchmark.value, null);
  assert.equal(spxReference.stocks.length, 1);
});
