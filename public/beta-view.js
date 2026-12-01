import {riskSample,riskMetrics,stockFor} from "./risk-engine.js";
const byId = id => document.getElementById(id);
const betaFormat = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const contributionFormat = new Intl.NumberFormat(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const weightFormat = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const moveFormat = new Intl.NumberFormat(undefined, { style: "percent", signDisplay: "exceptZero", maximumFractionDigits: 2 });
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const formatDay = day => dateFormat.format(new Date(day + "T00:00:00Z"));

export function createBetaView(request, connect) {
  const period = byId("beta-window");
  const action = byId("beta-action");
  const shock = byId("beta-shock");
  const saved = sessionStorage.getItem("reflexivity-beta-window");
  if ([...period.options].some(option => option.value === saved)) period.value = saved;
  let positions = [], basket = "", issue, report, portfolio;
  let active = false, research = false, calculator = false, loading = false;
  let generation = 0, failure = "", panel;

  function invalidate() {
    generation++;
    report = undefined;
    failure = "";
    loading = false;
  }

  function showImpact() {
    const move = Number(shock.value) / 100;
    byId("beta-shock-label").textContent = moveFormat.format(move);
    shock.setAttribute("aria-valuetext", moveFormat.format(move));
    byId("beta-impact").textContent = portfolio == null ? "—" : moveFormat.format(portfolio * move);
  }

  function drawReport(report) {
    const complete = Number.isFinite(report.beta);
    portfolio = complete ? report.rows.reduce((sum, row, i) => sum + row.beta * positions[i].weight, 0) : null;
    byId("beta-metrics").hidden = !complete;
    byId("beta-value").textContent = complete ? betaFormat.format(portfolio) : "—";
    showImpact();
    const summary = [report.observations + " of " + report.target + " daily returns"];
    if (report.from && report.to) summary.push(formatDay(report.from) + " – " + formatDay(report.to));
    else if (report.benchmarkAsOf) summary.push("Latest index price " + formatDay(report.benchmarkAsOf));
    summary.push(report.source||"Live Reflexivity Calculator");
    const asOf = report.to || report.benchmarkAsOf;
    if (asOf && Date.now() - Date.parse(asOf) > 8 * 86400000) {
      summary.push("Latest available observation is more than a week old");
    }
    byId("beta-sample").textContent = summary.join(" · ");
    byId("beta-rows").replaceChildren(...report.rows.map((row, i) => {
      const tr = document.createElement("tr");
      const name = document.createElement("th");
      name.scope = "row";
      const label = document.createElement("strong");
      label.textContent = row.label.split("@")[0] + (row.exchange ? " · " + row.exchange : "");
      const description = document.createElement("small");
      description.textContent = [row.name, row.issue || (!complete && row.observations + " matched returns")].filter(Boolean).join(" · ");
      name.append(label, description);
      tr.append(name);
      const weight = positions[i].weight;
      for (const value of [weightFormat.format(weight), complete ? betaFormat.format(row.beta) : "—",
        complete ? contributionFormat.format(weight * row.beta) : "—"]) {
        tr.insertCell().textContent = value;
      }
      return tr;
    }));
    const foot = byId("beta-total");
    foot.replaceChildren();
    byId("beta-table-note").hidden = !complete;
    if (complete) {
      const cash=1-positions.reduce((a,b)=>a+b.weight,0);
      if(cash>1e-8){const cashRow=foot.insertRow();for(const v of ["Cash",weightFormat.format(cash),"0.00","0.000"])cashRow.insertCell().textContent=v;}
      const total = foot.insertRow();
      const heading = document.createElement("th");
      heading.scope = "row";
      heading.textContent = "Portfolio";
      total.append(heading);
      total.insertCell().textContent = "100%";
      total.insertCell();
      total.insertCell().textContent = contributionFormat.format(portfolio);
    }
  }

  function render() {
    if (!active) return;
    let shown = report;
    if (
      !shown &&
      panel &&
      positions.length &&
      !issue &&
      positions.every((p) => stockFor(panel, p.label))
    ) {
      const target = { "6M": 126, "1Y": 252, "2Y": 504 }[period.value];
      const sample = riskSample(panel, positions, target),
        metric = riskMetrics(sample);
      if (metric && metric.beta != null) {
        const rows = positions.map((p, i) => ({
          ...p,
          ...{ name: sample.assets[i].name, exchange: sample.assets[i].exchange },
          beta: riskMetrics({ ...sample, rows: sample.rows.map((r) => ({ ...r, p: r.r[i] })) }).beta,
        }));
        shown = {
          rows,
          beta: metric.beta,
          observations: metric.count,
          target,
          from: metric.first,
          to: metric.last,
          source: panel.source,
        };
      }
    }
    const status = failure || issue || (shown?"":!research ? "Connect to Reflexivity to identify the listings in your basket."
      : !calculator ? "Connect Reflexivity Calculator to read the daily prices for these listings and the S&P 500."
      : loading ? "Matching daily prices for the holdings and the S&P 500…"
      : report ? report.issue : "Calculate market beta for the positions shown in the editor.");
    byId("beta-status").textContent = status || "";
    byId("beta-status").hidden = !status;
    byId("beta-status").classList.toggle("error", Boolean(failure || issue || report?.issue));
    action.textContent = !research ? "Connect to Reflexivity" : !calculator ? "Connect Calculator"
      : loading ? "Calculating…" : report ? "Refresh prices" : "Calculate market beta";
    action.disabled = loading || Boolean(issue);
    byId("beta-results").hidden = !shown || Boolean(issue);
    if (shown && !issue) drawReport(shown);
  }

  async function load() {
    if (!active || issue || !research || !calculator || loading || !positions.length) return render();
    const version = ++generation;
    report = undefined;
    failure = "";
    loading = true;
    render();
    try {
      const data = await request("/api/beta", { basket, window: period.value });
      if (version === generation) report = data;
    } catch (error) {
      if (version === generation) failure = error.message;
    } finally {
      if (version === generation) loading = false;
      render();
    }
  }

  action.addEventListener("click", async () => {
    if (research && calculator) return load();
    const version = ++generation;
    try {
      loading = true;
      failure = "";
      render();
      await connect(research ? "calculator" : "research");
    } catch (error) {
      failure = error.message;
    } finally {
      if (version === generation) loading = false;
      render();
    }
  });
  period.addEventListener("change", () => {
    sessionStorage.setItem("reflexivity-beta-window", period.value);
    invalidate();
    load();
  });
  shock.addEventListener("input", showImpact);

  return {
    setActive(value) {
      active = value;
      if (active && !report && !loading) load();
      else render();
    },
    setConnections(hasResearch, hasCalculator) {
      if (research === hasResearch && calculator === hasCalculator) return;
      research = hasResearch;
      calculator = hasCalculator;
      invalidate();
      load();
    },
    setPanel(value) {panel=value;},
    setPositions(entries, weights, error) {
      const next = entries.map((entry, i) => ({ label: entry.ticker.trim().toUpperCase(), weight: weights[i] }));
      if (next.length !== positions.length || next.some((entry, i) => entry.label !== positions[i].label)) invalidate();
      positions = next;
      issue = error;
      basket = entries.map(entry => entry.ticker.trim()).join(", ");
      render();
    },
    signInFailed() {
      failure = "Reflexivity sign-in did not complete. Use the connection button to try again.";
      render();
    },
  };
}
