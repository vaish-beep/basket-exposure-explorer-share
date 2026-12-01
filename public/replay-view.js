import {
  appleRelease,
  availableEvents,
  createEventFeed,
  matchesHolding,
  validEventScope,
} from "./event-feed.js";
import { firstEventClose, replay, stockFor, matchPeer, sum } from "./risk-engine.js";
import { snapshots } from "./compare-view.js";
import {
  byId,
  el,
  button,
  select,
  field,
  box,
  table,
  metric,
  note,
  pct,
  pp,
  usd,
  signedPct,
  link,
} from "./view-helpers.js";
const datedISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/i;
const displayDate = new Intl.DateTimeFormat("en-US", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: "America/New_York",
});
const eventLabel = (e) => e.ticker + " · " + displayDate.format(new Date(e.stamp)) + " · " + e.title;
const appleBusinessEvidence =
  "Apple reported that tariff refunds added about one percentage point to its gross margin that quarter. That figure measures an effect on Apple’s business. The return table measures stock performance after the release.";

export function createReplayView(context, request) {
  const root = byId("events-body");
  let saved = [],
    readingSnapshots = false,
    version = "",
    scopeKey,
    filter = "",
    which = "";
  let custom = { title: "Custom event", stamp: "", url: "" },
    stampOverride = "",
    override = "",
    horizon = 5;
  let selection = null,
    inputs = "",
    peerStatus = "",
    candidateData = null,
    validated = null,
    epoch = 0;
  let replayPanel,
    loadingPrices = false,
    priceMessage = "";
  const feed = createEventFeed(request, () => {
    if (!byId("events-view").hidden && which !== "custom") render();
  });

  function clearPeers() {
    selection = null;
    inputs = "";
    peerStatus = "";
    candidateData = null;
    validated = null;
    epoch++;
  }
  function selectEvent(value) {
    which = value;
    stampOverride = "";
    override = "";
    clearPeers();
    render();
  }

  // The editor can be replayed even when browser storage is unavailable or slow.
  function draw() {
    if (!readingSnapshots) {
      readingSnapshots = true;
      snapshots()
        .then((list) => {
          const changed = saved.map((s) => s.id).join() !== list.map((s) => s.id).join();
          saved = list;
          if (changed && !byId("events-view").hidden) render();
        })
        .catch(() => {})
        .finally(() => {
          readingSnapshots = false;
        });
    }
    render();
  }

  function render() {
    const c = context();
    if (version && !saved.some((s) => s.id === version)) version = "";
    const snap = saved.find((s) => s.id === version);
    const labels = snap
      ? snap.stocks.map((s) => s.label)
      : c.entries.map((s) => s.ticker.trim().toUpperCase());
    const key = JSON.stringify([version, [...labels].sort()]);
    if (key !== scopeKey) {
      scopeKey = key;
      filter = "";
      which = "";
      stampOverride = "";
      override = "";
      clearPeers();
      replayPanel = undefined;
      loadingPrices = false;
      priceMessage = "";
    }
    const scope = filter ? [filter] : labels;
    const news = feed.use(scope, c.connected);
    const events = validEventScope(scope)
      ? availableEvents(scope, c.study?.events || [], news.events)
      : [];
    if (which && which !== "custom" && !events.some((e) => e.ref === which)) which = "";
    const picked = which === "custom" ? custom : events.find((e) => e.ref === which);
    const evt = picked && {
      ...picked,
      stamp: which === "custom" ? custom.stamp : stampOverride || picked.stamp,
    };
    const panel = replayPanel || c.panel;
    let book = c.book;
    if (!snap && replayPanel && c.basis === "shares") book = c.valueForReplay(replayPanel);
    const stocks = snap?.stocks ?? book?.stocks;
    const nav = snap ? snap.nav : book?.nav;

    root.replaceChildren();
    const controls = box("Events for your holdings");
    root.append(controls);
    const pick = select(
      [["", "Current basket"], ...saved.map((s) => [s.id, s.name + " · " + s.effective])],
      version,
    );
    pick.onchange = () => {
      version = pick.value;
      render();
    };
    controls.append(field("Holdings for replay", pick));
    const holdingsLine = el(
      "p",
      (snap ? snap.name : "Current basket") +
        " · " +
        (labels.filter(Boolean).join(", ") || "No equity positions"),
      "small replay-holdings",
    );
    controls.append(holdingsLine);
    if (!validEventScope(labels)) {
      controls.append(
        note(
          labels.length
            ? "Complete the ticker entries to find announcements."
            : "Add an equity or choose a saved basket to find company announcements.",
        ),
      );
      return;
    }
    if (labels.length > 1) {
      const issuer = select([["", "All holdings"], ...labels.map((l) => [l, l])], filter);
      issuer.onchange = () => {
        filter = issuer.value;
        selectEvent("");
      };
      controls.append(field("Show announcements for", issuer));
    }
    const ev = select(
      [
        ["", "Choose an announcement…"],
        ...events.map((e) => [e.ref, eventLabel(e)]),
        ["custom", "Enter a custom event…"],
      ],
      which,
    );
    ev.onchange = () => selectEvent(ev.value);
    controls.append(field("Announcement", ev));
    const tools = el("div", null, "tool-line");
    if (c.connected) {
      const refresh = button(news.phase === "loading" ? "Finding events…" : "Refresh events", () =>
        feed.refresh(),
      );
      refresh.disabled = news.phase === "loading";
      tools.append(refresh);
    }
    if (!which) tools.append(button("Enter a custom event", () => selectEvent("custom")));
    controls.append(tools);
    let status;
    if (news.phase === "loading") status = "Finding Reflexivity events for " + scope.join(", ") + "…";
    else if (news.phase === "error") status = "Event search could not finish. " + news.message;
    else if (!c.connected) {
      const hasSavedResearch = events.some((e) => e.ref !== appleRelease.ref);
      const coverage =
        hasSavedResearch && c.study?.eventsThrough
          ? "Saved Reflexivity news through " + c.study.eventsThrough + ". "
          : events.length
            ? "Saved announcements are available. "
            : "";
      status = coverage + "Connect to Reflexivity for more events for these holdings.";
    } else if (!events.length)
      status = "No matching announcements were returned for " + scope.join(", ") + ".";
    else
      status =
        events.length + " matching " + (events.length === 1 ? "announcement" : "announcements") + ".";
    if (news.partial) status += " Some sources reported limited coverage.";
    if (news.unresolved?.length) status += " Unresolved listings: " + news.unresolved.join(", ") + ".";
    const source = note(status);
    source.setAttribute("role", "status");
    controls.append(source);
    if (!which) {
      if (events.length) {
        // Give different issuers a place in the initial list; the picker includes every returned event.
        const featured = [...new Map([...events].reverse().map((e) => [e.ticker, e])).values()].sort(
          (a, b) => Date.parse(b.stamp) - Date.parse(a.stamp),
        );
        const shown = [...featured, ...events.filter((e) => !featured.includes(e))].slice(0, 3);
        const list = el("div", null, "event-choices");
        for (const e of shown) {
          const card = button("", () => selectEvent(e.ref), "event-choice");
          card.append(
            el("span", e.ticker + " · " + displayDate.format(new Date(e.stamp))),
            el("strong", e.title),
          );
          list.append(card);
        }
        controls.append(list);
      }
      return;
    }
    if (which === "custom") {
      const title = el("input"),
        url = el("input");
      title.value = custom.title;
      url.value = custom.url;
      url.placeholder = "https://…";
      title.oninput = () => {
        custom.title = title.value;
      };
      url.onchange = () => {
        custom.url = url.value;
        render();
      };
      controls.append(field("Event title", title), field("Public source URL", url));
    }
    if (!evt.publisher) {
      const time = el("input");
      time.placeholder = "YYYY-MM-DDTHH:mm:ss±HH:mm";
      time.value = evt.stamp;
      time.onchange = () => {
        if (which === "custom") custom.stamp = time.value.trim();
        else stampOverride = time.value.trim();
        override = "";
        validated = null;
        epoch++;
        render();
      };
      controls.append(field("Public timestamp including UTC offset", time));
      if (which !== "custom")
        controls.append(
          note(
            stampOverride
              ? "Using the timestamp you entered."
              : "Reflexivity publication time is shown. Edit it if the original disclosure became public earlier.",
          ),
        );
    }
    if (evt.ticker) {
      const reason = evt.publisher
        ? evt.ticker + " issued this announcement."
        : "Reflexivity identifies " + evt.ticker + " as the subject of this story.";
      controls.append(
        note(
          reason +
            (labels.length > 1
              ? " The replay includes every holding in the selected basket. A link from the news to another company needs its own evidence."
              : " The replay measures the holding’s return after publication."),
        ),
      );
    }
    if (evt.ref === appleRelease.ref) controls.append(note(appleBusinessEvidence));
    if (evt.url) controls.append(link(evt.publisher || "Public event source", evt.url));
    if (evt.publisher)
      controls.append(
        note(
          "Public release · " +
            new Date(evt.stamp).toLocaleString("en-US", {
              timeZone: "America/New_York",
              timeZoneName: "short",
            }) +
            ".",
        ),
      );
    else if (evt.ref) controls.append(note("Reflexivity insight · " + evt.ref));
    if (!datedISO.test(evt.stamp) || !Number.isFinite(Date.parse(evt.stamp))) {
      controls.append(note("Supply a public timestamp with a UTC offset."));
      return;
    }
    const missing = labels.filter((l) => !stockFor(panel, l)?.total_return?.some((v) => v > 0));
    if (missing.length || !panel || !stocks || (!snap && book?.issue)) {
      if (missing.length) {
        controls.append(note("Return histories needed for " + missing.join(", ") + "."));
        if (c.connected && c.calculatorConnected) {
          const fetchPrices = button(
            loadingPrices ? "Loading return histories…" : "Load return histories for this replay",
            async () => {
              const target = scopeKey;
              loadingPrices = true;
              priceMessage = "";
              render();
              try {
                const data = await request("/api/market-panel", { basket: labels.join(",") });
                if (scopeKey === target) replayPanel = data;
              } catch (error) {
                if (scopeKey === target) priceMessage = error.message;
              } finally {
                if (scopeKey === target) {
                  loadingPrices = false;
                  render();
                }
              }
            },
          );
          fetchPrices.disabled = loadingPrices;
          controls.append(fetchPrices);
        } else
          controls.append(note("Use Load market data in Positions to connect Reflexivity Calculator."));
      } else
        controls.append(
          note(book?.issue || "Complete the positions to calculate holding contributions."),
        );
      if (priceMessage) controls.append(note(priceMessage));
      return;
    }
    const dates = panel.days,
      def = firstEventClose(dates, evt.stamp),
      start = override ? dates.indexOf(override) : def;
    const horizons = select(
      [
        [1, "1 session"],
        [5, "5 sessions"],
        [63, "3 months · 63 sessions"],
        [126, "6 months · 126 sessions"],
        [252, "12 months · 252 sessions"],
      ],
      horizon,
    );
    horizons.onchange = () => {
      horizon = +horizons.value;
      draw();
    };
    const date = el("input");
    date.type = "date";
    date.value = override;
    date.onchange = () => {
      override = date.value;
      validated = null;
      epoch++;
      draw();
    };
    const options = el("div", null, "lab-controls");
    options.append(field("Return window", horizons), field("Override first affected session", date));
    controls.append(options);
    controls.append(
      note(
        panel.source +
          " through " +
          panel.asOf +
          ". Uses the first regular U.S. close after publication. Use the override for early closes. " +
          (snap
            ? Date.parse(snap.savedAt) < Date.parse(evt.stamp) &&
              snap.effective <= evt.stamp.slice(0, 10)
              ? "The version was saved before the release."
              : "This version was recorded or dated after the release; the replay is hypothetical."
            : "The editor’s starting allocations are hypothetical pre-event holdings."),
      ),
    );
    const publicDay = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(evt.stamp));
    const same = dates.indexOf(publicDay),
      permitted = [def, ...(same >= 0 && def === same ? [same + 1] : [])];
    if (override && !permitted.includes(start)) {
      root.append(
        note(
          "Choose the regular first affected session, or the following session for an early close on the release day.",
        ),
      );
      return;
    }
    const out = replay(panel, stocks, start, horizon);
    if (out.issue) {
      root.append(
        el(
          "p",
          out.issue + " First affected session: " + (dates[start] || "unavailable") + ".",
          "notice",
        ),
      );
      return;
    }
    root.append(reactionSummary(out, nav, dates[start]));
    const peers = box("Did more-exposed holdings react differently?");
    root.append(peers);
    if (!selection) selection = new Set(labels.filter((label) => matchesHolding(evt, label)));
    const checks = el("div", null, "lab-checks");
    checks.append(el("span", "Holdings you expect the event to affect"));
    for (const label of labels) {
      const check = el("input");
      check.type = "checkbox";
      check.checked = selection.has(label);
      check.onchange = () => {
        candidateData = null;
        peerStatus = "";
        if (check.checked) selection.add(label);
        else selection.delete(label);
        validated = null;
        epoch++;
        draw();
      };
      const l = el("label");
      l.append(check, document.createTextNode(label));
      checks.append(l);
    }
    peers.append(checks);
    if (evt.ticker)
      peers.append(
        note(
          "The story’s subject is preselected. Use evidence available before the event to decide which other holdings belong in this comparison.",
        ),
      );
    const unique = new Set(),
      reasons = [],
      perExposed = [];
    for (const s of out.stocks.filter((s) => selection.has(s.label))) {
      const matched = [];
      if (validated)
        for (const pair of validated.records.filter((p) => p.holding === s.label)) {
          const cmp = validated.panel,
            idx = cmp.days.indexOf(dates[start]);
          const a = stockFor(cmp, s.label),
            b = stockFor(cmp, pair.peer);
          const ok = idx < 1 ? { issue: "Event history unavailable." } : matchPeer(cmp, a, b, idx);
          const perf = !ok.issue ? replay(cmp, [{ label: pair.peer, weight: 1 }], idx, horizon) : null;
          if (ok.issue || perf?.issue || perf?.to !== out.to) {
            reasons.push(
              s.label + " / " + pair.peer + " · " + (ok.issue || perf?.issue || "Window dates differ."),
            );
            continue;
          }
          unique.add(b.tag);
          matched.push(perf.basket);
          reasons.push(
            s.label +
              " / " +
              pair.peer +
              " · " +
              ok.count +
              " pre-event returns · beta gap " +
              ok.gap.toFixed(2),
          );
        }
      if (matched.length)
        perExposed.push({ weight: s.weight, high: s.return, low: sum(matched) / matched.length });
    }
    const covered = sum(perExposed.map((g) => g.weight)),
      diff = covered ? sum(perExposed.map((g) => g.weight * (g.high - g.low))) / covered : null;
    peers.append(
      el(
        "p",
        unique.size +
          " matched " +
          (unique.size === 1 ? "peer" : "peers") +
          (diff === null ? " · Comparison unavailable" : " · Exposed minus matched peers " + pp(diff)),
        "pair-detail",
      ),
    );
    if (covered)
      peers.append(
        note(
          "Comparison covers " +
            pct(covered) +
            " of basket weight. Controls are equally weighted within each exposed holding, then comparisons use the exposed holdings’ starting weights.",
        ),
      );
    else
      peers.append(
        note(
          "The other stocks in the basket do not automatically qualify as controls. A return following the announcement alone cannot establish its cause.",
        ),
      );
    const details = el("details", null, "beta-method");
    details.open = Boolean(peerStatus || validated);
    details.append(el("summary", "Select and verify lower-exposure peers"));
    details.append(
      note(
        "For each pair, supply a dated pre-event source documenting lower exposure and comparable industry and region. Example format: HOLDING, PEER, YYYY-MM-DD, https://… . Use a separate row per pair. The size screen allows a 3× ratio and the beta screen a 0.35 gap over the preceding 60 sessions (48 matched days required).",
      ),
    );
    const area = el("textarea");
    area.value = inputs;
    area.rows = 3;
    area.oninput = () => {
      inputs = area.value;
      validated = null;
      epoch++;
    };
    details.append(field("Candidate pairs and pre-event evidence", area));
    const actions = el("div", null, "tool-line");
    actions.append(
      button("Find current competitors", async () => {
        if (!selection.size || !c.connected) {
          peerStatus = "Select an exposed holding and connect Reflexivity to look up competitors.";
          return draw();
        }
        const requested = epoch;
        try {
          const response = await request("/api/peer-candidates", { basket: [...selection].join(",") });
          if (requested !== epoch) return;
          candidateData = response;
          peerStatus = "Current competitor suggestions require pre-event verification.";
        } catch (e) {
          if (requested !== epoch) return;
          peerStatus = e.message;
        }
        draw();
      }),
      button("Test submitted pairs", async () => {
        const req = ++epoch;
        validated = null;
        try {
          const seen = new Set();
          const records = inputs
            .trim()
            .split(/\n+/)
            .map((line) => {
              const [holding, peer, date, ...urlParts] = line.split(",").map((x) => x.trim()),
                url = urlParts.join(","),
                ticker = peer?.toUpperCase(),
                h = holding?.toUpperCase();
              if (
                !selection.has(h) ||
                !ticker ||
                !/^\w[\w.@/-]{0,40}$/.test(ticker) ||
                !/^\d{4}-\d\d-\d\d$/.test(date) ||
                !Number.isFinite(Date.parse(date)) ||
                date >= evt.stamp.slice(0, 10) ||
                !/^https?:\/\//i.test(url) ||
                new URL(url).hostname === ""
              )
                throw Error(
                  "Each row needs a selected exposed holding, a distinct peer, a source date before the event and a public source URL.",
                );
              if (labels.some((n) => selection.has(n) && n.split("@")[0] === ticker.split("@")[0]))
                throw Error("A more-exposed holding cannot be its own control.");
              const key = h + "|" + ticker;
              if (seen.has(key)) throw Error("Remove duplicate comparison pairs.");
              seen.add(key);
              return { holding: h, peer: ticker, date, url };
            });
          const tickers = [...new Set(records.flatMap((p) => [p.holding, p.peer]))];
          const cmp = tickers.every((t) => stockFor(panel, t))
            ? panel
            : await request("/api/market-panel", { basket: tickers.join(",") });
          if (req !== epoch) return;
          validated = { panel: cmp, records };
          peerStatus = records.length + " source-backed candidate pairs screened.";
        } catch (e) {
          if (req !== epoch) return;
          peerStatus = e.message;
        }
        draw();
      }),
    );
    details.append(actions);
    if (peerStatus) details.append(note(peerStatus));
    if (candidateData)
      details.append(
        note(
          "Current candidates: " +
            (candidateData.candidates
              .map((x) => x.ticker ?? x.name)
              .filter(Boolean)
              .join(", ") || "none returned"),
        ),
      );
    for (const row of reasons) details.append(note(row));
    for (const p of validated?.records ?? [])
      details.append(link(p.holding + " / " + p.peer + " · source dated " + p.date, p.url));
    peers.append(details);
  }
  return draw;
}

function reactionSummary(out, nav, firstDay) {
  const r = box("What moved"),
    stats = el("div", null, "lab-metrics");
  stats.append(
    metric(
      "Basket total return",
      signedPct(out.basket),
      nav ? usd(nav * out.basket) + " on " + usd(nav) : "Daily rebalanced",
    ),
    metric("S&P 500 price return", signedPct(out.benchmark), firstDay + " → " + out.to),
    metric("Basket minus market", pp(out.basket - out.benchmark), "Unadjusted difference"),
  );
  r.append(
    stats,
    table(
      ["Holding", "Starting weight", "Total return", "Contribution", ...(nav ? ["Impact (USD)"] : [])],
      out.stocks.map((s) => [
        s.label,
        pct(s.weight),
        signedPct(s.return),
        pp(s.contribution),
        ...(nav ? [usd(s.contribution * nav)] : []),
      ]),
      "Holding contributions to the basket return",
    ),
    note(
      "Baseline close " +
        out.from +
        ". The replay rebalances to the starting weights each day. It adds each holding’s daily gains and losses across the window. Cash earns zero.",
    ),
  );
  return r;
}

export function showReplayExample(panel, book, root) {
  const first = firstEventClose(panel.days, appleRelease.stamp);
  const horizon = select(
    [
      [1, "1 session"],
      [5, "5 sessions"],
    ],
    5,
  );
  const body = el("div");
  function update() {
    const out = replay(panel, book.stocks, first, Number(horizon.value));
    body.replaceChildren(
      out.issue ? note(out.issue) : reactionSummary(out, book.nav, panel.days[first]),
    );
  }
  horizon.onchange = update;
  root.replaceChildren(
    el("h4", appleRelease.title),
    note(
      "Example holdings · $60,000 AAPL and $40,000 NVDA · " +
        panel.source +
        " through " +
        panel.asOf +
        ".",
    ),
    note(
      "Apple issued the release. NVIDIA appears because the example basket holds it. Its return alone cannot tell us whether Apple’s news affected it.",
    ),
    note(appleBusinessEvidence),
    link("Apple Newsroom · public release", appleRelease.url),
    field("Example return window", horizon),
    body,
  );
  update();
}
