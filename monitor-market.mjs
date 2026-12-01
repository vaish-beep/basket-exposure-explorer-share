import { factors, referenceTickers } from "./public/exposure-rules.js";
import { parseBasket } from "./basket.mjs";

const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

export function factorSource(id) {
  if (typeof factors[id][1] === "string")
    return {
      source: "Federal Reserve H.10 via FRED · " + factors[id][1],
      url: "https://fred.stlouisfed.org/series/" + factors[id][1],
      description: "Daily noon spot rate in USD per unit of foreign currency.",
    };
  return {
    source:
      "iShares · " + factors[id][0].split(" · ")[1] + " USD NAV per share",
    url: "https://www.ishares.com/us/products/" + factors[id][1] + "/",
    description: "Daily USD fund NAV per share, before distributions.",
  };
}

export function readFx(csv, id) {
  const [header, ...lines] = csv.trim().split(/\r?\n/);
  const index = header.split(",").indexOf(factors[id][1]);
  if (index < 1) throw Error("The requested Fed series was unavailable.");
  const levels = new Map();
  for (const line of lines) {
    const cells = line.split(","),
      price = Number(cells[index]);
    if (/^\d{4}-\d{2}-\d{2}$/.test(cells[0]) && price > 0)
      levels.set(cells[0], factors[id][2] ? 1 / price : price);
  }
  return levels;
}
export function readNav(xml) {
  const sheet = xml.match(
    /<ss:Worksheet ss:Name="Historical">([\s\S]*?)<\/ss:Worksheet>/,
  )?.[1];
  if (!sheet)
    throw Error("The issuer did not supply its historical NAV sheet.");
  const rows = sheet.matchAll(/<ss:Row>([\s\S]*?)<\/ss:Row>/g);
  const cells = (row) =>
    [...row[1].matchAll(/<ss:Data\b[^>]*>([^<]*)<\/ss:Data>/g)].map(
      (m) => m[1],
    );
  const head = rows.next().value;
  if (!head || cells(head)[0] !== "As Of" || cells(head)[1] !== "NAV per Share")
    throw Error("Unrecognized issuer NAV columns.");
  const levels = new Map();
  for (const row of rows) {
    const [date, nav] = cells(row),
      match = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(date);
    if (!match || !months.includes(match[1]) || !(Number(nav) > 0)) continue;
    const iso = [
      match[3],
      String(months.indexOf(match[1]) + 1).padStart(2, "0"),
      match[2].padStart(2, "0"),
    ].join("-");
    levels.set(iso, Number(nav));
  }
  return levels;
}

const factorCache = new Map();
export async function loadFactor(id) {
  if (!Object.hasOwn(factors, id)) throw Error("Unknown factor.");
  const hit = factorCache.get(id);
  if (hit && Date.now() - hit.at < 300000) return hit.promise;
  const promise = (async () => {
    const isFx = typeof factors[id][1] === "string";
    const address = isFx
      ? "https://fred.stlouisfed.org/graph/fredgraph.csv?id=" + factors[id][1]
      : "https://www.blackrock.com/varnish-api/blk-one01-product-data/product-data/api/v1/get-fund-document?appType=PRODUCT_PAGE&appSubType=ISHARES&targetSite=us-ishares&locale=en_US&portfolioId=" +
        factors[id][1] +
        "&component=fundDownload&userType=individual";
    const res = await fetch(address, { signal: AbortSignal.timeout(18000) });
    if (!res.ok) throw Error("Factor provider unavailable.");
    const body = await res.text();
    return isFx ? readFx(body, id) : readNav(body);
  })();
  factorCache.set(id, { at: Date.now(), promise });
  try {
    return await promise;
  } catch (error) {
    if (factorCache.get(id)?.promise === promise) factorCache.delete(id);
    throw error;
  }
}
export function alignFactor(days, id, levels) {
  return {
    ...factorSource(id),
    levels: days.map((day) => levels?.get(day) ?? null),
  };
}

export async function watchPanel(session, draft, rules, loadPanel) {
  const labels = new Set(draft.entries.map((e) => e.ticker));
  if (rules.some((r) => r.metric === "active"))
    for (const listing of referenceTickers) {
      if (!labels.has(listing.split("@")[0])) labels.add(listing);
    }
  const stocks = [...labels].flatMap((label) => parseBasket(label));
  const ids = [
    ...new Set(rules.filter((r) => r.metric === "beta").map((r) => r.factor)),
  ];
  const [panels, series] = await Promise.all([
    Promise.all(
      stocks.length > 20
        ? [
            loadPanel(session, stocks.slice(0, 20), false),
            loadPanel(session, stocks.slice(20), false),
          ]
        : [loadPanel(session, stocks, false)],
    ),
    Promise.all(
      ids.map(async (id) => [id, await loadFactor(id).catch(() => null)]),
    ),
  ]);
  const panel = panels[0];
  if (panels.some((p) => p.days.join(",") !== panel.days.join(",")))
    throw Error("The market panels have different valuation dates.");
  return {
    ...panel,
    assets: panels.flatMap((p) => p.assets),
    sensitivity: Object.fromEntries(
      series.map(([id, levels]) => [id, alignFactor(panel.days, id, levels)]),
    ),
  };
}

// The market panel uses closed sessions before today's New York date. Allow one holiday/publication delay.
export function recentClose(asOf, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf || "")) return false;
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  if (asOf >= today) return false;
  let count = 0;
  const cursor = new Date(today + "T12:00:00Z");
  for (let i = 0; i < 8; i++) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    if (cursor.toISOString().slice(0, 10) === asOf)
      return count < 2 && ![0, 6].includes(cursor.getUTCDay());
    if (![0, 6].includes(cursor.getUTCDay())) count++;
  }
  return false;
}
