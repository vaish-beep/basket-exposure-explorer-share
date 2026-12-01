export const appleRelease = {
  ref: "issuer:apple-fy2026-q4",
  subject: "entity:aapl_nasd",
  ticker: "AAPL",
  exchange: "NASD",
  title: "Apple FY2026 fourth-quarter earnings",
  stamp: "2026-11-02T16:30:00-05:00",
  publisher: "Apple Newsroom",
  url: "https://www.apple.com/newsroom/2026/11/apple-reports-fourth-quarter-results/",
};

// Only a resolved listing can attach a piece of research to a holding.
export function scopedResearchEvents(insights, listings) {
  const issuers = new Map(listings.filter((s) => s.tag).map((s) => ["entity:" + s.tag, s]));
  return insights.flatMap((item) => {
    const issuer = issuers.get(item.subject_ref);
    if (!issuer || !item.ref || !item.title || !Number.isFinite(Date.parse(item.published_at)))
      return [];
    return [
      {
        ref: item.ref,
        subject: item.subject_ref,
        ticker: issuer.label.split("@")[0],
        exchange: issuer.exchange,
        kind: item.type,
        title: item.title,
        stamp: item.published_at,
      },
    ];
  });
}

export function matchesHolding(event, label) {
  const [ticker, exchange] = label.toUpperCase().split("@");
  return (
    ticker === event.ticker?.toUpperCase() && (!exchange || exchange === event.exchange?.toUpperCase())
  );
}

export function availableEvents(labels, saved, live) {
  const events = new Map();
  for (const event of [appleRelease, ...saved, ...live]) {
    if (event.ref && labels.some((label) => matchesHolding(event, label))) events.set(event.ref, event);
  }
  return [...events.values()].sort(
    (a, b) => Date.parse(b.stamp) - Date.parse(a.stamp) || a.ref.localeCompare(b.ref),
  );
}

const listing = /^[A-Z0-9][A-Z0-9./-]{0,19}(?:@[A-Z0-9_-]{1,20})?$/;
export function validEventScope(labels) {
  return (
    labels.length > 0 &&
    labels.length <= 20 &&
    labels.every((l) => listing.test(l)) &&
    new Set(labels).size === labels.length
  );
}

// A value or cash edit has the same key. An old response must never populate a different basket.
export function createEventFeed(request, changed, delay = 400) {
  let key = "",
    connected = false,
    generation = 0,
    timer;
  let state = { phase: "idle", events: [] };
  function load(wait) {
    clearTimeout(timer);
    const id = ++generation;
    state = { phase: "loading", events: state.events };
    timer = setTimeout(async () => {
      try {
        const result = await request("/api/news-events", { basket: key });
        if (id !== generation) return;
        state = {
          phase: "ready",
          events: result.events || [],
          partial: (result.sources || []).some((s) =>
            ["partial", "blocked", "unavailable"].includes(s.status),
          ),
          unresolved: result.unresolved || [],
        };
      } catch (error) {
        if (id !== generation) return;
        state = { phase: "error", events: state.events, message: error.message };
      }
      changed();
    }, wait);
  }
  return {
    use(labels, online) {
      const next = validEventScope(labels) ? [...labels].sort().join(",") : "";
      if (next !== key || connected !== online) {
        clearTimeout(timer);
        ++generation;
        key = next;
        connected = online;
        state = { phase: "idle", events: [] };
        if (connected && key) load(delay);
      }
      return state;
    },
    refresh() {
      if (connected && key) {
        load(0);
        changed();
      }
    },
  };
}
