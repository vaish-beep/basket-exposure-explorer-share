export const betaWindows = { "6M": 126, "1Y": 252, "2Y": 504 };
export const benchmarkTag = "spx";
const benchmark = { name: "S&P 500", ticker: "SPX", currency: "USD" };
export const tradingDate = new Intl.DateTimeFormat("en-CA", {
  year: "numeric", month: "2-digit", day: "2-digit", timeZone: "America/New_York",
});

export function resolveBetaHolding(stock, interpretation) {
  const holding = { label: stock.label, weight: stock.weight };
  if (interpretation?.input?.toUpperCase() !== stock.ticker) {
    return { ...holding, issue: "Reflexivity could not verify the requested listing." };
  }
  const symbol = text => text?.toUpperCase().replace(/[/-]/g, ".");
  const exact = item => symbol(item?.ticker) === symbol(stock.ticker);
  let selected = interpretation.selected;
  if (interpretation.status === "ambiguous") {
    const matches = (interpretation.candidates ?? []).filter(exact);
    if (matches.length !== 1) {
      const choices = matches.map(item => item.ticker.toUpperCase() + "@" + item.exchange?.toUpperCase());
      return { ...holding, issue: choices.length
        ? "Specify the listing in Positions. Choose " + choices.join(" or ") + "."
        : "Specify the ticker and exchange in Positions." };
    }
    [selected] = matches;
  } else if (interpretation.status !== "resolved") {
    return { ...holding, issue: "Reflexivity could not resolve this stock. Check its ticker and exchange." };
  }
  if (!exact(selected) || (stock.exchange && selected.exchange?.toUpperCase() !== stock.exchange.toUpperCase()) || !/^entity:[a-z0-9_./-]+$/i.test(selected.ref)) {
    return { ...holding, issue: "Reflexivity could not verify an exact ticker match." };
  }
  return { ...holding, tag: selected.ref.slice(7), name: selected.label, exchange: selected.exchange?.toUpperCase() };
}

export function dailyPrices(series, cutoff, allowZero = false) {
  const prices = new Map();
  for (const point of series?.data ?? []) {
    const time = Date.parse(point?.index);
    if (!Number.isFinite(time)) continue;
    const date = new Date(time);
    const day = date.toISOString().slice(0, 10);
    if (day >= cutoff || [0, 6].includes(date.getUTCDay())) continue;
    // Preserve invalid points as gaps so a missing benchmark close cannot create a longer return.
    const value = Number.isFinite(point.value) && (point.value > 0 || (allowZero && point.value === 0)) ? point.value : null;
    const prior = prices.get(day);
    if (!prior || time > prior.time) prices.set(day, { time, value });
    else if (time === prior.time && value !== prior.value) prior.value = null;
  }
  return prices;
}

function dailyReturn(prices, start, end) {
  const a = prices.get(start)?.value, b = prices.get(end)?.value;
  if (!a || !b) return null;
  const change = b / a - 1;
  return Number.isFinite(change) ? change : null;
}

export function marketBeta(holdings, series, window, now = new Date()) {
  const target = betaWindows[window];
  const minimum = Math.ceil(target * 0.8);
  const cutoff = tradingDate.format(now);
  const market = series.get(benchmarkTag);
  const marketPrices = dailyPrices(market, cutoff);
  const dates = [...marketPrices.keys()].sort().slice(-(target + 1));
  const latest = dates.at(-1) ?? null;
  const rows = holdings.map(holding => {
    const data = series.get(holding.tag);
    const currency = data?.currency?.trim().toUpperCase();
    let issue = holding.issue || data?.issue;
    if (!issue && !data?.data?.length) issue = "Daily price history is unavailable for this listing.";
    if (!issue && currency !== "USD") issue = currency
      ? "This listing is priced in " + currency + ". Choose a USD listing for this analysis."
      : "Reflexivity did not specify a listing currency.";
    return { ...holding, issue, observations: 0, beta: null, contribution: null };
  });
  const report = {
    benchmark, window, target, minimum, benchmarkAsOf: latest,
    observations: 0, from: null, to: null, beta: null, rows, issue: null,
  };
  if (market?.issue || !latest || (market.currency && market.currency.toUpperCase() !== "USD")) {
    report.issue = "Reflexivity could not supply the S&P 500 price series in USD.";
    return report;
  }
  const prices = rows.map(row => row.issue ? new Map() : dailyPrices(series.get(row.tag), cutoff));
  const sample = [];
  for (let i = 1; i < dates.length; i++) {
    const start = dates[i - 1], end = dates[i];
    const x = dailyReturn(marketPrices, start, end);
    if (x === null) continue;
    const returns = prices.map((p, j) => {
      const value = dailyReturn(p, start, end);
      if (value !== null) rows[j].observations++;
      return value;
    });
    if (returns.every(value => value !== null)) sample.push({ start, end, x, returns });
  }
  report.observations = sample.length;
  report.from = sample[0]?.start ?? null;
  report.to = sample.at(-1)?.end ?? null;
  if (rows.some(row => row.issue)) {
    report.issue = "Every position needs a USD price history to estimate the whole basket. Check the holdings below.";
    return report;
  }
  if (sample.length < minimum) {
    report.issue = "Only " + sample.length + " matched daily returns. This window requires " + minimum + ".";
    return report;
  }
  // OLS with an intercept. Centering x makes subtracting each asset mean immaterial in the numerator.
  const mean = sample.reduce((sum, point) => sum + point.x, 0) / sample.length;
  const varianceSum = sample.reduce((sum, point) => sum + (point.x - mean) ** 2, 0);
  if (varianceSum <= Number.EPSILON * sample.length) {
    report.issue = "The S&P 500 returns have too little variation for a stable beta estimate.";
    return report;
  }
  rows.forEach((row, i) => {
    const covarianceSum = sample.reduce((sum, point) => sum + (point.x - mean) * point.returns[i], 0);
    row.beta = covarianceSum / varianceSum;
    row.contribution = row.weight * row.beta;
  });
  report.beta = rows.reduce((sum, row) => sum + row.contribution, 0);
  return report;
}
