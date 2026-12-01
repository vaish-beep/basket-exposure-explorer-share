import { factorRegression } from "./exposure-rules.js";
import { stockFor, sum } from "./risk-engine.js";

// A Knowledge Graph theme becomes a tradable factor: the equal-weight daily return of the
// theme's highest-ranked companies. Basket holdings are left out of the factor so a stock is
// never regressed on an index that contains it.
export const themeWindow = 252;
export const minMemberCoverage = 0.8;
export const minDailyMembers = 3;
export const significant = 2;

const ret = (levels, i) => {
  const a = levels?.[i - 1], b = levels?.[i];
  return a > 0 && b > 0 ? b / a - 1 : null;
};
export const tagOf = ref => typeof ref === "string" && ref.startsWith("entity:") ? ref.slice(7) : null;

// Align series from another panel to the basket panel's calendar by date.
export function alignLevels(days, sourceDays, levels) {
  const at = new Map(sourceDays.map((day, i) => [day, levels?.[i] ?? null]));
  return days.map(day => at.get(day) ?? null);
}

// constituents: [{tag, label, ticker, rank, price}] where price is aligned to `days`.
export function themeFactor(days, constituents, excludeTags = new Set()) {
  const last = days.length - 1, first = Math.max(1, last - themeWindow + 1);
  const sessions = last - first + 1;
  const members = constituents.map(c => {
    if (excludeTags.has(c.tag)) return { ...c, status: "in_basket" };
    let valid = 0;
    for (let i = first; i <= last; i++) if (Number.isFinite(ret(c.price, i))) valid++;
    const coverage = sessions > 0 ? valid / sessions : 0;
    return { ...c, coverage, status: coverage >= minMemberCoverage ? "used" : "thin_history" };
  });
  const used = members.filter(m => m.status === "used");
  const need = Math.max(minDailyMembers, Math.ceil(used.length / 2));
  const returns = days.map(() => null), counts = days.map(() => 0);
  for (let i = first; i <= last; i++) {
    const moves = used.map(m => ret(m.price, i)).filter(Number.isFinite);
    counts[i] = moves.length;
    if (moves.length >= need) returns[i] = sum(moves) / moves.length;
  }
  return { returns, counts, members, used: used.length, need };
}

// Classify what the graph link and the price behaviour say together.
export function reading(rank, row) {
  const t = row && row.se > 0 ? row.reading / row.se : null;
  const priced = Number.isFinite(t) && Math.abs(t) >= significant;
  if (rank && priced) return { t, key: "confirmed", text: row.reading > 0 ? "Linked and moves with the theme" : "Linked but moves against the theme" };
  if (rank) return { t, key: "unpriced", text: "Linked, no reliable price sensitivity" };
  if (priced) return { t, key: "hidden", text: row.reading > 0 ? "Not linked, but moves with the theme" : "Not linked, moves against the theme" };
  return { t, key: "none", text: "No link and no reliable sensitivity" };
}

// book: valued basket; panel: basket market panel; theme: {constituents, links} from the server.
export function themeSensitivity(book, panel, theme) {
  if (!book?.stocks || !panel?.days?.length) return { value: null, reason: "Load market data for the basket first." };
  const assets = book.stocks.map(s => stockFor(panel, s.label));
  const holdingTags = new Set(assets.map(a => a?.tag).filter(Boolean));
  const factor = themeFactor(panel.days, theme.constituents, holdingTags);
  const links = new Map((theme.links || []).map(l => [tagOf(l.ref), l.rank]));
  const graph = book.stocks.map((s, i) => ({ label: s.label, weight: s.weight, rank: links.get(assets[i]?.tag) ?? null }));
  const linkedWeight = sum(graph.filter(g => g.rank).map(g => g.weight));
  const base = { factor, graph, linkedWeight };
  if (!book.stocks.length) return { ...base, value: 0, rows: [], n: 0, se: 0, risk: 0, partialR2: null, nav: book.nav };
  if (factor.used < minDailyMembers)
    return { ...base, value: null, reason: "Only " + factor.used + " theme companies outside the basket have a usable year of prices. At least " + minDailyMembers + " are required." };
  const fit = factorRegression(book, panel, i => factor.returns[i], {});
  const rows = (fit.rows || []).map((row, i) => ({ ...row, rank: graph[i].rank, ...reading(graph[i].rank, row) }));
  return { ...base, ...fit, rows };
}
