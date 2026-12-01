import { dailyPrices, tradingDate } from "./beta.mjs";

export const stockFields = ["price", "total_return", "volume", "number_of_shares", "market_cap"];
export const factorFields = [...stockFields, "ibes_target_price_high", "ibes_target_price_low"];
const usdFields = new Set(["price", "total_return", "market_cap", "ibes_target_price_high", "ibes_target_price_low"]);

// Retain missing levels in the benchmark calendar so a return never crosses a missing close.
export function marketPanel(holdings, series, source, now = new Date()) {
  const cutoff = tradingDate.format(now);
  const market = series.get("spx.price");
  if (!market || market.currency?.toUpperCase() !== "USD")
    throw Error("A verified USD SPX price history is required.");
  const index = dailyPrices(market, cutoff);
  const days = [...index.keys()].sort();
  if (days.length < 2) throw Error("The benchmark did not return enough closed sessions.");
  const assets = holdings.map((holding) => {
    const { label, tag, exchange, name, issue } = holding;
    const asset = { label, tag, exchange, name, issue };
    for (const field of factorFields) {
      const data = series.get(tag + "." + field);
      if (!data || (usdFields.has(field) && data.currency?.toUpperCase() !== "USD")) continue;
      const levels = dailyPrices(data, cutoff, field === "volume");
      asset[field] = days.map((day) => levels.get(day)?.value ?? null);
    }
    if (!asset.price?.some((value) => value > 0)) asset.issue ||= "USD price history unavailable";
    return asset;
  });
  return { source, days, market: days.map((day) => index.get(day).value), assets, asOf: days.at(-1) };
}
