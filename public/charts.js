const byId = id => document.getElementById(id);
const day = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "2-digit", timeZone: "UTC" });
const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });

export function createCharts(request) {
  const ticker = byId("chart-ticker");
  const source = byId("chart-source");
  const period = byId("chart-period");
  const scenario = byId("chart-scenario");
  const chartView = byId("charts-view");
  const chart = byId("chart-figure");
  const plot = byId("series-plot");
  const cursor = byId("series-index");
  let tickers = [], points = [];
  let connected = false, priceConfigured = false;
  let generation = 0;
  let xPositions = [];

  function status(text) {
    byId("chart-status").textContent = text || "";
    byId("chart-status").hidden = !text;
  }

  function selectOptions(select, entries) {
    select.replaceChildren(...entries.map(({ key, label }) => new Option(label, key)));
    select.disabled = entries.length === 0;
  }

  function display(data, isForecast, seriesName) {
    if (data.points.length < 2) {
      status("Reflexivity did not return enough points to draw this chart.");
      return;
    }
    const first = data.points[0].value;
    const transform = value => isForecast ? value / first - 1 : value;
    const format = isForecast ? percent.format : number.format;
    points = data.points.map(point => ({
      time: Date.parse(point.date), value: transform(point.value),
      low: point.low === undefined ? undefined : transform(point.low),
      high: point.high === undefined ? undefined : transform(point.high),
    }));
    const range = points.some(point => point.low !== undefined && point.high !== undefined);
    byId("series-title").textContent = seriesName;
    byId("series-source").textContent = isForecast
      ? ["Reflexivity Scenario Insights", data.published && "Published " + fullDate.format(new Date(data.published)),
          data.horizon && "Model horizon " + data.horizon, data.direction].filter(Boolean).join(" · ")
      : "Reflexivity Price History · Daily closes";
    byId("series-unit").textContent = isForecast
      ? "Modeled change from the first forecast point (%)"
      : "Close in listing currency";
    const legend = byId("series-legend");
    legend.replaceChildren();
    if (isForecast) {
      for (const [label, className] of [["Median forecast", "median"], ...(range ? [["Low–high forecast range", "band"]] : [])]) {
        const item = document.createElement("span");
        item.className = className;
        item.textContent = label;
        legend.append(item);
      }
    }
    cursor.max = points.length - 1;
    cursor.value = points.length - 1;
    chart.hidden = false;
    status(isForecast ? "This chart shows a modeled scenario. Actual returns can differ." : "");
    render = () => draw(format);
    render();
  }

  let render = () => {};
  function draw(format) {
    if (chart.hidden || points.length < 2) return;
    const width = plot.clientWidth, height = plot.clientHeight;
    if (width <= 0 || height <= 0) return;
    const padding = { left: width < 400 ? 50 : 68, right: 12, top: 10, bottom: 28 };
    const pixelRatio = window.devicePixelRatio || 1;
    const w = Math.round(width * pixelRatio), h = Math.round(height * pixelRatio);
    if (plot.width !== w || plot.height !== h) {
      plot.width = w;
      plot.height = h;
    }
    const ctx = plot.getContext("2d");
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const values = points.flatMap(point => [point.value, point.low, point.high]).filter(Number.isFinite);
    const minimum = Math.min(...values), maximum = Math.max(...values);
    const margin = (maximum - minimum) * .06 || Math.max(Math.abs(maximum) * .02, .01);
    const min = minimum - margin, max = maximum + margin;
    const first = points[0].time, last = points.at(-1).time;
    const spanX = width - padding.left - padding.right;
    const spanY = height - padding.top - padding.bottom;
    const x = time => padding.left + (time - first) / (last - first) * spanX;
    const y = value => padding.top + (max - value) / (max - min) * spanY;
    xPositions = points.map(point => x(point.time));
    ctx.font = "12px system-ui";
    ctx.fillStyle = "#52646c";
    ctx.textAlign = "right";
    ctx.strokeStyle = "#dce4e8";
    ctx.lineWidth = 1;
    for (let i = 0; i < 5; i += 1) {
      const val = min + (max - min) * i / 4;
      const line = y(val);
      ctx.beginPath();
      ctx.moveTo(padding.left, line);
      ctx.lineTo(width - padding.right, line);
      ctx.stroke();
      ctx.fillText(format(val), padding.left - 6, line + 4);
    }
    const intervals = width < 400 ? 2 : 4;
    for (let i = 0; i <= intervals; i += 1) {
      const t = first + (last - first) * i / intervals;
      ctx.textAlign = i === 0 ? "left" : i === intervals ? "right" : "center";
      ctx.fillText(day.format(t), x(t), height - 7);
    }

    let start = 0;
    while (start < points.length) {
      while (start < points.length && (points[start].low === undefined || points[start].high === undefined)) start += 1;
      let end = start;
      while (end < points.length && points[end].low !== undefined && points[end].high !== undefined) end += 1;
      if (end - start > 1) {
        ctx.beginPath();
        ctx.moveTo(xPositions[start], y(points[start].high));
        for (let i = start + 1; i < end; i += 1) ctx.lineTo(xPositions[i], y(points[i].high));
        for (let i = end - 1; i >= start; i -= 1) ctx.lineTo(xPositions[i], y(points[i].low));
        ctx.closePath();
        ctx.fillStyle = "#d9ede6";
        ctx.fill();
      }
      start = end;
    }
    ctx.beginPath();
    points.forEach((point, index) => index
      ? ctx.lineTo(xPositions[index], y(point.value))
      : ctx.moveTo(xPositions[index], y(point.value)));
    ctx.strokeStyle = "#176956";
    ctx.lineWidth = 2;
    ctx.stroke();

    const index = Number(cursor.value), point = points[index];
    const position = xPositions[index];
    ctx.beginPath();
    ctx.moveTo(position, padding.top);
    ctx.lineTo(position, height - padding.bottom);
    ctx.strokeStyle = "#52646c";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(position, y(point.value), 4, 0, Math.PI * 2);
    ctx.fillStyle = "#176956";
    ctx.fill();
    const readout = fullDate.format(point.time) + " · " + format(point.value) +
      (point.low !== undefined && point.high !== undefined ? " · Range " + format(point.low) + " to " + format(point.high) : "");
    byId("series-value").textContent = readout;
    cursor.setAttribute("aria-valuetext", readout);
  }

  async function loadForecast() {
    const version = ++generation;
    chart.hidden = true;
    status("Loading forecast…");
    try {
      const data = await request("/api/forecast", { ref: scenario.value });
      if (version === generation) display(data, true, data.title);
    } catch (error) {
      if (version === generation) status(error.message);
    }
  }

  async function load() {
    const version = ++generation;
    chart.hidden = true;
    byId("scenario-filter").hidden = true;
    byId("price-filter").hidden = source.value !== "price";
    const label = ticker.value;
    if (!label) return status("Add a stock position to view its charts.");
    if (source.value === "price" && !priceConfigured) {
      return status("Price History requires an entitled Reflexivity API account. Scenario Insights uses your existing Reflexivity sign-in.");
    }
    if (!connected) return status("Connect to Reflexivity to load charts for " + label + ".");
    status(source.value === "price" ? "Loading daily prices…" : "Finding published scenarios…");
    try {
      if (source.value === "price") {
        const data = await request("/api/prices", { ticker: label, period: period.value });
        if (version === generation) display(data, false, data.security.ticker + " daily close");
        return;
      }
      const data = await request("/api/scenarios", { ticker: label });
      if (version !== generation) return;
      if (!data.insights.length) return status("No published scenario forecasts for this position in the last 90 days.");
      selectOptions(scenario, data.insights.map(item => ({
        key: item.ref, label: item.title + " · " + fullDate.format(new Date(item.published_at)),
      })));
      byId("scenario-filter").hidden = false;
      await loadForecast();
    } catch (error) {
      if (version === generation) status(error.message);
    }
  }

  for (const control of [ticker, source, period]) control.addEventListener("change", load);
  scenario.addEventListener("change", loadForecast);
  cursor.addEventListener("input", () => render());
  plot.addEventListener("pointermove", event => {
    const position = event.clientX - plot.getBoundingClientRect().left;
    let closest = 0;
    xPositions.forEach((x, index) => {
      if (Math.abs(x - position) < Math.abs(xPositions[closest] - position)) closest = index;
    });
    if (closest !== Number(cursor.value)) {
      cursor.value = closest;
      render();
    }
  });
  new ResizeObserver(() => render()).observe(plot);
  return {
    setActive(value) {
      if (value) load();
      else generation++;
    },
    setConnected(value) {
      if (connected === value) return;
      connected = value;
      if (!chartView.hidden) load();
    },
    setPriceConfigured(value) {
      priceConfigured = Boolean(value);
      if (!chartView.hidden) load();
    },
    setTickers(labels) {
      if (tickers.join(",") === labels.join(",")) return;
      const prior = ticker.value;
      tickers = labels;
      selectOptions(ticker, tickers.map(item => ({ key: item, label: item })));
      if (tickers.includes(prior)) ticker.value = prior;
      if (!chartView.hidden && ticker.value !== prior) load();
    },
  };
}

const pieColors = ["#176956", "#3f729c", "#7b6496", "#a46236", "#54795f", "#9a5471", "#81909b"];
const piePercent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
let pieObserver;
let drawPie;

export function renderExposurePie(groups, category, openEvidence, cash = 0) {
  const figure = byId("exposure-pie");
  figure.hidden = groups.length === 0;
  if (figure.hidden) return;

  const counts = new Map();
  for (const group of groups) {
    for (const member of group.members) {
      const key = member.holdingRef ?? member.ticker;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const ranked = groups.map(group => ({
    group, label: group.label, share: group.members.reduce((sum, member) =>
      sum + member.weight / counts.get(member.holdingRef ?? member.ticker), 0),
  })).sort((a, b) => b.share - a.share || a.label.localeCompare(b.label));
  const slices = ranked.slice(0, 6).map((item, index) => ({ ...item, color: pieColors[index] }));
  const other = ranked.slice(6).reduce((sum, item) => sum + item.share, 0);
  const unmapped = Math.max(0, 1 - cash - ranked.reduce((sum, item) => sum + item.share, 0));
  if (other > 0) slices.push({ label: "Other exposures", color: "#81909b", share: other });
  if (cash > 1e-9) slices.push({label: "Cash", color: "#a3afb3", share: cash});
  if (unmapped > 1e-9) slices.push({ label: "No graph match", color: "#dce4e8", share: unmapped });

  byId("pie-title").textContent = category + " · Share of basket";
  const legend = byId("pie-legend");
  legend.replaceChildren();
  for (const slice of slices) {
    const li = document.createElement("li");
    const row = document.createElement(slice.group ? "button" : "span");
    row.className = "pie-key";
    const swatch = document.createElement("span");
    swatch.className = "pie-swatch";
    swatch.style.backgroundColor = slice.color;
    swatch.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = slice.label;
    const value = document.createElement("strong");
    value.textContent = piePercent.format(slice.share);
    row.append(swatch, label, value);
    if (slice.group) {
      row.type = "button";
      row.setAttribute("aria-haspopup", "dialog");
      row.addEventListener("click", () => openEvidence(slice.group));
    }
    li.append(row);
    legend.append(li);
  }

  const canvas = byId("pie-plot");
  drawPie = () => {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    const pixelRatio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    const radius = Math.min(width, height) / 2 - 3;
    let position = -Math.PI / 2;
    for (const slice of slices) {
      const next = position + 2 * Math.PI * slice.share;
      ctx.beginPath();
      ctx.moveTo(width / 2, height / 2);
      ctx.arc(width / 2, height / 2, radius, position, next);
      ctx.closePath();
      ctx.fillStyle = slice.color;
      ctx.fill();
      if (slices.length > 1) {
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      position = next;
    }
  };
  if (!pieObserver) {
    pieObserver = new ResizeObserver(() => drawPie?.());
    pieObserver.observe(canvas);
  }
  drawPie();
}
