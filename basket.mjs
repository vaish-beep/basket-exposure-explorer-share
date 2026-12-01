export const TYPES = {
  macro_theme: "Macro themes",
  financial_theme: "Financial themes",
  theme: "Business themes",
  product: "Products",
  country: "Countries",
  region: "Regions",
};
export const TOP = 3;

export function parseBasket(input) {
  if (typeof input !== "string" || input.length > 4000) throw Error("Enter a list of stock symbols.");
  const parts = input.trim().split(/[\n,;]+/).flatMap(part =>
    /[:=]/.test(part) ? [part.trim()] : part.trim().split(/\s+/)
  ).filter(Boolean);
  if (!parts.length || parts.length > 20) throw Error("Enter between 1 and 20 stocks.");
  const seen = new Set();
  const stocks = parts.map(part => {
    const match = /^([A-Z0-9][A-Z0-9./-]{0,19})(?:@([A-Z0-9_-]{1,20}))?(?:\s*[:=]\s*(\d+(?:\.\d+)?|\.\d+)\s*%?)?$/i.exec(part);
    if (!match) throw Error("Use a ticker such as AAPL, AAPL@NASD or AAPL:40.");
    const [, tickerRaw, exchangeRaw, weight] = match;
    const ticker = tickerRaw.toUpperCase();
    const exchange = exchangeRaw?.toUpperCase();
    const label = exchange ? ticker + "@" + exchange : ticker;
    if (seen.has(label)) throw Error("Each stock may appear once. Duplicate: " + label);
    seen.add(label);
    const size = weight === undefined ? undefined : Number(weight);
    if (size !== undefined && (!Number.isFinite(size) || size <= 0 || size > 1e12)) {
      throw Error("Weights must be positive numbers up to 1 trillion.");
    }
    return { ticker, exchange, label, size };
  });
  const weighted = stocks.filter(stock => stock.size !== undefined).length;
  if (weighted && weighted !== stocks.length) throw Error("Enter weights for every stock or use equal weights.");
  const total = stocks.reduce((sum, stock) => sum + (stock.size ?? 1), 0);
  return stocks.map(({ size, ...stock }) => ({ ...stock, weight: (size ?? 1) / total }));
}

export function aggregate(holdings) {
  const byKey = new Map();
  const accepted = [];
  const canonical = new Map();
  for (const holding of holdings) {
    if (holding.status !== "ok" && holding.status !== "partial") continue;
    if (canonical.has(holding.ref)) {
      const original = canonical.get(holding.ref);
      holding.duplicateOf = original.label;
      holding.status = "duplicate";
      original.combinedWeight += holding.weight;
      continue;
    }
    const item = { ...holding, combinedWeight: holding.weight };
    canonical.set(holding.ref, item);
    accepted.push(item);
  }
  for (const holding of accepted) {
    const seen = new Set();
    for (const edge of holding.edges) {
      if (!(edge.type in TYPES) || edge.rank < 1 || edge.rank > TOP) continue;
      const key = edge.type + "|" + edge.target.ref;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!byKey.has(key)) byKey.set(key, {
        key, type: edge.type, label: edge.target.label, coveredWeight: 0, rankSum: 0,
        direction: {}, members: [],
      });
      const group = byKey.get(key);
      group.coveredWeight += holding.combinedWeight;
      group.rankSum += edge.rank * holding.combinedWeight;
      const direction = edge.exposure_direction;
      if (direction) group.direction[direction] = (group.direction[direction] ?? 0) + holding.combinedWeight;
      group.members.push({
        ticker: holding.ticker, holdingRef: holding.ref, weight: holding.combinedWeight,
        rank: edge.rank, ref: edge.ref, direction,
      });
    }
  }
  return [...byKey.values()].map(({ rankSum, ...group }) => ({
    ...group, averageRank: rankSum / group.coveredWeight,
    members: group.members.sort((a, b) => b.weight - a.weight || a.rank - b.rank),
  })).sort((a, b) => {
    const weightDifference = b.coveredWeight - a.coveredWeight;
    return Math.abs(weightDifference) > 1e-10 ? weightDifference :
      b.members.length - a.members.length || a.averageRank - b.averageRank || a.label.localeCompare(b.label);
  });
}
