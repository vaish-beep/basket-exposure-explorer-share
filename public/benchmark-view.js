import { benchmarkFactors as factors, benchmarkHistory, compareFactors, fixedReference, isIndexHolding, rawFactors, spxReference, stockFor } from "./risk-engine.js";
import { byId, button, el, metric, note, pct, pp, signedPct, table, usd } from "./view-helpers.js";

const dayFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});
const dayLabel = (day) => dayFormat.format(new Date(day + "T00:00:00Z"));
const basketColor = "#176956",
  indexColor = "#4c62a1";

export function createBenchmarkView(context, loadPrices) {
  const root = byId("benchmark-performance"),
    period = byId("benchmark-period");
  const canvas = byId("benchmark-chart"),
    cursor = byId("benchmark-cursor");
  const load = byId("benchmark-load"),
    driverBox = byId("benchmark-drivers");
  let path = [],
    focusedDate,
    currentPeriod = Number(period.value);
  const left = 46,
    right = 12,
    top = 12,
    bottom = 23;

  function inspect(i) {
    const point = path[i];
    if (!point) return;
    cursor.value = String(i);
    focusedDate = point.date;
    const readout =
      dayLabel(point.date) +
      (point.basket === undefined ? "" : " · Basket " + usd(point.basket * 100)) +
      " · S&P 500 " +
      usd(point.market * 100);
    byId("benchmark-readout").textContent = readout;
    cursor.setAttribute("aria-valuetext", readout);
    paint();
  }
  function paint() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h || path.length < 2 || root.hidden) return;
    const scale = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const values = path.flatMap((p) => (p.basket === undefined ? [p.market] : [p.market, p.basket]));
    const low = Math.min(...values),
      high = Math.max(...values),
      pad = Math.max((high - low) * 0.08, 0.005);
    const x = (i) => left + ((w - left - right) * i) / (path.length - 1);
    const y = (v) => top + ((high + pad - v) * (h - top - bottom)) / (high - low + 2 * pad);
    ctx.font = "11px system-ui";
    ctx.textAlign = "right";
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    for (let j = 0; j < 4; j++) {
      const level = low - pad + (j * (high - low + 2 * pad)) / 3;
      ctx.beginPath();
      ctx.moveTo(left, y(level));
      ctx.lineTo(w - right, y(level));
      ctx.strokeStyle = "#dce4e6";
      ctx.stroke();
      ctx.fillStyle = "#52646c";
      ctx.fillText("$" + (100 * level).toFixed(high - low < 0.05 ? 1 : 0), left - 6, y(level) + 4);
    }
    ctx.textAlign = "left";
    ctx.fillText(dayLabel(path[0].date), left, h - 4);
    ctx.textAlign = "right";
    ctx.fillText(dayLabel(path.at(-1).date), w - right, h - 4);
    const i = Number(cursor.value);
    ctx.strokeStyle = "#89979c";
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(x(i), top);
    ctx.lineTo(x(i), h - bottom);
    ctx.stroke();
    for (const [key, color, dash] of [
      ["basket", basketColor, []],
      ["market", indexColor, [6, 3]],
    ]) {
      if (path[0][key] === undefined) continue;
      ctx.strokeStyle = color;
      ctx.setLineDash(dash);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      path.forEach((p, j) => (j ? ctx.lineTo(x(j), y(p[key])) : ctx.moveTo(x(j), y(p[key]))));
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x(i), y(path[i][key]), 3, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  new ResizeObserver(paint).observe(canvas);
  cursor.oninput = () => inspect(Number(cursor.value));
  canvas.onpointermove = (event) => {
    if (path.length < 2) return;
    const t =
      (event.clientX - canvas.getBoundingClientRect().left - left) / (canvas.clientWidth - left - right);
    inspect(Math.round(Math.min(1, Math.max(0, t)) * (path.length - 1)));
  };
  load.onclick = loadPrices;
  period.onchange = () => {
    currentPeriod = Number(period.value);
    focusedDate = undefined;
    render();
  };
  function render() {
    const { book, panel, marketLoading, marketMessage } = context();
    const comparison = benchmarkHistory(panel, book, currentPeriod);
    const priorEnd = path.at(-1)?.date;
    path = comparison.path;
    const hasBasket = Number.isFinite(comparison.basketReturn);
    const amount = book?.nav ?? 100;
    const basis = book?.nav ? " from " + usd(amount) : " per $100";
    const ending = (r) =>
      Number.isFinite(r) ? usd(amount * (1 + r)) + basis : "Price history required";
    byId("benchmark-metrics").replaceChildren(
      metric("Basket price return", signedPct(comparison.basketReturn), ending(comparison.basketReturn)),
      metric(
        "S&P 500 price return",
        signedPct(comparison.marketReturn),
        ending(comparison.marketReturn),
      ),
      metric(
        "Basket minus S&P 500",
        pp(comparison.gap),
        hasBasket
          ? Math.abs(comparison.gap) < 1e-12
            ? "Matched the index"
            : usd(Math.abs(comparison.gap) * amount) +
              (comparison.gap < 0 ? " behind" : " ahead") +
              (book.nav ? "" : " per $100")
          : "Same dates and starting value",
      ),
      metric("Market beta", comparison.beta?.toFixed(2) ?? "—", "S&P 500 beta = 1.00"),
    );
    byId("benchmark-source").textContent =
      "SPX · USD price index" +
      (panel ? " · " + panel.source : "") +
      (path.length
        ? " · " +
          dayLabel(path[0].date) +
          " – " +
          dayLabel(path.at(-1).date) +
          " · " +
          currentPeriod +
          " sessions"
        : "");
    const status = byId("benchmark-status");
    status.textContent = [comparison.issue, comparison.issue && marketMessage].filter(Boolean).join(" ");
    status.hidden = !status.textContent;
    load.hidden = !comparison.issue;
    load.disabled = Boolean(marketLoading);
    load.textContent = marketLoading ? "Loading market data…" : "Load market data for comparison";
    byId("benchmark-figure").hidden = !path.length;
    byId("benchmark-basket-key").hidden = !hasBasket;
    driverBox.hidden = !hasBasket;
    if (path.length) {
      cursor.max = String(path.length - 1);
      const selected =
        focusedDate && focusedDate !== priorEnd ? path.findIndex((p) => p.date === focusedDate) : -1;
      canvas.setAttribute(
        "aria-label",
        "Growth of $100 through " +
          dayLabel(path.at(-1).date) +
          (hasBasket ? ". Basket " + usd(100 * (1 + comparison.basketReturn)) : "") +
          ". S&P 500 " +
          usd(100 * (1 + comparison.marketReturn)) +
          ".",
      );
      inspect(selected < 0 ? path.length - 1 : selected);
    }
    if (hasBasket) {
      const drivers = [...comparison.drivers].sort((a, b) => Math.abs(b.gap) - Math.abs(a.gap));
      byId("benchmark-attribution").replaceChildren(
        table(
          [
            "Holding",
            "Allocation",
            "Contribution to gap",
            book.nav ? "Difference (USD)" : "Difference per $100",
          ],
          drivers.map((s) => [s.label, pct(s.weight), pp(s.gap), usd(s.gap * amount)]),
          "Holding contributions to the basket's return difference versus SPX",
        ),
        note(
          "Each row compares the holding’s contribution with allocating the same starting share to SPX. The rows add up to the return gap before rounding.",
        ),
      );
    }
  }
  return render;
}

function factorNumber(factor, value, difference = false) {
  if (!Number.isFinite(value)) return "—";
  const n = Math.abs(value) < 0.00005 ? 0 : value;
  if (factor.format === "percent") return difference ? pp(n) : pct(n, 2);
  return (difference && n > 0 ? "+" : "") + n.toFixed(4);
}

function stockMeasure(factor, holding) {
  const cell = el("span", factorNumber(factor, holding.value));
  if (holding.targets) {
    const {low, high, close} = holding.targets;
    cell.append(el("small", "Targets " + usd(low) + "–" + usd(high) + " · Close " + usd(close)));
  }
  return cell;
}

export function restoreBenchmarkSelection(current, legacy) {
  const catalog = factors.map(f => f.name);
  if (current === null && (legacy === null || rawFactors.every(f => legacy.split(",").includes(f.name))))
    return new Set(catalog);
  const saved = new Set((current ?? legacy).split(","));
  return new Set(catalog.filter(name => saved.has(name)));
}

function explain(report, book, ref) {
  if (report.gap === null) return ref.index && report.benchmark.value === null
    ? "The S&P 500 benchmark uses the SPX price level only, so it has no " + report.factor.input + " measure. Choose a basket benchmark to compare " + report.factor.name + "."
    : "A comparison needs usable measures on both sides, or a fully cash basket.";
  const factor = report.factor;
  const parts = [];
  if (report.partial) parts.push("Covered holdings account for a gap of " + factorNumber(factor, report.gap, true) + ". Missing holdings could change its size or direction.");
  else if (Math.abs(report.gap) < 0.00005) parts.push("The two measures match at the displayed precision.");
  else if (Math.abs(book.cash - ref.cash) > 1e-8) parts.push("Different cash allocations also affect this full-basket comparison.");
  else parts.push("The gap is " + factorNumber(factor, report.gap, true) + ". Your basket tilts toward " + factor.tilt[Number(report.gap < 0)] + " relative to the benchmark.");
  for (const sign of [1, -1]) {
    const row = report.rows.find(r => r.contribution * sign >= 0.00005);
    if (row) parts.push(row.label + " contributes " + factorNumber(factor, row.contribution, true) +
      " with a weight difference of " + pp(row.active) + " and a stock measure of " + factorNumber(factor, row.value) + ".");
  }
  if (!report.partial && report.portfolio.missing + report.benchmark.missing > 1e-10)
    parts.push("Holdings with missing measures have equal weights on both sides, so they cancel in the gap.");
  else if (report.rows.every(r => Math.abs(r.active) < 1e-10)) parts.push("Every stock has the same weight on both sides.");
  return parts.join(" ");
}

export function createFactorBenchmarks(context, snapshots, request, connect) {
  const referenceSelect = byId("factor-reference"), choices = byId("factor-choices");
  const summary = byId("factor-summary"), detail = byId("factor-detail"), load = byId("factor-load");
  const selectionKey = "basket-selected-benchmark-factors-v2";
  const selected = restoreBenchmarkSelection(sessionStorage.getItem(selectionKey), sessionStorage.getItem("basket-selected-benchmark-factors"));
  const pendingKey = "basket-factor-data-pending";
  const preference = "basket-factor-reference";
  let referenceId = sessionStorage.getItem(preference) || "fixed", saved = [], focused = "Momentum";
  let active = false, savedGeneration = 0, live, loading = false, message = "", storageIssue = "";
  const ref = () => referenceId === "fixed" ? fixedReference : referenceId === "spx" ? spxReference : saved.find(s => s.id === referenceId);
  for (const f of factors) {
    const label = el("label"), check = el("input");
    check.type = "checkbox"; check.checked = selected.has(f.name);
    check.onchange = () => {
      if (check.checked) selected.add(f.name); else selected.delete(f.name);
      sessionStorage.setItem(selectionKey, [...selected].join(","));
      draw();
    };
    label.append(check, f.name); choices.append(label);
  }
  async function readSaved() {
    const token = ++savedGeneration;
    try {
      const list = await snapshots();
      if (!active || token !== savedGeneration) return;
      saved = list;
      storageIssue = "";
      if (!ref()) referenceId = "fixed";
    } catch {
      if (!active || token !== savedGeneration) return;
      storageIssue = "Saved baskets are unavailable in this browser.";
      referenceId = "fixed";
    }
    referenceSelect.replaceChildren(new Option("Fixed · " + fixedReference.name, "fixed"), new Option("Index · " + spxReference.name, "spx"),
      ...saved.map(s => new Option(s.name + " · " + s.effective + " · " + new Date(s.savedAt).toLocaleTimeString(), s.id)));
    if (!saved.length && !storageIssue) {
      const hint = new Option("Save a basket in Saved baskets to add it here", "");
      hint.disabled = true;
      referenceSelect.add(hint);
    }
    referenceSelect.value = referenceId;
    draw();
  }
  referenceSelect.onchange = () => {
    referenceId = referenceSelect.value;
    sessionStorage.setItem(preference, referenceId);
    message = "";
    draw();
  };
  function symbols() {
    const tickers = context().entries.map(p => p.ticker.trim().toUpperCase()).filter(t => /^[A-Z0-9][A-Z0-9./-]{0,19}(?:@[A-Z0-9_-]{1,20})?$/.test(t));
    return [...new Set([...tickers, ...(ref()?.stocks || []).filter(s => !isIndexHolding(s)).map(s => s.label)])].sort();
  }
  async function loadBoth() {
    if (loading) return;
    const c = context(), names = symbols(), key = names.join(",");
    loading = true; message = ""; draw();
    try {
      if (!c.connected || !c.calculatorConnected) {
        sessionStorage.setItem(pendingKey, key);
        await connect(!c.connected ? "research" : "calculator");
        return;
      }
      sessionStorage.removeItem(pendingKey);
      const chunks = [];
      for (let i = 0; i < names.length; i += 20)
        chunks.push(await request("/api/market-panel", {basket: names.slice(i, i + 20).join(","), includeTargets: true}));
      if (key !== symbols().join(",")) return;
      const first = chunks[0];
      if (chunks.some(p => p.asOf !== first.asOf || p.days.join() !== first.days.join()))
        throw Error("The histories have different session calendars. Reload both baskets together.");
      live = {...first, requestKey: key, assets: chunks.flatMap(p => p.assets)};
      if (chunks.some(p => !p.requestedTargets))
        message = "Price history loaded. Restart the local Basket Explorer server to enable live analyst targets.";
    } catch (error) {
      if (key === symbols().join(",")) message = error.message;
    } finally {
      loading = false; draw();
    }
  }
  load.onclick = loadBoth;
  function draw() {
    if (!active) return;
    const c = context(), reference = ref();
    if (!c.connected) live = undefined;
    const names = factors.filter(f => selected.has(f.name)).map(f => f.name);
    byId("factor-selection").textContent = "Benchmarking " + names.length + " of " + factors.length +
      (names.length && names.length < factors.length ? " · " + names.join(", ") : "");
    summary.replaceChildren(); detail.replaceChildren();
    if (!reference) { byId("factor-reference-weights").textContent = "Loading saved benchmark…"; return; }
    byId("factor-reference-weights").textContent = reference.index
      ? "S&P 500 price index (spx.price) as one holding at 100% · Measures use index levels without dividends · Size, Liquidity and analyst targets are unavailable for the index"
      : (reference.id === "fixed" ? "Fixed weights" : "Saved weights · " + reference.effective) + " · " +
        [...reference.stocks.map(s => s.label + " " + pct(s.weight)), "Cash " + pct(reference.cash)].join(" · ");
    const labels = symbols(), panels = [live, c.panel, c.study].filter(Boolean);
    const score = p => labels.filter(label => {
      const asset = stockFor(p, label);
      return asset?.total_return || asset?.market_cap || asset?.volume || asset?.price;
    }).length;
    panels.sort((a,b) => score(b) - score(a) || b.asOf.localeCompare(a.asOf));
    const panel = live?.requestKey === labels.join(",") ? live : panels[0];
    const book = c.valueForReplay(panel);
    byId("factor-data").textContent = panel ? panel.source + " · Factors measured on " + panel.asOf +
      " for both baskets. " + (book.issue ? "" : "Portfolio cash " + pct(book.cash) + " · Benchmark cash " + pct(reference.cash) + ".")
      : "Load market data to measure both baskets on a common date.";
    load.disabled = loading || !labels.length;
    load.textContent = loading ? "Loading market data…" : book.issue ? "Load data for listed tickers" : "Load data for both baskets";
    byId("factor-load-status").textContent = [storageIssue, message].filter(Boolean).join(" ");
    if (!names.length) { summary.append(note("Select a factor to compare.")); return; }
    if (book.issue) summary.append(note(book.issue + " Benchmark values are shown while you edit."));
    const reports = compareFactors(book.issue ? {stocks: [], cash: 0} : book, reference, panel).filter(r => selected.has(r.factor.name));
    if (!selected.has(focused)) focused = names[0];
    const scoreCell = (factor, side) => {
      const cell = el("span", factorNumber(factor, side.value));
      cell.append(el("small", pct(side.coverage) + " covered"));
      return cell;
    };
    const rows = reports.map(r => {
      const pick = button(r.factor.name, () => { focused = r.factor.name; draw(); summary.querySelector('[aria-pressed="true"]').focus(); }, "tab");
      pick.setAttribute("aria-pressed", String(focused === r.factor.name));
      pick.setAttribute("aria-controls", "factor-detail");
      const label = el("span"); label.append(pick, el("small", r.factor.unit));
      const gap = factorNumber(r.factor, r.gap, true) + (r.partial && r.gap !== null ? " · partial" : "");
      return [label, book.issue ? "—" : scoreCell(r.factor, r.portfolio), scoreCell(r.factor, r.benchmark), book.issue ? "—" : gap];
    });
    const comparison = table(["Factor", "Your basket", "Benchmark", "Gap"], rows, "Factor benchmark comparison");
    for (const row of comparison.querySelectorAll("tbody tr")) row.onclick = event => {
      if (!event.target.closest("button")) row.querySelector("button").click();
    };
    summary.append(comparison);
    if (reference.index) summary.append(note("Index measures come from the SPX level itself. Downside deviation is the index’s own diversified figure, while your basket shows the weighted average of its stocks, so that gap overstates single-stock risk. Momentum, Volatility and reversal use price returns for the index and total returns for stocks."));
    const r = reports.find(r => r.factor.name === focused);
    const method = el("details", null, "beta-method");
    method.append(el("summary", "How " + focused + " is measured"), note(r.factor.method), note("Reflexivity Calculator inputs · " + r.factor.input + "."));
    if (r.factor.pages) method.append(note("Methodology · Global Risk Model v1.3, pp. " + r.factor.pages + "."));
    if (book.issue) {
      const holdings = r.rows.map(h => [h.label, pct(h.benchmark), stockMeasure(r.factor, h)]);
      if (reference.cash) holdings.push(["Cash", pct(reference.cash), "—"]);
      holdings.push(["Weighted benchmark", pct(r.benchmark.coverage) + " covered", factorNumber(r.factor, r.benchmark.value)]);
      detail.append(el("h3", focused + " · Benchmark holdings"),
        table(["Holding", "Benchmark weight", "Stock measure"], holdings, focused + " benchmark holdings"), method);
      return;
    }
    detail.append(el("h3", focused + " · Explain the gap"), note(explain(r, book, reference)));
    function holdingCell(label, portfolio, benchmark) {
      const cell = el("span", label);
      cell.append(el("small", pct(portfolio) + " / " + pct(benchmark)));
      return cell;
    }
    const max = Math.max(0, ...r.rows.map(h => Math.abs(h.contribution ?? 0)));
    const drivers = r.rows.map(h => {
      const impact = el("span", factorNumber(r.factor, h.contribution, true));
      if (max > 0 && h.contribution !== null) {
        const bar = el("span", null, "factor-driver-bar"), fill = el("i");
        bar.setAttribute("aria-hidden", "true");
        const width = 50 * (Math.abs(h.contribution) / max);
        fill.style.width = width + "%";
        fill.style.left = (h.contribution < 0 ? 50 - width : 50) + "%";
        bar.append(fill); impact.append(bar);
      }
      return [holdingCell(h.label,h.portfolio,h.benchmark), pp(h.active), stockMeasure(r.factor, h), impact];
    });
    drivers.push([holdingCell("Cash",book.cash,reference.cash), pp(book.cash-reference.cash), "—", factorNumber(r.factor, 0, true)]);
    drivers.push([r.partial ? "Covered gap" : "Total gap", "", "", factorNumber(r.factor, r.gap, true)]);
    detail.append(table(["Holding · your wt / ref wt", "Weight gap", "Stock measure", "Contribution"], drivers, focused + " gap attribution"),
      note("Contribution = (your weight − benchmark weight) × stock measure. Cash contributes zero. Missing equity stays in total basket weight. Figures use unrounded inputs."));
    detail.append(method);
  }
  return {async resumeData() {
    if (!active || !sessionStorage.getItem(pendingKey)) return;
    await readSaved();
    if (sessionStorage.getItem(pendingKey) === symbols().join(",")) await loadBoth();
    else sessionStorage.removeItem(pendingKey);
  }, setActive(next) {
    const opened = next && !active;
    active = next;
    if (opened) readSaved();
    draw();
  }};
}
