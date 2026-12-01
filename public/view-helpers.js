export const byId = (id) => document.getElementById(id);
export function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
export function button(text, act, cls = "button secondary") {
  const b = el("button", text, cls);
  b.type = "button";
  b.addEventListener("click", act);
  return b;
}
export function select(items, value) {
  const node = el("select");
  for (const [v, label] of items) node.add(new Option(label, String(v)));
  if (value != null) node.value = String(value);
  return node;
}
export function field(name, control) {
  const label = el("label", null, "lab-field");
  label.append(el("span", name), control);
  return label;
}
export const pct = (v, d = 1) =>
  Number.isFinite(v)
    ? (v * 100).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) + "%"
    : "—";
export const pp = (v) =>
  Number.isFinite(v)
    ? (v > 1e-9 ? "+" : "") + (Math.abs(v) < 1e-9 ? 0 : v * 100).toFixed(2) + " pp"
    : "—";
export const signedPct = (v) => (v > 0 ? "+" : "") + pct(v, 2);
export const usd = (v) =>
  Number.isFinite(v)
    ? v.toLocaleString("en-US", {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: Math.abs(v) > 999 ? 0 : 2,
      })
    : "—";
export const size = (v) =>
  Number.isFinite(v)
    ? v.toLocaleString("en-US", {
        style: "currency",
        currency: "USD",
        notation: "compact",
        maximumFractionDigits: 2,
      })
    : "—";
export const note = (text) => el("p", text, "small muted lab-note");
export function box(title) {
  const n = el("section", null, "lab-card");
  n.append(el("h3", title));
  return n;
}
export function table(headers, rows, label) {
  const wrap = el("div", null, "beta-table-wrap"),
    t = el("table", null, "beta-table");
  t.setAttribute("aria-label", label || headers.join(", "));
  const hr = t.createTHead().insertRow();
  for (const h of headers) {
    const col = el("th", h);
    col.scope = "col";
    hr.append(col);
  }
  const body = t.createTBody();
  for (const cells of rows) {
    const row = body.insertRow();
    cells.forEach((v, i) => {
      const td = el(i === 0 ? "th" : "td");
      if (!i) td.scope = "row";
      if (v instanceof Node) td.append(v);
      else td.textContent = v ?? "—";
      row.append(td);
    });
  }
  wrap.append(t);
  return wrap;
}
export function metric(name, value, caption) {
  const n = el("div", null, "lab-metric");
  n.append(el("span", name), el("strong", value));
  if (caption) n.append(el("small", caption));
  return n;
}
export function link(label, url) {
  try {
    const u = new URL(url);
    if (!["https:", "http:"].includes(u.protocol)) throw Error();
    const a = el("a", label);
    a.href = u.href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  } catch {
    return el("span", label);
  }
}
