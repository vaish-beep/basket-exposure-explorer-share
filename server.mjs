import { createServer } from "node:http";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { auth, UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { scopedResearchEvents } from "./public/event-feed.js";
import { aggregate, parseBasket, TOP, TYPES } from "./basket.mjs";
import { ChartError, getDailyPrices, periods, priceConfigured, scenarioSeries } from "./charts.mjs";
import { benchmarkTag, betaWindows, marketBeta, resolveBetaHolding } from "./beta.mjs";

import {factorFields, marketPanel, stockFields} from "./market-panel.mjs";
import { createMonitor, MonitorError, ownerKey } from "./exposure-monitor.mjs";
import { createAgent } from "./monitor-agent.mjs";
import { watchPanel } from "./monitor-market.mjs";
import { fileURLToPath } from "node:url";
import {explainFacts} from "./local-explanation.mjs";
import {themeCompanies, themeInput} from "./theme-graph.mjs";

const issuer = "https://identity.reflexivity.com";
const research = "external-research-mcp";
const calculator = "calculator";
const endpoint = service => new URL("https://api.reflexivity.com/" + service + "/mcp");
const oauthPath = service => service === calculator ? "/oauth/calculator" : "/oauth";
const port = Number(process.env.PORT || 4317);
const origin = "http://127.0.0.1:" + port;
const sessions = new Map();
const cookieName = port === 4317 ? "basket_session" : "basket_session_" + port;
const sample = await readFile(new URL("./sample.json", import.meta.url), "utf8")
  .then(JSON.parse)
  .catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
const loadStudy = () => readFile(new URL("./market-sample.json",import.meta.url),"utf8").then(JSON.parse).catch(error=>{if(error.code==="ENOENT")return null;throw error;});
const files = {
  "/": ["index.html", "text/html; charset=utf-8"],
  "/risk-engine.js": ["risk-engine.js", "text/javascript; charset=utf-8"],
  "/watch-view.js": ["watch-view.js", "text/javascript; charset=utf-8"],
  "/exposure-rules.js": ["exposure-rules.js", "text/javascript; charset=utf-8"],
  "/theme-engine.js": ["theme-engine.js", "text/javascript; charset=utf-8"],
  "/theme-view.js": ["theme-view.js", "text/javascript; charset=utf-8"],
  "/watch.css": ["watch.css", "text/css; charset=utf-8"],
  "/portfolio.js": ["portfolio.js", "text/javascript; charset=utf-8"],
  "/risk-view.js": ["risk-view.js", "text/javascript; charset=utf-8"],
  "/optimizer-engine.js": ["optimizer-engine.js", "text/javascript; charset=utf-8"],
  "/optimize-view.js": ["optimize-view.js", "text/javascript; charset=utf-8"],
  "/overlap-view.js": ["overlap-view.js", "text/javascript; charset=utf-8"],
  "/event-feed.js": ["event-feed.js", "text/javascript; charset=utf-8"],
  "/replay-view.js": ["replay-view.js", "text/javascript; charset=utf-8"],
  "/compare-view.js": ["compare-view.js", "text/javascript; charset=utf-8"],
  "/view-helpers.js": ["view-helpers.js", "text/javascript; charset=utf-8"],
  "/app.js": ["app.js", "text/javascript; charset=utf-8"],
  "/charts.js": ["charts.js", "text/javascript; charset=utf-8"],
  "/beta-view.js": ["beta-view.js", "text/javascript; charset=utf-8"],
  "/benchmark-view.js": ["benchmark-view.js", "text/javascript; charset=utf-8"],
  "/styles.css": ["styles.css", "text/css; charset=utf-8"],
};
const random = () => randomBytes(32).toString("base64url");
const expiresAfter = 12 * 60 * 60 * 1000;
const allowedOrigins = new Set([endpoint(research).origin, issuer]);

function sessionFor(req, res) {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (now - session.lastUsed > expiresAfter) sessions.delete(id);
  }
  const id = (req.headers.cookie ?? "").split(/;\s*/).find(item => item.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
  const prior = sessions.get(id);
  if (prior) {
    prior.lastUsed = now;
    return prior;
  }
  if (sessions.size >= 100) sessions.delete(sessions.keys().next().value);
  const fresh = { lastUsed: now, refs: new Set(), scenarios: new Map(), calculator: {} };
  const key = random();
  sessions.set(key, fresh);
  res.setHeader("Set-Cookie", cookieName + "=" + key + "; Path=/; HttpOnly; SameSite=Lax");
  return fresh;
}

function providerFor(session, service) {
  const scope = "mcp:" + service;
  const redirectUrl = origin + oauthPath(service) + "/callback";
  return {
    redirectUrl,
    clientMetadata: {
      client_name: "Reflexivity Basket Explorer",
      redirect_uris: [redirectUrl],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope,
    },
    state: () => session.pending?.state,
    clientInformation: () => session.registration,
    saveClientInformation: value => { session.registration = value; },
    tokens: () => session.tokens,
    saveTokens: value => { session.tokens = value; },
    redirectToAuthorization: url => {
      if (!session.pending || url.origin !== issuer) throw Error("Reflexivity sign-in could not be started.");
      session.pending.url = url.href;
    },
    saveCodeVerifier: value => {
      if (!session.pending) throw Error("Start Reflexivity sign-in again.");
      session.pending.verifier = value;
    },
    codeVerifier: () => session.pending?.verifier,
    discoveryState: () => session.discovery,
    saveDiscoveryState: value => {
      session.discovery = value.resourceMetadata ? {
        ...value, resourceMetadata: { ...value.resourceMetadata, scopes_supported: [scope] },
      } : value;
    },
    invalidateCredentials: value => {
      if (value === "all" || value === "tokens") delete session.tokens;
      if (value === "all" || value === "client") delete session.registration;
      if (value === "all" || value === "discovery") delete session.discovery;
      if ((value === "all" || value === "verifier") && session.pending) delete session.pending.verifier;
    },
  };
}

function reflexivityFetch(input, init) {
  const upstream = new URL(input instanceof Request ? input.url : input);
  if (!allowedOrigins.has(upstream.origin)) throw Error("Unexpected Reflexivity upstream.");
  return fetch(input, { ...init, redirect: "error" });
}

function authorize(session, service, authorizationCode) {
  return auth(providerFor(session, service), {
    serverUrl: endpoint(service), scope: "mcp:" + service, authorizationCode,
    resourceMetadataUrl: new URL(issuer + "/.well-known/oauth-protected-resource/" + service + "/mcp"),
    fetchFn: (input, init) => reflexivityFetch(input, { ...init, signal: AbortSignal.timeout(15000) }),
  });
}

function json(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}
function redirect(res, url) {
  res.writeHead(303, { Location: url });
  res.end();
}

async function readJson(req) {
  let body = "";
  for await (const chunk of req) {
    body += chunk.toString("utf8");
    if (body.length > 8192) throw Error("The request is too large.");
  }
  return JSON.parse(body);
}

async function usingClient(session, action, service = research) {
  const credentials = service === calculator ? session.calculator : session;
  const client = new Client({ name: "reflexivity-basket-explorer", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(endpoint(service), {
    authProvider: providerFor(credentials, service), fetch: reflexivityFetch,
  });
  try {
    await client.connect(transport, { timeout: 25000 });
    return await action(client);
  } catch (error) {
    if (error instanceof UnauthorizedError || /Start Reflexivity sign-in again|sign-in could not be started/.test(error.message)) {
      delete credentials.tokens;
      const expired = new ChartError(401, service === calculator
        ? "Reconnect Reflexivity Calculator to load historical prices."
        : "Your Reflexivity session expired. Connect again.");
      expired.service = service;
      throw expired;
    }
    throw error;
  } finally {
    if (transport.sessionId) await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  }
}

async function callDataTool(client, name, args, key) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 30000 });
  const content = result.structuredContent ?? result.content?.map(block => {
    if (block.type !== "text") return;
    try { return JSON.parse(block.text); } catch { return undefined; }
  }).find(value => Array.isArray(value?.[key]));
  if (result.isError || !Array.isArray(content?.[key])) throw Error("Reflexivity could not return " + key + ".");
  return content;
}

function chartSecurity(ticker) {
  try {
    const [stock] = parseBasket(ticker);
    if (stock.label !== ticker) throw Error();
    return { query: stock.ticker, asset_class: "stock", ...(stock.exchange ? { exchange: stock.exchange } : {}) };
  } catch {
    throw new ChartError(400, "Choose a valid ticker from your positions.");
  }
}

function resolvedSecurity(data) {
  const resolved = data.interpretations?.[0];
  if (resolved?.status === "ambiguous") {
    const candidates = resolved.candidates?.filter(item => item.ticker && item.exchange)
      .map(item => item.ticker.toUpperCase() + "@" + item.exchange.toUpperCase()) ?? [];
    throw new ChartError(422, "Specify the exchange in Positions." + (candidates.length
      ? " Try " + candidates.slice(0, 5).join(", ") + "." : ""));
  }
  if (resolved?.status !== "resolved" || !resolved.selected?.ref?.startsWith("entity:")) {
    throw new ChartError(404, "Reflexivity could not resolve this ticker for chart data.");
  }
  return resolved.selected;
}

async function listScenarios(session, ticker) {
  const subject = chartSecurity(ticker);
  const from = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
  const data = await usingClient(session, client => callDataTool(client, "search_insights", {
    subjects: [subject], types: ["scenario"], from, limit: 12, partial_ok: true,
  }, "insights"));
  const security = resolvedSecurity(data);
  if (data.source_status?.some(source => source.status === "unavailable" || source.status === "blocked")) {
    throw new ChartError(502, "Reflexivity Scenario Insights is unavailable for this ticker.");
  }
  const insights = data.insights.filter(item => item.type === "scenario" &&
    item.subject_ref === security.ref && typeof item.ref === "string");
  for (const item of insights) session.scenarios.set(item.ref, security.ref);
  while (session.scenarios.size > 300) session.scenarios.delete(session.scenarios.keys().next().value);
  return { security, insights };
}

async function readHolding(client, stock) {
  const security = { query: stock.ticker, asset_class: "stock" };
  if (stock.exchange) security.exchange = stock.exchange;
  const args = { securities: [security], relationship_types: Object.keys(TYPES), limit: 50, partial_ok: true };
  const edges = [];
  const visited = new Set();
  let selected, cursor, asOf, partial = false, status = "ok", reason, candidates;
  try {
    do {
      const page = await callDataTool(client, "get_company_relationships",
        { ...args, ...(cursor ? { cursor } : {}) }, "relationships");
      const resolution = page.interpretations?.[0];
      selected = selected ?? resolution?.selected;
      asOf = page.data_as_of ?? asOf;
      edges.push(...page.relationships.filter(edge => edge.rank <= TOP));
      partial ||= Boolean(page.source_status?.some(source => ["partial", "unavailable"].includes(source.status)));
      if (resolution && resolution.status !== "resolved") {
        ({ status, reason, candidates } = resolution);
        break;
      }
      if (!page.coverage?.executed && !edges.length) {
        status = "unavailable";
        reason = page.source_status?.find(source => source.status !== "ok")?.detail;
        break;
      }
      cursor = page.page?.has_more ? page.page.next_cursor : undefined;
      if ((page.page?.has_more && !cursor) || (cursor && visited.has(cursor)) || visited.size >= 25) {
        partial = true;
        break;
      }
      if (cursor) visited.add(cursor);
    } while (cursor && Object.keys(TYPES).some(type => edges.filter(edge => edge.type === type).length < TOP));
  } catch (error) {
    if (error instanceof UnauthorizedError) throw error;
    if (!edges.length) return { ...stock, status: "unavailable", reason: "The graph read failed. Try again." };
    partial = true;
  }
  if (status === "ok" && partial) status = "partial";
  if (status === "ok" && !edges.length) status = "no_edges";
  return { ...stock, ref: selected?.ref ?? edges[0]?.source.ref, company: selected?.label,
    status, reason, candidates, asOf, edges };
}

async function analyze(client, stocks) {
  const holdings = [];
  for (let i = 0; i < stocks.length; i += 4) {
    holdings.push(...await Promise.all(stocks.slice(i, i + 4).map(stock => readHolding(client, stock))));
  }
  const exposures = aggregate(holdings);
  return { holdings: holdings.map(({ edges, ...holding }) => holding), exposures,
    asOf: holdings.map(holding => holding.asOf).filter(Boolean).sort().at(-1) };
}

async function resolveListings(session, stocks) {
  if (!stocks.length) return [];
  return usingClient(session, async (client) => {
    const data = await callDataTool(
      client,
      "get_company_relationships",
      {
        securities: stocks.map((s) => chartSecurity(s.label)),
        limit: 1,
        partial_ok: true,
      },
      "interpretations",
    );
    return stocks.map((stock, i) => resolveBetaHolding(stock, data.interpretations[i]));
  });
}
async function calculatorFields(session, names, history) {
  const series = new Map();
  await usingClient(
    session,
    async (client) => {
      for (let i = 0; i < names.length; i += 4)
        await Promise.all(
          names.slice(i, i + 4).map(async (snake) => {
            try {
              const data = await callDataTool(
                client,
                "get_snake_data_v3",
                { snake_expression: snake, date_since: history },
                "data",
              );
              const tag = snake.slice(0, snake.lastIndexOf("."));
              if (data.entity === tag && data.snake === snake) series.set(snake, data);
            } catch (error) {
              if (
                error instanceof UnauthorizedError ||
                /Start Reflexivity sign-in again|sign-in could not be started/.test(error.message)
              )
                throw error;
            }
          }),
        );
    },
    calculator,
  );
  return series;
}
async function loadPanel(session, stocks, includeTargets) {
  const key = (includeTargets ? "targets|" : "") + stocks.map((s) => s.label).join(",");
  session.panels ??= new Map();
  const cached = session.panels.get(key);
  if (cached && Date.now() - cached.at < 300000) return cached.val;
  const val = (async () => {
    const holdings = await resolveListings(session, stocks);
    const fieldsPerStock = includeTargets ? factorFields : stockFields;
    const fields = [
      ...new Set([
        "spx.price",
        ...holdings.filter((s) => s.tag).flatMap((s) => fieldsPerStock.map((f) => s.tag + "." + f)),
      ]),
    ];
    const series = await calculatorFields(session, fields, 800);
    const panel = marketPanel(holdings, series, "Live Reflexivity Calculator");
    if (includeTargets) panel.requestedTargets = true;
    return panel;
  })();
  if (session.panels.size >= 5) session.panels.delete(session.panels.keys().next().value);
  session.panels.set(key, { at: Date.now(), val });
  try {
    return await val;
  } catch (error) {
    if (session.panels.get(key)?.val === val) session.panels.delete(key);
    throw error;
  }
}
async function readMarketBeta(session, stocks, window) {
  const holdings = await resolveListings(session, stocks);
  const tags = [...new Set([benchmarkTag, ...holdings.map((s) => s.tag).filter(Boolean)])];
  const fields = await calculatorFields(
    session,
    tags.map((tag) => tag + ".price"),
    Math.ceil(betaWindows[window] * 1.5) + 8,
  );
  return marketBeta(holdings, new Map(tags.map((t) => [t, fields.get(t + ".price")])), window);
}

// A Knowledge Graph theme as a price factor: its top-ranked companies and the basket's own ranks.
async function readThemeFactor(session, theme, stocks, size) {
  const key = JSON.stringify([theme, size, stocks.map(s => s.label)]);
  session.themes ??= new Map();
  const cached = session.themes.get(key);
  if (cached && Date.now() - cached.at < 300000) return cached.val;
  const val = (async () => {
    const { page, links } = await usingClient(session, async client => {
      const page = await callDataTool(client, "find_theme_companies", { theme, limit: size }, "relationships");
      const resolved = page.interpretations?.[0];
      if (resolved && resolved.status !== "resolved")
        throw new ChartError(404, "Reflexivity could not resolve this theme." + (resolved.candidates?.length
          ? " Try " + resolved.candidates.slice(0, 4).map(c => c.label).join(", ") + "." : ""));
      const ref = resolved?.selected?.ref ?? page.relationships[0]?.source?.ref ?? theme.ref;
      const links = stocks.length ? await callDataTool(client, "find_theme_companies", {
        theme: { ref }, securities: stocks.map(s => chartSecurity(s.label)), limit: 50, partial_ok: true,
      }, "relationships") : { relationships: [] };
      return { page, links };
    });
    const companies = themeCompanies(page);
    if (!companies.length) throw new ChartError(404, "The Knowledge Graph returned no companies for this theme.");
    const series = await calculatorFields(session, ["spx.price", ...companies.map(c => c.tag + ".price")], 800);
    const panel = marketPanel(companies, series, "Live Reflexivity Calculator");
    const source = page.relationships[0]?.source;
    const selected = page.interpretations?.[0]?.selected;
    return {
      theme: { ref: selected?.ref ?? source?.ref ?? theme.ref, label: selected?.label ?? source?.label ?? theme.query },
      graphAsOf: page.data_as_of, source: panel.source, days: panel.days, asOf: panel.asOf,
      constituents: panel.assets.map((asset, i) => ({ ...companies[i], price: asset.price ?? null, issue: asset.issue })),
      links: links.relationships.map(edge => ({ ref: edge.target?.ref, rank: edge.rank, label: edge.target?.label })),
    };
  })();
  if (session.themes.size >= 8) session.themes.delete(session.themes.keys().next().value);
  session.themes.set(key, { at: Date.now(), val });
  try {
    return await val;
  } catch (error) {
    if (session.themes.get(key)?.val === val) session.themes.delete(key);
    throw error;
  }
}

const monitor = createMonitor({
  directory: process.env.BASKET_WATCH_DIR || fileURLToPath(new URL("./.basket-watch/" + port, import.meta.url)),
  market: (session,draft,rules) => watchPanel(session,draft,rules,loadPanel),
  study: async () => {
    const panel = await loadStudy();
    if (!panel) return null;
    const extra = await readFile(new URL("./watch-study.json",import.meta.url),"utf8").then(JSON.parse).catch(e => {
      if (e.code !== "ENOENT") throw e;
      return null;
    });
    return extra?.days?.join(",") === panel.days.join(",") ? {...panel,sensitivity:extra.sensitivity} : panel;
  },
  agent: createAgent(),
});
const watchActions = new Set(["preview","draft","save","positions","bind","check","pause","resume","remove"]);

const server = createServer(async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  if (req.headers.host !== "127.0.0.1:" + port) return json(res, 403, { error: "Use " + origin + "." });
  if (req.method === "POST" && req.headers.origin !== origin) return json(res, 403, { error: "Invalid request origin." });
  const url = new URL(req.url, origin);
  if (req.method === "GET" && files[url.pathname]) {
    const [file, type] = files[url.pathname];
    res.writeHead(200, { "Content-Type": type });
    res.end(await readFile(new URL("./public/" + file, import.meta.url)));
    return;
  }
  const session = sessionFor(req, res);
  const service = url.pathname.startsWith("/oauth/calculator/") ? calculator : research;
  const credentials = service === calculator ? session.calculator : session;
  const authRoot = oauthPath(service);
  try {
    if (url.pathname === "/api/watch" || url.pathname.startsWith("/api/watch/")) {
      const owner = monitor.owner(ownerKey(req,res,port), session);
      const action = url.pathname.split("/")[3] || "status";
      if (req.method === "GET" && action === "stream") {
        res.writeHead(200,{"Content-Type":"text/event-stream","Connection":"keep-alive","X-Accel-Buffering":"no"});
        res.write("retry: 4000\n\n");
        const unsubscribe = monitor.subscribe(owner, () => res.write("event: update\ndata: {}\n\n"));
        const keepalive = setInterval(() => res.write(": keep-alive\n\n"),25000);
        res.on("close",()=>{clearInterval(keepalive);unsubscribe();});
        return;
      }
      if (req.method === "GET" && action === "status") return json(res,200,await monitor.run(owner,"status"));
      if (req.method === "POST" && watchActions.has(action))
        return json(res,200,await monitor.run(owner,action,await readJson(req)));
      return json(res,404,{error:"Unknown monitor operation."});
    }
    if (req.method === "GET" && url.pathname === "/api/status") {
      return json(res, 200, { watch:true, connected: Boolean(session.tokens), calculatorConnected: Boolean(session.calculator.tokens), priceConfigured });
    }
    if (req.method === "GET" && url.pathname === "/api/sample") {
      return json(res, 200, sample?.result ?? null);
    }
    if (req.method === "POST" && url.pathname === authRoot + "/start") {
      if (credentials.pending && Date.now() - credentials.pending.created < 600000) {
        if (credentials.pending.url) return json(res, 200, { url: credentials.pending.url });
        return json(res, 409, { error: "Sign-in is starting. Try again shortly." });
      }
      credentials.pending = { state: random(), created: Date.now() };
      try {
        const outcome = await authorize(credentials, service);
        if (outcome === "REDIRECT" && credentials.pending.url) {
          return json(res, 200, { url: credentials.pending.url });
        }
        return json(res, 200, { connected: outcome === "AUTHORIZED" });
      } finally {
        if (!credentials.pending?.url) delete credentials.pending;
      }
    }
    if (req.method === "GET" && url.pathname === authRoot + "/callback") {
      const state = url.searchParams.get("state");
      const code = url.searchParams.get("code");
      const target = "/?auth=";
      if (!credentials.pending?.url || !state || Date.now() - credentials.pending.created > 600000 ||
          !/^[\w-]{43}$/.test(state) ||
          !timingSafeEqual(Buffer.from(state), Buffer.from(credentials.pending.state))) {
        return redirect(res, target + "failed");
      }
      // Consume the state before the exchange. The verifier remains available to the SDK.
      delete credentials.pending.url;
      try {
        if (!code) return redirect(res, target + "failed");
        const outcome = await authorize(credentials, service, code);
        return redirect(res, target + (outcome === "AUTHORIZED" ? "connected" : "failed"));
      } catch {
        return redirect(res, target + "failed");
      } finally {
        delete credentials.pending;
      }
    }
    if (req.method === "POST" && url.pathname === "/api/disconnect") {
      delete session.tokens;
      delete session.pending;
      session.calculator = {};
      session.refs.clear();
      session.scenarios.clear();
      session.panels?.clear();
      return json(res, 200, { connected: false });
    }
    if (req.method === "GET" && url.pathname === "/api/study") return json(res, 200, await loadStudy());
    if (req.method === "POST" && url.pathname === "/api/explain") {
      const { facts } = await readJson(req);
      if (
        !Array.isArray(facts) ||
        !facts.length ||
        facts.length > 12 ||
        facts.some(
          (f, i) => f?.id !== "F" + (i + 1) || typeof f.text !== "string" || f.text.length > 650,
        )
      )
        return json(res, 400, { error: "Supply a small set of calculated comparison facts." });
      return json(res, 200, await explainFacts(facts));
    }
    if (
      req.method === "POST" &&
      ["/api/market-panel", "/api/news-events", "/api/peer-candidates"].includes(url.pathname)
    ) {
      if (!session.tokens)
        return json(res, 401, {
          service: research,
          error: "Connect to Reflexivity to identify the listings.",
        });
      const body = await readJson(req);
      let stocks;
      try {
        const indexOnly = url.pathname === "/api/market-panel" && body.benchmarkOnly === true && body.basket === "";
        stocks = indexOnly ? [] : parseBasket(body.basket);
      } catch (error) {
        return json(res, 400, { error: error.message });
      }
      if (url.pathname === "/api/market-panel") {
        if (!session.calculator.tokens)
          return json(res, 401, {
            service: calculator,
            error: "Connect Calculator to load historical series.",
          });
        return json(res, 200, await loadPanel(session, stocks, body.includeTargets === true));
      }
      const subjects = stocks.map((s) => chartSecurity(s.label));
      if (url.pathname === "/api/peer-candidates") {
        const data = await usingClient(session, (c) =>
          callDataTool(
            c,
            "get_company_competitors",
            { securities: subjects, limit: 8, partial_ok: true },
            "competitors",
          ),
        );
        return json(res, 200, {
          candidates: data.competitors.map((x) => ({
            ticker: x.ticker,
            name: x.label,
            exchange: x.exchange,
          })),
          asOf: data.data_as_of,
        });
      }
      const from = new Date(Date.now() - 180 * 86400000).toISOString().slice(0, 10);
      const data = await usingClient(session, (c) =>
        callDataTool(
          c,
          "search_insights",
          { subjects, types: ["company_catalyst", "earnings_recap"], from, limit: 35, partial_ok: true },
          "insights",
        ),
      );
      const listings = stocks.map((stock, i) => resolveBetaHolding(stock, data.interpretations?.[i]));
      return json(res, 200, {
        events: scopedResearchEvents(data.insights, listings),
        unresolved: listings.filter(item => !item.tag).map(item => item.label),
        sources: data.source_status,
      });
    }
    if (req.method === "POST" && url.pathname === "/api/theme-factor") {
      if (!session.tokens) return json(res, 401, { service: research, error: "Connect to Reflexivity to read the Knowledge Graph." });
      if (!session.calculator.tokens) return json(res, 401, { service: calculator, error: "Connect Calculator to load theme price histories." });
      const body = await readJson(req);
      let theme, stocks;
      try {
        theme = themeInput(body.theme);
        stocks = body.basket ? parseBasket(body.basket) : [];
      } catch (error) {
        return json(res, error.status ?? 400, { error: error.message });
      }
      const size = [10, 20, 30].includes(body.size) ? body.size : 20;
      return json(res, 200, await readThemeFactor(session, theme, stocks, size));
    }
    if (req.method === "POST" && url.pathname === "/api/evidence-batch") {
      const { refs, mode } = await readJson(req);
      if (
        !Array.isArray(refs) ||
        refs.length > 10 ||
        refs.some((r) => typeof r !== "string" || r.length > 500)
      )
        return json(res, 400, { error: "Invalid evidence selection." });
      if (mode === "sample")
        return json(res, 200, { evidence: refs.map((r) => sample?.evidence?.[r]).filter(Boolean) });
      if (!session.tokens)
        return json(res, 401, { service: research, error: "Connect to capture live evidence." });
      if (refs.some((r) => !session.refs.has(r)))
        return json(res, 409, { error: "Refresh the graph before capturing evidence." });
      const data = await usingClient(session, (c) =>
        callDataTool(c, "get_relationship_evidence", { refs, partial_ok: true }, "evidence"),
      );
      return json(res, 200, { evidence: data.evidence });
    }
    if (req.method === "POST" && url.pathname === "/api/beta") {
      if (!session.tokens) return json(res, 401, { service: research, error: "Connect to Reflexivity to identify your holdings." });
      if (!session.calculator.tokens) return json(res, 401, { service: calculator, error: "Connect Calculator to read historical prices." });
      let stocks, window;
      try {
        const body = await readJson(req);
        stocks = parseBasket(body.basket);
        window = body.window;
      } catch (error) { return json(res, 400, { error: error.message }); }
      if (!Object.hasOwn(betaWindows, window)) return json(res, 400, { error: "Choose a supported beta window." });
      return json(res, 200, await readMarketBeta(session, stocks, window));
    }
    if (req.method === "POST" && ["/api/scenarios", "/api/forecast", "/api/prices"].includes(url.pathname)) {
      if (!session.tokens) return json(res, 401, { error: "Connect to Reflexivity to load ticker charts." });
      const { ticker, ref, period } = await readJson(req);
      if (url.pathname === "/api/scenarios") return json(res, 200, await listScenarios(session, ticker));
      if (url.pathname === "/api/prices") {
        if (!Object.hasOwn(periods, period)) throw new ChartError(400, "Choose a supported price range.");
        if (!priceConfigured) throw new ChartError(503, "Reflexivity Price History API credentials are required.");
        const subject = chartSecurity(ticker);
        const result = await usingClient(session, client => callDataTool(client, "get_company_relationships", {
          securities: [subject], limit: 1, partial_ok: true,
        }, "relationships"));
        const security = resolvedSecurity(result);
        const points = await getDailyPrices(security, period);
        return json(res, 200, { security, points });
      }
      if (!session.scenarios.has(ref)) throw new ChartError(404, "Select a scenario for this ticker again.");
      const result = await usingClient(session, client => callDataTool(client, "get_insights", {
        refs: [ref], include: ["summary", "statistics"], partial_ok: true,
      }, "insights"));
      const insight = result.insights.find(item => item.ref === ref && item.subject_ref === session.scenarios.get(ref));
      if (!insight) throw new ChartError(404, "Reflexivity did not return this scenario.");
      return json(res, 200, {
        title: insight.title, published: insight.published_at, direction: insight.direction,
        horizon: insight.scenario?.best_horizon, points: scenarioSeries(insight),
      });
    }
    if (req.method === "POST" && url.pathname === "/api/analyze") {
      if (!session.tokens) return json(res, 401, { error: "Connect to Reflexivity to run a live analysis." });
      let stocks;
      try { stocks = parseBasket((await readJson(req)).basket); }
      catch (error) { return json(res, 400, { error: error.message }); }
      if (session.analysisRunning) return json(res, 409, { error: "An analysis is already running." });
      session.analysisRunning = true;
      try {
        const result = await usingClient(session, client => analyze(client, stocks));
        session.refs = new Set(result.exposures.flatMap(group => group.members.map(member => member.ref)));
        return json(res, 200, result);
      } finally {
        session.analysisRunning = false;
      }
    }
    if (req.method === "POST" && url.pathname === "/api/evidence") {
      const { ref, mode } = await readJson(req);
      if (mode === "sample") {
        const item = sample && Object.hasOwn(sample.evidence, ref) && sample.evidence[ref];
        return item ? json(res, 200, item) : json(res, 404, { error: "No saved evidence for this relationship." });
      }
      if (!session.tokens) return json(res, 401, { error: "Reconnect to Reflexivity to open live evidence." });
      if (!session.refs.has(ref)) return json(res, 404, { error: "Run the basket analysis again to open this relationship." });
      const result = await usingClient(session, client => callDataTool(client, "get_relationship_evidence",
        { refs: [ref], partial_ok: true }, "evidence"));
      return result.evidence.length ? json(res, 200, result.evidence[0]) :
        json(res, 404, { error: "Reflexivity did not return evidence for this relationship." });
    }
    return json(res, 404, { error: "Page not found." });
  } catch (error) {
    if (error instanceof MonitorError) return json(res,error.status,{error:error.message});
    if (error instanceof ChartError) return json(res, error.status, { error: error.message, service: error.service });
    return json(res, 502, { error: url.pathname === authRoot + "/start"
      ? "Reflexivity sign-in could not start. Try again." : "The request to Reflexivity failed. Try again." });
  }
});

server.listen(port, "127.0.0.1", () => console.log("Basket Explorer is running at " + origin));
