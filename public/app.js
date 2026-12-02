import { createCharts, renderExposurePie } from "./charts.js";
import { createBetaView } from "./beta-view.js";

import {valueBook,projectGraph} from "./portfolio.js";
import {stockFor,sum} from "./risk-engine.js";
import {usd,pct,button} from "./view-helpers.js";
import {overlap,trimPreview,productRevenue,geographicRevenue} from "./overlap-view.js";
import {createRiskView} from "./risk-view.js";
import {createBenchmarkView, createFactorBenchmarks} from "./benchmark-view.js";
import {createThemeView} from "./theme-view.js";
import {createCompareView, snapshots} from "./compare-view.js";
import {createReplayView,showReplayExample} from "./replay-view.js";
import {createOptimizeView} from "./optimize-view.js";

const byId = id => document.getElementById(id);
const categories = {
  macro_theme: "Macro themes",
  financial_theme: "Financial themes",
  theme: "Business themes",
  product: "Products",
  country: "Countries",
  region: "Regions",
};
const statusLabels = {
  partial: "Partial graph coverage",
  ambiguous: "Ambiguous listing",
  unavailable: "Graph unavailable",
  not_found: "Ticker not found",
  unauthorized: "Access unavailable",
  unsupported: "Unsupported listing",
  no_edges: "No graph relationships",
  duplicate: "Weight combined with another listing entry",
};
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const basketKey = "reflexivity-basket-input";
const positionsKey = "reflexivity-positions-v1";
const listingPattern = /^[A-Z0-9][A-Z0-9./-]{0,19}(?:@[A-Z0-9_-]{1,20})?$/i;
const weightPattern = /^(?:\d+(?:\.\d+)?|\.\d+)$/;
const maxPositions = 20;
const detail = byId("details");
const categoryKey = "reflexivity-exposure-category";
const initialCategory = new URLSearchParams(location.search).get("category") ?? sessionStorage.getItem(categoryKey);
let selected = Object.hasOwn(categories, initialCategory) ? initialCategory : "macro_theme";
if (initialCategory && initialCategory !== selected) {
  sessionStorage.setItem(categoryKey, selected);
  const url = new URL(location.href);
  if (url.searchParams.has("category")) {
    url.searchParams.set("category", selected);
    history.replaceState(null, "", url);
  }
}
let result, mode, connected = false, busy = false;
let calculatorConnected = false;
let evidenceCache = new Map();
let positions = [];
const charts = createCharts(request);
const beta = createBetaView(request, beginConnection);
const views = ["exposures", "themes", "risk", "events", "compare", "beta", "optimize", "charts"];
let activeView="exposures", basis="dollars", cashInput="0", study, livePanel, panel, book, rawGraph, valuationIssue;
let marketMessage="", marketLoading=false, marketToken=0, scenarioValue=100000;
function valueForReplay(replayPanel) {
  const issue=validatePositions(positions);
  return issue ? {issue} : valueBook(positions.map(p=>({...p,weight:cleanSize(p.weight)})),basis,cashInput,replayPanel);
}
const context=()=>({book,graph:result,panel,study,mode,entries:positions,basis,cashInput,issue:valuationIssue,evidenceCache,connected,calculatorConnected,valueForReplay});
const drawRisk=createRiskView(context),drawCompare=createCompareView(context,request,restoreVersion),drawEvents=createReplayView(context,request);
const drawBenchmark=createBenchmarkView(()=>({book,panel,marketLoading,marketMessage}),loadMarket);

views.push("watch");
let exposureMonitor;
function watchDraft() {
  if (validatePositions(positions) || !Number.isFinite(Number(cashInput)) || Number(cashInput) < 0) return null;
  return {basis, cash:Number(cashInput), entries:positions.map(p=>({ticker:p.ticker.trim().toUpperCase(),weight:Number(cleanSize(p.weight))}))};
}

const sectionKey = "basket-benchmark-section";
const linkedSection = new URLSearchParams(location.search).get("section") ??
  (location.hash === "#benchmark-performance" ? "market" : location.hash === "#factor-benchmarks" ? "factors" : null);
let benchmarkSection = (linkedSection ?? sessionStorage.getItem(sectionKey)) === "factors" ? "factors" : "market";
sessionStorage.setItem(sectionKey, benchmarkSection);
const factors = createFactorBenchmarks(context, snapshots, request, beginConnection);
const themes = createThemeView({context, request, connect: beginConnection, loadMarket, market: () => ({marketLoading, marketMessage})});
const drawOptimize = createOptimizeView(context, {apply: applyWeights, factors: () => [themes.factor()].filter(Boolean)}, byId("optimize-body")).draw;

function chooseBenchmarkSection(section) {
  benchmarkSection = section;
  sessionStorage.setItem(sectionKey, section);
  const url = new URL(location.href);
  url.searchParams.set("view", "beta");
  url.searchParams.set("section", section);
  url.hash = section === "factors" ? "factor-benchmarks" : "benchmark-performance";
  history.replaceState(null, "", url);
  showView("beta");
}
byId("country-section").onclick = () => {
  const link=new URL(location.href);
  link.searchParams.set("view","watch");link.searchParams.delete("section");link.hash="country-currency";
  history.replaceState(null,"",link);
  showView("watch");exposureMonitor?.setArea("proxies");
};
byId("market-section").onclick = () => chooseBenchmarkSection("market");
byId("factor-section").onclick = () => chooseBenchmarkSection("factors");

function panelIsVisible(panelId) {
  return activeView === panelId;
}

function analysisView() {
  exposureMonitor?.update(activeView === "watch");
  updateExposureView();
  const inBenchmark = activeView === "beta";
  const inFactors = inBenchmark && benchmarkSection === "factors";
  byId("benchmark-sections").hidden = !inBenchmark;
  byId("market-section").setAttribute("aria-pressed", String(!inFactors));
  byId("factor-section").setAttribute("aria-pressed", String(inFactors));
  byId("factor-benchmarks").hidden = !inFactors;
  byId("beta-view").hidden = !inBenchmark || inFactors;
  factors.setActive(inFactors);
  themes.setActive(activeView === "themes");
  const comparison=byId("benchmark-performance");
  comparison.hidden=inFactors || !["dashboard","exposures","risk","beta"].includes(activeView);
  if (!comparison.hidden) drawBenchmark();
  if (panelIsVisible("risk")) drawRisk();
  if (panelIsVisible("compare")) drawCompare();
  if (panelIsVisible("events")) drawEvents();
  if (panelIsVisible("optimize")) drawOptimize();
}

function showView(view) {
  activeView = views.includes(view) ? view : "exposures";
  for (const id of views) {
    byId(id + "-view").hidden = !panelIsVisible(id);
    byId("show-" + id).setAttribute("aria-pressed", String(id === activeView));
  }
  sessionStorage.setItem("reflexivity-basket-view", activeView);
  charts.setActive(panelIsVisible("charts"));
  beta.setActive(panelIsVisible("beta") && benchmarkSection === "market");
  analysisView();
}
for (const view of views) {
  byId("show-" + view).addEventListener("click", () => {
    showView(view);
    const url = new URL(location.href);
    url.searchParams.set("view", view);
    if (view === "beta") {
      url.searchParams.set("section", benchmarkSection);
      url.hash = benchmarkSection === "factors" ? "factor-benchmarks" : "benchmark-performance";
    } else {
      url.searchParams.delete("section");
      if (["#factor-benchmarks", "#benchmark-performance"].includes(url.hash)) url.hash = "";
    }
    if (panelIsVisible("exposures")) url.searchParams.set("category", selected);
    else url.searchParams.delete("category");
    history.replaceState(null, "", url);
  });
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function displayAmount(value, unit) {
  const precision = unit === "dollars" && value >= 0.01 ? 2 : 8;
  return String(Number(value.toFixed(precision)));
}

function importBasket(text) {
  const delimiter = /[:=]/.test(text) ? /[\n;]+|,\s*(?=[A-Z0-9][A-Z0-9.@/_-]*\s*[:=])/i : /[\n,;]+/;
  const tokens = text
    .trim()
    .split(delimiter)
    .flatMap((part) => (/[:=]/.test(part) ? [part.trim()] : part.trim().split(/\s+/)))
    .filter(Boolean);
  if (!tokens.length || tokens.length > maxPositions) throw Error("Enter between 1 and 20 tickers.");
  const entries = tokens.map((token) => {
    const [ticker, weight, ...extra] = token.split(/[:=]/).map((part) => part.trim());
    if (extra.length) throw Error("Use a format like AAPL:60, MSFT:40.");
    return {
      ticker: ticker.toUpperCase(),
      weight:
        weight === undefined ? undefined : basis === "weight" ? weight.replace(/\s*%$/, "") : weight,
    };
  });
  if (
    entries.some((position) => position.weight !== undefined) &&
    entries.some((position) => position.weight === undefined)
  ) {
    throw Error("Enter a weight for every ticker, or leave all weights out.");
  }
  const suggested =
    basis === "dollars"
      ? book?.nav && book?.basis === "dollars"
        ? (book.nav * (1 - book.cash)) / entries.length
        : 10000
      : basis === "shares"
        ? 1
        : 100 / entries.length;
  const next = entries.map((position) => ({
    ...position,
    weight: position.weight ?? String(+suggested.toFixed(7)),
  }));
  const error = validatePositions(next);
  if (error) throw Error(error);
  return next;
}

function validatePositions(entries) {
  if (!entries.length)
    return Number(cashInput) > 0 ? undefined : "Add a position or enter a cash balance.";
  const seen = new Set();
  for (const [index, position] of entries.entries()) {
    const ticker = position.ticker.trim().toUpperCase();
    const weight = cleanSize(position.weight);
    if (!listingPattern.test(ticker)) return "Enter a valid ticker in position " + (index + 1) + ".";
    if (!weightPattern.test(weight) || Number(weight) <= 0 || Number(weight) > 1e12) {
      return "Enter a positive position size up to 1 trillion for " + ticker + ".";
    }
    if (seen.has(ticker)) return ticker + " appears more than once.";
    seen.add(ticker);
  }
}

function setEditorMessage(id, text) {
  const node = byId(id);
  node.hidden = !text;
  node.textContent = text || "";
}

function cleanSize(value) {
  let text=String(value).trim();if(basis==="dollars")text=text.replace(/^\$\s*/,"");
  if(/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text))text=text.replaceAll(",","");
  return text;
}
function savePositions() {
  sessionStorage.setItem("basket-entry-v2",JSON.stringify({basis,cashInput,scenarioValue}));
  sessionStorage.setItem(positionsKey, JSON.stringify(positions));
}

function restorePositions() {
  try {
    const settings=JSON.parse(sessionStorage.getItem("basket-entry-v2")||"null");
    const saved = JSON.parse(sessionStorage.getItem(positionsKey));
    if(settings&&["weight","shares","dollars"].includes(settings.basis)){basis=settings.basis;cashInput=String(settings.cashInput??0);scenarioValue=Number(settings.scenarioValue)||100000;}
    else if(saved||sessionStorage.getItem(basketKey))basis="weight";
    if (Array.isArray(saved) && saved.length <= maxPositions && saved.every(position =>
      typeof position?.ticker === "string" && typeof position.weight === "string"
    )) return saved;
    const legacy = sessionStorage.getItem(basketKey);
    if (legacy) return importBasket(legacy);
  } catch {
    // A malformed draft can be replaced with a valid sample.
  }
  basis="dollars"; cashInput="0"; return importBasket("AAPL:10000, MSFT:10000, NVDA:10000");
}

function makeInput(type, index, value) {
  const input = element("input", undefined, "position-input " + type + "-input");
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.value = value;
  input.setAttribute("aria-label", (type === "ticker" ? "Ticker" : basis==="dollars"?"Value in USD":basis==="shares"?"Shares":"Weight") + " for position " + (index + 1));
  input.setAttribute("aria-describedby", "weight-help");
  if (type === "ticker") {
    input.maxLength = 41;
    input.placeholder = "Ticker";
    input.autocapitalize = "characters";
  } else {
    input.inputMode = "decimal";
    input.maxLength = 24;
  }
  input.addEventListener("input", () => {
    positions[index][type] = type === "ticker" ? input.value.toUpperCase() : input.value;
    if (input.value !== positions[index][type]) input.value = positions[index][type];
    setEditorMessage("position-error", "");
    updateAllocation();
    savePositions();
  });
  return input;
}

function renderPositions(focusIndex) {
  byId("entry-basis").value=basis;byId("cash-input").value=cashInput;
  byId("unit-head").textContent=basis==="dollars"?"Value ($)":basis==="shares"?"Shares":"Weight";
  byId("cash-label").textContent=basis==="weight"?"Cash (% of basket)":"Cash (USD)";
  byId("basket").placeholder=basis==="dollars"?"AAPL:60000, NVDA:40000":basis==="shares"?"AAPL:120, NVDA:80":"AAPL:60, NVDA:40";
  byId("conversion-nav").hidden=basis!=="weight";
  byId("reference-value").value=String(scenarioValue);
  const list = byId("position-list");
  list.replaceChildren();
  for (const [index, position] of positions.entries()) {
    const row = element("li", undefined, "position-grid position-row");
    const ticker = makeInput("ticker", index, position.ticker);
    const weight = makeInput("weight", index, position.weight);
    const allocation = element("output", "—", "position-allocation");
    allocation.setAttribute("aria-label", "Allocation for position " + (index + 1));
    allocation.setAttribute("aria-live", "off");
    const remove = element("button", "×", "remove-position");
    remove.type = "button";
    remove.title = "Remove position";
    remove.setAttribute("aria-label", "Remove position " + (index + 1));
    remove.addEventListener("click", () => {
      positions.splice(index, 1);
      renderPositions(Math.min(index, positions.length - 1));
      savePositions();
    });
    row.append(ticker, weight, allocation, remove);
    list.append(row);
  }
  byId("position-count").textContent = positions.length + (positions.length === 1 ? " position" : " positions");
  byId("add-position").disabled = positions.length >= maxPositions;
  byId("add-position").textContent = positions.length >= maxPositions ? "20-position limit reached" : "+ Add position";
  byId("equalize").disabled = busy || positions.length < 2;
  setEditorMessage("position-error", "");
  updateAllocation();
  if (focusIndex !== undefined) {
    (list.children[focusIndex]?.querySelector(".ticker-input") ?? byId("add-position")).focus();
  }
}

function updateAllocation() {
  const labels = positions.map((p) => p.ticker.trim().toUpperCase());
  const panels = [livePanel, study].filter(Boolean);
  panel = panels.find((p) => labels.every((l) => stockFor(p, l))) ?? panels[0];
  valuationIssue = validatePositions(positions);
  book = valuationIssue
    ? { issue: valuationIssue }
    : valueBook(
        positions.map((p) => ({ ...p, weight: cleanSize(p.weight) })),
        basis,
        cashInput,
        panel,
      );
  valuationIssue ||= book.issue;
  const weights = book.stocks?.map((s) => s.weight) ?? positions.map(() => 0);
  const bar = byId("allocation-bar");
  bar.replaceChildren();
  [...byId("position-list").children].forEach((row, i) => {
    row.querySelector("output").textContent = valuationIssue ? "—" : percent.format(weights[i]);
    if (!valuationIssue) {
      const seg = element("span", undefined, "allocation-segment");
      seg.style.flexGrow = String(weights[i]);
      seg.title = labels[i] + " · " + pct(weights[i]);
      bar.append(seg);
    }
  });
  if (book.cash > 0) {
    const seg = element("span", undefined, "allocation-segment cash-segment");
    seg.style.flexGrow = String(book.cash);
    seg.title = "Cash · " + pct(book.cash);
    bar.append(seg);
  }
  byId("allocation-total").textContent = valuationIssue ? "—" : book.nav ? usd(book.nav) : "100%";
  byId("weight-help").textContent =
    valuationIssue ||
    (basis === "weight"
      ? "Relative stock weights share the equity allocation."
      : "Allocation = position value ÷ total basket value.") +
      " Cash: " +
      pct(book.cash) +
      ".";
  byId("load-data").disabled = marketLoading;
  byId("load-data").textContent = marketLoading ? "Loading market data…" : "Load market data";
  const known = labels.filter((l) => stockFor(panel, l)?.price?.at(-1) > 0).length;
  byId("data-source").textContent =
    marketMessage ||
    (panel
      ? panel.source +
        " · " +
        panel.asOf +
        " · closes for " +
        known +
        " of " +
        labels.length +
        " positions."
      : "Load USD closes for share valuation and risk.");
  result = projectGraph(rawGraph, book);
  if (result) {
    const coverage = sum(
      result.holdings
        .filter((h) => ["ok", "partial", "duplicate"].includes(h.status))
        .map((h) => h.weight),
    );
    byId("report").hidden = false;
    byId("source-label").textContent =
      "Reflexivity Knowledge Graph · " +
      (rawGraph.asOf ? date.format(new Date(rawGraph.asOf)) + " · " : "") +
      pct(coverage) +
      " of basket weight returned relationships";
    renderHoldings();
  } else {
    byId("report").hidden = true;
    byId("holdings-panel").hidden = true;
  }
  byId("stale").hidden = !result || !result.holdings.some((h) => h.status === "unavailable");
  charts.setTickers([...new Set(labels.filter((t) => listingPattern.test(t)))]);
  beta.setPanel(panel);
  beta.setPositions(
    positions,
    weights,
    valuationIssue ||
      (!labels.length ? "The basket contains only cash. Its market beta is zero." : null),
  );
  analysisView();
}
async function request(path, body) {
  const response = await fetch(path, body === undefined ? undefined : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 401) {
      if (data.service === "calculator") setCalculator(false);
      else setConnection(false);
    }
    throw Error(data.error || "The request failed.");
  }
  return data;
}

function message(text, error = false) {
  const node = byId("notice");
  node.hidden = !text;
  node.classList.toggle("error", error);
  node.textContent = text || "";
}

function setConnection(value) {
  connected = value;
  byId("connection-state").textContent = value ? "Reflexivity connected" : "Reflexivity disconnected";
  byId("connect").textContent = value ? "Disconnect" : "Connect to Reflexivity";
  charts.setConnected(value);
  if(!value){livePanel=undefined;marketMessage="";}
  beta.setConnections(connected, calculatorConnected);
}

function setCalculator(value) {
  calculatorConnected = value;
  beta.setConnections(connected, calculatorConnected);
}

async function beginConnection(service) {
  savePositions();
  const isCalculator = service === "calculator";
  const auth = await request(isCalculator ? "/oauth/calculator/start" : "/oauth/start", {});
  if (auth.url) window.location.assign(auth.url);
  else if (isCalculator) setCalculator(Boolean(auth.connected));
  else setConnection(Boolean(auth.connected));
}

function applyLinkedBasket() {
  const linkedBasket = new URLSearchParams(location.hash.slice(1)).get("basket");
  if (linkedBasket === null) return false;
  // Read once so edits survive reloads and OAuth redirects.
  history.replaceState(null, "", location.pathname + location.search);
  try {
    basis="weight";cashInput="0";positions = importBasket(linkedBasket);
    savePositions();
    renderPositions();
    return true;
  } catch (error) {
    setEditorMessage("position-error", error.message);
    return false;
  }
}
window.addEventListener("hashchange", () => {
  if (applyLinkedBasket()) showView(new URLSearchParams(location.search).get("view") || activeView);
});

function setBusy(value) {
  busy = value;
  byId("analyze").disabled = value;
  byId("sample").disabled = value;
  byId("connect").disabled = value;
  byId("position-fields").disabled = value;
  byId("equalize").disabled = value || positions.length < 2;
  byId("apply-paste").disabled = value;
  byId("basket").disabled = value;
  byId("analyze").textContent = value ? "Analyzing…" : "Analyze positions";
}

function legend(group) {
  const directions = Object.keys(group.direction);
  if (directions.length > 1) return " · mixed direction";
  return directions.length ? " · " + directions[0] : "";
}

function renderHoldings() {
  const panel = byId("holdings");
  panel.replaceChildren();
  for (const holding of result.holdings) {
    const row = element("div", undefined, "holding");
    const label = element("div");
    label.append(element("strong", holding.label));
    const description = holding.status === "ok" ? holding.company :
      statusLabels[holding.status] ?? holding.status;
    if (description) label.append(element("p", description, "small muted"));
    if (holding.candidates?.length) {
      const tickers = holding.candidates.map(candidate =>
        candidate.ticker && candidate.exchange ? candidate.ticker + "@" + candidate.exchange.toUpperCase() : candidate.label
      ).filter(Boolean);
      if (tickers.length) label.append(element("p", tickers.join(", "), "small muted"));
    }
    if (holding.duplicateOf) label.append(element("p", "Combined with " + holding.duplicateOf, "small muted"));
    row.append(label, element("span", (book.nav?usd(book.nav*holding.weight)+" · ":"")+percent.format(holding.weight)));
    panel.append(row);
  }
  if (book.cash > 0) {
    const cashRow = element("div", undefined, "holding");
    cashRow.append(element("strong", "Cash"), element("span", (book.nav ? usd(book.nav * book.cash) + " · " : "") + pct(book.cash)));
    panel.append(cashRow);
  }
}

function updateExposureView() {
  const visible = panelIsVisible("exposures");
  byId("mode").hidden = !mode;
  byId("analyze").hidden = !visible;
  byId("holdings-panel").hidden = !visible || !result;
  if (visible && result) {
    renderRows();
    overlap(result, book, showDetail);
  }
}

function renderRows() {
  const list = byId("exposure-list");
  const groups = result.exposures.filter(group => group.type === selected);
  byId("product-help").hidden = selected !== "product";
  renderExposurePie(selected === "product" ? [] : groups, categories[selected], showDetail, book.cash);
  productRevenue(book,selected==="product");
  list.replaceChildren();
  for (const group of groups) {
    const row = element("li");
    const button = element("button", undefined, "exposure");
    button.type = "button";
    button.setAttribute("aria-haspopup", "dialog");
    const info = element("span");
    const count = group.members.length;
    info.append(element("span", group.label, "exposure-name"),
      element("span", count + (count === 1 ? " holding" : " holdings") + legend(group), "exposure-meta"));
    const weight = element("span", undefined, "weight");
    const bar = element("progress");
    bar.max = 1;
    bar.value = Math.min(1, group.coveredWeight);
    bar.setAttribute("aria-hidden", "true");
    weight.append(bar, element("span", percent.format(group.coveredWeight)));
    button.append(info, weight);
    button.addEventListener("click", () => showDetail(group));
    row.append(button);
    list.append(row);
  }
  if (!list.children.length) list.append(element("li", "No ranked relationships returned for this category.", "empty"));
}

function renderTabs() {
  const tabs = byId("categories");
  tabs.replaceChildren();
  for (const [key, label] of Object.entries(categories)) {
    const button = element("button", label, "tab");
    button.type = "button";
    button.setAttribute("aria-pressed", String(key === selected));
    button.setAttribute("aria-controls", "graph-exposure-panel");
    button.addEventListener("click", () => {
      selected = key;
      sessionStorage.setItem(categoryKey, selected);
      const url = new URL(location.href);
      url.searchParams.set("category", selected);
      history.replaceState(null, "", url);
      for (const sibling of tabs.children) sibling.setAttribute("aria-pressed", String(sibling === button));
      updateExposureView();
    });
    tabs.append(button);
  }
}

function display(data, source) {
  rawGraph=data;mode=source;evidenceCache=new Map();
  byId("mode").textContent=source==="sample"?"Saved graph":"Live graph";
  updateAllocation();message("");
}

const productMetricTypes = [
  ["Revenue and sales", /\b(revenue|net sales|sales of|revenues)\b/i],
  ["Growth", /\b(grew|growth|up|down|declin\w*|increas\w*|fell)\b/i],
  ["Adoption and usage", /\b(seats|active devices|installed base|customers|deployed|users|units shipped)\b/i],
  ["Orders and capacity", /\b(orders?|backlog|bookings|capacity|shipments|output)\b/i],
];
const productSentences = new Intl.Segmenter("en", { granularity: "sentence" });

function renderProductOverview(content, description) {
  content.append(element("h3", "Product overview and reported metrics", "product-metrics-title"));
  const sentences = [...productSentences.segment(description)].map(item => item.segment.trim()).filter(Boolean);
  for (const sentence of sentences) {
    const labels = /\d/.test(sentence)
      ? productMetricTypes.filter(([, pattern]) => pattern.test(sentence)).map(([label]) => label)
      : [];
    if (labels.length) {
      const tags = element("div", undefined, "product-metric-tags");
      for (const label of labels) tags.append(element("span", label));
      content.append(tags);
    }
    content.append(element("p", sentence));
  }
}

function showDetail(group,focusMember) {
  const source = mode;
  const cache = evidenceCache;
  byId("detail-title").textContent = group.label;
  byId("detail-category").textContent = categories[group.type];
  byId("detail-summary").textContent = (book.nav?usd(book.nav*group.coveredWeight)+" · ":"")+percent.format(group.coveredWeight) + " weight in linked companies · " +
    group.members.length + (group.members.length === 1 ? " holding" : " holdings") +
    " · weighted average graph rank " + group.averageRank.toFixed(1);
  const isProduct = group.type === "product";
  const list = byId("detail-members");
  list.replaceChildren();
  for (const member of [...group.members].sort((a,b)=>Number(b.ref===focusMember?.ref)-Number(a.ref===focusMember?.ref))) {
    const item = element("details", undefined, "member");
    const content = element("div");
    item.append(element("summary", member.ticker + " · rank " + member.rank +
      (member.direction ? " · " + member.direction : "") + " · " + percent.format(member.weight) + " basket weight"), content);
    let running = false;
    let loaded = false;
    async function loadEvidence() {
      if (running || loaded) return;
      running = true;
      content.replaceChildren(element("p", "Loading relationship evidence…", "small muted"));
      try {
        const evidence = cache.get(member.ref) ??
          await request("/api/evidence", { ref: member.ref, mode: source });
        cache.set(member.ref, evidence);
        content.replaceChildren();
        if (isProduct && evidence.description) renderProductOverview(content, evidence.description);
        else if (evidence.description) content.append(element("p", evidence.description));
        if (isProduct && evidence.source_evidence) content.append(element("h3", "Supporting evidence", "product-metrics-title"));
        content.append(element("p", evidence.source_evidence || "The graph returned no supporting evidence text.", "evidence"));
        content.append(element("small",member.ref,"source-ref"));
        loaded = true;
      } catch (error) {
        const retry = element("button", "Retry", "button secondary retry");
        retry.type = "button";
        retry.addEventListener("click", loadEvidence);
        content.replaceChildren(element("p", error.message), retry);
      } finally {
        running = false;
      }
    }
    item.addEventListener("toggle", () => { if (item.open) loadEvidence(); });
    list.append(item);
  }
  trimPreview(result,book,focusMember??group.members[0],applyTrim);
  geographicRevenue(book,group);
  detail.showModal();
  if (list.firstElementChild) list.firstElementChild.open = true;
}

async function loadSample(resetInput = true) {
  const data = await request("/api/sample");
  if (resetInput) {
    basis="dollars";cashInput="0";positions=importBasket("AAPL:10000, MSFT:10000, NVDA:10000");
    renderPositions();
    savePositions();
  }
  if (data) {
    display(data, "sample");
    return;
  }
  result = rawGraph = undefined;
  mode = undefined;
  evidenceCache.clear();
  byId("report").hidden = true;
  byId("mode").hidden = true;
  byId("holdings-panel").hidden = true;
  byId("holdings").replaceChildren();
  byId("exposure-list").replaceChildren();
  byId("pie-legend").replaceChildren();
  byId("detail-members").replaceChildren();
  byId("source-label").textContent = "Reflexivity Knowledge Graph";
  updateAllocation();
  message(connected ? "Select Analyze positions to load live exposures." : "Connect to Reflexivity to load live exposures.");
}

byId("close-detail").addEventListener("click", () => detail.close());
byId("basket-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (busy) return;
  const error = valuationIssue||(!positions.length?"Add an equity to fetch graph relationships.":null);
  setEditorMessage("position-error", error);
  if (error) return;
  if (!connected) {
    message("Connect to Reflexivity to analyze your basket.", true);
    return;
  }
  setBusy(true);
  message("Reading ranked graph relationships for your holdings…");
  try {
    const basket = positions.map(position => position.ticker.trim()).join(", ");
    savePositions();
    display(await request("/api/analyze", { basket }), "live");
  } catch (error) {
    message(error.message + (result ? " The previous report is still displayed." : ""), true);
  } finally {
    setBusy(false);
  }
});

byId("add-position").addEventListener("click", () => {
  if (positions.length >= maxPositions) return;
  const values = positions.map(position => Number(position.weight)).filter(value => Number.isFinite(value) && value > 0 && value <= 1e12);
  const average = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 100;
  const suggested = displayAmount(average,basis);
  positions.push({ ticker: "", weight: Number(suggested) > 0 ? suggested : "1" });
  renderPositions(positions.length - 1);
  savePositions();
});

byId("equalize").addEventListener("click", () => {
  if(valuationIssue){setEditorMessage("position-error",valuationIssue);return;}
  const target=basis==="weight"?100/positions.length:book.nav*(1-book.cash)/positions.length;
  positions.forEach((position,i)=>{position.weight=String(+(basis==="shares"?target/book.stocks[i].price:target).toFixed(8));});
  renderPositions();
  savePositions();
});

byId("apply-paste").addEventListener("click", () => {
  try {
    positions = importBasket(byId("basket").value);
    setEditorMessage("paste-error", "");
    byId("basket").value = "";
    byId("paste-positions").open = false;
    renderPositions(0);
    savePositions();
  } catch (error) {
    setEditorMessage("paste-error", error.message);
  }
});

byId("sample").addEventListener("click", async () => {
  try { await loadSample(); }
  catch (error) { message(error.message, true); }
});

byId("connect").addEventListener("click", async () => {
  if (busy) return;
  byId("connect").disabled = true;
  try {
    if (connected) {
      await request("/api/disconnect", {});
      setCalculator(false);
      setConnection(false);
      await loadSample(false);
      message("Reflexivity disconnected.");
      return;
    }
    await beginConnection("research");
  } catch (error) {
    message(error.message, true);
  } finally {
    byId("connect").disabled = false;
  }
});

function restoreVersion(snapshot) {
  basis = snapshot.entryBasis || "weight";
  cashInput = String(snapshot.cashInput ?? 0);
  positions = snapshot.entries.map((e) => ({ ...e }));
  marketMessage = "Restored " + snapshot.name + " as the editor draft. Current data apply.";
  renderPositions();
  savePositions();
  showView("exposures");
}
function applyTrim(label, delta) {
  if (!book?.stocks || !(delta > 0)) return;
  const before = book,
    newCash = before.cash + delta;
  const left = before.stocks
    .map((s) => ({ ...s, weight: s.weight - (s.label === label ? delta : 0) }))
    .filter((s) => s.weight > 1e-10);
  positions = left.map((s) => ({
    ticker: s.label,
    weight: String(
      +(
        basis === "shares"
          ? (s.weight * before.nav) / s.price
          : basis === "dollars"
            ? s.weight * before.nav
            : s.weight * 100
      ).toFixed(9),
    ),
  }));
  cashInput = String(+(basis === "weight" ? newCash * 100 : newCash * before.nav).toFixed(9));
  detail.close();
  renderPositions();
  savePositions();
}
// Set the equity sleeve to optimizer weights (shares of the whole basket). Cash is unchanged.
function applyWeights(weights) {
  if (!book?.stocks || book.issue) return;
  const before = book;
  positions = before.stocks
    .map((s) => ({ ...s, weight: weights.get(s.label) ?? s.weight }))
    .filter((s) => s.weight > 1e-9)
    .map((s) => ({
      ticker: s.label,
      weight: String(
        basis === "shares" ? +((s.weight * before.nav) / s.price).toFixed(4) : basis === "dollars" ? +(s.weight * before.nav).toFixed(2) : +(s.weight * 100).toFixed(4),
      ),
    }));
  renderPositions();
  savePositions();
}
// Worked examples own their calculation inputs. The holdings editor is only read by the primary views.
function configureExample(kind) {
  const details=byId(kind+"-example"),root=byId(kind+"-example-body");
  let loaded,calculator,loading=false;
  async function show(fetchExample=false) {
    if(!details.open)return;
    const samplePanel=study || loaded;
    if(!samplePanel){
      root.replaceChildren(element("p","The optional example data is unavailable in this copy.","small muted lab-note"));
      if(connected&&calculatorConnected){
        const load=button(loading?"Loading example…":"Load example prices",()=>show(true));
        load.disabled=loading;root.append(load);
      }
      if(fetchExample&&!loading){
        loading=true;
        try {loaded=await request("/api/market-panel",{basket:"AAPL,NVDA"});}
        catch(error){root.append(element("p",error.message,"small muted lab-note"));}
        finally{loading=false;}
        if(loaded)show();
      }
      return;
    }
    const example=valueBook([{ticker:"AAPL",weight:"60000"},{ticker:"NVDA",weight:"40000"}],"dollars","0",samplePanel);
    if(kind==="events"){showReplayExample(samplePanel,example,root);return;}
    if(!calculator){
      const content=element("div");
      root.replaceChildren(element("p","Example holdings · $60,000 AAPL and $40,000 NVDA.","small muted lab-note"),content);
      calculator=createRiskView(()=>({book:example,panel:samplePanel}),content);
    }
    calculator();
  }
  details.addEventListener("toggle",()=>{if(details.open)show();});
  return details;
}
async function loadMarket() {
  if (marketLoading) return;
  const labels = positions.map((p) => p.ticker.trim().toUpperCase());
  if (
    (!labels.length && !(book?.cash === 1 && !book.issue)) ||
    labels.some((t) => !listingPattern.test(t)) ||
    new Set(labels).size !== labels.length
  ) {
    marketMessage = "Enter unique valid tickers first.";
    updateAllocation();
    return;
  }
  const token = ++marketToken;
  marketLoading = true;
  marketMessage = "Loading Reflexivity listing and market histories…";
  updateAllocation();
  try {
    if (!connected || !calculatorConnected) {
      sessionStorage.setItem("basket-live-pending", "1");
      await beginConnection(!connected ? "research" : "calculator");
      return;
    }
    sessionStorage.removeItem("basket-live-pending");
    const loaded = await request("/api/market-panel", labels.length ? { basket: labels.join(",") } : { basket: "", benchmarkOnly: true });
    if (
      token !== marketToken ||
      positions.map((p) => p.ticker.trim().toUpperCase()).join(",") !== labels.join(",")
    )
      return;
    livePanel = loaded;
    marketMessage = "";
  } catch (e) {
    if (token === marketToken) marketMessage = e.message;
  } finally {
    if (token === marketToken) {
      marketLoading = false;
      updateAllocation();
    }
  }
}
byId("cash-input").addEventListener("input", (e) => {
  cashInput = e.target.value;
  marketMessage = "";
  updateAllocation();
  savePositions();
});
byId("reference-value").addEventListener("change", (e) => {
  if (e.target.valueAsNumber > 0) {
    scenarioValue = e.target.valueAsNumber;
    savePositions();
  }
});
byId("entry-basis").addEventListener("change", (e) => {
  const next = e.target.value;
  if (next === basis) return;
  if (book?.stocks && !book.issue) {
    const ref = book.nav ?? Number(byId("reference-value").value);
    if (!(ref > 0)) {
      e.target.value = basis;
      setEditorMessage(
        "position-error",
        "Enter a positive basket value to convert to dollars or shares.",
      );
      return;
    }
    if (next === "shares" && book.stocks.some((s) => !(s.price > 0))) {
      e.target.value = basis;
      const error = byId("position-error");
      error.hidden = false;
      error.replaceChildren(
        document.createTextNode("Load market data to convert existing values at a common close, or "),
      );
      error.append(
        button(
          "enter share counts manually",
          () => {
            basis = "shares";
            cashInput = String(+(book.cash * ref).toFixed(8));
            positions.forEach((p) => (p.weight = ""));
            renderPositions();
            savePositions();
          },
          "text-button",
        ),
      );
      return;
    }
    const old = book;
    positions = old.stocks.map((s) => ({
      ticker: s.label,
      weight: displayAmount(
        next === "weight"
          ? s.weight * 100
          : next === "shares"
            ? (ref * s.weight) / s.price
            : ref * s.weight,
        next,
      ),
    }));
    cashInput = String(+(next === "weight" ? old.cash * 100 : ref * old.cash).toFixed(8));
    scenarioValue = ref;
  } else if (positions.some((p) => p.weight.trim())) {
    e.target.value = basis;
    setEditorMessage("position-error", "Complete the current entries before converting units.");
    return;
  }
  if (basis === "weight" && next !== "weight")
    marketMessage =
      "Converted the draft using the entered basket value of " +
      usd(scenarioValue) +
      ". Edit the amounts to match your holdings.";
  basis = next;
  renderPositions();
  savePositions();
});
byId("load-data").onclick = loadMarket;
byId("open-save").onclick = () => showView("compare");
byId("open-benchmark").onclick = (event) => {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  chooseBenchmarkSection("market");
  history.replaceState(null, "", byId("open-benchmark").href);
  byId("benchmark-performance").scrollIntoView({block:"start"});
};
const examples={risk:configureExample("risk"),events:configureExample("events")};

async function start() {
  const params = new URLSearchParams(location.search);
  const auth = params.get("auth");
  positions = restorePositions();
  renderTabs();
  renderPositions();
  const preview=params.get("study")==="1";
  if (!preview) applyLinkedBasket();
  const requested=params.get("view");
  showView(preview ? (requested==="events"?"events":"risk") : requested || sessionStorage.getItem("reflexivity-basket-view"));
  try {
    const connection = await request("/api/status");
    study=await request("/api/study");
    charts.setPriceConfigured(connection.priceConfigured);
    setCalculator(Boolean(connection.calculatorConnected));
    setConnection(connection.connected);
    if (connection.watch) {
      try {
        const sheet = document.createElement("link");
        sheet.rel = "stylesheet";
        sheet.href = "/watch.css";
        document.head.append(sheet);
        const { createWatch } = await import("./watch-view.js");
        exposureMonitor = createWatch({ request, getDraft: watchDraft, context, connect: beginConnection });
        exposureMonitor.update(activeView === "watch");
      } catch {
        byId("watch-view").textContent = "The exposure monitor could not load. Refresh to reconnect.";
      }
    } else {
      byId("watch-start").textContent = "This running server predates exposure monitoring. Open the updated Explorer or restart this server to use this tab.";
    }
    await loadSample(false);
    if(preview){
      const example=examples[activeView];
      if(example){example.open=true;example.scrollIntoView({block:"start"});}
    }
    if(auth==="connected") await factors.resumeData();
    if(auth==="connected"&&sessionStorage.getItem("basket-live-pending")==="1")await loadMarket();
    if (auth === "connected" && connection.connected) {
      message("Reflexivity connected. Analyze positions to get live results.");
    }
    if (auth === "failed") {
      message("Reflexivity sign-in did not complete. Try connecting again.", true);
      beta.signInFailed();
    }
  } catch (error) {
    message(error.message, true);
  } finally {
    if (auth||params.has("study")) history.replaceState(null, "", "/?view="+activeView);
  }
}
start();
