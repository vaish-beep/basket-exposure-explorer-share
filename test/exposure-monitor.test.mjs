import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgent } from "../monitor-agent.mjs";
import { createMonitor } from "../exposure-monitor.mjs";
import { readFx, readNav, recentClose } from "../monitor-market.mjs";
import {
  checkPositions,
  checkRule,
  evaluateRule,
} from "../public/exposure-rules.js";

const days = [],
  p = [100],
  f = [100],
  x = [100],
  y = [100];
for (
  let d = new Date("2025-02-03T12:00:00Z");
  days.length < 392;
  d.setUTCDate(d.getUTCDate() + 1)
) {
  if ([0, 6].includes(d.getUTCDay())) continue;
  const i = days.length;
  days.push(d.toISOString().slice(0, 10));
  if (!i) continue;
  const m = 0.006 * Math.sin(i * 0.07),
    currency = 0.003 * Math.cos(i * 0.41) + m * 0.7;
  p.push(p.at(-1) * (1 + m));
  f.push(f.at(-1) * (1 + currency));
  x.push(x.at(-1) * (1 + 1.3 * m + 2 * currency));
  y.push(y.at(-1) * (1 + 0.7 * m - currency));
}
const assets = ["AAPL", "MSFT", "NVDA"].map((label, i) => ({
  label,
  tag: label.toLowerCase() + "_nasd",
  exchange: "NASD",
  price: i === 0 ? x : y,
  total_return: days.map(
    (_, j) => 100 * Math.exp([0.002, 0.0002, 0.0004][i] * j),
  ),
}));
const panel = {
  days,
  asOf: days.at(-1),
  assets,
  market: p,
  source: "Test closes",
  sensitivity: { EUR: { source: "Test FX", levels: f } },
};
const draft = {
  basis: "dollars",
  cash: 25000,
  entries: [
    { ticker: "AAPL", weight: 25000 },
    { ticker: "MSFT", weight: 50000 },
  ],
};
const cap = checkRule({
  metric: "highWeight",
  cutoff: 20,
  low: null,
  high: 30,
  hypothesis: "Limit qualifying dollars.",
});
const noModel = createAgent({});
const almost = (a, b, tol = 1e-8) =>
  assert.ok(Math.abs(a - b) < tol, [a, b].join(" vs "));
test("stock cutoff, weighted average, reference, cash, shares and missing history", () => {
  const r = evaluateRule(cap, draft, panel);
  assert.equal(r.value, 25);
  assert.equal(r.nav, 100000);
  assert.equal(r.state, "within");
  assert.equal(
    evaluateRule({ ...cap, high: 25 }, draft, panel).state,
    "within",
  );
  const avg = evaluateRule(
    { metric: "momentum", low: 0.3, high: null },
    draft,
    panel,
  );
  almost(avg.value, avg.rows[0].reading * 0.25 + avg.rows[1].reading * 0.5);
  assert.equal(avg.state, "below");
  const active = evaluateRule(
    { metric: "active", low: null, high: 1 },
    draft,
    panel,
  );
  almost(
    active.value,
    active.rows.reduce((v, h) => v + (h.weight - h.reference) * h.reading, 0),
  );
  assert.equal(
    evaluateRule(
      cap,
      { basis: "shares", cash: 0, entries: [{ ticker: "AAPL", weight: 3 }] },
      panel,
    ).nav,
    3 * x.at(-1),
  );
  assert.equal(
    evaluateRule(
      cap,
      { ...draft, entries: [{ ticker: "NOPE", weight: 1 }] },
      panel,
    ).state,
    "unknown",
  );
  assert.equal(
    evaluateRule(cap, { basis: "dollars", cash: 100, entries: [] }, panel)
      .value,
    0,
  );
  assert.throws(() => checkRule({ ...cap, high: NaN }));
  assert.throws(() => checkRule({ ...cap, cutoff: null }));
  assert.throws(() =>
    checkPositions({ ...draft, entries: [draft.entries[0], draft.entries[0]] }),
  );
});
test("partial beta isolates FX from market and handles cash, overfitting and incomplete dates", () => {
  const rule = { metric: "beta", factor: "EUR", low: null, high: 1 },
    r = evaluateRule(rule, draft, panel);
  almost(r.rows[0].reading, 2);
  almost(r.rows[1].reading, -1);
  almost(r.value, 0);
  assert.equal(r.n, 252);
  const only = evaluateRule(
    rule,
    { ...draft, cash: 0, entries: [draft.entries[0]] },
    panel,
  );
  almost(only.value, 2);
  almost(only.se, 0);
  almost(only.partialR2, 1);
  assert.ok(only.risk > 0);
  const withGap = structuredClone(panel);
  withGap.sensitivity.EUR.levels[days.length - 100] = null;
  assert.equal(evaluateRule(rule, draft, withGap).n, 250);
  const stale = structuredClone(panel);
  stale.sensitivity.EUR.levels.fill(null, -5);
  assert.equal(evaluateRule(rule, draft, stale).state, "unknown");
  assert.equal(
    evaluateRule(rule, draft, { ...panel, sensitivity: { EUR: { levels: p } } })
      .value,
    null,
  );
  const short = {
    ...panel,
    sensitivity: { EUR: { levels: f.map((v, i) => (i % 3 === 0 ? null : v)) } },
  };
  assert.equal(evaluateRule(rule, draft, short).state, "unknown");
});
test("source quotes and freshness preserve units, date gaps and feed lag", () => {
  const csv =
    "observation_date,DEXJPUS,DEXUSEU\n2026-11-18,160,1.1\n2026-11-19,.,";
  assert.equal(readFx(csv, "JPY").get("2026-11-18"), 1 / 160);
  assert.equal(readFx(csv, "EUR").get("2026-11-18"), 1.1);
  assert.equal(readFx(csv, "EUR").size, 1);
  const cell = (x) =>
    '<ss:Cell><ss:Data ss:Type="String">' + x + "</ss:Data></ss:Cell>";
  assert.equal(
    readNav(
      '<ss:Worksheet ss:Name="Historical"><ss:Row>' +
        cell("As Of") +
        cell("NAV per Share") +
        "</ss:Row><ss:Row>" +
        cell("Nov 18, 2026") +
        cell("43.21") +
        "</ss:Row></ss:Worksheet>",
    ).get("2026-11-18"),
    43.21,
  );
  assert.throws(() => readNav("<html>Error</html>"));
  const now = new Date("2026-11-24T16:00:00Z");
  assert.ok(recentClose("2026-11-23", now));
  assert.ok(recentClose("2026-11-20", now));
  assert.equal(recentClose("2026-11-18", now), false);
  assert.equal(recentClose("2026-11-24", now), false);
});
test("configured Reflexivity gateway, Alfred and unconfigured drafts retain auditable bounds", async () => {
  let call;
  const env = {
    MTC_ENDPOINT: "http://gateway.test:8081/",
    MTC_PROJECT_ID: "unit-portfolio",
    MTC_SERVICE: "unit-explorer",
  };
  const agent = createAgent(env, async (url, options) => {
    call = { url, ...options };
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              metric: "momentum",
              low: 0.15,
              high: null,
            }),
          },
        },
      ],
    });
  });
  const text = "Keep weighted momentum at least 0.15 log units";
  assert.equal((await agent.draft(text)).rule.low, 0.15);
  assert.equal(call.url, "http://gateway.test:8081/v1/chat/completions");
  assert.equal(call.headers["X-Project-ID"], "unit-portfolio");
  assert.equal(call.headers["X-Service"], "unit-explorer");
  assert.equal(call.headers["X-Processing-Mode"], "sync");
  assert.match(call.headers["X-Request-ID"], /^[\da-f-]{36}$/);
  const fallback = await agent.draft("My basket should stay balanced.");
  assert.ok(fallback.question);
  assert.equal(fallback.engine, "Structured rules");
  assert.equal(
    (
      await noModel.draft(
        "Keep at most 30% of my basket in stocks with returns at or above 20%",
      )
    ).rule.cutoff,
    20,
  );
  assert.ok((await noModel.draft("I prefer winners")).question);
  const alfred = createAgent(
    { REFLEXIVITY_ALFRED_TOKEN: "unit-test-only" },
    async (url, o) => {
      assert.equal(
        url,
        "https://api.reflexivity.com/alfred/v1/general-knowledge",
      );
      assert.equal(o.headers.Authorization, "Bearer unit-test-only");
      assert.equal(typeof JSON.parse(o.body).question, "string");
      return Response.json({ answer: JSON.stringify({ ids: ["F2"] }) });
    },
  );
  const facts = [
    { id: "F1", text: "First fact" },
    { id: "F2", text: "Second fact" },
  ];
  assert.deepEqual((await alfred.explain(facts)).lines, ["Second fact"]);
  assert.equal(
    (
      await createAgent(
        env,
        async () => new Response("denied", { status: 403 }),
      ).draft(text)
    ).engine,
    "Structured rules",
  );
  assert.equal((await agent.explain(facts)).engine, "Calculated evidence");
});
test("live transitions, retry, recovery, independent owners and a saved restart", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "basket-monitor-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = new Date(panel.asOf + "T12:00:00Z");
  now.setUTCDate(now.getUTCDate() + 1);
  let feed = panel;
  const cfg = {
    directory,
    agent: noModel,
    study: async () => panel,
    market: async () => feed,
    now: () => now,
  };
  let monitor = createMonitor(cfg);
  t.after(() => monitor.close());
  const session = {
    tokens: true,
    calculator: { tokens: true },
    lastUsed: now.getTime(),
  };
  let a = monitor.owner("owner-a", session),
    b = monitor.owner("owner-b", session);
  const editor = "browser-a-session";
  let s = await monitor.run(a, "save", { editor, draft, rule: cap });
  assert.equal(s.rules[0].result.state, "within");
  assert.equal(s.events.length, 0);
  let changes = 0;
  const unsubscribe = monitor.subscribe(a, () => changes++);
  const over = {
    ...draft,
    entries: [{ ticker: "AAPL", weight: 75000 }, draft.entries[1]],
  };
  await Promise.all([
    monitor.run(a, "positions", { editor, draft: over }),
    monitor.run(a, "check"),
  ]);
  s = await monitor.run(a, "status");
  assert.equal(s.rules[0].result.state, "above");
  assert.equal(s.events.length, 1);
  assert.ok(changes > 0);
  unsubscribe();
  assert.equal(s.events[0].draft.entries[0].weight, 75000);
  assert.equal(s.events[0].value, 50);
  await assert.rejects(
    monitor.run(a, "positions", { editor: "another-editor", draft }),
    /bound/,
  );
  assert.equal((await monitor.run(b, "status")).rules.length, 0);
  feed = { ...panel, asOf: "2000-01-01" };
  s = await monitor.run(a, "check");
  assert.equal(s.events[0].type, "Data unavailable");
  await monitor.run(a, "check");
  feed = panel;
  s = await monitor.run(a, "positions", { editor, draft });
  assert.equal(s.events[0].type, "Back within limits");
  assert.equal(s.events.length, 3);
  assert.equal(s.rules[0].result.state, "within");
  assert.equal(
    (await monitor.run(a, "preview", { draft: over, rule: cap, mode: "study" }))
      .result.state,
    "above",
  );
  assert.equal((await monitor.run(a, "status")).events.length, 3);
  const id = s.rules[0].id;
  await monitor.run(a, "pause", { id });
  await monitor.run(a, "positions", { editor, draft: over });
  assert.equal((await monitor.run(a, "status")).events.length, 3);
  monitor.close();
  monitor = createMonitor(cfg);
  a = monitor.owner("owner-a", session);
  s = await monitor.run(a, "status");
  assert.equal(s.rules[0].enabled, false);
  assert.equal(s.events.length, 3);
  s = await monitor.run(a, "resume", { id });
  assert.equal(s.events[0].type, "Above maximum");
  assert.ok(
    !(await readFile(join(directory, "owner-a.json"), "utf8")).includes(
      '"tokens"',
    ),
  );
  await monitor.run(a, "remove", { id });
  assert.equal((await monitor.run(a, "status")).rules.length, 0);
});

test("server-side inference works over HTTP with the verified gateway response shape", async (t) => {
  const { createServer } = await import("node:http");
  const server = createServer(async (req, res) => {
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.headers["x-project-id"], "approved-test");
    let raw = "";
    for await (const part of req) raw += part;
    const { messages } = JSON.parse(raw);
    const text = JSON.parse(messages[1].content).hypothesis;
    assert.match(text, /20%/);
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                metric: "highWeight",
                cutoff: 20,
                high: 30,
                low: null,
              }),
            },
          },
        ],
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const env = {
    MTC_PROJECT_ID: "approved-test",
    MTC_ENDPOINT: "http://127.0.0.1:" + server.address().port,
  };
  const draft = await createAgent(env).draft(
    "Cap the stocks that returned at least 20% at 30% of my basket.",
  );
  assert.equal(draft.engine, "Reflexivity model gateway");
  assert.equal(draft.rule.cutoff, 20);
  assert.equal(draft.rule.high, 30);
});
