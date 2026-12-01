import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import {
  availableEvents,
  createEventFeed,
  scopedResearchEvents,
  validEventScope,
} from "../public/event-feed.js";

const msft = {
  ref: "kg:msft",
  subject: "entity:msft_nasd",
  ticker: "MSFT",
  exchange: "NASD",
  title: "Microsoft news",
  stamp: "2026-11-10T15:00:00Z",
};
const bank = {
  ref: "kg:bank",
  ticker: "JPM",
  exchange: "NYSE",
  title: "Bank news",
  stamp: "2026-11-12T15:00:00Z",
};
test("event options use only the chosen basket and exchange; a refresh retains stable event IDs", () => {
  const saved = [msft, bank],
    live = [{ ...msft, title: "Updated headline" }];
  assert.deepEqual(
    availableEvents(["MSFT"], saved, live).map((e) => e.title),
    ["Updated headline"],
  );
  assert.deepEqual(
    availableEvents(["JPM@NYSE"], saved, live).map((e) => e.ref),
    [bank.ref],
  );
  assert.deepEqual(availableEvents(["MSFT@LSE"], saved, live), []);
  assert.deepEqual(availableEvents([], saved, live), []);
  assert.deepEqual(
    availableEvents(["AAPL", "JPM"], saved, []).map((e) => e.ticker),
    ["JPM", "AAPL"],
  );
  assert.equal(validEventScope([""]), false);
  assert.equal(validEventScope(["MSFT", "MSFT"]), false);
});
test("a research story is attributed to its resolved issuer even when its title mentions another holding", () => {
  const story = {
    ref: "kg:1",
    subject_ref: msft.subject,
    title: "Microsoft signs agreement with Apple",
    published_at: msft.stamp,
    type: "company_catalyst",
  };
  const stocks = [{ tag: "msft_nasd", label: "MSFT@NASD", exchange: "NASD" }, { label: "UNKNOWN" }];
  const events = scopedResearchEvents(
    [
      story,
      { ...story, ref: "kg:2", subject_ref: "entity:aapl_nasd" },
      { ...story, subject_ref: undefined },
      { ...story, published_at: "invalid" },
    ],
    stocks,
  );
  assert.deepEqual(
    events.map((e) => [e.ref, e.ticker, e.exchange]),
    [["kg:1", "MSFT", "NASD"]],
  );
});
test("late responses and failures cannot replace news for the active basket", async () => {
  const pending = new Map(),
    requests = [];
  let redraws = 0;
  const feed = createEventFeed(
    (path, body) => {
      assert.equal(path, "/api/news-events");
      requests.push(body.basket);
      return new Promise((resolve, reject) => pending.set(body.basket, { resolve, reject }));
    },
    () => redraws++,
    0,
  );
  feed.use(["MSFT", "AAPL"], true);
  await delay(5);
  feed.use(["JPM"], true);
  await delay(5);
  pending.get("JPM").resolve({ events: [bank] });
  await delay(0);
  pending.get("AAPL,MSFT").resolve({ events: [msft] });
  await delay(0);
  assert.deepEqual(feed.use(["JPM"], true).events, [bank]);
  assert.equal(redraws, 1);
  feed.refresh();
  await delay(5);
  feed.use(["MSFT"], false);
  pending.get("JPM").reject(Error("outdated"));
  await delay(0);
  assert.equal(feed.use(["MSFT"], false).phase, "idle");
  assert.deepEqual(feed.use(["MSFT"], false).events, []);
  assert.deepEqual(requests, ["AAPL,MSFT", "JPM", "JPM"]);
});
test("weight edits, cash edits and reordered tickers reuse the same discovery request", async () => {
  const queries = [];
  const feed = createEventFeed(
    async (_, { basket }) => {
      queries.push(basket);
      return { events: [msft] };
    },
    () => {},
    0,
  );
  feed.use(["MSFT", "AAPL"], true);
  feed.use(["AAPL", "MSFT"], true);
  await delay(5);
  feed.use(["MSFT", "AAPL"], true);
  await delay(5);
  assert.deepEqual(queries, ["AAPL,MSFT"]);
  feed.use([], true);
  await delay(5);
  assert.equal(queries.length, 1);
});
