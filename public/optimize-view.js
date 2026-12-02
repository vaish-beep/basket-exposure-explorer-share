import {
  blackLitterman,
  efficientFrontier,
  exposureRange,
  exposures,
  factorModel,
  factorTarget,
  jamesStein,
  ledoitWolf,
  meanVariance,
  minCVaR,
  optimizerInputs,
  panelFactors,
  portfolioMoments,
  riskContributions,
  scenarioReturns,
  tailLoss,
} from "./optimizer-engine.js";
import { box, button, el, field, metric, note, pct, pp, select, table, usd } from "./view-helpers.js";

const methods = [
  ["factor", "Factor-beta targeting"],
  ["mvo", "Mean-variance (Markowitz)"],
  ["cvar", "Minimum CVaR"],
];
const about = {
  factor:
    "Keeps your basket and makes the smallest risk-weighted change that brings each factor exposure inside the band you set. Betas come from one joint regression on the S&P 500 and every selected factor, then are shrunk toward the basket average in proportion to their standard error.",
  mvo:
    "Trades expected return against variance: maximize μᵀw − λ·wᵀΣw. Σ is the Ledoit-Wolf shrunk covariance. With no return forecast this is the minimum-variance basket, the most robust form. Return forecasts are the weakest input, so the forecast options shrink them.",
  cvar:
    "Minimizes expected shortfall: the average loss in the worst tail of the basket's own historical windows (Rockafellar-Uryasev linear program). It assumes no return distribution, so fat tails and joint selloffs count fully.",
};
const fixed = (v, d = 2) => (Number.isFinite(v) ? (v > 0 ? "+" : "") + v.toFixed(d) : "—");
const num = (text) => (String(text).trim() === "" ? NaN : Number(text));

export function createOptimizeView(context, { apply, factors: extraFactors = () => [] }, root) {
  const state = {
    method: sessionStorage.getItem("basket-optimizer") || "factor",
    lookback: 252,
    maxWeight: 0.35,
    turnover: "",
    holdBeta: false,
    riskAversion: 1.25,
    forecast: "none",
    views: new Map(),
    horizon: 5,
    confidence: 0.95,
    bands: new Map(),
    selected: new Set(["market"]),
  };

  function draw() {
    const { book, panel, issue } = context();
    root.replaceChildren();
    const tabs = el("div", null, "tabs");
    tabs.setAttribute("role", "group");
    tabs.setAttribute("aria-label", "Optimizer");
    for (const [id, label] of methods) {
      const b = button(label, () => {
        state.method = id;
        sessionStorage.setItem("basket-optimizer", id);
        draw();
      }, "tab");
      b.setAttribute("aria-pressed", String(state.method === id));
      tabs.append(b);
    }
    root.append(tabs, note(about[state.method]));
    if (!book || book.issue) return root.append(note(issue || book?.issue || "Enter positions to optimize."));
    const inputs = optimizerInputs(panel, book, state.lookback);
    if (inputs.issue) return root.append(note(inputs.issue + (panel ? "" : " Use Load market data in the editor.")));

    const rows = inputs.sample.rows.map((r) => r.r);
    const cov = ledoitWolf(rows);
    const available = [...extraFactors(), ...panelFactors(panel)];
    const chosen = available.filter((f) => state.selected.has(f.id));
    const model = factorModel(inputs, panel, chosen);
    const scenarios = scenarioReturns(inputs.sample, state.horizon);

    const prior = blackLitterman(cov.sigma, inputs.w0, [], { delta: 2 * state.riskAversion }).mu;
    root.append(controls(inputs, available, prior));
    if (model.issue) return root.append(note(model.issue));
    const limits = {
      maxWeight: state.maxWeight,
      turnover: state.turnover === "" ? null : Number(state.turnover),
      bands: [],
    };
    if (state.holdBeta && state.method !== "factor") {
      const vector = Float64Array.from(model.shrunk, (b) => b[0]),
        now = exposures(inputs.w0, model)[0].value;
      limits.bands.push({ vector, lo: now - 0.1, hi: now + 0.1 });
    }

    let out,
      mu = null,
      extra = null;
    if (state.method === "mvo") {
      if (state.forecast === "historical") {
        const js = jamesStein(rows);
        mu = js.mu;
        extra = note("Historical means shrunk " + pct(js.intensity, 0) + " toward their average (James-Stein). Past returns are a weak forecast.");
      } else if (state.forecast === "views") {
        const views = inputs.labels
          .map((label, index) => ({ index, ...(state.views.get(label) || {}) }))
          .filter((v) => Number.isFinite(v.value));
        mu = blackLitterman(cov.sigma, inputs.w0, views, { delta: 2 * state.riskAversion }).mu;
        extra = note("Black-Litterman: the prior is the return that makes your current weights optimal at this risk aversion, so with no views nothing changes (τ = 0.05). Each view moves it in proportion to its confidence. " + views.length + " view(s) used.");
      }
      out = meanVariance(inputs, cov.sigma, mu, { ...limits, riskAversion: state.riskAversion });
    } else if (state.method === "factor") {
      const targets = model.ids
        .map((id, factor) => ({ factor, lo: num(state.bands.get(id)?.lo ?? ""), hi: num(state.bands.get(id)?.hi ?? "") }))
        .filter((t) => Number.isFinite(t.lo) || Number.isFinite(t.hi));
      if (!targets.length) {
        root.append(factorTable(inputs, model, null), note("Set a lower or upper limit on at least one exposure to get a proposal."));
        return;
      }
      out = factorTarget(inputs, model, targets, limits);
    } else {
      out = minCVaR(inputs, scenarios, state.confidence, limits);
    }
    if (out.issue) {
      if (state.method !== "factor") return root.append(note(out.issue));
      root.append(factorTable(inputs, model, null), note(out.issue));
      const reach = model.ids
        .map((id, j) => ({ id, j, band: state.bands.get(id) }))
        .filter((t) => t.band && (t.band.lo !== "" || t.band.hi !== ""))
        .map((t) => {
          const r = exposureRange(inputs, Float64Array.from(model.shrunk, (b) => b[t.j]), limits);
          return r ? model.names[t.j] + ": " + fixed(r.lo) + " to " + fixed(r.hi) : null;
        })
        .filter(Boolean);
      if (reach.length) root.append(note("Reachable with this weight cap and turnover limit, one factor at a time: " + reach.join("; ") + "."));
      return;
    }
    if (extra) root.append(extra);
    root.append(results(book, inputs, cov, model, scenarios, out.weights, mu, state.method === "cvar" ? state.confidence : 0.95, state.horizon));
    if (state.method === "mvo") root.append(frontier(inputs, cov.sigma, mu, limits, out.weights));
    if (state.method === "factor") root.append(factorTable(inputs, model, out.weights));
    const act = button("Apply proposed weights to editor", () => apply(new Map(inputs.labels.map((l, i) => [l, out.weights[i]]))));
    root.append(act, method(inputs, cov, model, scenarios));
  }

  function controls(inputs, available, prior) {
    const wrap = el("div", null, "lab-controls");
    const look = select([[126, "6 months"], [252, "1 year"], [504, "2 years"]], state.lookback);
    look.onchange = () => ((state.lookback = +look.value), draw());
    const cap = select([[0.15, "15%"], [0.2, "20%"], [0.25, "25%"], [0.35, "35%"], [0.5, "50%"], [1, "No cap"]], state.maxWeight);
    cap.onchange = () => ((state.maxWeight = +cap.value), draw());
    const turn = select([["", "No limit"], [0.05, "5%"], [0.1, "10%"], [0.2, "20%"], [0.4, "40%"]], state.turnover);
    turn.onchange = () => ((state.turnover = turn.value), draw());
    wrap.append(field("Lookback", look), field("Max weight per stock", cap), field("Turnover limit (one-way)", turn));
    if (state.method === "mvo") {
      const lam = select([[0.5, "0.5 · aggressive"], [1.25, "1.25 · market (δ = 2.5)"], [2.5, "2.5"], [5, "5"], [10, "10 · cautious"]], state.riskAversion);
      lam.onchange = () => ((state.riskAversion = +lam.value), draw());
      const fc = select([["none", "None · minimum variance"], ["views", "Your views (Black-Litterman)"], ["historical", "Historical, shrunk (James-Stein)"]], state.forecast);
      fc.onchange = () => ((state.forecast = fc.value), draw());
      wrap.append(field("Return forecast", fc));
      if (state.forecast !== "none") wrap.append(field("Risk aversion λ", lam));
    }
    if (state.method === "cvar") {
      const hz = select([[1, "1 session"], [5, "5 sessions"], [20, "20 sessions"]], state.horizon);
      hz.onchange = () => ((state.horizon = +hz.value), draw());
      const cf = select([[0.9, "90%"], [0.95, "95%"], [0.99, "99%"]], state.confidence);
      cf.onchange = () => ((state.confidence = +cf.value), draw());
      wrap.append(field("Horizon", hz), field("Confidence", cf));
    }
    const out = el("div");
    out.append(wrap);
    if (state.method !== "factor") {
      const hold = el("input");
      hold.type = "checkbox";
      hold.checked = state.holdBeta;
      hold.onchange = () => ((state.holdBeta = hold.checked), draw());
      const label = el("label", null, "small");
      label.append(hold, document.createTextNode(" Keep market beta within ±0.10 of today's"));
      out.append(label);
    }
    if (state.method === "factor") out.append(factorPicker(available));
    if (state.method === "mvo" && state.forecast === "views") out.append(viewEditor(inputs, prior));
    return out;
  }

  function factorPicker(available) {
    const card = el("div", null, "lab-controls");
    if (!available.length) {
      card.append(note("Only the S&P 500 is available. Estimate a theme under Theme sensitivity to add it as a factor here."));
      return card;
    }
    for (const f of available) {
      const box = el("input");
      box.type = "checkbox";
      box.checked = state.selected.has(f.id);
      box.onchange = () => {
        if (box.checked) state.selected.add(f.id);
        else state.selected.delete(f.id);
        draw();
      };
      const label = el("label", null, "small");
      label.append(box, document.createTextNode(" " + f.label));
      card.append(label);
    }
    return card;
  }

  function viewEditor(inputs, prior) {
    const card = box("Your return views");
    card.append(note("Optional annual expected return for any holding, with your confidence. The implied return is what makes today's weights optimal at this risk aversion: a view above it adds weight, a view below it removes weight. Holdings without a view keep the implied return."));
    const rows = inputs.labels.map((label) => {
      const v = state.views.get(label) || {};
      const ret = el("input"),
        conf = select([[0.25, "Low"], [0.5, "Medium"], [0.75, "High"]], v.confidence ?? 0.5);
      ret.type = "number";
      ret.step = "1";
      ret.placeholder = "e.g. 12";
      ret.setAttribute("aria-label", label + " expected annual return, percent");
      ret.value = Number.isFinite(v.value) ? String(v.value * 100) : "";
      const save = () => {
        const value = num(ret.value) / 100;
        if (Number.isFinite(value)) state.views.set(label, { value, confidence: +conf.value });
        else state.views.delete(label);
        draw();
      };
      ret.onchange = save;
      conf.onchange = save;
      conf.setAttribute("aria-label", label + " view confidence");
      return [label, pct(prior[inputs.labels.indexOf(label)]), ret, conf];
    });
    card.append(table(["Holding", "Implied / yr", "Your view % / yr", "Confidence"], rows, "Return views"));
    return card;
  }

  function factorTable(inputs, model, after) {
    const card = box("Factor exposures");
    const now = exposures(inputs.w0, model),
      next = after ? exposures(after, model) : null;
    const rows = model.ids.map((id, j) => {
      const band = state.bands.get(id) || { lo: "", hi: "" };
      const input = (key, label) => {
        const node = el("input");
        node.type = "number";
        node.step = "0.05";
        node.value = band[key];
        node.setAttribute("aria-label", model.names[j] + " " + label);
        node.onchange = () => {
          state.bands.set(id, { ...(state.bands.get(id) || { lo: "", hi: "" }), [key]: node.value });
          draw();
        };
        return node;
      };
      return [model.names[j], fixed(now[j].value), input("lo", "lower limit"), input("hi", "upper limit"), next ? fixed(next[j].value) : "—"];
    });
    card.append(table(["Factor", "Current", "Lower limit", "Upper limit", "Proposed"], rows, "Factor exposure targets"));
    const betas = inputs.labels.map((label, i) => [
      label,
      ...model.ids.map((_, j) => fixed(model.shrunk[i][j]) + " (raw " + fixed(model.beta[i][j]) + " ± " + model.se[i][j].toFixed(2) + ")"),
    ]);
    const details = el("details", null, "beta-method");
    details.append(el("summary", "Holding betas: shrunk (raw ± standard error)"), table(["Holding", ...model.names], betas, "Holding factor betas"));
    card.append(note("Exposure = Σ weight × beta, with cash at zero. " + model.n + " daily returns in one joint regression."), details);
    return card;
  }

  return { draw };
}

function results(book, inputs, cov, model, scenarios, w, mu, confidence, horizon) {
  const card = box("Proposed basket");
  const before = portfolioMoments(inputs.w0, cov.sigma, mu),
    after = portfolioMoments(w, cov.sigma, mu);
  const tailNow = tailLoss(inputs.w0, scenarios, confidence),
    tailNext = tailLoss(w, scenarios, confidence);
  const betaNow = exposures(inputs.w0, model)[0].value,
    betaNext = exposures(w, model)[0].value;
  const turnover = Array.from(w).reduce((s, v, i) => s + Math.abs(v - inputs.w0[i]), 0) / 2;
  const metrics = el("div", null, "lab-metrics");
  const arrow = (a, b, f) => f(a) + " → " + f(b);
  metrics.append(
    metric("Annual volatility", arrow(before.vol, after.vol, (v) => pct(v)), "Ledoit-Wolf covariance, " + pct(cov.shrinkage, 0) + " shrinkage"),
    metric("Market beta", arrow(betaNow, betaNext, (v) => v.toFixed(2)), "Shrunk joint-regression beta"),
    metric("Expected shortfall " + pct(confidence, 0), tailNow && tailNext ? arrow(tailNow.es, tailNext.es, (v) => pct(v)) : "—", horizon + "-session loss, " + scenarios.length + " historical windows"),
    metric("Turnover", pct(turnover), book.nav ? usd(turnover * book.nav) + " bought and sold" : "Share of basket traded each way"),
  );
  if (mu) metrics.append(metric("Expected return", arrow(before.ret, after.ret, (v) => pct(v)), "Per year, from the selected forecast"));
  const share = riskContributions(w, cov.sigma);
  const rows = inputs.labels.map((label, i) => [
    label,
    pct(inputs.w0[i]),
    pct(w[i]),
    pp(w[i] - inputs.w0[i]),
    book.nav ? usd((w[i] - inputs.w0[i]) * book.nav) : "—",
    pct(share[i]),
  ]);
  rows.push(["USD cash", pct(inputs.cash), pct(inputs.cash), pp(0), book.nav ? usd(0) : "—", pct(0)]);
  card.append(metrics, table(["Holding", "Current", "Proposed", "Change", "Trade", "Share of risk"], rows, "Proposed weights"));
  return card;
}

function frontier(inputs, sigma, mu, limits, chosen) {
  const card = box(mu ? "Efficient frontier" : "Risk of the minimum-variance basket");
  if (!mu) {
    card.append(note("Choose a return forecast to trace the frontier. Without one, the lowest-variance basket under your limits is the only efficient choice."));
    return card;
  }
  const points = efficientFrontier(inputs, sigma, mu, limits);
  const now = portfolioMoments(inputs.w0, sigma, mu),
    pick = portfolioMoments(chosen, sigma, mu);
  const all = [...points, now, pick];
  const xs = all.map((p) => p.vol),
    ys = all.map((p) => p.ret);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)],
    [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  const W = 560,
    H = 230,
    pad = 50,
    top = 30;
  const sx = (v) => pad + ((W - pad - 70) * (v - x0)) / (x1 - x0 || 1),
    sy = (v) => H - 30 - ((H - 30 - top) * (v - y0)) / (y1 - y0 || 1);
  const dx = x1 - x0 < 0.05 ? 1 : 0,
    dy = y1 - y0 < 0.05 ? 1 : 0;
  const ns = "http://www.w3.org/2000/svg",
    svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 " + W + " " + H);
  svg.setAttribute("class", "opt-frontier");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Efficient frontier. Current basket " + pct(now.vol) + " volatility, " + pct(now.ret) + " expected return. Proposed " + pct(pick.vol) + ", " + pct(pick.ret) + ".");
  const add = (tag, attrs, text) => {
    const n = document.createElementNS(ns, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text) n.textContent = text;
    svg.append(n);
  };
  add("line", { x1: pad, y1: H - 30, x2: W - 12, y2: H - 30, class: "axis" });
  add("line", { x1: pad, y1: top - 8, x2: pad, y2: H - 30, class: "axis" });
  add("text", { x: W / 2, y: H - 4, "text-anchor": "middle" }, "Annual volatility");
  add("text", { x: 2, y: 11 }, "Expected return / yr");
  add("text", { x: sx(x0), y: H - 16, "text-anchor": "middle" }, pct(x0, dx));
  add("text", { x: sx(x1), y: H - 16, "text-anchor": "middle" }, pct(x1, dx));
  add("text", { x: pad - 6, y: sy(y1) + 4, "text-anchor": "end" }, pct(y1, dy));
  add("text", { x: pad - 6, y: sy(y0) + 4, "text-anchor": "end" }, pct(y0, dy));
  const sorted = points.slice().sort((a, b) => a.vol - b.vol);
  add("polyline", { points: sorted.map((p) => sx(p.vol) + "," + sy(p.ret)).join(" "), class: "line" });
  add("circle", { cx: sx(now.vol), cy: sy(now.ret), r: 6, class: "now" });
  add("text", { x: sx(now.vol) + 9, y: sy(now.ret) + 4 }, "Current");
  add("circle", { cx: sx(pick.vol), cy: sy(pick.ret), r: 6, class: "pick" });
  add("text", { x: sx(pick.vol) + 9, y: sy(pick.ret) + 18 }, "Proposed");
  card.append(svg, note("Each point is the best basket for one risk aversion under the same limits."));
  return card;
}

function method(inputs, cov, model, scenarios) {
  const d = el("details", null, "beta-method");
  d.append(
    el("summary", "How the optimizers work and what they assume"),
    note("Inputs: " + inputs.T + " aligned daily USD price returns (the Risk page's sample). Cash earns zero and stays fixed. Only the equity sleeve is reallocated, long-only, with your weight cap and turnover limit."),
    note("Covariance: the sample covariance shrunk " + pct(cov.shrinkage, 0) + " toward a scaled identity (Ledoit-Wolf), so noisy correlations cannot create fake hedges."),
    note("Factor model: one regression of every holding on the S&P 500" + (model.names.length > 1 ? " and the market-adjusted " + model.names.slice(1).join(", ") : "") + ". Betas are shrunk toward the cross-section average in proportion to their standard error. Overlapping factors are not double counted."),
    note("Mean-variance assumes returns are described by their mean and covariance. Return forecasts are the weakest input, so the default uses none."),
    note("Minimum CVaR uses " + scenarios.length + " overlapping historical windows, each equally likely. It cannot anticipate a loss larger than any in the sample."),
    note("All three assume the lookback describes the next period and ignore trading costs beyond the turnover limit. Treat proposals as a starting point, not advice."),
  );
  return d;
}
