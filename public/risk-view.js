import {
  profile,
  riskSample,
  riskMetrics,
  simulate,
  historicalLoss,
  inspectScenario,
  oneDayStress,
  stockFor,
} from "./risk-engine.js";
import {
  byId,
  el,
  button,
  select,
  field,
  box,
  pct,
  pp,
  signedPct,
  usd,
  size,
  note,
  metric,
  table,
} from "./view-helpers.js";

function fanChart(bands, marketMedian, subject) {
  const canvas = el("canvas", null, "fan-chart"),
    end = bands.at(-1);
  canvas.setAttribute("role", "img");
  canvas.setAttribute(
    "aria-label",
    "Simulated value of $100 for " +
      subject +
      ". Final fifth, median and ninety-fifth percentiles: " +
      end.map((v) => usd(v * 100)).join(", ") +
      ". S&P 500 median " +
      usd(marketMedian.at(-1) * 100) +
      ".",
  );
  function draw() {
    const w = canvas.clientWidth,
      h = 178;
    if (!w) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const min = Math.min(...bands.map((a) => a[0]), ...marketMedian, 1) - 0.002,
      max = Math.max(...bands.map((a) => a[2]), ...marketMedian, 1) + 0.002;
    const x = (i) => 48 + ((w - 66) * i) / (bands.length - 1),
      y = (v) => 11 + ((h - 39) * (max - v)) / (max - min);
    ctx.font = "11px system-ui";
    ctx.fillStyle = "#52646c";
    ctx.strokeStyle = "#dce4e8";
    ctx.lineWidth = 1;
    for (let i = 0; i < 3; i++) {
      const v = min + (i * (max - min)) / 2;
      ctx.beginPath();
      ctx.moveTo(45, y(v));
      ctx.lineTo(w - 12, y(v));
      ctx.stroke();
      ctx.fillText("$" + (v * 100).toFixed(1), 2, y(v) + 3);
    }
    ctx.beginPath();
    bands.forEach((a, i) => (i ? ctx.lineTo(x(i), y(a[2])) : ctx.moveTo(x(i), y(a[2]))));
    for (let i = bands.length - 1; i >= 0; i--) ctx.lineTo(x(i), y(bands[i][0]));
    ctx.closePath();
    ctx.fillStyle = "#c8e7db";
    ctx.fill();
    ctx.beginPath();
    bands.forEach((a, i) => (i ? ctx.lineTo(x(i), y(a[1])) : ctx.moveTo(x(i), y(a[1]))));
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#176956";
    ctx.stroke();
    ctx.beginPath();
    marketMedian.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
    ctx.setLineDash([6, 3]);
    ctx.strokeStyle = "#4c62a1";
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = "#52646c";
    ctx.fillText("Day 0", 43, h - 3);
    ctx.textAlign = "right";
    ctx.fillText("Day " + (bands.length - 1), w - 12, h - 3);
  }
  const obs = new ResizeObserver(() => {
    if (!canvas.isConnected) {
      obs.disconnect();
      return;
    }
    draw();
  });
  obs.observe(canvas);
  return canvas;
}

function scenarioInspector(sample, sim, book, basketValue, confidence, state) {
  const { assetIndex, varPath, worstPath, blockLengths, pools } = sim.sampling;
  const details = el("details", null, "beta-method scenario-details");
  details.open = state.open;
  details.ontoggle = () => {
    if (details.isConnected) state.open = details.open;
  };
  details.append(el("summary", "Inspect a simulated scenario"));
  const length = blockLengths[0],
    pool = pools.get(length);
  details.append(
    note(
      sample.rows.length +
        " matched daily returns provide " +
        pool.starts.length +
        (length === 1
          ? " eligible single-session windows"
          : " eligible windows of " + length + " consecutive trading sessions") +
        ". Each has a " +
        pct(1 / pool.starts.length, 2) +
        " chance on every draw and can be drawn again. " +
        (blockLengths.length === 1
          ? "One window supplies the entire path."
          : "Each path joins " +
            blockLengths.length +
            " independently drawn windows in the order shown.") +
        " Every holding uses the same dates within each window. " +
        (blockLengths.length === 1
          ? "Historical VaR counts each window once. Simulated VaR reflects how often each was drawn."
          : "Joining windows can produce a sequence that never occurred over one continuous period."),
    ),
  );
  const number = el("input");
  number.type = "number";
  number.min = "1";
  number.max = String(sim.paths);
  number.step = "1";
  const controls = el("div", null, "lab-controls");
  const result = el("div");
  function show(choice) {
    const index = choice === "var" ? varPath : choice === "worst" ? worstPath : choice;
    const path = inspectScenario(sample, sim, index);
    if (!path) {
      result.replaceChildren(
        note("Enter a whole scenario number from 1 to " + sim.paths.toLocaleString("en-US") + "."),
      );
      return;
    }
    state.choice = choice;
    number.value = String(index + 1);
    const stock = book.stocks[assetIndex];
    const amount = stock ? basketValue * stock.weight : basketValue;
    const title = el(
      "p",
      "Scenario " +
        number.value +
        " · " +
        (stock?.label || "Whole basket") +
        " · " +
        signedPct(path.return) +
        " (" +
        usd(amount * path.return) +
        ")",
      "pair-detail",
    );
    title.setAttribute("role", "status");
    title.classList.toggle("loss", path.return < 0);
    let day = 1;
    const rows = path.blocks.map((block) => {
      const firstDay = day;
      day += block.length;
      return [
        block.length === 1 ? String(firstDay) : firstDay + "–" + (day - 1),
        block.from === block.to ? block.from : block.from + " → " + block.to,
        signedPct(block.return),
        signedPct(block.marketReturn),
        block.timesDrawn + " of " + block.draws.toLocaleString("en-US"),
      ];
    });
    result.replaceChildren(
      title,
      note(
        "S&P 500 on this path " +
          signedPct(path.marketReturn) +
          " (" +
          usd(amount * path.marketReturn) +
          "). " +
          (stock?.label || "Basket") +
          " minus benchmark " +
          pp(path.return - path.marketReturn) +
          ".",
      ),
      table(
        ["Path day", "Historical trading dates", stock?.label || "Basket", "S&P 500", "Times drawn"],
        rows,
        "Sampled historical windows",
      ),
    );
    if (choice === "var" && path.return > 0)
      result.append(
        note("This percentile produced a gain. The displayed loss threshold is floored at zero."),
      );
    const positions = book.stocks.flatMap((s, i) =>
      stock && i !== assetIndex
        ? []
        : [
            [
              s.label,
              usd(basketValue * s.weight),
              signedPct(path.stockReturns[i]),
              usd(stock ? amount * path.return : basketValue * path.contributions[i]),
            ],
          ],
    );
    if (!stock && book.cash > 0) positions.push(["Cash", usd(basketValue * book.cash), "0.00%", usd(0)]);
    result.append(
      table(
        ["Holding", "Starting value", "Path price return", "Gain / loss"],
        positions,
        "Holding gains and losses on the selected path",
      ),
      note(
        stock
          ? "Dollar impact uses the value of this position."
          : "Each day begins at your entered weights. Holding gains and losses add up to the basket result before rounding.",
      ),
    );
  }
  number.oninput = () => show(number.valueAsNumber - 1);
  controls.append(
    field("Scenario number", number),
    button("Show " + pct(confidence, 0) + " VaR scenario", () => show("var")),
    button("Show lowest return", () => show("worst")),
  );
  details.append(controls, result);
  show(state.choice);
  return details;
}

function stressTest(book, basketValue, state) {
  const details = el("details", null, "beta-method scenario-details");
  details.open = state.open;
  details.ontoggle = () => {
    if (details.isConnected) state.open = details.open;
  };
  details.append(
    el("summary", "Test a custom one-day shock"),
    note(
      "Enter a one-day price change for each holding. Empty fields and cash contribute zero. This what-if uses your assumptions and has no assigned probability.",
    ),
  );
  const impactCells = [];
  const rows = book.stocks.map((stock) => {
    const input = el("input", null, "shock-change"),
      impact = el("output");
    input.type = "number";
    input.min = "-100";
    input.step = "any";
    input.placeholder = "0";
    input.setAttribute("aria-label", "One-day price change for " + stock.label + " (%)");
    const initial = state.percentages.get(stock.label);
    if (Number.isFinite(initial)) input.value = String(initial);
    input.oninput = () => {
      const value = input.value === "" && !input.validity.badInput ? 0 : input.valueAsNumber;
      state.percentages.set(stock.label, value);
      update();
    };
    impactCells.push(impact);
    return [stock.label, usd(basketValue * stock.weight), input, impact];
  });
  if (book.cash > 0) rows.push(["Cash", usd(basketValue * book.cash), "0%", usd(0)]);
  const total = el("p", null, "pair-detail");
  total.setAttribute("role", "status");
  const indexMove = el("input", null, "shock-change"),
    relative = note("");
  indexMove.type = "number";
  indexMove.min = "-100";
  indexMove.step = "any";
  indexMove.placeholder = "Optional";
  if (Number.isFinite(state.indexPercentage)) indexMove.value = String(state.indexPercentage);
  indexMove.oninput = () => {
    state.indexPercentage =
      !indexMove.value && !indexMove.validity.badInput ? null : indexMove.valueAsNumber;
    update();
  };
  relative.setAttribute("role", "status");
  function update() {
    const shock = oneDayStress(book.stocks, state.percentages, state.indexPercentage);
    total.classList.toggle("loss", shock.return < 0);
    impactCells.forEach((cell, i) => {
      cell.textContent = shock.issue ? "—" : usd(basketValue * shock.impacts[i].contribution);
    });
    total.textContent =
      shock.issue ||
      "Whole basket · " +
        signedPct(shock.return) +
        " (" +
        usd(shock.return * basketValue) +
        ") · Ending value " +
        usd(basketValue * (1 + shock.return));
    relative.textContent =
      shock.indexIssue ||
      (Number.isFinite(shock.gap)
        ? "S&P 500 " +
          signedPct(shock.marketReturn) +
          " (" +
          usd(basketValue * shock.marketReturn) +
          "). Basket minus benchmark " +
          pp(shock.gap) +
          " (" +
          usd(basketValue * shock.gap) +
          ")."
        : "Enter an index move to compare this shock with the same capital in SPX.");
  }
  details.append(
    table(
      ["Holding", "Starting value", "Price change (%)", "Gain / loss"],
      rows,
      "Custom one-day price shocks",
    ),
    total,
    field("Hypothetical S&P 500 price change (%)", indexMove),
    relative,
  );
  update();
  return details;
}

export function createRiskView(context, root = byId("risk-body")) {
  let target = 252,
    threshold = 0.03,
    horizon = 5,
    confidence = 0.95,
    assetName = "",
    reference = 100000,
    seed = 87231;
  const main = root.id === "risk-body";
  const startAtTrace = main && location.hash === "#scenarios";
  const traceState = { open: startAtTrace, choice: "var" };
  const stressState = { open: false, percentages: new Map() };
  let scrollToTrace = startAtTrace;
  let pair = [],
    previousPanel,
    previousKey,
    lastSim;
  function draw() {
    const { book, panel, issue } = context();
    root.replaceChildren();
    if (!book || book.issue) {
      root.append(note(issue || book?.issue || "Enter positions to calculate risk."));
      return;
    }
    const look = select(
        [
          [126, "6 months"],
          [252, "1 year"],
          [504, "2 years"],
        ],
        target,
      ),
      settings = el("div", null, "lab-controls");
    look.onchange = () => {
      target = +look.value;
      draw();
    };
    if (panel) settings.append(field("Historical lookback", look));
    if (book.nav === null) {
      const stake = el("input");
      stake.type = "number";
      stake.min = "0.01";
      stake.step = "any";
      stake.value = String(reference);
      stake.onchange = () => {
        if (stake.valueAsNumber > 0) {
          reference = stake.valueAsNumber;
          draw();
        }
      };
      settings.append(field("Illustrative basket value (USD)", stake));
    }
    const basketValue = book.nav ?? reference;
    const stress = stressTest(book, basketValue, stressState);
    root.append(settings);
    if (!book.stocks.length || !panel) {
      root.append(
        note(
          book.stocks.length
            ? "Load market data to simulate historical returns."
            : "The basket is entirely cash. Its modeled market loss and volatility are zero.",
        ),
        stress,
      );
      return;
    }
    root.append(note(panel.source + " · data through " + panel.asOf + " · S&P 500 (SPX) benchmark"));
    const sample = riskSample(panel, book.stocks, target);
    if (sample.issue) {
      root.append(el("p", sample.issue, "notice"), stress);
      return;
    }
    const m = riskMetrics(sample, threshold),
      tops = el("div", null, "lab-metrics");
    tops.append(
      metric("Historical volatility", pct(m.volatility, 2), "Annualized daily price returns"),
      metric(
        "Maximum drawdown",
        m.drawdown ? pct(-m.drawdown.loss, 2) : "—",
        m.drawdown ? m.drawdown.peak + " → " + m.drawdown.trough : "Missing sessions",
      ),
      metric("Market beta", m.beta?.toFixed(2) ?? "—", m.count + " common daily returns"),
    );
    root.append(tops);
    const corr = box("Do these stocks fall together?"),
      cut = select(
        [
          [0.02, "2%"],
          [0.03, "3%"],
          [0.05, "5%"],
          [0.1, "10%"],
        ],
        threshold,
      );
    cut.onchange = () => {
      threshold = +cut.value;
      draw();
    };
    corr.append(
      field("One-day loss threshold per stock", cut),
      note(
        "Cells show Pearson correlation across all matched days. Select a pair to inspect joint declines at your threshold.",
      ),
    );
    const names = book.stocks.map((s) => s.label);
    if (pair.length !== 2 || pair.some((n) => !names.includes(n)))
      pair = [names[0], names[1] ?? names[0]];
    const detail = el("p", null, "pair-detail");
    detail.setAttribute("aria-live", "polite");
    function pick(i, j) {
      pair = [names[i], names[j]];
      const c = m.pairs[i][j];
      for (const cell of corr.querySelectorAll("[data-pair]"))
        cell.setAttribute("aria-pressed", String(cell.dataset.pair === i + "," + j));
      detail.textContent =
        names[i] +
        " and " +
        names[j] +
        " both fell at least " +
        pct(threshold, 0) +
        " on " +
        c.both +
        " of " +
        c.n +
        " sessions (" +
        pct(c.both / c.n) +
        "). On " +
        names[i] +
        "’s " +
        c.firstDown +
        " qualifying days, " +
        names[j] +
        " also fell that far " +
        (c.firstDown ? pct(c.both / c.firstDown) : "—") +
        " of the time. In reverse: " +
        (c.secondDown ? pct(c.both / c.secondDown) : "—") +
        " of " +
        c.secondDown +
        " days.";
    }
    const cells = names.map((n, i) => [
      n,
      ...names.map((n2, j) => {
        const c = m.pairs[i][j].correlation,
          b = button(
            c?.toFixed(2) ?? "—",
            () => pick(i, j),
            "corr-cell " + (i === j ? "self" : c >= 0.65 ? "high" : c < 0 ? "inverse" : "moderate"),
          );
        b.dataset.pair = i + "," + j;
        b.setAttribute(
          "aria-label",
          n + " and " + n2 + " correlation " + (c?.toFixed(2) ?? "unavailable"),
        );
        return b;
      }),
    ]);
    if (names.length > 1) {
      corr.append(table(["Stock", ...names], cells, "Daily return correlation"), detail);
      pick(names.indexOf(pair[0]), names.indexOf(pair[1]));
    } else corr.append(note("Add a second equity to compare joint declines."));
    if (names.length > 1) {
      const joint = sample.rows.filter((row) => row.r.every((v) => v <= -threshold)),
        all = el("details", null, "beta-method");
      all.append(
        el(
          "summary",
          "All " +
            names.length +
            " stocks fell at least " +
            pct(threshold, 0) +
            " on " +
            joint.length +
            " of " +
            sample.rows.length +
            " days (" +
            pct(joint.length / sample.rows.length) +
            ")",
        ),
      );
      if (joint.length)
        all.append(
          table(
            ["Session", ...names, "Basket"],
            [...joint]
              .reverse()
              .map((r) => [sample.days[r.i], ...r.r.map((v) => signedPct(v)), signedPct(r.p)]),
            "Every holding fell past the threshold",
          ),
        );
      else all.append(note("No session in this window met the threshold for every equity."));
      corr.append(all);
    }
    corr.append(
      note(
        m.first +
          " to " +
          m.last +
          ". Correlation measures usual co-movement. The counts describe observed joint losses.",
      ),
    );
    root.append(corr);
    const risk = box("Value at Risk & Monte Carlo"),
      controls = el("div", null, "lab-controls");
    const h = select(
        [
          [1, "1 day"],
          [5, "5 days"],
          [20, "20 days"],
        ],
        horizon,
      ),
      c = select(
        [
          [0.95, "95%"],
          [0.99, "99%"],
        ],
        confidence,
      );
    if (!names.includes(assetName)) assetName = "";
    const subject = select([["", "Whole basket"], ...names.map((n) => [n, n])], assetName);
    h.onchange = () => {
      horizon = +h.value;
      draw();
    };
    c.onchange = () => {
      confidence = +c.value;
      draw();
    };
    subject.onchange = () => {
      assetName = subject.value;
      draw();
    };
    controls.append(field("Horizon", h), field("Confidence", c), field("Simulate", subject));
    risk.append(controls);
    const ix = names.indexOf(assetName);
    const amount = ix >= 0 ? basketValue * book.stocks[ix].weight : basketValue;
    const hist = historicalLoss(sample, horizon, confidence, (r) => (ix < 0 ? r.p : r.r[ix]));
    const indexHist = historicalLoss(sample, horizon, confidence, (r) => r.x);
    const key = JSON.stringify([
      target,
      horizon,
      confidence,
      seed,
      assetName,
      book.stocks.map((s) => [s.label, s.weight]),
    ]);
    if (previousPanel !== panel || previousKey !== key) {
      lastSim = simulate(sample, { confidence, horizon, seed, assetIndex: ix });
      previousPanel = panel;
      previousKey = key;
    }
    const sim = lastSim,
      stat = ix < 0 ? sim?.stats : sim?.stocks[ix];
    const cell = (v) => (v == null ? "—" : usd(v * amount) + " · " + pct(v, 2));
    risk.append(
      note(
        (assetName || "Whole basket") +
          " · " +
          usd(amount) +
          (book.nav ? " position value" : " illustrative value") +
          " · losses shown as positive amounts",
      ),
      table(
        ["Method", "Series", "Value at Risk", "Expected shortfall"],
        [
          ["Historical windows", assetName || "Basket", cell(hist.stats?.var), cell(hist.stats?.es)],
          ["Historical windows", "S&P 500", cell(indexHist.stats?.var), cell(indexHist.stats?.es)],
          ["Monte Carlo", assetName || "Basket", cell(stat?.var), cell(stat?.es)],
          ["Monte Carlo", "S&P 500", cell(sim?.benchmark.stats?.var), cell(sim?.benchmark.stats?.es)],
        ],
        "Tail losses in dollars and percent",
      ),
      note(
        "At the selected confidence, VaR is the estimated loss threshold. Expected shortfall averages the worst " +
          pct(1 - confidence, 0) +
          " of outcomes" +
          (stat ? ", or " + Math.round(stat.tail) + " of the simulated paths." : ".") +
          " Larger losses are possible.",
      ),
      note(
        hist.count +
          " overlapping historical windows · " +
          (hist.stats?.tail.toFixed(1) ?? "less than 1") +
          " effective tail observations. Overlapping windows share days.",
      ),
    );
    if (sim) {
      const inspector = scenarioInspector(sample, sim, book, basketValue, confidence, traceState);
      const legend = el("div", null, "benchmark-key");
      legend.append(
        el("span", (assetName || "Basket") + " median", "key-basket"),
        el("span", "S&P 500 median", "key-index"),
      );
      if (main) inspector.id = "scenarios";
      if (scrollToTrace)
        requestAnimationFrame(() => {
          if (scrollToTrace && inspector.isConnected && inspector.getClientRects().length) {
            inspector.scrollIntoView({ block: "start" });
            scrollToTrace = false;
          }
        });
      risk.append(
        note(
          sim.paths.toLocaleString("en-US") +
            " paths sample historical price moves. A one-day shock outside the selected history can be entered in the custom stress test.",
        ),
        inspector,
        stress,
        el("h4", "Simulated growth of $100"),
        legend,
        fanChart(sim.bands, sim.benchmark.median, assetName || "Basket"),
        note(
          "Day " +
            horizon +
            " · 5th percentile " +
            usd(sim.bands.at(-1)[0] * 100) +
            " · median " +
            usd(sim.bands.at(-1)[1] * 100) +
            " · 95th percentile " +
            usd(sim.bands.at(-1)[2] * 100) +
            " · S&P 500 median " +
            usd(sim.benchmark.median.at(-1) * 100),
        ),
        note(
          (assetName || "The basket") +
            " finished ahead of SPX in " +
            sim.benchmark.ahead.toLocaleString("en-US") +
            " of " +
            sim.paths.toLocaleString("en-US") +
            " paths (" +
            pct(sim.benchmark.ahead / sim.paths) +
            "). Both use identical historical draws and starting dollars. " +
            (sim.benchmark.tied ? sim.benchmark.tied.toLocaleString("en-US") + " paths tied. " : "") +
            "The shading shows the middle 90% for " +
            (assetName || "the basket") +
            ". Seed " +
            seed +
            " reproduces the draws for these settings.",
        ),
        button("Run with another seed", () => {
          seed = (seed + 7919) >>> 0;
          draw();
        }),
      );
    } else
      risk.append(note("Insufficient consecutive observations for the selected block length."), stress);
    root.append(risk);
    const factors = box("Momentum, liquidity & size");
    const profiles = book.stocks.map((s) => ({
      ...profile(panel, stockFor(panel, s.label)),
      label: s.label,
      weight: s.weight,
    }));
    const equity = profiles.reduce((total, p) => total + p.weight, 0);
    const average = (key) =>
      profiles.every((p) => Number.isFinite(p[key]))
        ? profiles.reduce((total, p) => total + p.weight * p[key], 0) / equity
        : null;
    factors.append(
      table(
        ["Holding", "Momentum", "Daily turnover", "Market cap"],
        [
          ...profiles.map((f) => [f.label, signedPct(f.momentum), pct(f.turnover, 3), size(f.cap)]),
          [
            "Equity-weighted average",
            signedPct(average("momentum")),
            pct(average("turnover"), 3),
            size(average("cap")),
          ],
        ],
        "Raw stock risk measures",
      ),
    );
    const sampleProfile = profile(panel, sample.assets[0]);
    factors.append(
      note(
        "Momentum compounds USD total returns from " +
          (sampleProfile.momentumFrom ?? "an unavailable start") +
          " through " +
          (sampleProfile.momentumTo ?? "an unavailable end") +
          ", skipping the final 30 calendar days. Turnover averages daily volume ÷ shares outstanding over 30 sessions. Size is market capitalization at the latest close. The equity-weighted averages exclude cash and require complete coverage for each measure. These are raw measures. Official Morningstar scores and dated peer ranks require provider data.",
      ),
    );
    root.append(factors);
  }
  return draw;
}
