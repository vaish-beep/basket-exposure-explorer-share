import { stockFor, sum } from "./risk-engine.js";

export function valueBook(entries, basis, cashInput, panel) {
  const cash = Number(cashInput || 0),
    day = panel?.days.length - 1;
  if (!Number.isFinite(cash) || cash < 0 || (basis === "weight" && cash > 100))
    return { issue: "Enter a valid nonnegative cash balance." };
  const stocks = entries.map((entry) => {
    const label = entry.ticker.trim().toUpperCase(),
      asset = stockFor(panel, label);
    const value = Number(entry.weight),
      price = asset?.price?.[day] ?? null;
    return {
      label,
      tag: asset?.tag,
      quantity: basis === "shares" ? value : null,
      price,
      amount: basis === "shares" ? (price > 0 ? price * value : null) : value,
    };
  });
  if (stocks.some((x) => !Number.isFinite(x.amount) || x.amount <= 0))
    return {
      issue:
        basis === "shares"
          ? "Load same-date USD closes for every stock and enter positive share counts."
          : "Enter a positive amount for every holding.",
    };
  const ids = stocks.map((s) => s.tag ?? s.label);
  if (new Set(ids).size !== ids.length)
    return { issue: "Combine entries for the same listing before analyzing." };
  const equity = sum(stocks.map((s) => s.amount));
  if (!stocks.length && (basis === "weight" ? cash !== 100 : cash <= 0))
    return { issue: "Add a holding or enter a fully cash basket." };
  if (stocks.length && basis === "weight" && cash === 100)
    return { issue: "Remove the stock positions to hold 100% cash." };
  const nav = basis === "weight" ? null : equity + cash;
  const cashWeight = nav === null ? cash / 100 : cash / nav;
  return {
    stocks: stocks.map((s) => ({
      ...s,
      weight: nav === null ? (s.amount / equity) * (1 - cashWeight) : s.amount / nav,
    })),
    cash: cashWeight,
    nav,
    basis,
    priceDate: stocks.some((s) => s.price > 0) ? panel.asOf : null,
  };
}
export function projectGraph(raw, book) {
  if (!raw || !book || book.issue) return null;
  const holdings = book.stocks.map((s) => {
    const h = raw.holdings.find((x) => x.label === s.label || (s.tag && x.ref === "entity:" + s.tag));
    return h
      ? { ...h, label: s.label, weight: s.weight }
      : { label: s.label, ticker: s.label.split("@")[0], weight: s.weight, status: "unavailable" };
  });
  const weights = new Map();
  for (const h of holdings) if (h.ref) weights.set(h.ref, (weights.get(h.ref) ?? 0) + h.weight);
  const exposures = raw.exposures
    .flatMap((group) => {
      const members = group.members
        .filter((m) => weights.has(m.holdingRef))
        .map((m) => ({ ...m, weight: weights.get(m.holdingRef) }));
      if (!members.length) return [];
      const coveredWeight = sum(members.map((m) => m.weight)),
        direction = {};
      for (const m of members)
        if (m.direction) direction[m.direction] = (direction[m.direction] ?? 0) + m.weight;
      return [
        {
          ...group,
          members,
          coveredWeight,
          averageRank: sum(members.map((m) => m.weight * m.rank)) / coveredWeight,
          direction,
        },
      ];
    })
    .sort(
      (a, b) =>
        b.coveredWeight - a.coveredWeight ||
        b.members.length - a.members.length ||
        a.averageRank - b.averageRank ||
        a.label.localeCompare(b.label),
    );
  return { holdings, exposures, asOf: raw.asOf, cash: book.cash };
}
export function compactSnapshot(book, graph, extra = {}) {
  return {
    ...extra,
    source: extra.source ?? "No graph",
    priceDate: book.priceDate,
    graphDate: graph?.asOf ?? null,
    cash: book.cash,
    nav: book.nav,
    stocks: book.stocks.map((s) => {
      const holder = graph?.holdings.find((h) => h.label === s.label);
      return {
        ...s,
        key: holder?.ref ?? (s.tag ? "entity:" + s.tag : s.label),
        graphStatus: holder?.status ?? "unavailable",
      };
    }),
    links: (graph?.exposures ?? []).map((g) => ({
      key: g.key,
      label: g.label,
      type: g.type,
      members: g.members.map((m) => ({
        id: m.holdingRef,
        ref: m.ref,
        rank: m.rank,
        direction: m.direction,
      })),
    })),
  };
}
export function compareLink(old, next, key) {
  const itemA = old.links.find((g) => g.key === key),
    itemB = next.links.find((g) => g.key === key);
  const entities = new Map(
    [...old.stocks, ...next.stocks]
      .filter((s) => s.key.startsWith("entity:"))
      .map((s) => [s.label, s.key]),
  );
  const canonical = (s) => (s.key.startsWith("entity:") ? s.key : (entities.get(s.label) ?? s.key));
  const a = new Map(old.stocks.map((s) => [canonical(s), s])),
    b = new Map(next.stocks.map((s) => [canonical(s), s]));
  const inA = new Set(itemA?.members.map((m) => m.id)),
    inB = new Set(itemB?.members.map((m) => m.id));
  const keys = new Set([...a.keys(), ...b.keys()]);
  const wA = (id) => a.get(id)?.weight ?? 0,
    wB = (id) => b.get(id)?.weight ?? 0;
  const linkedA = (id) => (a.has(id) ? Number(inA.has(id)) : Number(inB.has(id)));
  const before = sum([...keys].map((id) => wA(id) * linkedA(id)));
  const fixed = sum([...keys].map((id) => wB(id) * linkedA(id)));
  const after = sum([...keys].map((id) => wB(id) * Number(inB.has(id))));
  const known = (s) => ["ok", "no_edges", "duplicate"].includes(s.graphStatus);
  const coverage = sum(
    [...keys]
      .filter((id) => a.has(id) && b.has(id) && (!known(a.get(id)) || !known(b.get(id))))
      .map((id) => wB(id) * (Number(inB.has(id)) - linkedA(id))),
  );
  const positionDrivers = [...keys]
    .map((id) => ({
      label: (b.get(id) ?? a.get(id)).label,
      delta: wB(id) * Number(inB.has(id)) - wA(id) * linkedA(id),
    }))
    .filter((p) => Math.abs(p.delta) > 1e-9)
    .sort((l, r) => Math.abs(r.delta) - Math.abs(l.delta));
  let drift = null;
  const priceB = (id) => b.get(id)?.price ?? next.quotes?.[id] ?? next.quotes?.[a.get(id)?.label];
  if (!a.size) drift = 0;
  else if (old.priceDate && next.priceDate && [...a].every(([id, s]) => s.price > 0 && priceB(id) > 0)) {
    const repriced = [...a].map(([id, s]) => ({ id, value: (s.weight * priceB(id)) / s.price }));
    const total = old.cash + sum(repriced.map((x) => x.value));
    if (total > 0) drift = sum(repriced.map((x) => (x.value / total) * linkedA(x.id))) - before;
  }
  const missing = (s) => sum(s.stocks.filter((x) => !known(x)).map((x) => x.weight));
  return {
    before,
    after,
    delta: after - before,
    weights: fixed - before,
    drift,
    positionDrivers,
    coverage,
    edits: drift === null ? null : fixed - before - drift,
    graph: after - fixed - coverage,
    unknown: [missing(old), missing(next)],
    refs: [...(itemA?.members ?? []), ...(itemB?.members ?? [])],
  };
}
