import { profile, stockFor, sum } from "./risk-engine.js";
import { valueBook } from "./portfolio.js";

// Instrument names and the publisher's series or fund identifier. A third field inverts USD/FX quotes.
export const factors = {
  EUR: ["Euro", "DEXUSEU"],
  JPY: ["Japanese yen", "DEXJPUS", true],
  GBP: ["British pound", "DEXUSUK"],
  CHF: ["Swiss franc", "DEXSZUS", true],
  CAD: ["Canadian dollar", "DEXCAUS", true],
  AUD: ["Australian dollar", "DEXUSAL"],
  NZD: ["New Zealand dollar", "DEXUSNZ"],
  CN: ["China · MCHI", 239619],
  JP: ["Japan · EWJ", 239665],
  DE: ["Germany · EWG", 239650],
  GB: ["United Kingdom · EWU", 239690],
  CA: ["Canada · EWC", 239615],
  AU: ["Australia · EWA", 239607],
  TW: ["Taiwan · EWT", 239686],
  IN: ["India · INDA", 239659],
};
export const metrics = {
  momentum: ["Weighted Momentum", "log-return units"],
  active: [
    "Momentum gap vs equal-weight AAPL / MSFT / NVDA",
    "log-return units",
  ],
  highWeight: ["Weight in high-momentum stocks", "% of basket"],
  beta: ["Country or currency beta", "beta"],
};
export const listing = /^[A-Z0-9][A-Z0-9./-]{0,19}(?:@[A-Z0-9_-]{1,20})?$/;
export function checkPositions(draft) {
  if (
    !draft ||
    !["dollars", "weight", "shares"].includes(draft.basis) ||
    !Array.isArray(draft.entries) ||
    draft.entries.length > 20 ||
    !Number.isFinite(draft.cash) ||
    draft.cash < 0 ||
    (draft.basis === "weight" && draft.cash > 100)
  )
    throw Error("Enter valid holdings and cash.");
  const seen = new Set();
  for (const row of draft.entries) {
    if (
      !row ||
      typeof row.ticker !== "string" ||
      !listing.test(row.ticker) ||
      seen.has(row.ticker) ||
      !Number.isFinite(row.weight) ||
      row.weight <= 0
    )
      throw Error(
        "Finish each position with a unique ticker and a positive amount.",
      );
    seen.add(row.ticker);
  }
  if (
    !draft.entries.length &&
    (draft.basis === "weight" ? draft.cash !== 100 : draft.cash <= 0)
  )
    throw Error("Enter a position or a funded cash balance.");
  return {
    basis: draft.basis,
    cash: draft.cash,
    entries: draft.entries.map(({ ticker, weight }) => ({ ticker, weight })),
  };
}
export function checkRule(input) {
  if (
    !input ||
    !Object.hasOwn(metrics, input.metric) ||
    typeof input.hypothesis !== "string" ||
    !input.hypothesis.trim() ||
    input.hypothesis.length > 650
  )
    throw Error("Describe the hypothesis and choose a supported measure.");
  const { metric, low, high, cutoff, factor } = input;
  if (
    (low === null && high === null) ||
    ![low, high].every((n) => n === null || Number.isFinite(n)) ||
    (low !== null && high !== null && low > high)
  )
    throw Error("Enter a minimum, a maximum, or an ordered target range.");
  if (
    metric === "highWeight" &&
    (!Number.isFinite(cutoff) ||
      cutoff <= -100 ||
      [low, high].some((n) => n !== null && (n < 0 || n > 100)))
  )
    throw Error(
      "Set an individual return cutoff above −100% and a basket weight between 0% and 100%.",
    );
  if (metric === "beta" && !Object.hasOwn(factors, factor))
    throw Error("Choose a listed currency or country proxy.");
  return {
    hypothesis: input.hypothesis.trim(),
    metric,
    low,
    high,
    ...(metric === "highWeight" ? { cutoff } : {}),
    ...(metric === "beta" ? { factor } : {}),
  };
}
const mean = (values) => sum(values) / values.length;
const dot = (a, b) => sum(a.map((x, i) => x * b[i]));
const center = (a) => {
  const m = mean(a);
  return a.map((x) => x - m);
};
const ret = (series, i) =>
  series?.[i] > 0 && series?.[i - 1] > 0 ? series[i] / series[i - 1] - 1 : NaN;
const referenceTickers = ["AAPL@NASD", "MSFT@NASD", "NVDA@NASD"];
export { referenceTickers };

function momentumExposure(rule, book, panel) {
  const positions = new Map();
  function add(stock, side) {
    const asset = stockFor(panel, stock.label);
    const key = asset?.tag || stock.label;
    const row = positions.get(key) || {
      label: stock.label,
      asset,
      weight: 0,
      reference: 0,
    };
    row[side] += stock.weight;
    positions.set(key, row);
  }
  for (const s of book.stocks) add(s, "weight");
  if (rule.metric === "active")
    for (const label of referenceTickers)
      add({ label, weight: 1 / 3 }, "reference");
  let missing = 0,
    equityCovered = 0,
    refCovered = 0,
    subtotal = 0;
  const rows = [...positions.values()].map(
    ({ label, asset, weight, reference }) => {
      const simple = asset ? profile(panel, asset).momentum : null;
      const active = weight - reference;
      if (!Number.isFinite(simple) || simple <= -1) {
        missing += Math.abs(active);
        return { label, weight, reference, reading: null, contribution: null };
      }
      equityCovered += weight;
      refCovered += reference;
      const high = rule.metric === "highWeight";
      const reading = high ? simple * 100 : Math.log1p(simple);
      const contribution = high
        ? reading + 1e-10 >= rule.cutoff
          ? weight * 100
          : 0
        : active * reading;
      subtotal += contribution;
      return { label, weight, reference, reading, contribution };
    },
  );
  return {
    value: missing <= 1e-10 ? subtotal : null,
    rows,
    coverage: equityCovered,
    refCoverage: refCovered,
    ...(missing > 1e-10
      ? {
          reason:
            "A holding with an active weight lacks 12–1 total-return history.",
        }
      : {}),
  };
}

// Each fit uses identical consecutive dates and the same S&P 500 control for all holdings.
export function sensitivity(book, panel, id) {
  const series = panel?.sensitivity?.[id];
  if (!book?.stocks || !panel || !Object.hasOwn(factors, id))
    return {
      value: null,
      reason: "Load a market panel and complete the basket.",
    };
  if (!book.stocks.length && book.cash === 1)
    return {
      value: 0,
      rows: [],
      coverage: 0,
      n: 0,
      risk: 0,
      se: 0,
      partialR2: null,
      nav: book.nav,
      factorSource: "USD cash",
    };
  const assets = book.stocks.map((s) => stockFor(panel, s.label));
  const covered = sum(
    book.stocks.map((s, i) =>
      assets[i]?.price?.some((v) => v > 0) ? s.weight : 0,
    ),
  );
  const factorSource = series?.source || factors[id][0],
    factorUrl = series?.url;
  if (!series?.levels)
    return {
      value: null,
      coverage: 0,
      factorSource,
      factorUrl,
      reason: "No dated observations for this factor in the selected data.",
    };
  return factorRegression(book, panel, (i) => ret(series.levels, i), {
    coverage: covered,
    factorSource,
    factorUrl,
  });
}

// Regress each holding's daily price return on an intercept, the S&P 500 and one factor.
// factorReturn(i) is the factor's return from session i - 1 to i on the panel calendar.
// The factor is first residualized on the S&P 500, so each reading is market-adjusted.
export function factorRegression(book, panel, factorReturn, extra = {}) {
  const last = panel.days.length - 1;
  const assets = book.stocks.map((s) => stockFor(panel, s.label));
  const obs = [];
  for (let i = Math.max(1, last - 251); i <= last; i++) {
    const m = ret(panel.market, i),
      f = factorReturn(i),
      stocks = assets.map((a) => ret(a?.price, i));
    if ([m, f, ...stocks].every(Number.isFinite)) obs.push({ i, m, f, stocks });
  }
  const n = obs.length;
  const info = {
    ...extra,
    n,
    nav: book.nav,
    from: n ? panel.days[obs[0].i - 1] : null,
    to: n ? panel.days[obs[n - 1].i] : null,
  };
  if (n < 202)
    return {
      ...info,
      value: null,
      reason:
        "Only " +
        n +
        " of 252 common daily returns. At least 202 are required.",
    };
  if (last - obs[n - 1].i > 3)
    return {
      ...info,
      value: null,
      reason:
        "The last matched factor return is more than three market sessions old.",
    };
  const x = center(obs.map((p) => p.m)),
    f = center(obs.map((p) => p.f)),
    xx = dot(x, x);
  if (xx < 1e-12)
    return { ...info, value: null, reason: "Insufficient market variation." };
  const slope = dot(x, f) / xx,
    z = f.map((v, i) => v - slope * x[i]),
    zz = dot(z, z);
  if (zz <= Math.max(1e-12, dot(f, f) * 1e-6))
    return {
      ...info,
      value: null,
      reason:
        "The factor cannot be distinguished from the S&P 500 in this sample.",
    };
  const rows = book.stocks.map((s, i) => {
    const own = center(obs.map((p) => p.stocks[i]));
    const reading = dot(z, own) / zz;
    const ownMarket = dot(x, own) / xx;
    const residual = own.map((v, j) => v - ownMarket * x[j] - reading * z[j]);
    return {
      label: s.label,
      weight: s.weight,
      reading,
      se: Math.sqrt(dot(residual, residual) / (n - 3) / zz),
      contribution: s.weight * reading,
    };
  });
  const value = sum(rows.map((r) => r.contribution)),
    y = center(
      obs.map((p) => sum(p.stocks.map((r, i) => r * book.stocks[i].weight))),
    );
  const marketOnly = dot(x, y) / xx,
    adjusted = y.map((v, i) => v - marketOnly * x[i]),
    resid = adjusted.map((v, i) => v - value * z[i]);
  const sse = dot(resid, resid),
    total = dot(adjusted, adjusted);
  return {
    ...info,
    value,
    rows,
    se: Math.sqrt(sse / (n - 3) / zz),
    factorMarketBeta: slope,
    factorMarketCorrelation: slope * Math.sqrt(xx / dot(f, f)),
    risk: Math.abs(value) * Math.sqrt((252 * zz) / (n - 2)),
    partialR2: total > 1e-14 ? Math.max(0, Math.min(1, 1 - sse / total)) : null,
  };
}

export function evaluateRule(rule, draft, panel) {
  const info = { asOf: panel?.asOf || null, source: panel?.source || null };
  if (!panel?.days?.length || !draft)
    return {
      ...info,
      state: "unknown",
      value: null,
      reason: "Waiting for holdings and market history.",
    };
  const book = valueBook(draft.entries, draft.basis, draft.cash, panel);
  if (book.issue)
    return { ...info, state: "unknown", value: null, reason: book.issue };
  const r =
    rule.metric === "beta"
      ? sensitivity(book, panel, rule.factor)
      : momentumExposure(rule, book, panel);
  const value = r.value,
    tol = 1e-10;
  const state = !Number.isFinite(value)
    ? "unknown"
    : rule.low !== null && value < rule.low - tol
      ? "below"
      : rule.high !== null && value > rule.high + tol
        ? "above"
        : "within";
  return { ...info, ...r, cash: book.cash, nav: book.nav, state };
}
