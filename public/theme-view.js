import { alignLevels, minDailyMembers, minMemberCoverage, significant, themeFactor, themeSensitivity, themeWindow } from "./theme-engine.js";
import { stockFor } from "./risk-engine.js";
import { byId, button, el, metric, note, pct, table, usd } from "./view-helpers.js";

const themeTypes = { macro_theme: "Macro", financial_theme: "Financial", theme: "Business" };
const isThemeRef = ref => /^theme:[0-9a-f-]{36}$/i.test(ref || "");
const fixed = (v, d = 2) => Number.isFinite(v) ? (v > 0 ? "+" : "") + v.toFixed(d) : "—";
const memberStatus = { used: "Used", in_basket: "In your basket · excluded", thin_history: "Thin price history · excluded" };
const selectionKey = "basket-theme-selection";

// Themes the Knowledge Graph already links to this basket, strongest first.
export function graphThemes(graph) {
  return (graph?.exposures || []).filter(g => themeTypes[g.type])
    .map(g => {
      const ref = g.key.slice(g.key.indexOf("|") + 1);
      return { label: g.label, type: g.type, weight: g.coveredWeight, members: g.members.map(m => m.ticker),
        theme: isThemeRef(ref) ? { ref } : { query: g.label } };
    }).slice(0, 8);
}

export function createThemeView({ context, request, connect, loadMarket, market }) {
  const query = byId("theme-query"), size = byId("theme-size"), run = byId("theme-run");
  const chips = byId("theme-chips"), status = byId("theme-status"), results = byId("theme-results");
  let active = false, loading = false, token = 0, data, dataKey, error = "";
  let selection = (() => {
    try { return JSON.parse(sessionStorage.getItem(selectionKey)); } catch { return null; }
  })();
  if (selection?.label) query.value = selection.label;

  const tickers = () => context().entries.map(p => p.ticker.trim().toUpperCase()).filter(Boolean);
  const keyFor = () => JSON.stringify([selection?.theme, Number(size.value), tickers()]);
  function choose(next) {
    selection = next;
    query.value = next.label;
    try { sessionStorage.setItem(selectionKey, JSON.stringify(next)); } catch {}
  }
  query.oninput = () => {
    const text = query.value.trim();
    selection = text ? { label: text, theme: { query: text } } : null;
  };
  query.onkeydown = event => { if (event.key === "Enter") { event.preventDefault(); estimate(); } };
  size.onchange = draw;
  run.onclick = () => estimate();

  async function estimate() {
    const c = context();
    if (!selection?.theme) { error = "Choose a linked theme or type one."; return draw(); }
    if (!c.connected || !c.calculatorConnected) return connect(!c.connected ? "research" : "calculator");
    if (!c.panel) { error = ""; draw(); return loadMarket(); }
    const key = keyFor(), mine = ++token;
    loading = true; error = ""; draw();
    try {
      const loaded = await request("/api/theme-factor", { theme: selection.theme, size: Number(size.value), basket: tickers().join(",") });
      if (mine !== token) return;
      data = loaded; dataKey = key;
      choose({ label: loaded.theme.label || selection.label, theme: { ref: loaded.theme.ref } });
      dataKey = keyFor();
    } catch (e) {
      if (mine === token) error = e.message;
    } finally {
      if (mine === token) { loading = false; draw(); }
    }
  }

  function drawChips(c) {
    const linked = graphThemes(c.graph);
    chips.replaceChildren();
    if (!linked.length) {
      chips.append(note(c.graph ? "The graph returned no themes for these holdings. Type a theme instead."
        : "Run Analyze positions under Exposures to list the themes the Knowledge Graph links to your holdings, or type any theme."));
      return;
    }
    for (const item of linked) {
      const chip = button(item.label, () => { choose(item); estimate(); }, "tab");
      chip.append(el("small", " " + themeTypes[item.type] + " · " + pct(item.weight, 0)));
      chip.title = "Linked holdings: " + item.members.join(", ");
      chip.setAttribute("aria-pressed", String(selection?.label === item.label));
      chips.append(chip);
    }
  }

  function draw() {
    if (!active) return;
    const c = context(), { marketLoading, marketMessage } = market();
    drawChips(c);
    run.disabled = loading || marketLoading;
    run.textContent = loading ? "Reading the graph and prices…" : !c.connected || !c.calculatorConnected
      ? "Connect to Reflexivity" : !c.panel ? (marketLoading ? "Loading market data…" : "Load basket market data") : "Estimate theme betas";
    status.textContent = error || (!c.panel ? marketMessage || "Theme betas need a year of daily prices for your holdings." : "");
    status.classList.toggle("error", Boolean(error));
    results.replaceChildren();
    if (!data) return;
    if (dataKey !== keyFor()) {
      results.append(note("Your positions, theme or company count changed. Estimate again to refresh the graph ranks and theme factor."));
      return;
    }
    if (c.book?.issue) { results.append(note(c.book.issue)); return; }
    if (!c.panel) return;
    const theme = { ...data, constituents: data.constituents.map(m => ({ ...m, price: alignLevels(c.panel.days, data.days, m.price) })) };
    render(themeSensitivity(c.book, c.panel, theme), c);
  }

  function render(fit, c) {
    const head = el("p", data.theme.label + " · Knowledge Graph as of " + (data.graphAsOf || "").slice(0, 10) + " · " +
      data.source + " · prices through " + c.panel.asOf + (fit.n ? " · " + fit.n + " daily returns " + fit.from + " – " + fit.to : ""), "small muted");
    results.append(el("h3", data.theme.label), head);
    const nav = c.book.nav, move = 0.1;
    const metrics = el("div", null, "lab-metrics");
    metrics.append(
      metric("Graph-linked weight", pct(fit.linkedWeight), fit.graph.filter(g => g.rank).length + " of " + fit.graph.length + " holdings ranked in this theme"),
      metric("Basket theme beta", fixed(fit.value), Number.isFinite(fit.se) && fit.n ? "± " + (1.96 * fit.se).toFixed(2) + " (95%) · beyond the S&P 500" : fit.reason || "—"),
      metric("Return for a +10% theme move", Number.isFinite(fit.value) ? (nav ? usd(nav * fit.value * move) : pct(fit.value * move, 2)) : "—",
        "Holding the S&P 500 fixed" + (nav ? " · on " + usd(nav) : "")),
      metric("Theme-linked volatility", Number.isFinite(fit.risk) ? pct(fit.risk) : "—",
        Number.isFinite(fit.partialR2) ? "Annualized · explains " + pct(fit.partialR2, 0) + " of market-adjusted variance" : "Annualized"),
    );
    results.append(metrics);
    if (fit.reason && !Number.isFinite(fit.value)) results.append(note(fit.reason));

    const rows = fit.rows?.length ? fit.rows : fit.graph.map(g => ({ ...g }));
    const body = rows.map(r => {
      const label = el("span", r.label);
      label.append(el("small", pct(r.weight)));
      const beta = el("span", fixed(r.reading));
      if (Number.isFinite(r.se)) beta.append(el("small", "± " + r.se.toFixed(2)));
      const meaning = el("span", r.text || (r.rank ? "Linked in the graph" : "Not linked in the graph"), "theme-read theme-" + (r.key || "none"));
      return [label, r.rank ? "#" + r.rank : "—", beta, Number.isFinite(r.t) ? r.t.toFixed(1) : "—", fixed(r.contribution, 3), meaning];
    });
    results.append(table(["Holding", "Graph rank", "Theme beta", "t-stat", "Contribution", "Graph vs prices"], body, data.theme.label + " holding sensitivities"));
    if (fit.rows?.length) {
      const count = key => fit.rows.filter(r => r.key === key).length;
      const parts = [];
      if (count("confirmed")) parts.push(count("confirmed") + " graph-linked holding" + (count("confirmed") > 1 ? "s" : "") + " also move with the theme");
      if (count("unpriced")) parts.push(count("unpriced") + " linked in the graph without a reliable price response");
      if (count("hidden")) parts.push(count("hidden") + " not in the graph's theme list but show a price sensitivity worth checking");
      if (parts.length) results.append(note(parts.join(" · ") + ". Reliable means |t| ≥ " + significant + "."));
    }

    const factorBox = el("details", null, "beta-method");
    factorBox.append(el("summary", "Theme factor · " + fit.factor.used + " companies used"));
    factorBox.append(note("The factor is the equal-weight daily price return of the theme's highest-ranked companies outside your basket. " +
      (Number.isFinite(fit.factorMarketBeta) ? "Over this sample it has an S&P 500 beta of " + fit.factorMarketBeta.toFixed(2) +
        " and a correlation of " + fit.factorMarketCorrelation.toFixed(2) + " with the index. The regression removes that market component first." : "")));
    factorBox.append(table(["Rank", "Company", "Listing", "In factor", "Price coverage"],
      fit.factor.members.map(m => ["#" + m.rank, m.name || m.label, m.label, memberStatus[m.status], m.coverage === undefined ? "—" : pct(m.coverage, 0)]),
      data.theme.label + " theme factor members"));
    results.append(factorBox);

    const method = el("details", null, "beta-method");
    method.append(el("summary", "How theme betas are estimated"),
      note("1. The Knowledge Graph ranks the companies exposed to the theme. Your holdings' ranks come from the same theme, filtered to your listings."),
      note("2. The theme factor averages the daily price returns of the top-ranked companies, rebalanced daily. Your own holdings are excluded so no stock is compared with an index that contains it. A company needs " +
        pct(minMemberCoverage, 0) + " of the last " + themeWindow + " sessions, and each day needs at least " + minDailyMembers + " companies or half of those used."),
      note("3. Each holding's daily return is regressed on an intercept, the S&P 500 and the part of the theme factor the S&P 500 does not explain, over the same 252 sessions (at least 202 complete days). The theme beta is the response to a 1% theme move beyond the market."),
      note("4. The basket beta is the weighted sum of holding betas, with cash at zero. The t-stat is beta divided by its ordinary least-squares standard error. Theme-linked volatility is |beta| × the factor's annualized market-adjusted volatility. Estimates describe the past year and are not a forecast."));
    results.append(method);
  }

  // The estimated theme as a factor return series on the current panel, for the optimizer.
  function factor() {
    const c = context();
    if (!data || dataKey !== keyFor() || !c.panel || !c.book?.stocks) return null;
    const tags = new Set(c.book.stocks.map(s => stockFor(c.panel, s.label)?.tag).filter(Boolean));
    const f = themeFactor(c.panel.days, data.constituents.map(m => ({ ...m, price: alignLevels(c.panel.days, data.days, m.price) })), tags);
    if (f.used < minDailyMembers) return null;
    return { id: "theme", label: data.theme.label + " theme", returns: i => f.returns[i] ?? NaN };
  }
  return {
    setActive(next) { active = next; draw(); },
    draw,
    factor,
  };
}
