import { annualWindows, rawMeasures, rawFactors, stockFor, sum } from "./risk-engine.js";

// Global Risk Model Factor Exposures v1.3 (17 May 2017). Raw measures have different units.
const [momentum, liquidity, size, volatility] = rawFactors;
export const styleFactors = [
  momentum,
  liquidity,
  size,
  {
    name: "Value-Growth", pages: "20–24",
    meaning: "Higher values indicate a stronger growth tilt.",
    method: "The model relates market cap to earnings, dividends and book equity within sector and region groups, then scores each stock’s residual against peers. This needs dated fundamentals, classifications and the fitted peer distribution.",
  },
  volatility,
  {
    name: "Economic Moat", pages: "2–3",
    meaning: "Higher scores indicate a more durable competitive advantage.",
    method: "Morningstar combines its modeled probabilities of wide and no economic moat and standardizes that measure. The required moat probabilities come from the provider.",
  },
  {
    name: "Financial Health", pages: "4–5",
    meaning: "Higher scores indicate stronger financial health.",
    method: "The model combines peer percentiles for 300-session equity volatility and enterprise value relative to equity value. This needs dated enterprise values and the same eligible peer population.",
  },
  {
    name: "Ownership Popularity", pages: "6–7",
    meaning: "Higher scores indicate increasing popularity with investment managers.",
    method: "The model tracks three months of changes in managers’ weighted long, flat and short positions. This requires dated positions and weights across the provider’s manager universe.",
  },
  {
    name: "Ownership Risk", pages: "8–9",
    meaning: "Higher scores indicate ownership by managers with higher risk ratings.",
    method: "The model combines the 36-month Morningstar Risk measures of a stock’s owners, weighted by their relative positions. It needs both the managers’ holdings and their risk measures on the scoring date.",
  },
  {
    name: "Valuation", pages: "10–11",
    meaning: "Higher scores indicate greater undervaluation relative to estimated fair value.",
    method: "The model compares price with Morningstar’s quantitative fair-value estimate and scores the result across stocks. This requires the provider’s dated fair-value model output.",
  },
  {
    name: "Valuation Uncertainty", pages: "12–13",
    meaning: "Higher scores indicate more disagreement among the model’s valuations.",
    method: "The model uses the interquartile range of 500 valuation-tree estimates, then standardizes across stocks. This requires the provider’s model estimates or its resulting factor score.",
  },
];

export function basketFactors(book, panel, source, file) {
  const raw = source === "raw";
  const windows = raw && panel?.days.length ? annualWindows(panel.days) : [];
  const positions = book.stocks.map(stock => {
    const asset = stockFor(panel, stock.label);
    const qualified = stock.label.includes("@") || !asset?.exchange
      ? stock.label : stock.label + "@" + asset.exchange.toUpperCase();
    return {
      stock,
      measures: raw && panel?.days.length ? rawMeasures(panel, asset, windows) : {},
      scores: file?.scores.get(qualified) ?? file?.scores.get(stock.label),
    };
  });
  return styleFactors.map(factor => {
    const rows = positions.map(({ stock, measures, scores }) => {
      const measure = measures[factor.name];
      const value = raw ? measure?.value : scores?.get(factor.name);
      return {
        stock, measure, value,
        contribution: Number.isFinite(value) ? stock.weight * value : null,
      };
    });
    const covered = rows.filter(row => row.contribution !== null);
    return {
      factor, rows,
      subtotal: covered.length ? sum(covered.map(row => row.contribution)) : null,
      coveredWeight: sum(covered.map(row => row.stock.weight)),
      missingWeight: sum(rows.filter(row => row.contribution === null).map(row => row.stock.weight)),
    };
  });
}

const scoreColumns = new Map(["as_of", "ticker", ...styleFactors.map(f => f.name)].map(s => [s.toLowerCase(), s]));
const listing = /^[A-Z0-9][A-Z0-9./-]{0,19}(?:@[A-Z0-9_-]{1,20})?$/;
const number = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
// None of the accepted fields contain commas, embedded quotes or newlines.
const csvCells = line => line.split(",").map(cell => cell.trim().replace(/^"([^"]*)"$/, "$1").trim());

export function parseScoreFile(csv) {
  const lines = csv.trim().split(/\r\n?|\n/).filter(line => line.trim());
  const header = csvCells(lines[0] ?? "").map(s => scoreColumns.get(s.toLowerCase()));
  if (header.includes(undefined) || new Set(header).size !== header.length ||
      !header.includes("as_of") || !header.includes("ticker") || header.length < 3)
    throw Error("Use as_of, ticker and at least one named factor column. The template lists the accepted columns.");
  const dateColumn = header.indexOf("as_of"), tickerColumn = header.indexOf("ticker");
  const scores = new Map();
  let asOf, count = 0;
  for (let i = 1; i < lines.length; i++) {
    const cells = csvCells(lines[i]);
    if (cells.length !== header.length) throw Error("Check the number of columns on row " + (i + 1) + ".");
    const day = cells[dateColumn], ticker = cells[tickerColumn].toUpperCase();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day)) ||
        new Date(day).toISOString().slice(0, 10) !== day)
      throw Error("Enter a valid YYYY-MM-DD date on row " + (i + 1) + ".");
    if (asOf && day !== asOf) throw Error("Use one scoring date per file so the basket combines comparable scores.");
    asOf = day;
    if (!listing.test(ticker) || scores.has(ticker)) throw Error("Enter a unique ticker or TICKER@EXCHANGE on row " + (i + 1) + ".");
    const values = new Map();
    for (const [j, field] of header.entries()) {
      if (j === dateColumn || j === tickerColumn || !cells[j]) continue;
      if (!number.test(cells[j]) || !Number.isFinite(Number(cells[j])))
        throw Error("Enter a numeric " + field + " score for " + ticker + ", or leave it blank.");
      values.set(field, Number(cells[j]));
      count++;
    }
    scores.set(ticker, values);
  }
  if (!count) throw Error("Add at least one dated stock factor score to the file.");
  return { asOf, scores };
}
