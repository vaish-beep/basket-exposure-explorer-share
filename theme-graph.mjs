import { ChartError } from "./charts.mjs";

const themeRef = /^theme:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function themeInput(theme) {
  if (typeof theme?.ref === "string" && themeRef.test(theme.ref)) return { ref: theme.ref };
  const query = typeof theme?.query === "string" ? theme.query.trim() : "";
  if (query.length >= 2 && query.length <= 80) return { query, kind: "theme" };
  throw new ChartError(400, "Choose a theme or enter 2 to 80 characters.");
}
export function themeCompanies(page) {
  const seen = new Set();
  return page.relationships.flatMap(edge => {
    const tag = edge.target?.ref?.startsWith("entity:") ? edge.target.ref.slice(7) : null;
    if (!tag || seen.has(tag)) return [];
    seen.add(tag);
    const ticker = edge.target.ticker?.toUpperCase();
    const exchange = edge.target.exchange?.toUpperCase();
    return [{ tag, rank: edge.rank, name: edge.target.label, ticker,
      label: ticker ? ticker + (exchange ? "@" + exchange : "") : tag, exchange }];
  });
}
