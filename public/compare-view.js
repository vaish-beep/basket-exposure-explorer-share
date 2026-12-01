import { riskSample, riskMetrics } from "./risk-engine.js";
import { compactSnapshot, compareLink } from "./portfolio.js";
import {
  byId,
  el,
  button,
  field,
  select,
  pct,
  pp,
  usd,
  note,
  box,
  table,
  metric,
} from "./view-helpers.js";
const database = new Promise((resolve, reject) => {
  const req = indexedDB.open("reflexivity-basket-versions", 1);
  req.onupgradeneeded = () => req.result.createObjectStore("baskets", { keyPath: "id" });
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
async function writeSnapshot(snap) {
  const db = await database;
  await new Promise((resolve, reject) => {
    const t = db.transaction("baskets", "readwrite");
    t.oncomplete = resolve;
    t.onerror = t.onabort = () => reject(t.error);
    t.objectStore("baskets").add(snap);
  });
}
export async function snapshots() {
  const db = await database;
  return new Promise((resolve, reject) => {
    const q = db.transaction("baskets").objectStore("baskets").getAll();
    q.onsuccess = () => resolve(q.result.sort((a, b) => b.savedAt.localeCompare(a.savedAt)));
    q.onerror = () => reject(q.error);
  });
}
async function hydrate(s, mode, request) {
  const refs = [...new Set(s.links.flatMap((g) => g.members.map((m) => m.ref)).filter(Boolean))];
  const evidence = { ...s.evidence };
  const missing = refs.filter((r) => !evidence[r]);
  if (mode)
    for (let i = 0; i < missing.length; i += 10) {
      try {
        const response = await request("/api/evidence-batch", { mode, refs: missing.slice(i, i + 10) });
        for (const e of response.evidence)
          evidence[e.ref] = {
            ref: e.ref,
            source: e.source?.label,
            target: e.target?.label,
            text: e.source_evidence || e.description,
          };
      } catch {
        /* A missing record remains visible in the saved coverage count. */
      }
    }
  s.evidence = evidence;
  s.evidenceCount = Object.keys(evidence).length;
  s.expectedEvidence = refs.length;
  return s;
}
function version(c, name = "Current editor", effective) {
  const now = new Date().toISOString();
  const evidence = Object.fromEntries(
    [...c.evidenceCache].map(([key, e]) => [
      key,
      { ref: key, text: e.source_evidence || e.description },
    ]),
  );
  const sample = c.panel && c.book.stocks.length ? riskSample(c.panel, c.book.stocks) : null;
  const m = sample && riskMetrics(sample),
    beta = m ? { value: m.beta, start: m.first, end: m.last, n: m.count } : null;
  const quotes = Object.fromEntries(
    (c.panel?.assets ?? [])
      .filter((a) => a.price?.at(-1) > 0)
      .flatMap((a) => [
        [a.label, a.price.at(-1)],
        ["entity:" + a.tag, a.price.at(-1)],
      ]),
  );
  return compactSnapshot(c.book, c.graph, {
    beta,
    quotes,
    id: crypto.randomUUID(),
    name,
    effective: effective || now.slice(0, 10),
    savedAt: now,
    source: c.mode || "No graph",
    priceSource: c.panel?.source,
    entryBasis: c.basis,
    entries: c.entries.map((e) => ({ ...e })),
    cashInput: c.cashInput,
    evidence,
  });
}
function versionText(s) {
  return (
    s.name +
    " · " +
    s.effective +
    " · " +
    new Date(s.savedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  );
}
function members(s, key) {
  const group = s.links.find((g) => g.key === key);
  return (group?.members ?? []).map((m) => ({
    holding: s.stocks.find((x) => x.key === m.id)?.label ?? m.id,
    ref: m.ref,
    text: s.evidence?.[m.ref]?.text,
  }));
}
export function createCompareView(context, request, restore) {
  const root = byId("compare-body");
  let from = "",
    to = "",
    key = "",
    name = "",
    date = new Date().toLocaleDateString("en-CA"),
    loading = false,
    status = "",
    generation = 0;
  async function draw() {
    const token = ++generation,
      c = context();
    let saved;
    try {
      saved = await snapshots();
    } catch {
      root.replaceChildren(
        note("Browser storage is unavailable. Allow site storage to save dated baskets."),
      );
      return;
    }
    if (token !== generation) return;
    root.replaceChildren();
    const edit = box("Save this basket"),
      n = el("input"),
      d = el("input"),
      controls = el("div", null, "lab-controls");
    n.maxLength = 80;
    n.placeholder = "e.g. Before trimming NVIDIA";
    n.value = name;
    n.oninput = () => (name = n.value);
    d.type = "date";
    d.value = date;
    d.onchange = () => (date = d.value);
    const save = button(
      loading ? "Saving evidence…" : "Save snapshot",
      async () => {
        if (loading) return;
        if (!name.trim() || !d.value) {
          status = "Enter a snapshot name and holdings date.";
          draw();
          return;
        }
        const state = context();
        if (state.issue || !state.book || state.book.issue) return;
        const s = version(state, name.trim(), date);
        loading = true;
        status = "";
        draw();
        try {
          await hydrate(s, state.mode, request);
          await writeSnapshot(s);
          from = s.id;
          to = "";
          name = "";
          status =
            "Saved " +
            s.name +
            " with " +
            s.evidenceCount +
            " of " +
            s.expectedEvidence +
            " evidence records.";
        } catch (e) {
          status = "Could not save this basket. " + e.message;
        } finally {
          loading = false;
          draw();
        }
      },
      "button primary",
    );
    save.disabled = loading || Boolean(c.issue || !c.book || c.book.issue);
    controls.append(field("Snapshot name", n), field("Holdings effective date", d), save);
    edit.append(
      controls,
      note(
        "Saved in this browser. The holdings date is user-supplied. The save time, price date and graph observation time are recorded separately.",
      ),
    );
    if (status || (save.disabled && !loading))
      edit.append(el("p", status || c.issue || c.book?.issue || "Complete the editor first.", "notice"));
    root.append(edit);
    if (!saved.length) {
      root.append(
        note(
          "Save a starting basket, change a dollar amount or cash balance, then compare it with your editor.",
        ),
      );
      return;
    }
    if (!saved.some((s) => s.id === from)) from = saved[0].id;
    if (!saved.some((s) => s.id === to)) to = "";
    const baseline = saved.find((s) => s.id === from),
      b = to ? saved.find((s) => s.id === to) : c.book && !c.issue && !c.book.issue ? version(c) : null;
    const comparison = box("Compare two versions"),
      selA = select(
        saved.map((s) => [s.id, versionText(s)]),
        from,
      ),
      selB = select([["", "Current editor"], ...saved.map((s) => [s.id, versionText(s)])], to);
    const picks = el("div", null, "lab-controls");
    picks.append(field("From", selA), field("To", selB));
    comparison.append(picks);
    selA.onchange = () => {
      from = selA.value;
      draw();
    };
    selB.onchange = () => {
      to = selB.value;
      draw();
    };
    root.append(comparison);
    if (!b) {
      comparison.append(note("Complete the editor or select a saved target."));
      return;
    }
    const groups = new Map([...baseline.links, ...b.links].map((g) => [g.key, g.label]));
    const options = [...groups].sort((a, b) => a[1].localeCompare(b[1]));
    if (!groups.has(key)) key = options.find(([, v]) => v === "China")?.[0] ?? options[0]?.[0];
    const labels = [...new Set([...baseline.stocks, ...b.stocks].map((x) => x.key))];
    const look = (s, id) => s.stocks.find((x) => x.key === id);
    const allocation = (s, x) =>
      x ? (s.nav ? usd(s.nav * x.weight) + " · " : "") + pct(x.weight) : "—";
    const history = el("details", null, "beta-method");
    history.open = true;
    history.append(
      el("summary", "Holdings, cash and observation dates"),
      table(
        ["Position", "From", "To"],
        [
          ...labels.map((id) => [
            look(b, id)?.label ?? look(baseline, id)?.label,
            allocation(baseline, look(baseline, id)),
            allocation(b, look(b, id)),
          ]),
          ["Cash", allocation(baseline, { weight: baseline.cash }), allocation(b, { weight: b.cash })],
          ["Total value", usd(baseline.nav), usd(b.nav)],
          [
            "SPX beta · 1 year",
            baseline.beta?.value?.toFixed(2) ?? "—",
            b.beta?.value?.toFixed(2) ?? "—",
          ],
        ],
        "Compared holdings",
      ),
    );
    for (const s of [baseline, b])
      history.append(
        note(
          s.name +
            " · holdings " +
            s.effective +
            " · captured " +
            new Date(s.savedAt).toLocaleString() +
            " · prices " +
            (s.priceDate ?? "unavailable") +
            " · graph " +
            (s.graphDate ?? "unavailable") +
            (s.beta
              ? " · beta " + s.beta.start + " to " + s.beta.end + " (" + s.beta.n + " sessions)"
              : ""),
        ),
      );
    history.append(button("Restore starting basket to editor", () => restore(baseline)));
    comparison.append(history);
    if (!options.length) {
      comparison.append(note("Analyze graph relationships to compare linked exposures."));
      return;
    }
    const exposure = select(options, key);
    exposure.onchange = () => {
      key = exposure.value;
      draw();
    };
    comparison.append(field("Exposure", exposure));
    const diff = compareLink(baseline, b, key),
      metrics = el("div", null, "lab-metrics");
    metrics.append(
      metric("Starting linked weight", pct(diff.before, 2), baseline.name),
      metric("Ending linked weight", pct(diff.after, 2), b.name),
      metric("Change", pp(diff.delta), groups.get(key)),
    );
    comparison.append(metrics);
    comparison.append(
      table(
        ["Source of change", "Contribution"],
        diff.drift === null
          ? [
              ["Price and allocation changes combined", pp(diff.weights)],
              ["Changed graph membership", pp(diff.graph)],
              ...(Math.abs(diff.coverage) > 1e-9 ? [["Coverage differences", pp(diff.coverage)]] : []),
            ]
          : [
              ["Price drift at starting quantities", pp(diff.drift)],
              ["Allocation edits and cash flows", pp(diff.edits)],
              ["Changed graph membership", pp(diff.graph)],
              ...(Math.abs(diff.coverage) > 1e-9 ? [["Coverage differences", pp(diff.coverage)]] : []),
            ],
        "Linked-weight change attribution",
      ),
    );
    comparison.append(
      note(
        "Reprice the starting positions with cash held fixed, apply ending allocations, then apply ending graph links. A weight edit alone cannot establish that a trade occurred.",
      ),
    );
    if (diff.positionDrivers.length)
      comparison.append(
        table(
          ["Holding driving the change", "Linked-weight change"],
          diff.positionDrivers.map((p) => [p.label, pp(p.delta)]),
          "Holding drivers",
        ),
      );
    if (diff.drift === null)
      comparison.append(
        note(
          "A complete pair of valuation dates and prices for the starting equities is needed to separate price drift from allocation changes.",
        ),
      );
    if (diff.unknown.some((v) => v > 0))
      comparison.append(
        note(
          "Incomplete graph coverage: " +
            pct(diff.unknown[0]) +
            " of starting and " +
            pct(diff.unknown[1]) +
            " of ending value. A missing link can reflect coverage.",
        ),
      );
    const explain = el("div"),
      evidence = el("details", null, "beta-method");
    evidence.append(el("summary", "Evidence in both versions"));
    function listEvidence() {
      while (evidence.children.length > 1) evidence.lastChild.remove();
      evidence.append(note("A newly observed link first appears in the later snapshot. The relationship itself may be older. Check the source and its reporting period below."));
      for (const s of [baseline, b]) {
        const edges = members(s, key);
        evidence.append(el("h4", s.name + " · " + (s.graphDate ?? "graph undated")));
        if (!edges.length) evidence.append(note("No returned link in this version."));
        for (const m of edges) {
          const entry = el("details", null, "source-record");
          entry.append(
            el("summary", m.holding + " · " + groups.get(key)),
            note(m.text || "Evidence text was unavailable at capture."),
            el("small", m.ref),
          );
          evidence.append(entry);
        }
      }
    }
    listEvidence();
    const explainButton = button("Explain this change", async () => {
      explainButton.disabled = true;
      explain.replaceChildren(note("Checking the two versions and their evidence…"));
      if (!to) await hydrate(b, c.mode, request);
      if (token !== generation) return;
      listEvidence();
      const start = members(baseline, key).map((m) => m.holding),
        end = members(b, key).map((m) => m.holding);
      const facts = [
        "For " +
          groups.get(key) +
          ", " +
          baseline.name +
          " had " +
          pct(diff.before, 2) +
          " in linked companies and " +
          b.name +
          " has " +
          pct(diff.after, 2) +
          ". The change is " +
          pp(diff.delta) +
          ".",
        diff.drift === null
          ? "Weights and prices jointly account for " +
            pp(diff.weights) +
            ". A separate price-drift estimate needs both sets of prices."
          : "Repricing the original positions accounts for " +
            pp(diff.drift) +
            ". Allocation edits and cash flows account for " +
            pp(diff.edits) +
            ".",
        diff.positionDrivers.length
          ? "The largest holding-level changes were " +
            diff.positionDrivers
              .slice(0, 3)
              .map((p) => p.label + " " + pp(p.delta))
              .join(", ") +
            "."
          : "Individual linked weights were unchanged.",
        "Updated graph membership explains " +
          pp(diff.graph) +
          " and coverage differences explain " +
          pp(diff.coverage) +
          ". Linked holdings changed from " +
          (start.join(", ") || "none returned") +
          " to " +
          (end.join(", ") || "none returned") +
          ".",
        diff.unknown.some((x) => x > 0)
          ? "Graph coverage was incomplete for " +
            pct(diff.unknown[0]) +
            " of starting and " +
            pct(diff.unknown[1]) +
            " of ending value."
          : "Both versions have complete returned graph coverage for their equity positions.",
        "The stored holdings dates are " +
          baseline.effective +
          " and " +
          b.effective +
          ". Graph snapshots were observed " +
          (baseline.graphDate ?? "at an unknown time") +
          " and " +
          (b.graphDate ?? "at an unknown time") +
          ".",
      ].map((text, i) => ({ id: "F" + (i + 1), text }));
      let report;
      try {
        report = await request("/api/explain", { facts });
      } catch {
        report = { engine: "Calculated explanation", ids: facts.map((f) => f.id) };
      }
      if (token !== generation) return;
      explain.replaceChildren(el("h4", report.engine));
      for (const id of report.ids) {
        const fact = facts.find((f) => f.id === id);
        if (fact) explain.append(note(fact.text));
      }
      const cite = button(
        "Inspect cited holdings and graph evidence",
        () => {
          history.open = true;
          evidence.open = true;
          evidence.scrollIntoView({ block: "nearest" });
        },
        "button secondary",
      );
      explain.append(cite);
      evidence.open = true;
      explainButton.disabled = false;
    });
    comparison.append(explainButton, explain, evidence);
  }
  return draw;
}
