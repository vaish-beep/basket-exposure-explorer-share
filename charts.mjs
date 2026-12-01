const priceUrl = "https://api.reflexivity.com/price-history/v2/prices";
const tokenUrl = "https://auth.reflexivity.com/oauth/token";
const priceClient = {
  client_id: process.env.REFLEXIVITY_PRICE_CLIENT_ID,
  client_secret: process.env.REFLEXIVITY_PRICE_CLIENT_SECRET,
};
export const priceConfigured = Boolean(priceClient.client_id && priceClient.client_secret);
export const periods = { "1M": 30, "3M": 90, "6M": 182, "1Y": 365 };

export class ChartError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

let token, tokenExpires = 0, pendingToken;
async function priceToken() {
  if (token && Date.now() < tokenExpires) return token;
  pendingToken ??= (async () => {
    const response = await fetch(tokenUrl, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(priceClient), redirect: "error", signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new ChartError(502, "Reflexivity rejected the configured Price History credentials.");
    const data = await response.json();
    if (typeof data.access_token !== "string" || !data.access_token) {
      throw new ChartError(502, "Reflexivity did not return a Price History access token.");
    }
    token = data.access_token;
    tokenExpires = Date.now() + Math.max(0, Number(data.expires_in || 600) - 60) * 1000;
    return token;
  })();
  try { return await pendingToken; }
  finally { pendingToken = undefined; }
}

export async function getDailyPrices(security, period) {
  if (!priceConfigured) {
    throw new ChartError(503, "Price History requires Reflexivity API credentials with daily-price access. Scenario forecasts are available through your existing Reflexivity connection.");
  }
  const to = new Date();
  const from = new Date(to.getTime() - periods[period] * 86400000);
  const url = new URL(priceUrl);
  const params = {
    ticker: security.ticker, entity_tag: security.ref.slice("entity:".length), exchange: security.exchange,
    resolution: "1D", from: from.toISOString(), to: to.toISOString(),
  };
  for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value);
  const send = accessToken => fetch(url, {
    headers: { Authorization: "Bearer " + accessToken }, redirect: "error", signal: AbortSignal.timeout(15000),
  });
  const accessToken = await priceToken();
  let response = await send(accessToken);
  if (response.status === 401) {
    if (token === accessToken) token = undefined;
    response = await send(await priceToken());
  }
  if ([401, 403].includes(response.status)) {
    throw new ChartError(403, "The configured Reflexivity account lacks access to Price History for this listing.");
  }
  if (response.status === 404) return [];
  if (!response.ok) throw new ChartError(502, "Reflexivity Price History could not return daily candles.");
  const candles = await response.json();
  if (!Array.isArray(candles)) throw new ChartError(502, "Reflexivity returned an unexpected Price History response.");
  const unique = new Map();
  for (const candle of candles) {
    const time = Date.parse(candle?.time);
    if (!Number.isFinite(time) || time < from.getTime() - 86400000 || time > to.getTime() ||
        !Number.isFinite(candle?.close) || candle.close <= 0) continue;
    unique.set(time, { date: new Date(time).toISOString(), value: candle.close });
  }
  return [...unique.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export function scenarioSeries(insight) {
  const unique = new Map();
  const forecasts = insight?.scenario?.forecasts;
  if (!Array.isArray(forecasts)) return [];
  for (const point of forecasts) {
    const time = Date.parse(point?.date);
    if (!Number.isFinite(time) || !Number.isFinite(point?.median) || point.median <= 0) continue;
    const low = Number.isFinite(point.low) && point.low <= point.median ? point.low : undefined;
    const high = Number.isFinite(point.high) && point.high >= point.median ? point.high : undefined;
    unique.set(time, { date: new Date(time).toISOString(), value: point.median, low, high });
  }
  return [...unique.values()].sort((a, b) => a.date.localeCompare(b.date));
}
