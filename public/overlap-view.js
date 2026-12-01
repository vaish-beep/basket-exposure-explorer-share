import {
  byId,
  el,
  button,
  select,
  field,
  pct,
  usd,
  pp,
  box,
  note,
  table,
  link,
} from "./view-helpers.js";
const revenueFiling = "https://www.sec.gov/Archives/edgar/data/320193/000032019326000026/R27.htm";
let filter = "shared",
  search = "",
  page = 0;
export function overlap(graph, book, showDetail) {
  const root = byId("overlap");
  root.replaceChildren(
    el("h3", "Holdings by exposure"),
    note("Weight in linked companies. Select a cell for evidence and a trim preview."),
  );
  const mode = select(
      [
        ["shared", "Shared by 2+ holdings"],
        ["all", "All exposures"],
      ],
      filter,
    ),
    query = el("input");
  query.type = "search";
  query.placeholder = "Find an exposure";
  query.value = search;
  const controls = el("div", null, "overlap-controls");
  controls.append(field("Relationships", mode), field("Search", query));
  root.append(controls);
  const results = el("div");
  root.append(results);
  function draw() {
    const groups = graph.exposures.filter(
      (g) =>
        (filter === "all" || g.members.length > 1) &&
        g.label.toLowerCase().includes(search.toLowerCase()),
    );
    // Shared links that distinguish positions come first, followed by ubiquitous links.
    groups.sort(
      (a, b) =>
        Number(a.members.length === graph.holdings.length) -
          Number(b.members.length === graph.holdings.length) ||
        b.members.length - a.members.length ||
        a.label.localeCompare(b.label),
    );
    const max = Math.max(0, Math.ceil(groups.length / 3) - 1);
    page = Math.min(page, max);
    const columns = groups.slice(page * 3, page * 3 + 3);
    results.replaceChildren();
    if (!columns.length) {
      results.append(
        note(
          "No matching exposures in the returned graph. Choose All exposures to include single-company links.",
        ),
      );
      return;
    }
    const rows = graph.holdings.map((h) => [
      h.label,
      ...columns.map((g) => {
        const member = g.members.find((m) => m.holdingRef === h.ref);
        if (!member) return ["ok", "no_edges"].includes(h.status) ? "·" : "?";
        const cell = button(pct(h.weight), () => showDetail(g, member), "grid-cell");
        cell.title =
          h.label + " · " + g.label + " · " + (book.nav ? usd(h.weight * book.nav) : pct(h.weight));
        cell.setAttribute(
          "aria-label",
          h.label + " linked to " + g.label + ", " + pct(h.weight) + ". Open evidence and trim preview.",
        );
        return cell;
      }),
    ]);
    rows.push(["Linked weight", ...columns.map((g) => pct(g.coveredWeight))]);
    if (book.nav) rows.push(["Linked value", ...columns.map((g) => usd(g.coveredWeight * book.nav))]);
    results.append(
      table(["Position", ...columns.map((g) => g.label)], rows, "Weight in linked companies"),
    );
    const nav = el("div", null, "pager"),
      prev = button("‹", () => {
        page--;
        draw();
      }),
      next = button("›", () => {
        page++;
        draw();
      });
    prev.disabled = !page;
    next.disabled = page === max;
    prev.setAttribute("aria-label", "Previous exposures");
    next.setAttribute("aria-label", "Next exposures");
    nav.append(
      note(
        page * 3 +
          1 +
          "–" +
          Math.min(groups.length, page * 3 + 3) +
          " of " +
          groups.length +
          " · dot = no returned link · ? = incomplete",
      ),
      prev,
      next,
    );
    results.append(nav);
  }
  mode.onchange = () => {
    filter = mode.value;
    page = 0;
    draw();
  };
  query.oninput = () => {
    search = query.value;
    page = 0;
    draw();
  };
  draw();
}
export function trimPreview(graph, book, member, apply) {
  const root = byId("detail-trim");
  root.replaceChildren();
  if (!member) return;
  const holder = graph.holdings.find((h) => h.ref === member.holdingRef);
  if (!holder) return;
  const position = book.stocks.find((s) => s.label === holder.label);
  if (!position) return;
  const section = box("Trim " + holder.label + " to cash"),
    input = el("input"),
    out = el("div");
  input.type = "number";
  input.min = "0";
  input.step = "any";
  const scale = book.nav || 100;
  const max = position.weight * scale;
  input.max = String(max);
  input.value = String(Number(Math.min(max, scale * 0.05).toFixed(4)));
  const act = button("Apply trim to editor", () => {
    const v = Number(input.value);
    if (v > 0 && v <= max) apply(holder.label, v / scale);
  });
  section.append(
    field(book.nav ? "Sale proceeds (USD)" : "Percentage points of basket to sell", input),
    out,
    act,
  );
  const linked = graph.exposures.filter((g) =>
    g.members.some((m) => m.holdingRef === member.holdingRef),
  );
  function draw() {
    const valid =
      input.value !== "" &&
      Number.isFinite(input.valueAsNumber) &&
      input.valueAsNumber >= 0 &&
      input.valueAsNumber <= max;
    act.disabled = !valid || Number(input.value) === 0;
    out.replaceChildren();
    if (!valid) {
      out.append(note("Enter an amount up to " + (book.nav ? usd(max) : max.toFixed(2) + " pp") + "."));
      return;
    }
    const delta = Number(input.value) / scale;
    const rows = linked
      .slice()
      .sort((a, b) => b.members.length - a.members.length || a.label.localeCompare(b.label))
      .map((g) => [g.label, pct(g.coveredWeight), pct(g.coveredWeight - delta), pp(-delta)]);
    out.append(
      note(
        "Sale proceeds stay in the basket as cash. Each linked exposure falls by the same share of total basket value.",
      ),
      table(["Exposure", "Before", "After", "Change"], rows, "Trim preview"),
    );
  }
  input.oninput = draw;
  draw();
  root.append(section);
}
export function productRevenue(book, enabled) {
  const root = byId("revenue-box");
  root.replaceChildren();
  if (!enabled) return;
  const a = book.stocks.find((s) => s.tag === "aapl_nasd" || ["AAPL", "AAPL@NASD"].includes(s.label));
  const b = box("Filing-backed product revenue");
  root.append(b);
  if (!a) {
    b.append(note("No verified product revenue breakdown is loaded for these positions."));
    return;
  }
  const rows = [
    ["iPhone", 254098],
    ["Mac", 37929],
    ["iPad", 27929],
    ["Wearables, Home and Accessories", 35577],
    ["Services", 123301],
  ];
  b.append(
    table(
      ["Apple product or service", "Issuer sales", "Share of issuer sales", "Basket look-through"],
      rows.map(([label, sales]) => [
        label,
        "$" + (sales / 1000).toFixed(2) + "B",
        pct(sales / 478834, 2),
        pct((a.weight * sales) / 478834, 2),
      ]),
      "Apple FY2026 product sales",
    ),
    note(
      "FY ended September 26, 2026 · Apple total net sales $478.83B. Basket look-through = Apple’s portfolio weight × category share of Apple net sales. Other issuers have no filing-backed product split loaded here.",
    ),
    link("Apple FY2026 Form 10-K · Net sales by category", revenueFiling),
  );
}
export function geographicRevenue(book, group) {
  if (group.key !== "country|country:CN") return;
  const rows = [],
    sources = [];
  for (const stock of book.stocks) {
    const id = stock.tag ?? stock.label;
    if (["aapl_nasd", "AAPL", "AAPL@NASD"].includes(id)) {
      const share = 82378 / 478834;
      rows.push([
        "Apple · Greater China",
        "FY ended Sep 26, 2026",
        pct(share, 2),
        pct(stock.weight * share, 2),
      ]);
      sources.push(
        link(
          "Apple 10-K · geographic segments",
          "https://www.sec.gov/Archives/edgar/data/320193/000032019326000026/aapl-20260926.htm",
        ),
      );
    }
    if (["nvda_nasd", "NVDA", "NVDA@NASD"].includes(id)) {
      const share = 7880 / 96221;
      rows.push([
        "NVIDIA · China and Hong Kong",
        "Quarter ended Jul 26, 2026",
        pct(share, 2),
        pct(stock.weight * share, 2),
      ]);
      sources.push(
        link(
          "NVIDIA Q2 FY2027 10-Q · customer headquarters",
          "https://investor.nvidia.com/files/doc_financials/2027/NVDA-2027-Q2-10Q-Final-including-exhibits.pdf",
        ),
      );
    }
  }
  if (!rows.length) return;
  const b = box("Reported geographic revenue");
  b.append(
    table(
      ["Filing definition", "Period", "Issuer sales share", "Weighted share"],
      rows,
      "Geographic sales measures",
    ),
    note(
      "Apple includes mainland China, Hong Kong and Taiwan in Greater China. NVIDIA groups direct customers by headquarters. The periods and geographic definitions differ, so the figures are shown individually.",
    ),
    ...sources,
  );
  byId("detail-trim").prepend(b);
}
