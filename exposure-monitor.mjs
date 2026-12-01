import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  checkRule,
  checkPositions,
  evaluateRule,
} from "./public/exposure-rules.js";
import { evidence } from "./monitor-agent.mjs";
import { recentClose } from "./monitor-market.mjs";

const allowedEditor = /^[a-z0-9-]{10,64}$/i;
const blank = () => ({
  draft: null,
  editor: null,
  rules: [],
  events: [],
  checkedAt: null,
});
const unknown = (reason) => ({
  value: null,
  state: "unknown",
  reason,
  asOf: null,
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export class MonitorError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
function verified(fn, value) {
  try {
    return fn(value);
  } catch (error) {
    throw new MonitorError(error.message);
  }
}

export function ownerKey(req, res, port) {
  const name = "basket_monitor_" + port;
  let key = (req.headers.cookie || "")
    .split(/;\s*/)
    .find((s) => s.startsWith(name + "="))
    ?.slice(name.length + 1);
  if (!/^[\w-]{43}$/.test(key || "")) {
    key = randomBytes(32).toString("base64url");
    res.appendHeader(
      "Set-Cookie",
      name +
        "=" +
        key +
        "; Path=/api/watch; HttpOnly; SameSite=Strict; Max-Age=31536000",
    );
  }
  return createHash("sha256").update(key).digest("hex");
}

export function createMonitor({
  directory,
  market,
  study,
  agent,
  now = () => new Date(),
  interval = 300000,
}) {
  const owners = new Map();
  const ready = mkdir(directory, { recursive: true, mode: 0o700 });
  function owner(key, session) {
    let o = owners.get(key);
    if (!o) {
      o = {
        key,
        session,
        listeners: new Set(),
        queue: Promise.resolve(),
        timerQueued: false,
        pending: new Set(),
      };
      o.queue = ready.then(async () => {
        try {
          o.data = JSON.parse(
            await readFile(join(directory, key + ".json"), "utf8"),
          );
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
          o.data = blank();
        }
        o.saved = structuredClone(o.data);
      });
      owners.set(key, o);
    }
    const available = liveAvailable(session);
    if (o.session !== session || o.wasLive !== available) {
      const changed = o.wasLive !== undefined && o.wasLive !== available;
      o.wasLive = available;
      o.session = session;
      serial(o, async () => {
        if (
          o.data.rules.some((r) => r.enabled) &&
          (changed ||
            !available ||
            now() - Date.parse(o.data.checkedAt || "1970-01-01") >= interval)
        )
          await evaluate(o);
      }).catch(() => {});
    }
    return o;
  }
  function serial(o, work) {
    const p = o.queue.then(() => {
      if (!o.data) throw Error("The saved alert file could not be opened.");
      return work();
    });
    o.queue = p.catch(() => {});
    return p;
  }
  async function persist(o) {
    const path = join(directory, o.key + ".json");
    try {
      await writeFile(path + ".tmp", JSON.stringify(o.data), { mode: 0o600 });
      await rename(path + ".tmp", path);
    } catch (e) {
      o.data = structuredClone(o.saved);
      throw e;
    }
    o.saved = structuredClone(o.data);
    for (const listener of o.listeners) listener();
  }
  const liveAvailable = (session) =>
    !!(
      session?.tokens &&
      session.calculator?.tokens &&
      now() - session.lastUsed < 12 * 3600000
    );
  function publicState(o) {
    const { rules, events, checkedAt, editor, draft } = o.data;
    return {
      rules,
      events,
      checkedAt,
      editor,
      draft,
      live: liveAvailable(o.session),
      agent: { name: agent.name, configured: agent.configured },
      interval,
    };
  }
  async function preview(o, { rule, draft, mode }) {
    rule = verified(checkRule, rule);
    draft = verified(checkPositions, draft);
    let panel;
    if (mode === "study") panel = await study();
    else if (mode === "live") {
      if (!liveAvailable(o.session))
        return {
          mode,
          result: unknown(
            "Connect Reflexivity Research and Calculator for live inputs.",
          ),
        };
      panel = await market(o.session, draft, [rule]);
    } else throw new MonitorError("Choose live or dated study data.");
    const result = evaluateRule(rule, draft, panel);
    if (!panel)
      result.reason = "The dated study is unavailable in this copy of the app.";
    if (mode === "live" && panel && !recentClose(panel.asOf, now()))
      return {
        mode,
        result: {
          ...unknown("The latest market close is stale."),
          asOf: panel.asOf,
        },
      };
    return { mode, result };
  }

  function explainLater(o, id, facts) {
    if (!agent.configured || o.pending.has(id)) return;
    o.pending.add(id);
    agent
      .explain(facts, id)
      .then((answer) =>
        serial(o, async () => {
          const event = o.data.events.find((e) => e.id === id);
          if (event && answer.engine !== "Calculated evidence") {
            event.explanation = answer;
            await persist(o);
          }
        }),
      )
      .catch(() => {})
      .finally(() => o.pending.delete(id));
  }
  async function evaluate(o) {
    const { rules, draft } = o.data;
    const active = rules.filter((r) => r.enabled);
    if (!active.length) return;
    let panel, reason;
    if (!draft)
      reason = "Complete the monitored positions in the holdings editor.";
    else if (!liveAvailable(o.session))
      reason =
        "Connect Reflexivity Research and Calculator to check current limits.";
    else
      try {
        panel = await market(
          o.session,
          draft,
          active.map((r) => r.rule),
        );
        if (!recentClose(panel?.asOf, now()))
          reason =
            "The latest market close is stale. Waiting for a fresh observation.";
      } catch {
        reason =
          "Could not refresh current market history. The next check will retry.";
      }
    const checkedAt = now().toISOString();
    const pending = [];
    for (const item of active) {
      const result = reason
        ? { ...unknown(reason), asOf: panel?.asOf || null }
        : evaluateRule(item.rule, draft, panel);
      const previous = item.result?.state;
      item.result = result;
      if (previous === result.state || (!previous && result.state === "within"))
        continue;
      const id = randomUUID(),
        facts = evidence(item.rule, result);
      const type =
        result.state === "unknown"
          ? "Data unavailable"
          : result.state === "within"
            ? item.lastKnownBreach
              ? "Back within limits"
              : "Within limits"
            : result.state === "above"
              ? "Above maximum"
              : "Below minimum";
      const event = {
        id,
        ruleId: item.id,
        rule: item.rule,
        type,
        previous: previous || null,
        state: result.state,
        value: result.value,
        asOf: result.asOf,
        at: checkedAt,
        source: result.source || null,
        factorSource: result.factorSource || null,
        factorThrough: result.to || null,
        rows: result.rows || [],
        cash: result.cash ?? null,
        draft,
        explanation: {
          engine: "Calculated evidence",
          lines: facts.slice(0, 3).map((f) => f.text),
        },
      };
      if (result.state !== "unknown")
        item.lastKnownBreach = result.state !== "within";
      o.data.events.unshift(event);
      if (result.state !== "unknown") pending.push([id, facts]);
    }
    o.data.events = o.data.events.slice(0, 150);
    o.data.checkedAt = checkedAt;
    await persist(o);
    for (const [id, facts] of pending) explainLater(o, id, facts);
  }
  async function run(o, action, body = {}) {
    if (action === "draft") {
      if (
        typeof body.hypothesis !== "string" ||
        !body.hypothesis.trim() ||
        body.hypothesis.length > 650
      )
        throw new MonitorError("Enter a hypothesis of 1–650 characters.");
      return agent.draft(body.hypothesis);
    }
    if (action === "preview") return preview(o, body);
    return serial(o, async () => {
      if (action === "status") return publicState(o);
      if (action === "check") {
        await evaluate(o);
        return publicState(o);
      }
      const d = o.data;
      if (action === "save") {
        const rule = verified(checkRule, body.rule),
          draft = verified(checkPositions, body.draft);
        if (typeof body.editor !== "string" || !allowedEditor.test(body.editor))
          throw new MonitorError("Open the editor again.");
        if (
          d.rules.some((r) => r.enabled) &&
          d.editor &&
          d.editor !== body.editor
        )
          throw new MonitorError(
            "Use these positions for monitoring before saving a rule from another tab.",
            409,
          );
        const existing = d.rules.find((r) => same(r.rule, rule));
        if (
          existing?.enabled &&
          d.editor === body.editor &&
          same(d.draft, draft)
        )
          return publicState(o);
        if (!existing && d.rules.length >= 20)
          throw new MonitorError("This monitor already has 20 rules.");
        d.editor = body.editor;
        d.draft = draft;
        if (existing) {
          if (!existing.enabled) existing.result = null;
          existing.enabled = true;
        } else
          d.rules.unshift({
            id: randomUUID(),
            enabled: true,
            rule,
            createdAt: now().toISOString(),
            result: null,
          });
      } else if (action === "positions" || action === "bind") {
        if (typeof body.editor !== "string" || !allowedEditor.test(body.editor))
          throw new MonitorError("Open the editor again.");
        if (action === "positions" && d.editor !== body.editor)
          throw new MonitorError(
            "This editor is not bound to the monitor.",
            409,
          );
        const draft =
          body.draft === null && action === "positions"
            ? null
            : verified(checkPositions, body.draft);
        if (d.editor === body.editor && same(draft, d.draft))
          return publicState(o);
        d.draft = draft;
        d.editor = body.editor;
      } else if (
        action === "pause" ||
        action === "resume" ||
        action === "remove"
      ) {
        const idx = d.rules.findIndex((r) => r.id === body.id);
        if (idx < 0)
          throw new MonitorError("That rule is no longer saved.", 404);
        if (action === "remove") d.rules.splice(idx, 1);
        else {
          d.rules[idx].enabled = action === "resume";
          if (action === "resume") d.rules[idx].result = null;
        }
      } else throw new MonitorError("Unknown monitor operation.", 404);
      await persist(o);
      if (!["remove", "pause"].includes(action)) await evaluate(o);
      return publicState(o);
    });
  }
  function subscribe(o, listener) {
    o.listeners.add(listener);
    return () => o.listeners.delete(listener);
  }
  function tick() {
    for (const o of owners.values())
      if (o.data?.rules.some((r) => r.enabled) && !o.timerQueued) {
        o.timerQueued = true;
        serial(o, () => evaluate(o))
          .catch(() => {})
          .finally(() => {
            o.timerQueued = false;
          });
      }
  }
  const timer = setInterval(tick, interval);
  timer.unref();
  return { owner, run, subscribe, tick, close: () => clearInterval(timer) };
}
