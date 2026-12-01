// All weights include cash in their denominator. Cash earns zero over the scenario.
export const sum = (values) => values.reduce((a, b) => a + b, 0);
const average = (values) => sum(values) / values.length;
export const quantile = (sorted, p) => {
  const at = (sorted.length - 1) * p,
    lo = Math.floor(at);
  return sorted[lo] + (at - lo) * (sorted[Math.ceil(at)] - sorted[lo]);
};
export function stockFor(panel, label) {
  if (!panel) return undefined;
  const exact = panel.assets.find((asset) => asset.label === label);
  if (exact) return exact;
  const [symbol, venue] = label.split("@");
  const matches = panel.assets.filter(
    (asset) =>
      asset.label.split("@")[0] === symbol && (!venue || venue === asset.exchange?.toUpperCase()),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
function change(levels, end) {
  const a = levels?.[end - 1],
    b = levels?.[end];
  return a > 0 && b > 0 ? b / a - 1 : null;
}
function centered(values) {
  const mean = average(values);
  return values.map((value) => value - mean);
}
const dot = (a, b) => a.reduce((value, x, i) => value + x * b[i], 0);
function pearson(a, b) {
  if (a.length < 2) return null;
  const x = centered(a),
    y = centered(b),
    scale = Math.sqrt(dot(x, x) * dot(y, y));
  return scale > 1e-15 ? Math.max(-1, Math.min(1, dot(x, y) / scale)) : null;
}
export function profile(panel, asset, end = panel.days.length - 1) {
  const date = Date.parse(panel.days[end] + "T00:00:00Z");
  const offset = (n) => new Date(date - n * 86400000).toISOString().slice(0, 10);
  const first = panel.days.findIndex((d) => d >= offset(365));
  const last = panel.days.findLastIndex((d) => d <= offset(30));
  const ri = asset?.total_return;
  const momentum =
    first > 0 && last >= first && ri?.[first - 1] > 0 && ri?.[last] > 0
      ? ri[last] / ri[first - 1] - 1
      : null;
  let turnover = null;
  if (end >= 29) {
    const values = [];
    for (let i = end - 29; i <= end; i++) {
      const volume = asset?.volume?.[i],
        shares = asset?.number_of_shares?.[i];
      if (Number.isFinite(volume) && volume >= 0 && shares > 0) values.push(volume / shares);
    }
    if (values.length === 30) turnover = average(values);
  }
  return {
    momentum,
    turnover,
    cap: asset?.market_cap?.[end] ?? null,
    momentumFrom: first > 0 ? panel.days[first - 1] : null,
    momentumTo: panel.days[last],
  };
}
export function riskSample(panel, positions, target = 252) {
  const assets = positions.map((p) => stockFor(panel, p.label));
  const end = panel.days.length - 1,
    start = Math.max(1, end - target + 1);
  const weights = positions.map((p) => p.weight);
  const rows = [];
  for (let i = start; i <= end; i++) {
    const x = change(panel.market, i);
    const r = assets.map((a) => change(a?.price, i));
    if (x !== null && r.every((v) => v !== null)) rows.push({ i, x, r, p: dot(r, weights) });
  }
  const minimum = Math.ceil(0.8 * target);
  const missing = positions.filter((_, i) => !assets[i] || assets[i].issue).map((p) => p.label);
  const issue = missing.length
    ? "Missing verified USD prices for " + missing.join(", ") + "."
    : rows.length < minimum
      ? "Only " + rows.length + " common daily returns. This window requires " + minimum + "."
      : null;
  return { rows, assets, positions, target, issue, days: panel.days, end };
}

// Reprice the current allocation and an equal starting investment in SPX over one uninterrupted window.
export function benchmarkHistory(panel, book, target) {
  if (!panel || panel.days.length <= target) {
    const issue = panel
      ? "The history covers fewer than " +
        target +
        " sessions. Choose a shorter period or load market data."
      : "Load market data to compare this basket with the S&P 500.";
    return { path: [], issue };
  }
  const first = panel.days.length - target - 1;
  const levels = panel.market.slice(first);
  if (levels.length !== target + 1 || levels.some((v) => !Number.isFinite(v) || v <= 0))
    return {
      path: [],
      issue: "SPX has missing closes in this period. Choose a shorter period or refresh the prices.",
    };
  const path = levels.map((v, i) => ({ date: panel.days[first + i], market: v / levels[0] }));
  const marketReturn = path.at(-1).market - 1;
  if (!book?.stocks || book.issue)
    return { path, marketReturn, issue: book?.issue || "Complete the basket to compare its return." };
  const sample = riskSample(panel, book.stocks, target);
  if (sample.issue || sample.rows.length !== target) {
    const gaps = book.stocks
      .filter((_, j) => {
        const a = sample.assets[j];
        return !a || a.issue || path.some((_, k) => !(a.price?.[first + k] > 0));
      })
      .map((s) => s.label);
    return {
      path,
      marketReturn,
      issue:
        (gaps.length ? "Incomplete prices for " + gaps.join(", ") + ". " : "") +
        sample.rows.length +
        " of " +
        target +
        " daily returns match. Choose a shorter period or load market data.",
    };
  }
  const gains = book.stocks.map(() => 0);
  let balance = 1;
  path[0].basket = balance;
  for (const [i, row] of sample.rows.entries()) {
    for (let j = 0; j < gains.length; j++) gains[j] += balance * book.stocks[j].weight * row.r[j];
    balance *= 1 + row.p;
    path[i + 1].basket = balance;
  }
  const drivers = book.stocks.map((s, i) => ({
    label: s.label,
    weight: s.weight,
    gap: gains[i] - s.weight * marketReturn,
  }));
  if (book.cash > 0) drivers.push({ label: "Cash", weight: book.cash, gap: -book.cash * marketReturn });
  const index = centered(sample.rows.map((r) => r.x)),
    variance = dot(index, index);
  const beta = variance > 1e-14 ? dot(index, centered(sample.rows.map((r) => r.p))) / variance : null;
  return {
    path,
    basketReturn: balance - 1,
    marketReturn,
    gap: balance - 1 - marketReturn,
    beta,
    drivers,
  };
}

export function riskMetrics(sample, threshold = 0.03) {
  const { rows, positions, days } = sample;
  if (sample.issue || rows.length < 2) return null;
  const p = rows.map((row) => row.p),
    x = centered(rows.map((row) => row.x)),
    y = centered(p);
  const m2 = dot(x, x),
    volatility = Math.sqrt((dot(y, y) / (p.length - 1)) * 252);
  const columns = positions.map((_, j) => rows.map((row) => row.r[j]));
  const pairs = columns.map((a) =>
    columns.map((b) => {
      let firstDown = 0,
        secondDown = 0,
        both = 0;
      for (let i = 0; i < a.length; i++) {
        const l = a[i] <= -threshold,
          r = b[i] <= -threshold;
        firstDown += Number(l);
        secondDown += Number(r);
        both += Number(l && r);
      }
      return { correlation: pearson(a, b), both, firstDown, secondDown, n: a.length };
    }),
  );
  let drawdown = null;
  if (rows.every((row, index) => !index || row.i === rows[index - 1].i + 1)) {
    let wealth = 1,
      peak = 1,
      peakDay = days[rows[0].i - 1];
    drawdown = { loss: 0, peak: peakDay, trough: peakDay };
    for (const row of rows) {
      wealth *= 1 + row.p;
      if (wealth >= peak) {
        peak = wealth;
        peakDay = days[row.i];
      }
      const loss = 1 - wealth / peak;
      if (loss > drawdown.loss) drawdown = { loss, peak: peakDay, trough: days[row.i] };
    }
  }
  return {
    volatility,
    beta: m2 > 1e-14 ? dot(x, y) / m2 : null,
    drawdown,
    pairs,
    last: days[rows.at(-1).i],
    first: days[rows[0].i - 1],
    count: rows.length,
  };
}
function startsFor(rows, length) {
  const starts = [];
  for (let i = 0; i + length <= rows.length; i++) {
    if (rows[i + length - 1].i - rows[i].i === length - 1) starts.push(i);
  }
  return starts;
}
export function lossStats(returns, confidence) {
  if (!returns.length) return null;
  const losses = returns.map((r) => -r).sort((a, b) => a - b);
  const mass = losses.length * (1 - confidence);
  if (mass < 1 - 1e-10) return null;
  const at = Math.ceil(confidence * losses.length) - 1;
  let remaining = mass,
    total = 0;
  for (let j = losses.length - 1; j >= 0 && remaining > 1e-12; j--) {
    const n = Math.min(1, remaining);
    total += n * losses[j];
    remaining -= n;
  }
  return {
    var: Math.max(0, losses[Math.max(0, at)]),
    es: Math.max(0, total / mass),
    n: losses.length,
    tail: mass,
  };
}
export function historicalLoss(sample, horizon, confidence, daily = (row) => row.p) {
  const windows = startsFor(sample.rows, horizon);
  const returns = windows.map((i) => {
    let wealth = 1;
    for (let t = 0; t < horizon; t++) wealth *= 1 + daily(sample.rows[i + t]);
    return wealth - 1;
  });
  return { count: windows.length, stats: lossStats(returns, confidence) };
}
function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
// Pick the same historical block for every stock on each path. Never cross a data gap inside a block.
export function simulate(sample, { horizon, confidence, seed = 87231, paths = 4000, assetIndex = -1 }) {
  const { rows, positions } = sample,
    random = generator(seed);
  const blockLengths = Array.from({ length: Math.ceil(horizon / 5) }, (_, i) =>
    Math.min(5, horizon - 5 * i),
  );
  const pools = new Map();
  for (const length of new Set(blockLengths)) {
    const starts = startsFor(rows, length);
    if (!starts.length) return null;
    pools.set(length, { starts, uses: new Uint32Array(rows.length), draws: 0 });
  }
  const drawnStarts = new Uint32Array(paths * blockLengths.length);
  const bands = Array.from({ length: horizon + 1 }, () => []),
    indexBands = Array.from({ length: horizon + 1 }, () => []),
    indexOutcomes = [],
    outcomes = [],
    stockOutcomes = positions.map(() => []);
  for (let path = 0; path < paths; path++) {
    let portfolio = 1,
      indexValue = 1,
      t = 0;
    const stocks = positions.map(() => 1);
    bands[0].push(1);
    indexBands[0].push(1);
    for (let block = 0; block < blockLengths.length; block++) {
      const len = blockLengths[block],
        pool = pools.get(len),
        start = pool.starts[Math.floor(random() * pool.starts.length)];
      drawnStarts[path * blockLengths.length + block] = start;
      pool.uses[start]++;
      pool.draws++;
      for (let k = 0; k < len; k++) {
        const row = rows[start + k];
        portfolio *= 1 + row.p;
        indexValue *= 1 + row.x;
        for (let j = 0; j < stocks.length; j++) stocks[j] *= 1 + row.r[j];
        bands[++t].push(assetIndex === -1 ? portfolio : stocks[assetIndex]);
        indexBands[t].push(indexValue);
      }
    }
    outcomes.push(portfolio - 1);
    indexOutcomes.push(indexValue - 1);
    stocks.forEach((v, j) => stockOutcomes[j].push(v - 1));
  }
  const subjectReturns = assetIndex === -1 ? outcomes : stockOutcomes[assetIndex];
  const gaps = subjectReturns.map((value, i) => value - indexOutcomes[i]);
  const worstFirst = subjectReturns
    .map((_, index) => index)
    .sort((a, b) => subjectReturns[a] - subjectReturns[b] || a - b);
  return {
    stats: lossStats(outcomes, confidence),
    benchmark: {
      stats: lossStats(indexOutcomes, confidence),
      median: indexBands.map((values) =>
        quantile(
          values.sort((a, b) => a - b),
          0.5,
        ),
      ),
      ahead: gaps.filter((gap) => gap > 1e-12).length,
      tied: gaps.filter((gap) => Math.abs(gap) <= 1e-12).length,
    },
    bands: bands.map((a) => {
      a.sort((x, y) => x - y);
      return [0.05, 0.5, 0.95].map((p) => quantile(a, p));
    }),
    stocks: stockOutcomes.map((a) => lossStats(a, confidence)),
    paths,
    seed,
    sampling: {
      blockLengths,
      pools,
      drawnStarts,
      assetIndex,
      worstPath: worstFirst[0],
      varPath: worstFirst[paths - Math.ceil(confidence * paths)],
    },
  };
}

// Trace the actual draws kept by simulate. Each contribution uses the basket value entering that session.
export function inspectScenario(sample, simulation, index) {
  if (!Number.isInteger(index) || index < 0 || index >= simulation.paths) return null;
  const { blockLengths, pools, drawnStarts, assetIndex } = simulation.sampling;
  const growth = sample.positions.map(() => 1);
  const contributions = sample.positions.map(() => 0);
  let basket = 1,
    market = 1;
  const subjectValue = () => (assetIndex === -1 ? basket : growth[assetIndex]);
  const blocks = blockLengths.map((length, slot) => {
    const start = drawnStarts[index * blockLengths.length + slot];
    const pool = pools.get(length);
    const open = subjectValue();
    const marketOpen = market;
    for (const row of sample.rows.slice(start, start + length)) {
      for (let j = 0; j < growth.length; j++) {
        contributions[j] += basket * sample.positions[j].weight * row.r[j];
        growth[j] *= 1 + row.r[j];
      }
      basket *= 1 + row.p;
      market *= 1 + row.x;
    }
    return {
      length,
      from: sample.days[sample.rows[start].i],
      to: sample.days[sample.rows[start + length - 1].i],
      return: subjectValue() / open - 1,
      marketReturn: market / marketOpen - 1,
      timesDrawn: pool.uses[start],
      draws: pool.draws,
    };
  });
  return {
    blocks,
    return: subjectValue() - 1,
    marketReturn: market - 1,
    stockReturns: growth.map((v) => v - 1),
    contributions,
  };
}

export function oneDayStress(positions, percentages, indexPercentage) {
  const impacts = positions.map(({ label, weight }) => {
    const change = (percentages.get(label) ?? 0) / 100;
    return { label, change, contribution: weight * change };
  });
  const invalid = impacts.find((v) => !Number.isFinite(v.change) || v.change < -1);
  if (invalid)
    return { issue: "Enter a finite price change of −100% or higher for " + invalid.label + "." };
  const result = { impacts, return: sum(impacts.map((v) => v.contribution)) };
  if (indexPercentage == null) return result;
  if (!Number.isFinite(indexPercentage) || indexPercentage < -100)
    return { ...result, indexIssue: "Enter a finite S&P 500 price change of −100% or higher." };
  const marketReturn = indexPercentage / 100;
  return { ...result, marketReturn, gap: result.return - marketReturn };
}
export function firstEventClose(days, stamp) {
  const when = new Date(stamp);
  if (!Number.isFinite(+when)) return -1;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
    })
      .formatToParts(when)
      .map((p) => [p.type, p.value]),
  );
  const local = parts.year + "-" + parts.month + "-" + parts.day;
  if (local < days[0]) return -1;
  return days.findIndex((d) => d > local || (d === local && Number(parts.hour) < 16));
}
export function replay(panel, positions, start, horizon) {
  if (start < 1 || start + horizon > panel.days.length)
    return { issue: "The complete event window is outside the available history." };
  const assets = positions.map((p) => stockFor(panel, p.label));
  const paths = assets.map(() => 1),
    contributions = assets.map(() => 0);
  const weights = positions.map((p) => p.weight);
  let wealth = 1,
    market = 1;
  for (let i = start; i < start + horizon; i++) {
    const m = change(panel.market, i),
      returns = assets.map((a) => change(a?.total_return, i));
    if (m === null || returns.some((v) => v === null))
      return { issue: "At least one holding or SPX is missing an event-window observation." };
    for (let j = 0; j < returns.length; j++) {
      paths[j] *= 1 + returns[j];
      contributions[j] += wealth * positions[j].weight * returns[j];
    }
    wealth *= 1 + dot(returns, weights);
    market *= 1 + m;
  }
  return {
    from: panel.days[start - 1],
    to: panel.days[start + horizon - 1],
    basket: wealth - 1,
    benchmark: market - 1,
    stocks: positions.map((p, i) => ({ ...p, return: paths[i] - 1, contribution: contributions[i] })),
  };
}

// Pre-event comparison on a common market calendar. Exposure/industry evidence is supplied separately.
export function matchPeer(panel, treated, control, start) {
  if (!treated || !control || treated.tag === control.tag)
    return { issue: "Two distinct resolved listings are required." };
  const prior = start - 1,
    aCap = treated.market_cap?.[prior],
    bCap = control.market_cap?.[prior];
  if (!(aCap > 0 && bCap > 0)) return { issue: "Missing pre-event market cap." };
  if (bCap / aCap < 1 / 3 || bCap / aCap > 3)
    return { issue: "Pre-event market caps differ by more than 3×." };
  if (prior < 60) return { issue: "Fewer than 60 preceding market sessions." };
  const rows = [];
  for (let i = prior - 59; i <= prior; i++) {
    const r = [change(panel.market, i), change(treated.price, i), change(control.price, i)];
    if (r.every((v) => v !== null)) rows.push(r);
  }
  if (rows.length < 48) return { issue: "Fewer than 48 matched pre-event returns." };
  const [x, a, b] = [0, 1, 2].map((j) => centered(rows.map((row) => row[j]))),
    varX = dot(x, x);
  if (varX < 1e-14) return { issue: "No benchmark variation for beta matching." };
  const gap = Math.abs(dot(x, a) / varX - dot(x, b) / varX);
  return gap <= 0.35
    ? { gap, count: rows.length }
    : { issue: "Pre-event beta differs by " + gap.toFixed(2) + " (maximum 0.35)." };
}

// Raw stock descriptors on the common scoring date.
export const rawFactors = [
  {
    name: "Momentum", pages: "16–17", unit: "log return", input: "12–1 total return",
    tilt: ["stronger prior returns", "weaker prior returns"],
    meaning: "Higher values indicate stronger prior returns.",
    method: "Divide the ending USD total-return index by the starting level and take the natural log. Include returns from 365 through 30 calendar days before the scoring date. Morningstar also deducts the risk-free log return and standardizes across stocks. The local measure uses the stock return alone.",
  },
  {
    name: "Liquidity", pages: "14–15", unit: "log turnover", input: "Daily turnover",
    tilt: ["higher share turnover", "lower share turnover"],
    meaning: "Higher values indicate that a larger fraction of shares changes hands.",
    method: "Divide each session’s share volume by its shares outstanding. Average 30 complete sessions, then take the natural log. A zero average has no finite log. Morningstar standardizes the result across eligible stocks.",
  },
  {
    name: "Size", pages: "18–19", unit: "negative log cap", input: "Market cap",
    tilt: ["smaller companies", "larger companies"],
    meaning: "Higher values indicate smaller companies.",
    method: "Take the negative natural log of market capitalization in USD on the scoring date. The local measure uses the cap supplied for the resolved listing. The model requires full-company capitalization and its peer distribution.",
  },
  {
    name: "Volatility", pages: "25–26", unit: "log-return range", input: "Annual log returns",
    tilt: ["a wider range of annual returns", "a narrower range of annual returns"],
    meaning: "Higher values indicate a wider range of annual outcomes.",
    method: "At each trading close in the past year, compare the total-return index with its close on or before the prior-year anniversary. Subtract the smallest annual log return from the largest. This approximation assumes a zero risk-free rate and requires every window endpoint. Morningstar uses excess returns and standardizes across peers.",
  },
];

export const benchmarkFactors = [
  ...rawFactors,
  {
    name: "Market beta", unit: "β vs S&P 500", input: "Stock and S&P 500 daily USD closes",
    tilt: ["higher market sensitivity", "lower market sensitivity"],
    method: "Fit each stock’s daily price returns to the S&P 500 price index with an intercept. Beta is their covariance divided by index variance. Both baskets use the same 252 complete daily returns. A beta gap of +0.10 corresponds to a 0.10 percentage-point difference in estimated response to a 1% index rise.",
  },
  {
    name: "Downside deviation", unit: "annualized %", format: "percent", input: "Daily USD total-return index",
    tilt: ["stocks with larger downside moves", "stocks with smaller downside moves"],
    method: "Over 252 complete daily returns, square each loss and count each flat or up day as zero. Take the square root of the average over all 252 days and annualize by √252. Each basket shows the weighted average of its stocks’ downside deviations. Diversification affects the downside deviation of the basket’s own return series.",
  },
  {
    name: "Short-term reversal", unit: "negative 21-session return", format: "percent", input: "USD total-return index",
    tilt: ["recent underperformers", "recent outperformers"],
    method: "Reverse the sign of each stock’s compounded total return over the latest 21 trading sessions. A stock that fell 8% scores +8%. This measures the tilt toward recent losers. A subsequent rebound is a separate outcome.",
  },
  {
    name: "Analyst target midpoint gap", unit: "% of close", format: "percent", input: "I/B/E/S high and low price targets and USD close",
    tilt: ["higher target midpoints relative to price", "lower target midpoints relative to price"],
    method: "Average the highest and lowest analyst price targets, divide by the closing price, then subtract one. This measures where the middle of the quoted range sits relative to price. The analyst consensus mean uses individual estimates.",
  },
  {
    name: "Analyst target spread", unit: "% of close", format: "percent", input: "I/B/E/S high and low price targets and USD close",
    tilt: ["wider analyst target ranges", "narrower analyst target ranges"],
    method: "Subtract the lowest analyst price target from the highest and divide by the closing price. A wider spread indicates greater disagreement between the two extremes. Both targets and the close must be positive USD observations on the scoring date.",
  },
];

export function annualWindows(days) {
  const end = Date.parse(days.at(-1));
  const start = new Date(end - 365 * 86400000).toISOString().slice(0, 10);
  const windows = [];
  let base = -1;
  for (let i = days.findIndex(day => day >= start); i < days.length; i++) {
    const prior = new Date(days[i]);
    const month = prior.getUTCMonth();
    prior.setUTCFullYear(prior.getUTCFullYear() - 1);
    if (prior.getUTCMonth() !== month) prior.setUTCDate(0); // Feb 29 maps to Feb 28.
    const anniversary = prior.toISOString().slice(0, 10);
    while (base + 1 < i && days[base + 1] <= anniversary) base++;
    if (base < 0) return [];
    windows.push([base, i]);
  }
  return windows;
}

export function rawMeasures(panel, asset, windows) {
  if (!asset) return {};
  const p = profile(panel, asset);
  const measures = {
    Momentum: { value: Number.isFinite(p.momentum) ? Math.log1p(p.momentum) : null, input: p.momentum },
    Liquidity: { value: p.turnover > 0 ? Math.log(p.turnover) : null, input: p.turnover },
    Size: { value: p.cap > 0 ? -Math.log(p.cap) : null, input: p.cap },
  };
  if (p.momentumFrom && p.momentumTo) measures.Momentum.period = [p.momentumFrom, p.momentumTo];
  const levels = asset.total_return;
  if (windows.length && levels) {
    let low = Infinity, high = -Infinity;
    for (const [start, end] of windows) {
      if (!(levels[start] > 0 && levels[end] > 0)) return measures;
      const annual = Math.log(levels[end] / levels[start]);
      low = Math.min(low, annual);
      high = Math.max(high, annual);
    }
    measures.Volatility = { value: high - low, input: [low, high] };
  }
  return measures;
}

export const fixedReference = {
  id: "fixed", name: "Equal-weight AAPL / MSFT / NVDA", cash: 0,
  stocks: ["AAPL", "MSFT", "NVDA"].map(ticker => ({ label: ticker + "@NASD", weight: 1 / 3 })),
};

// The S&P 500 as a single index holding, measured from the panel's SPX price series.
// The series is a price index, so return-based measures exclude dividends.
const spxKey = "index:spx";
export const spxReference = {
  id: "spx", name: "S&P 500 index (SPX)", cash: 0, index: true,
  stocks: [{ label: "S&P 500", key: spxKey, weight: 1 }],
};
export const isIndexHolding = stock => stock.key === spxKey;

function trailingReturns(levels, end, count) {
  if (!levels || end < count) return null;
  const returns = [];
  for (let i = end - count + 1; i <= end; i++) {
    const value = change(levels, i);
    if (!Number.isFinite(value)) return null;
    returns.push(value);
  }
  return returns;
}

function benchmarkMeasures(panel, asset, windows, indexMoves, indexVariance) {
  if (!asset || !panel?.days.length) return {};
  const measures = rawMeasures(panel, asset, windows);
  const end = panel.days.length - 1;
  if (indexVariance > Number.EPSILON * 252) {
    const prices = trailingReturns(asset.price, end, 252);
    if (prices) measures["Market beta"] = { value: dot(indexMoves, centered(prices)) / indexVariance };
  }
  const daily = trailingReturns(asset.total_return, end, 252);
  if (daily) {
    const lossSquares = daily.map(r => Math.min(r, 0) ** 2);
    measures["Downside deviation"] = { value: Math.sqrt(252 * average(lossSquares)) };
  }
  const last = asset.total_return?.[end], prior = asset.total_return?.[end - 21];
  if (prior > 0 && last > 0) measures["Short-term reversal"] = { value: 1 - last / prior };

  const low = asset.ibes_target_price_low?.[end], high = asset.ibes_target_price_high?.[end], close = asset.price?.[end];
  if ([low, high, close].every(v => Number.isFinite(v) && v > 0) && high >= low) {
    const targets = { low, high, close };
    measures["Analyst target midpoint gap"] = { value: ((high + low) / 2) / close - 1, targets };
    measures["Analyst target spread"] = { value: (high - low) / close, targets };
  }
  return measures;
}

function assetFor(panel, stock) {
  if (isIndexHolding(stock))
    return panel?.market ? { label: stock.label, tag: spxKey, price: panel.market, total_return: panel.market } : undefined;
  const tag = stock.tag || (stock.key?.startsWith("entity:") ? stock.key.slice(7) : null);
  if (tag) return panel?.assets.find(asset => asset.tag === tag);
  return stockFor(panel, stock.label);
}

export function compareFactors(book, reference, panel) {
  // Use the same dated measure for both sides, including benchmark-only holdings.
  const union = new Map();
  for (const [side, basket] of [["portfolio", book], ["benchmark", reference]]) {
    for (const stock of basket.stocks) {
      const asset = assetFor(panel, stock);
      const key = asset?.tag || stock.tag || stock.key || stock.label;
      const row = union.get(key) || { label: asset?.label || stock.label, asset, portfolio: 0, benchmark: 0 };
      row[side] += stock.weight;
      union.set(key, row);
    }
  }
  const windows = panel?.days.length ? annualWindows(panel.days) : [];
  const market = panel?.days.length ? trailingReturns(panel.market, panel.days.length - 1, 252) : null;
  const indexMoves = market && centered(market);
  const indexVariance = indexMoves ? dot(indexMoves, indexMoves) : 0;
  const holdings = [...union.values()].map(row => {
    const measures = benchmarkMeasures(panel, row.asset, windows, indexMoves, indexVariance);
    // The index has unit beta by definition, even when its own regression is not estimable.
    if (row.asset?.tag === spxKey && indexMoves) measures["Market beta"] = { value: 1 };
    return { ...row, measures };
  });
  return benchmarkFactors.map(factor => {
    const rows = holdings.map(({label, portfolio, benchmark, measures}) => {
      const measure = measures[factor.name];
      const value = measure?.value;
      const active = portfolio - benchmark;
      return { label, portfolio, benchmark, active, value, targets: measure?.targets,
        contribution: Number.isFinite(value) ? active * value : null };
    });
    const known = rows.filter(r => r.contribution !== null);
    function summarize(side, cash) {
      const coverage = sum(known.map(r => r[side]));
      const missing = sum(rows.filter(r => r.contribution === null).map(r => r[side]));
      const value = coverage > 0 || cash === 1 ? sum(known.map(r => r[side] * r.value)) : null;
      return { value, coverage, missing };
    }
    const portfolio = summarize("portfolio", book.cash), benchmark = summarize("benchmark", reference.cash);
    const partial = rows.some(r => r.contribution === null && Math.abs(r.active) > 1e-10);
    const gap = (partial && (portfolio.value === null || benchmark.value === null))
      ? null : sum(known.map(r => r.contribution));
    rows.sort((a,b) => Math.abs(b.contribution ?? 0) - Math.abs(a.contribution ?? 0) || a.label.localeCompare(b.label));
    return { factor, rows, portfolio, benchmark, gap, partial };
  });
}
