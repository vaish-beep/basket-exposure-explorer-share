import {
  checkRule,
  checkPositions,
  factors,
  metrics,
} from "./exposure-rules.js";

const id = (s) => document.getElementById("watch-" + s);
const statuses = {
  above: "Above maximum",
  below: "Below minimum",
  within: "Within limits",
  unknown: "Data unavailable",
};
const examples = [
  "Keep at most 30% of my basket in stocks with returns at or above 20%",
  "Keep weighted momentum at least 0.15 log units",
  "Keep EUR beta between -0.5 and 0.5",
];
const descriptions = {
  momentum:
    "Weight each stock’s prior-year log total return through 30 days before the scoring date. A value of 0.15 corresponds to about 16.2% when converted from log units.",
  active:
    "Subtract the Momentum of the fixed equal-weight AAPL / MSFT / NVDA reference from your basket’s weighted log return. A positive gap means stronger prior returns.",
  highWeight:
    "Add the weights of stocks whose individual 12–1 simple total return reaches the cutoff. Divide qualifying dollars by all portfolio dollars, including cash.",
  beta: "Estimate the basket’s response to a 1% move in the selected currency or country ETF, holding the S&P 500 return fixed.",
};
const num = (v, d = 4) =>
  Number.isFinite(v)
    ? v.toLocaleString("en-US", {
        maximumFractionDigits: d,
        minimumFractionDigits: d,
      })
    : "—";
const money = (v) =>
  new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  }).format(v);
const showValue = (m, n) =>
  !Number.isFinite(n)
    ? "—"
    : m === "highWeight"
      ? num(n, 1) + "%"
      : num(n, m === "beta" ? 3 : 4);
const unit = (m) =>
  m === "highWeight" ? "%" : m === "beta" ? "β" : "log units";
const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
const opt = (select, value, label) => select.add(new Option(label, value));
function factorOptions(select) {
  for (const [title, len] of [
    ["Currencies vs USD", 3],
    ["Country equity ETFs", 2],
  ]) {
    const group = el("optgroup");
    group.label = title;
    for (const [key, [name]] of Object.entries(factors))
      if (key.length === len)
        group.append(new Option(name + " (" + key + ")", key));
    select.append(group);
  }
}
function target(rule) {
  const value = (n) => showValue(rule.metric, n);
  if (rule.low !== null && rule.high !== null)
    return value(rule.low) + " to " + value(rule.high);
  return rule.low !== null
    ? "At least " + value(rule.low)
    : "At most " + value(rule.high);
}
function pill(state) {
  return el("span", statuses[state] || state, "watch-state " + state);
}
function drivers(rule, r) {
  const node = el("div");
  if (!r.rows?.length) return node;
  const tab = el("table", undefined, "watch-data"),
    head = tab.createTHead().insertRow();
  const high = rule.metric === "highWeight",
    active = rule.metric === "active";
  for (const label of [
    "Holding",
    active ? "Wt / ref" : "Weight",
    high ? "12–1 return" : rule.metric === "beta" ? "Stock β" : "Log return",
    high ? "Qualifies" : "Contribution",
  ])
    head.append(el("th", label));
  const body = tab.createTBody();
  for (const row of [...r.rows].sort(
    (a, b) => Math.abs(b.contribution || 0) - Math.abs(a.contribution || 0),
  )) {
    const tr = body.insertRow();
    for (const value of [
      row.label,
      num(row.weight * 100, 1) +
        "%" +
        (active ? " / " + num(row.reference * 100, 1) + "%" : ""),
      high ? showValue("highWeight", row.reading) : num(row.reading),
      high
        ? row.contribution === null
          ? "Unknown"
          : row.contribution > 0
            ? "Yes"
            : "No"
        : num(row.contribution),
    ])
      tr.insertCell().textContent = value;
  }
  node.append(tab);
  return node;
}
function coverage(rule, r) {
  if (!Number.isFinite(r.coverage) || !Number.isFinite(r.cash)) return "";
  const base =
    "Equity with inputs " +
    num(r.coverage * 100, 1) +
    "% of the basket · Cash " +
    num(r.cash * 100, 1) +
    "%.";
  return (
    base +
    (rule.metric === "active" && Number.isFinite(r.refCoverage)
      ? " Reference coverage " + num(r.refCoverage * 100, 1) + "%."
      : "")
  );
}
function resultCard(rule, r, mode) {
  const b = el("div", undefined, "watch-readout");
  if (!r) {
    b.append(el("p", "Checking inputs…"));
    return b;
  }
  const line = el("div", undefined, "watch-meta");
  line.append(
    el("strong", showValue(rule.metric, r.value), "watch-big"),
    pill(r.state),
  );
  b.append(
    line,
    el(
      "p",
      target(rule) +
        " " +
        (rule.metric === "highWeight" ? "of total basket" : unit(rule.metric)),
      "small",
    ),
  );
  if (r.reason) b.append(el("p", r.reason, "small"));
  if (r.state !== "unknown" && (r.state === "above" || r.state === "below")) {
    const dist = Math.abs(
      r.value - (r.state === "above" ? rule.high : rule.low),
    );
    b.append(
      el(
        "p",
        num(dist, rule.metric === "highWeight" ? 2 : 4) +
          " " +
          (rule.metric === "highWeight"
            ? "percentage points"
            : unit(rule.metric)) +
          (r.state === "above" ? " above the maximum." : " below the minimum."),
        "small",
      ),
    );
  }
  if (
    rule.metric === "highWeight" &&
    Number.isFinite(r.nav) &&
    Number.isFinite(r.value)
  )
    b.append(
      el(
        "p",
        money((r.nav * r.value) / 100) +
          " in qualifying stocks out of " +
          money(r.nav) +
          ".",
        "small",
      ),
    );
  const meta = [
    mode === "study" ? "Dated study" : "Live provider preview",
    r.asOf,
    r.source,
    r.factorSource,
  ].filter(Boolean);
  b.append(el("p", meta.join(" · "), "small muted"));
  if (coverage(rule, r)) b.append(el("p", coverage(rule, r), "small muted"));
  if (rule.metric === "beta" && r.to)
    b.append(
      el(
        "p",
        "Beta uses " + r.n + " returns through " + r.to + ".",
        "small muted",
      ),
    );
  if (r.rows?.length) {
    const d = el("details");
    d.append(el("summary", "View holding contributions"), drivers(rule, r));
    b.append(d);
  }
  return b;
}

export function createWatch({
  request,
  getDraft: readDraft,
  context,
  connect,
}) {
  function getDraft() {
    try {
      return checkPositions(readDraft());
    } catch {
      return null;
    }
  }
  const root = document.getElementById("watch-view");
  root.innerHTML =
    '<h2>Hypotheses &amp; alerts</h2><p class="small muted">Set a portfolio target, inspect the holdings behind it and follow changes over time.</p>' +
    '<nav class="watch-nav" aria-label="Exposure monitoring"><button id="watch-targets-btn" type="button">Targets &amp; alerts</button><button id="watch-proxies-btn" type="button">Country &amp; currency beta</button></nav>' +
    '<div class="watch-source"><label for="watch-source">Preview data</label><select id="watch-source"><option value="study">Dated study</option><option value="live">Live providers</option></select><button class="button secondary" type="button" id="watch-connect" hidden>Connect live data</button></div>' +
    '<div id="watch-targets"><div class="watch-layout"><section class="watch-panel"><h3>Build a target</h3>' +
    '<label for="watch-hypothesis">Investment hypothesis</label><textarea id="watch-hypothesis" maxlength="650" rows="2"></textarea>' +
    '<div class="watch-actions"><button class="button secondary" id="watch-interpret" type="button">Interpret hypothesis</button><select id="watch-example" aria-label="Choose a worked hypothesis"><option value="">Try an example…</option></select></div>' +
    '<p id="watch-agent" class="watch-status"></p><p id="watch-interpretation" class="watch-status" role="status"></p>' +
    '<div class="watch-fields"><label>Exposure measure<select id="watch-metric"></select></label><label id="watch-factor-label">Factor<select id="watch-factor"></select></label></div>' +
    '<p class="small muted" id="watch-description"></p><div class="watch-fields"><label>Target type<select id="watch-direction"><option value="max">Maximum</option><option value="min">Minimum</option><option value="band">Range</option></select></label>' +
    '<label id="watch-low-label"><span id="watch-low-unit"></span><input type="number" step="any" id="watch-low"></label><label id="watch-high-label"><span id="watch-high-unit"></span><input type="number" step="any" id="watch-high"></label>' +
    '<label id="watch-cutoff-label">Stock return cutoff (%)<input type="number" step="any" id="watch-cutoff" value="20"></label></div>' +
    '<button class="button primary" id="watch-arm" type="button">Activate alert</button><p class="small muted">Activation uses live closes and the positions in this editor.</p><p id="watch-action-note" role="status" class="watch-status"></p></section>' +
    '<section class="watch-panel"><h3>Target preview</h3><div id="watch-preview" aria-live="polite"></div></section></div>' +
    '<section class="watch-panel"><div class="watch-meta"><h3>Monitored targets</h3><div class="watch-actions"><button type="button" id="watch-bind" class="button secondary" hidden>Use these positions</button><button type="button" id="watch-check" class="button secondary">Check now</button></div></div>' +
    '<p id="watch-timing" class="small muted"></p><div id="watch-rules"></div></section><section class="watch-panel"><div class="watch-meta"><h3>Alert history</h3><button id="watch-notify" type="button" class="button secondary" hidden>Enable desktop alerts</button></div><p id="watch-notify-note" class="watch-status"></p><div id="watch-history" aria-live="polite"></div></section></div>' +
    '<section class="watch-panel" id="watch-proxies" hidden><h3>Country &amp; currency sensitivity</h3><p class="small muted">Estimate how a move in one factor would affect your current holdings with the S&amp;P 500 held flat.</p>' +
    '<div class="watch-fields"><label>Country ETF or exchange rate<select id="watch-proxy"></select></label><label>Factor shock (%)<input id="watch-shock" type="number" step="any" value="-5"></label></div>' +
    '<div id="watch-risk" aria-live="polite"></div><button type="button" id="watch-as-rule" class="button secondary">Set a limit on this beta</button>' +
    '<details class="beta-method"><summary>How this risk estimate works</summary><p class="small">Each USD stock price return is regressed on SPX and one factor with an intercept. The basket beta is the sum of stock betas times current weights. We use up to 252 common daily returns and require 202. Cash has zero sensitivity. The interval uses ordinary least-squares standard errors.</p>' +
    '<p class="small">Country ETFs also reflect industry mix and currency. FX rises when the foreign currency strengthens against USD. The country proxy uses ETF net asset value and the FX proxy uses Fed noon observations. These local estimates use different observation times and methods from the reference model’s seven regional and seven currency exposures. Each shock holds SPX fixed. Separate factor estimates can overlap.</p></details></section>' +
    '<p class="watch-status" id="watch-error" role="status"></p>';
  for (const [k, [v]] of Object.entries(metrics)) opt(id("metric"), k, v);
  factorOptions(id("factor"));
  factorOptions(id("proxy"));
  id("proxy").value = "EUR";
  [
    "Cap high-momentum holdings",
    "Set a Momentum floor",
    "Limit euro sensitivity",
  ].forEach((t, i) => opt(id("example"), i, t));
  id("hypothesis").value = examples[0];
  id("metric").value = "highWeight";
  id("high").value = "30";
  let editor = sessionStorage.getItem("basket-watch-editor");
  try {
    if (
      window.opener &&
      window.opener.sessionStorage.getItem("basket-watch-editor") === editor
    )
      editor = null;
  } catch {
    /* Cross-origin opener has its own storage. */
  }
  if (!editor) {
    editor = crypto.randomUUID();
    sessionStorage.setItem("basket-watch-editor", editor);
  }
  let state,
    active = false,
    area = location.hash === "#country-currency" ? "proxies" : "targets",
    seq = 0,
    timer,
    signature = "",
    oldPositions,
    syncTimer,
    pendingDraft,
    sending = false,
    loaded = false,
    currentFit;
  let healthLoad = 0,
    interpretToken = 0,
    seenEvents = null;
  const draftFields = [
    "hypothesis",
    "metric",
    "direction",
    "low",
    "high",
    "factor",
    "cutoff",
    "proxy",
    "source",
    "shock",
  ];
  const formKey = "basket-watch-draft-v1";
  try {
    const saved = JSON.parse(sessionStorage.getItem(formKey));
    if (saved)
      for (const k of draftFields)
        if (typeof saved[k] === "string") id(k).value = saved[k];
  } catch {
    /* Start with the example if local form data is unreadable. */
  }
  if (!context().study) {
    id("source").querySelector('option[value="study"]').disabled = true;
    id("source").value = "live";
  }
  function remember() {
    sessionStorage.setItem(
      formKey,
      JSON.stringify(
        Object.fromEntries(draftFields.map((k) => [k, id(k).value])),
      ),
    );
  }
  const notificationKey = "basket-watch-notifications";
  function notifications() {
    const b = id("notify");
    if (!("Notification" in window)) return;
    b.hidden = false;
    const on =
      localStorage.getItem(notificationKey) === "on" &&
      Notification.permission === "granted";
    b.textContent = on ? "Turn off desktop alerts" : "Enable desktop alerts";
    b.onclick = async () => {
      if (on) localStorage.removeItem(notificationKey);
      else
        try {
          const grant = await Notification.requestPermission();
          if (grant === "granted") {
            localStorage.setItem(notificationKey, "on");
            id("notify-note").textContent =
              "Desktop alerts enabled while the bound Explorer tab is open.";
          } else
            id("notify-note").textContent =
              "The browser did not grant notification access. Alerts are recorded below.";
        } catch {
          id("notify-note").textContent =
            "Desktop notifications are unavailable in this browser.";
        }
      if (on) id("notify-note").textContent = "Desktop alerts are off.";
      notifications();
    };
  }
  function announce(next) {
    const known = seenEvents;
    seenEvents = new Set(next.events.map((e) => e.id));
    if (
      !known ||
      next.editor !== editor ||
      !("Notification" in window) ||
      Notification.permission !== "granted" ||
      localStorage.getItem(notificationKey) !== "on"
    )
      return;
    for (const ev of next.events.slice().reverse())
      if (!known.has(ev.id)) {
        try {
          new Notification(ev.type + " · " + metrics[ev.rule.metric][0], {
            body: ev.hypothesis,
            tag: ev.id,
          });
        } catch {
          /* Alert history is always available. */
        }
      }
  }
  notifications();
  function setArea(next, history = true) {
    area = next;
    id("targets").hidden = area !== "targets";
    id("proxies").hidden = area !== "proxies";
    for (const part of ["targets", "proxies"])
      id(part + "-btn").setAttribute("aria-pressed", String(part === area));
    if (history) {
      const url = new URL(location.href);
      url.searchParams.set("view", "watch");
      url.searchParams.delete("section");
      url.hash = area === "proxies" ? "country-currency" : "";
      window.history.replaceState(null, "", url);
    }
    signature = "";
    update(active);
  }
  function fields() {
    const metric = id("metric").value,
      dir = id("direction").value;
    id("description").textContent = descriptions[metric];
    id("factor-label").hidden = metric !== "beta";
    id("cutoff-label").hidden = metric !== "highWeight";
    id("low-label").hidden = dir === "max";
    id("high-label").hidden = dir === "min";
    id("low-unit").textContent = "Minimum (" + unit(metric) + ")";
    id("high-unit").textContent = "Maximum (" + unit(metric) + ")";
  }
  function inputNum(key) {
    return id(key).value.trim() === "" ? NaN : Number(id(key).value);
  }
  function ruleInput() {
    const dir = id("direction").value;
    return checkRule({
      hypothesis: id("hypothesis").value,
      metric: id("metric").value,
      factor: id("factor").value,
      low: dir === "max" ? null : inputNum("low"),
      high: dir === "min" ? null : inputNum("high"),
      cutoff: inputNum("cutoff"),
    });
  }
  function assign(rule) {
    id("hypothesis").value = rule.hypothesis;
    id("metric").value = rule.metric;
    id("direction").value =
      rule.low !== null ? (rule.high !== null ? "band" : "min") : "max";
    id("low").value = rule.low ?? "";
    id("high").value = rule.high ?? "";
    if (rule.cutoff !== undefined) id("cutoff").value = rule.cutoff;
    if (rule.factor) id("factor").value = rule.factor;
    fields();
    remember();
    update(active);
  }
  function riskResult(r) {
    const node = id("risk");
    node.replaceChildren();
    if (!r || !Number.isFinite(r.value)) {
      node.append(el("p", r?.reason || "Checking inputs…", "watch-readout"));
      return;
    }
    const shock = inputNum("shock"),
      fit = el("div", undefined, "watch-readout"),
      isFx = id("proxy").value.length === 3;
    fit.append(
      el("div", num(r.value, 3) + " β", "watch-big"),
      el(
        "p",
        "Approximate 95% interval " +
          num(r.value - 1.96 * r.se, 3) +
          " to " +
          num(r.value + 1.96 * r.se, 3),
        "small",
      ),
    );
    if (Number.isFinite(shock)) {
      const pct = r.value * shock;
      fit.append(
        el(
          "p",
          num(shock, 1) +
            "% " +
            (isFx ? "currency" : "ETF NAV") +
            " move → " +
            num(pct, 2) +
            "% basket move" +
            (Number.isFinite(r.nav)
              ? " (" + money((r.nav * pct) / 100) + ")"
              : ""),
          "small",
        ),
      );
    }
    fit.append(
      el(
        "p",
        "Factor-linked annualized volatility " +
          num(r.risk * 100, 2) +
          "% · Additional share of market-adjusted variance " +
          (r.partialR2 === null ? "—" : num(r.partialR2 * 100, 1) + "%"),
        "small",
      ),
      el(
        "p",
        [
          r.n + " common daily returns",
          r.from && r.to ? r.from + " to " + r.to : null,
          id("source").value === "study" ? "Dated study" : "Live providers",
        ]
          .filter(Boolean)
          .join(" · "),
        "small muted",
      ),
    );
    node.append(fit, drivers({ metric: "beta" }, r));
    const source = el("p", r.source + " · ", "small muted");
    if (r.factorUrl) {
      const a = el("a", r.factorSource);
      a.href = r.factorUrl;
      a.target = "_blank";
      a.rel = "noreferrer";
      source.append(a);
    } else source.append(r.factorSource || "");
    node.append(
      source,
      el(
        "p",
        "The factor-linked volatility uses only the portion of the factor uncorrelated with SPX. The shock is a conditional historical estimate.",
        "small muted",
      ),
    );
  }
  function queuePreview() {
    let rule,
      draft = getDraft(),
      error;
    try {
      rule =
        area === "proxies"
          ? {
              metric: "beta",
              factor: id("proxy").value,
              low: null,
              high: 0,
              hypothesis: "Inspect factor sensitivity",
            }
          : ruleInput();
      if (!draft)
        throw Error("Complete the positions editor to preview this exposure.");
    } catch (e) {
      error = e.message;
    }
    const mode = id("source").value,
      sig = JSON.stringify([
        area,
        rule,
        draft,
        mode,
        error,
        context().connected,
        context().calculatorConnected,
      ]);
    if (sig === signature) return;
    signature = sig;
    clearTimeout(timer);
    const generation = ++seq;
    currentFit = null;
    const node = id(area === "proxies" ? "risk" : "preview");
    if (error) {
      node.replaceChildren(el("p", error, "watch-readout small"));
      return;
    }
    node.replaceChildren(el("p", "Checking inputs…", "watch-readout small"));
    timer = setTimeout(async () => {
      try {
        const { result } = await request("/api/watch/preview", {
          mode,
          rule,
          draft,
        });
        if (seq !== generation) return;
        if (area === "proxies") {
          currentFit = result;
          riskResult(result);
        } else node.replaceChildren(resultCard(rule, result, mode));
      } catch (e) {
        if (seq === generation)
          node.replaceChildren(el("p", e.message, "watch-readout small"));
      }
    }, 180);
  }
  function button(text, fn) {
    const b = el("button", text, "button secondary");
    b.type = "button";
    b.onclick = fn;
    return b;
  }
  function listState() {
    if (!state) return;
    id("agent").textContent = state.agent.configured
      ? state.agent.name + " is configured for drafting and evidence."
      : "Structured rules available · Reflexivity LLM is unconfigured on this server.";
    const count = state.rules.filter(
      (q) => q.enabled && ["above", "below"].includes(q.result?.state),
    ).length;
    const badge = document.getElementById("watch-count");
    badge.textContent = count ? String(count) : "";
    badge.setAttribute("aria-label", count + " breached targets");
    id("timing").textContent =
      (state.checkedAt
        ? "Last check " + new Date(state.checkedAt).toLocaleString() + ". "
        : "") +
      "Position edits trigger a check. The running server refreshes closed-session data every five minutes with an active provider connection. Alerts appear here as checks finish.";
    id("bind").hidden = !(
      state.rules.some((q) => q.enabled) && state.editor !== editor
    );
    id("check").disabled = !state.rules.some((q) => q.enabled);
    const box = id("rules");
    box.replaceChildren();
    if (!state.rules.length)
      box.append(
        el(
          "p",
          "No saved targets. Review a target and select Activate alert to start monitoring.",
          "small muted",
        ),
      );
    for (const item of state.rules) {
      const row = el("div", undefined, "watch-row"),
        bar = el("div", undefined, "watch-meta"),
        r = item.result,
        rule = item.rule;
      bar.append(
        el(
          "strong",
          metrics[rule.metric][0] +
            (rule.factor ? " · " + factors[rule.factor][0] : ""),
        ),
        item.enabled ? pill(r?.state || "unknown") : pill("Paused"),
      );
      row.append(
        bar,
        el("p", rule.hypothesis, "small"),
        el(
          "p",
          "Target " +
            target(rule) +
            " · " +
            (r?.asOf
              ? "Measured " + showValue(rule.metric, r.value) + " on " + r.asOf
              : r?.reason || "Waiting for a check."),
          "small muted",
        ),
      );
      if (r?.to)
        row.append(
          el(
            "p",
            "Factor returns through " + r.to + " · " + r.n + " observations.",
            "small muted",
          ),
        );
      if (r?.rows?.length) {
        const d = el("details");
        d.append(el("summary", "Holding contributions"), drivers(rule, r));
        row.append(d);
      }
      const actions = el("div", undefined, "watch-actions");
      actions.append(
        button(item.enabled ? "Pause" : "Resume", () =>
          action(item.enabled ? "pause" : "resume", { id: item.id }),
        ),
        button("Remove", () => action("remove", { id: item.id })),
      );
      row.append(actions);
      box.append(row);
    }
    const log = id("history");
    log.replaceChildren();
    if (!state.events.length)
      log.append(
        el(
          "p",
          "A breach, recovery or data interruption will appear here with the inputs used.",
          "small muted",
        ),
      );
    for (const ev of state.events) {
      const row = el("details", undefined, "watch-row"),
        date = new Date(ev.at).toLocaleString();
      row.append(
        el(
          "summary",
          ev.type + " · " + metrics[ev.rule.metric][0] + " · " + date,
        ),
        el("p", ev.rule.hypothesis + " · Target " + target(ev.rule), "small"),
        el("p", ev.explanation.lines.join(" "), "small"),
        el(
          "p",
          [
            ev.explanation.engine,
            ev.source,
            ev.factorSource,
            ev.factorThrough
              ? "Factor returns through " + ev.factorThrough
              : null,
          ]
            .filter(Boolean)
            .join(" · "),
          "small muted",
        ),
      );
      if (ev.draft)
        row.append(
          el(
            "p",
            "Positions (" +
              ev.draft.basis +
              ") · " +
              [
                ...ev.draft.entries.map(
                  (e) => e.ticker + " " + num(e.weight, 2),
                ),
                "Cash " + num(ev.draft.cash, 2),
              ].join(" · "),
            "small muted",
          ),
        );
      log.append(row);
    }
  }
  async function refresh() {
    const n = ++healthLoad;
    try {
      const next = await request("/api/watch");
      if (n !== healthLoad) return;
      state = next;
      announce(next);
      listState();
      update(active);
    } catch (e) {
      id("error").textContent = e.message;
    }
  }
  async function action(name, body = {}) {
    try {
      await request("/api/watch/" + name, body);
      id("action-note").textContent =
        name === "save"
          ? "Target saved. Live checks use the monitored positions."
          : "";
      await refresh();
    } catch (e) {
      id("action-note").textContent = e.message;
      id("error").textContent = e.message;
    }
  }
  async function sync() {
    if (sending || pendingDraft === undefined) return;
    sending = true;
    while (pendingDraft !== undefined) {
      const draft = pendingDraft;
      pendingDraft = undefined;
      try {
        await request("/api/watch/positions", { editor, draft });
      } catch (e) {
        id("error").textContent = e.message;
        break;
      }
    }
    sending = false;
    await refresh();
  }
  function update(visible) {
    active = visible;
    if (!loaded) return;
    const draft = getDraft(),
      signatureNow = JSON.stringify(draft);
    if (
      oldPositions !== undefined &&
      signatureNow !== oldPositions &&
      state?.editor === editor &&
      state.rules.some((r) => r.enabled)
    ) {
      pendingDraft = draft;
      clearTimeout(syncTimer);
      syncTimer = setTimeout(sync, 300);
    }
    oldPositions = signatureNow;
    const connected = context().connected && context().calculatorConnected;
    id("connect").hidden = !!connected;
    id("connect").textContent = context().connected
      ? "Connect Calculator"
      : "Connect Reflexivity";
    if (active) queuePreview();
  }
  id("connect").onclick = async () => {
    try {
      await connect(!context().connected ? "research" : "calculator");
      signature = "";
      update(active);
    } catch (e) {
      id("error").textContent = e.message;
    }
  };
  id("arm").onclick = async () => {
    const b = id("arm");
    b.disabled = true;
    try {
      const draft = getDraft();
      if (!draft) throw Error("Complete the positions editor first.");
      await action("save", { rule: ruleInput(), draft, editor });
    } catch (e) {
      id("action-note").textContent = e.message;
    } finally {
      b.disabled = false;
    }
  };
  id("bind").onclick = () => action("bind", { editor, draft: getDraft() });
  id("check").onclick = () => action("check");
  id("interpret").onclick = async () => {
    const n = ++interpretToken,
      hypothesis = id("hypothesis").value;
    id("interpretation").textContent = "Interpreting…";
    try {
      const reply = await request("/api/watch/draft", { hypothesis });
      if (n !== interpretToken) return;
      if (reply.rule) assign(reply.rule);
      id("interpretation").textContent = [
        reply.engine,
        reply.question || "Draft ready. Review the bounds before activating.",
        reply.note,
      ]
        .filter(Boolean)
        .join(" · ");
    } catch (e) {
      if (n === interpretToken) id("interpretation").textContent = e.message;
    }
  };
  id("example").onchange = () => {
    if (id("example").value === "") return;
    const i = Number(id("example").value);
    assign(
      [
        {
          hypothesis: examples[0],
          metric: "highWeight",
          low: null,
          high: 30,
          cutoff: 20,
        },
        { hypothesis: examples[1], metric: "momentum", low: 0.15, high: null },
        {
          hypothesis: examples[2],
          metric: "beta",
          factor: "EUR",
          low: -0.5,
          high: 0.5,
        },
      ][i],
    );
    ++interpretToken;
    id("interpretation").textContent =
      "Example draft. You can edit the target before activating.";
    id("example").value = "";
  };
  for (const key of [
    "metric",
    "factor",
    "direction",
    "low",
    "high",
    "cutoff",
    "hypothesis",
    "source",
    "proxy",
  ])
    id(key).addEventListener("input", () => {
      ++interpretToken;
      id("interpretation").textContent = "";
      id("action-note").textContent = "";
      fields();
      remember();
      update(active);
    });
  id("shock").oninput = () => {
    remember();
    if (currentFit) riskResult(currentFit);
  };
  id("as-rule").onclick = () => {
    const f = id("proxy").value;
    assign({
      hypothesis: "Set a sensitivity limit for " + factors[f][0],
      metric: "beta",
      factor: f,
      low: null,
      high: null,
    });
    setArea("targets");
    id("high").focus();
  };
  id("targets-btn").onclick = () => setArea("targets");
  id("proxies-btn").onclick = () => setArea("proxies");
  fields();
  setArea(area, false);
  (async () => {
    await refresh();
    loaded = true;
    update(active);
    let events;
    function openStream() {
      if (events && events.readyState !== EventSource.CLOSED) return;
      events = new EventSource("/api/watch/stream");
      events.addEventListener("update", refresh);
      events.onopen = () => {
        id("error").textContent = "";
        refresh();
      };
      events.onerror = () => {
        id("error").textContent = "Reconnecting to the alert stream…";
      };
    }
    openStream();
    window.addEventListener("pagehide", () => events?.close());
    window.addEventListener("pageshow", openStream);
  })();
  return { update, setArea };
}
