// Portfolio optimizers: minimum variance / mean-variance (Markowitz), factor-exposure targeting and
// minimum CVaR. Everything runs locally on the market panel already loaded for the basket.
// Weights include cash in the denominator. The optimizers move only the equity sleeve, so cash is unchanged.
import { lossStats, riskSample, sum } from "./risk-engine.js";

const ANNUAL = 252;
const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
const zeros = (n) => new Float64Array(n);
const matrix = (r, c) => Array.from({ length: r }, () => new Float64Array(c));
const matVec = (M, v) => M.map((row) => dot(row, v));

// ---------------------------------------------------------------- dense linear algebra
// In-place Cholesky factor (lower). A tiny diagonal jitter keeps near-singular systems solvable.
export function cholesky(M) {
  const n = M.length,
    L = matrix(n, n);
  let jitter = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      for (let j = 0; j <= i; j++) {
        let s = M[i][j] + (i === j ? jitter : 0);
        for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
        if (i === j) {
          if (!(s > 0)) {
            ok = false;
            break;
          }
          L[i][i] = Math.sqrt(s);
        } else L[i][j] = s / L[j][j];
      }
    }
    if (ok) return L;
    const scale = Math.max(1e-300, ...M.map((r, i) => Math.abs(r[i])));
    jitter = jitter ? jitter * 100 : scale * 1e-12;
  }
  throw new Error("The optimization system is singular.");
}
export function cholSolve(L, b) {
  const n = L.length,
    y = zeros(n);
  for (let i = 0; i < n; i++) {
    let s = b[i];
    for (let k = 0; k < i; k++) s -= L[i][k] * y[k];
    y[i] = s / L[i][i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i];
    for (let k = i + 1; k < n; k++) s -= L[k][i] * y[k];
    y[i] = s / L[i][i];
  }
  return y;
}
function inverse(M) {
  const L = cholesky(M),
    n = M.length;
  return Array.from({ length: n }, (_, j) => {
    const e = zeros(n);
    e[j] = 1;
    return cholSolve(L, e);
  });
}

// ---------------------------------------------------------------- quadratic program
// minimize ½ xᵀPx + qᵀx  subject to  A x = b,  G x ≤ h.
// x = [head | tail]. P and A act on the head only. Each G row is sparse ({idx, val}) and may touch at
// most one tail variable, so the tail block of the Newton matrix is diagonal and is eliminated cheaply.
// That keeps a CVaR program with hundreds of scenario variables fast. Primal-dual interior point with
// Mehrotra's predictor-corrector.
export function solveQP({ nHead, nTail = 0, P = null, q, A = [], b = [], G, h, x0, tol = 1e-8, maxIter = 100 }) {
  const N = nHead + nTail,
    m = G.length,
    p = A.length;
  const x = zeros(N);
  if (x0) x.set(x0.slice(0, N));
  const s = zeros(m),
    z = zeros(m),
    y = zeros(p);
  for (let r = 0; r < m; r++) {
    s[r] = Math.max(1, h[r] - rowDot(G[r], x));
    z[r] = 1;
  }
  const hNorm = 1 + Math.max(0, ...Array.from(h, Math.abs)),
    qNorm = 1 + Math.max(0, ...Array.from(q, Math.abs)),
    bNorm = 1 + Math.max(0, ...b.map(Math.abs));
  let status = "max_iter",
    it = 0;
  for (; it < maxIter; it++) {
    // residuals
    const rd = Float64Array.from(q);
    if (P) for (let i = 0; i < nHead; i++) rd[i] += dot(P[i], x.subarray(0, nHead));
    for (let j = 0; j < p; j++) for (let i = 0; i < nHead; i++) rd[i] += A[j][i] * y[j];
    const ri = zeros(m);
    for (let r = 0; r < m; r++) {
      const g = G[r];
      for (let k = 0; k < g.idx.length; k++) rd[g.idx[k]] += g.val[k] * z[r];
      ri[r] = rowDot(g, x) + s[r] - h[r];
    }
    const rp = A.map((row, j) => dot(row, x.subarray(0, nHead)) - b[j]);
    const mu = dot(s, z) / Math.max(1, m);
    const inf = (v) => v.reduce((a, c) => Math.max(a, Math.abs(c)), 0);
    if (inf(rd) < tol * qNorm && inf(ri) < tol * hNorm && inf(rp) < tol * bNorm && mu < tol) {
      status = "optimal";
      break;
    }
    // Newton matrix H = P + Gᵀ W G (+ tiny regularization), W = z / s
    const W = zeros(m);
    for (let r = 0; r < m; r++) W[r] = z[r] / s[r];
    const Hhh = matrix(nHead, nHead),
      Hht = matrix(nHead, nTail),
      Dt = new Float64Array(nTail).fill(1e-10);
    for (let i = 0; i < nHead; i++) Hhh[i][i] = 1e-10 + (P ? P[i][i] : 0);
    if (P) for (let i = 0; i < nHead; i++) for (let j = 0; j < nHead; j++) if (i !== j) Hhh[i][j] = P[i][j];
    for (let r = 0; r < m; r++) {
      const { idx, val } = G[r],
        w = W[r];
      for (let a = 0; a < idx.length; a++) {
        const ia = idx[a],
          va = w * val[a];
        for (let c = 0; c < idx.length; c++) {
          const ic = idx[c];
          if (ia < nHead && ic < nHead) Hhh[ia][ic] += va * val[c];
          else if (ia < nHead) Hht[ia][ic - nHead] += va * val[c];
          else if (ic === ia) Dt[ia - nHead] += va * val[c];
        }
      }
    }
    const S = nTail ? matrix(nHead, nHead) : Hhh;
    if (nTail)
      for (let i = 0; i < nHead; i++)
        for (let j = 0; j <= i; j++) {
          let v = Hhh[i][j];
          const hi = Hht[i],
            hj = Hht[j];
          for (let k = 0; k < nTail; k++) if (hi[k] !== 0 && hj[k] !== 0) v -= (hi[k] * hj[k]) / Dt[k];
          S[i][j] = S[j][i] = v;
        }
    const L = cholesky(S);
    const solveH = (rhs) => {
      const r1 = Float64Array.from(rhs.subarray(0, nHead));
      const t2 = zeros(nTail);
      for (let k = 0; k < nTail; k++) t2[k] = rhs[nHead + k] / Dt[k];
      for (let i = 0; i < nHead; i++) r1[i] -= dot(Hht[i], t2);
      const x1 = cholSolve(L, r1),
        out = zeros(N);
      out.set(x1);
      for (let k = 0; k < nTail; k++) {
        let v = rhs[nHead + k];
        for (let i = 0; i < nHead; i++) v -= Hht[i][k] * x1[i];
        out[nHead + k] = v / Dt[k];
      }
      return out;
    };
    let AHA, AHAt;
    if (p) {
      AHAt = A.map((row) => {
        const e = zeros(N);
        e.set(row);
        return solveH(e);
      });
      AHA = A.map((row) => AHAt.map((col) => dot(row, col.subarray(0, nHead))));
    }
    const AHAL = p ? cholesky(AHA) : null;
    const newton = (rc) => {
      const r1 = Float64Array.from(rd, (v) => -v);
      for (let r = 0; r < m; r++) {
        const coef = W[r] * ri[r] - rc[r] / s[r],
          g = G[r];
        for (let k = 0; k < g.idx.length; k++) r1[g.idx[k]] -= g.val[k] * coef;
      }
      let dx = solveH(r1),
        dy = zeros(p);
      if (p) {
        const rhs = A.map((row, j) => dot(row, dx.subarray(0, nHead)) + rp[j]);
        dy = cholSolve(AHAL, rhs);
        for (let j = 0; j < p; j++) for (let i = 0; i < N; i++) dx[i] -= AHAt[j][i] * dy[j];
      }
      const ds = zeros(m),
        dz = zeros(m);
      for (let r = 0; r < m; r++) {
        const gdx = rowDot(G[r], dx);
        ds[r] = -ri[r] - gdx;
        dz[r] = W[r] * (gdx + ri[r]) - rc[r] / s[r];
      }
      return { dx, dy, ds, dz };
    };
    const stepTo = (d) => {
      let a = 1;
      for (let r = 0; r < m; r++) {
        if (d.ds[r] < 0) a = Math.min(a, -s[r] / d.ds[r]);
        if (d.dz[r] < 0) a = Math.min(a, -z[r] / d.dz[r]);
      }
      return a;
    };
    const rcAff = Float64Array.from(s, (v, r) => v * z[r]);
    const aff = newton(rcAff),
      aAff = stepTo(aff);
    let muAff = 0;
    for (let r = 0; r < m; r++) muAff += (s[r] + aAff * aff.ds[r]) * (z[r] + aAff * aff.dz[r]);
    muAff /= Math.max(1, m);
    const sigma = Math.min(1, Math.pow(muAff / Math.max(mu, 1e-300), 3));
    const rc = Float64Array.from(s, (v, r) => v * z[r] + aff.ds[r] * aff.dz[r] - sigma * mu);
    const d = newton(rc),
      a = Math.min(1, 0.99 * stepTo(d));
    for (let i = 0; i < N; i++) x[i] += a * d.dx[i];
    for (let j = 0; j < p; j++) y[j] += a * d.dy[j];
    for (let r = 0; r < m; r++) {
      s[r] = Math.max(1e-14, s[r] + a * d.ds[r]);
      z[r] = Math.max(1e-14, z[r] + a * d.dz[r]);
    }
    if (!Number.isFinite(x[0])) {
      status = "failed";
      break;
    }
    if (Math.max(...z) > 1e12) {
      status = "infeasible";
      break;
    }
  }
  return { x, status, iterations: it };
}
function rowDot(g, x) {
  let v = 0;
  for (let k = 0; k < g.idx.length; k++) v += g.val[k] * x[g.idx[k]];
  return v;
}
const row = (idx, val) => ({ idx: Int32Array.from(idx), val: Float64Array.from(val) });

// ---------------------------------------------------------------- inputs from the market panel
// Aligned daily returns for the equity holdings (cash earns zero). Same sample rules as the Risk page.
export function optimizerInputs(panel, book, target = 252) {
  if (!book?.stocks?.length) return { issue: "Add at least two equities to optimize." };
  if (book.stocks.length < 2) return { issue: "Add at least two equities to optimize." };
  if (!panel) return { issue: "Load market data for the basket first." };
  const sample = riskSample(panel, book.stocks, target);
  if (sample.issue) return { issue: sample.issue };
  const labels = book.stocks.map((s) => s.label),
    w0 = Float64Array.from(book.stocks.map((s) => s.weight));
  return { sample, labels, w0, equity: sum(w0), cash: book.cash, n: labels.length, T: sample.rows.length };
}

// Ledoit-Wolf (2004) shrinkage toward a scaled identity. Returns annualized covariance.
export function ledoitWolf(rows) {
  const T = rows.length,
    n = rows[0].length;
  const mean = zeros(n);
  for (const r of rows) for (let i = 0; i < n; i++) mean[i] += r[i] / T;
  const X = rows.map((r) => Float64Array.from(r, (v, i) => v - mean[i]));
  const S = matrix(n, n);
  for (const x of X) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) S[i][j] += (x[i] * x[j]) / T;
  const m = S.reduce((a, r, i) => a + r[i], 0) / n;
  let d2 = 0,
    sNorm = 0;
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) {
      d2 += (S[i][j] - (i === j ? m : 0)) ** 2;
      sNorm += S[i][j] ** 2;
    }
  let b2 = 0;
  for (const x of X) {
    const xx = dot(x, x),
      xSx = dot(x, matVec(S, x));
    b2 += xx * xx - 2 * xSx + sNorm;
  }
  b2 /= T * T;
  const delta = d2 > 0 ? Math.min(1, b2 / d2) : 1;
  const sigma = S.map((r, i) =>
    Float64Array.from(r, (v, j) => ANNUAL * ((1 - delta) * v + (i === j ? delta * m : 0))),
  );
  return { sigma, shrinkage: delta, sample: S.map((r) => Float64Array.from(r, (v) => v * ANNUAL)) };
}

// James-Stein: shrink each annualized historical mean toward the cross-sectional grand mean.
export function jamesStein(rows) {
  const T = rows.length,
    n = rows[0].length;
  const means = zeros(n),
    vars = zeros(n);
  for (const r of rows) for (let i = 0; i < n; i++) means[i] += r[i] / T;
  for (const r of rows) for (let i = 0; i < n; i++) vars[i] += (r[i] - means[i]) ** 2 / (T - 1);
  const grand = sum(Array.from(means)) / n,
    spread = sum(Array.from(means, (v) => (v - grand) ** 2)),
    noise = sum(Array.from(vars)) / n / T;
  const intensity = n >= 3 && spread > 0 ? Math.min(1, ((n - 2) * noise) / spread) : 1;
  return {
    mu: Float64Array.from(means, (v) => ANNUAL * (grand + (1 - intensity) * (v - grand))),
    raw: Float64Array.from(means, (v) => ANNUAL * v),
    intensity,
  };
}

// Black-Litterman with absolute views. The prior is the return the current basket implies,
// π = δ Σ w0. Each view is an annual expected return for one holding and a confidence in (0, 1).
export function blackLitterman(sigma, w0, views, { delta = 2.5, tau = 0.05 } = {}) {
  const n = sigma.length,
    pi = Float64Array.from(matVec(sigma, w0), (v) => delta * v);
  const used = views.filter((v) => v.index >= 0 && v.index < n && Number.isFinite(v.value) && v.confidence > 0);
  if (!used.length) return { mu: pi, prior: pi };
  const k = used.length,
    M = matrix(k, k),
    gap = zeros(k);
  for (let a = 0; a < k; a++) {
    const i = used[a].index,
      c = Math.min(0.99, used[a].confidence);
    for (let b = 0; b < k; b++) M[a][b] = tau * sigma[i][used[b].index];
    M[a][a] += (tau * sigma[i][i] * (1 - c)) / c;
    gap[a] = used[a].value - pi[i];
  }
  const solved = cholSolve(cholesky(M), gap);
  const mu = Float64Array.from(pi, (v, i) => v + tau * sum(used.map((u, a) => sigma[i][u.index] * solved[a])));
  return { mu, prior: pi };
}

// Joint regression of every holding on the S&P 500 and the selected factors (one regression,
// so overlapping factors are not double counted). Betas are also shrunk toward their
// cross-sectional mean in proportion to their standard error (Vasicek / empirical Bayes).
export function factorModel(inputs, panel, factors = []) {
  const { sample, n } = inputs;
  const obs = [];
  for (const r of sample.rows) {
    const f = factors.map((fac) => fac.returns(r.i));
    if (Number.isFinite(r.x) && f.every(Number.isFinite)) obs.push({ y: r.r, x: [r.x, ...f] });
  }
  const k = 1 + factors.length,
    T = obs.length,
    p = k + 1;
  const need = Math.ceil(0.8 * Math.min(sample.target, 252));
  if (T < need) return { issue: "Only " + T + " days have every factor return. At least " + need + " are required." };
  // Market-adjust every other factor (as Theme sensitivity does): replace it by the part the S&P 500
  // does not explain. The market beta is then each stock's plain market beta, and a factor beta is
  // the response to a factor move beyond the market. Overlap with the market cannot distort either.
  const mBar = sum(obs.map((o) => o.x[0])) / T,
    mVar = sum(obs.map((o) => (o.x[0] - mBar) ** 2));
  if (!(mVar > 0)) return { issue: "Insufficient market variation." };
  for (let a = 1; a < k; a++) {
    const fBar = sum(obs.map((o) => o.x[a])) / T,
      slope = sum(obs.map((o) => (o.x[0] - mBar) * (o.x[a] - fBar))) / mVar;
    for (const o of obs) o.x[a] = o.x[a] - fBar - slope * (o.x[0] - mBar);
  }
  const XtX = matrix(p, p);
  for (const o of obs) {
    const row = [1, ...o.x];
    for (let a = 0; a < p; a++) for (let b = 0; b < p; b++) XtX[a][b] += row[a] * row[b];
  }
  let XtXi;
  try {
    XtXi = inverse(XtX);
  } catch {
    return { issue: "The selected factors move together too closely to separate." };
  }
  const beta = [],
    se = [],
    resid = zeros(n);
  for (let i = 0; i < n; i++) {
    const Xty = zeros(p);
    for (const o of obs) {
      const row = [1, ...o.x];
      for (let a = 0; a < p; a++) Xty[a] += row[a] * o.y[i];
    }
    const coef = matVec(XtXi, Xty);
    let sse = 0;
    for (const o of obs) sse += (o.y[i] - coef[0] - dot(coef.slice(1), o.x)) ** 2;
    const s2 = sse / (T - p);
    resid[i] = s2 * ANNUAL;
    beta.push(Float64Array.from(coef.slice(1)));
    se.push(Float64Array.from({ length: k }, (_, j) => Math.sqrt(s2 * XtXi[j + 1][j + 1])));
  }
  // factor covariance (annualized)
  const fm = zeros(k);
  for (const o of obs) for (let a = 0; a < k; a++) fm[a] += o.x[a] / T;
  const sigmaF = matrix(k, k);
  for (const o of obs)
    for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) sigmaF[a][b] += (ANNUAL * (o.x[a] - fm[a]) * (o.x[b] - fm[b])) / (T - 1);
  // empirical-Bayes shrinkage of each factor's betas
  const shrunk = beta.map((b) => Float64Array.from(b));
  if (n >= 3)
    for (let j = 0; j < k; j++) {
      const vals = beta.map((b) => b[j]),
        mean = sum(vals) / n,
        spread = sum(vals.map((v) => (v - mean) ** 2)) / (n - 1),
        noise = sum(se.map((s) => s[j] ** 2)) / n,
        prior = Math.max(spread - noise, 0.1 * spread, 1e-6);
      for (let i = 0; i < n; i++) {
        const weight = prior / (prior + se[i][j] ** 2);
        shrunk[i][j] = mean + weight * (beta[i][j] - mean);
      }
    }
  const covariance = (B) =>
    Array.from({ length: n }, (_, i) =>
      Float64Array.from({ length: n }, (_, l) => {
        let v = i === l ? resid[i] : 0;
        for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) v += B[i][a] * sigmaF[a][b] * B[l][b];
        return v;
      }),
    );
  return {
    names: ["S&P 500", ...factors.map((f) => f.label)],
    ids: ["market", ...factors.map((f) => f.id)],
    beta,
    se,
    shrunk,
    specific: resid,
    sigmaF,
    sigma: covariance(shrunk),
    n: T,
  };
}

// Overlapping h-session compounded returns per holding (the Risk page's historical windows).
export function scenarioReturns(sample, horizon) {
  const out = [],
    rows = sample.rows;
  for (let s = 0; s + horizon <= rows.length; s++) {
    if (rows[s + horizon - 1].i - rows[s].i !== horizon - 1) continue;
    const wealth = new Float64Array(rows[s].r.length).fill(1);
    for (let t = 0; t < horizon; t++) rows[s + t].r.forEach((v, i) => (wealth[i] *= 1 + v));
    out.push(Float64Array.from(wealth, (v) => v - 1));
  }
  return out;
}

// ---------------------------------------------------------------- shared constraints
// Head variables: w (n) then, with a turnover limit, u (n) where u ≥ |w − w0|.
// The turnover limit is one-way, the share of the basket bought (which equals the share sold).
// Exposure bands: { vector (n), lo, hi } on Σ vector_i w_i.
function constraints(inputs, { maxWeight = 1, turnover = null, bands = [] }, nExtra = 0) {
  const { n, w0, equity } = inputs;
  const nU = turnover == null ? 0 : n,
    nHead = n + nU + nExtra,
    G = [],
    h = [];
  const cap = Math.min(equity, maxWeight);
  if (cap * n < equity - 1e-12)
    return { issue: "A " + (maxWeight * 100).toFixed(0) + "% cap is too low for " + n + " holdings holding " + (equity * 100).toFixed(1) + "% of the basket." };
  for (let i = 0; i < n; i++) {
    G.push(row([i], [1]));
    h.push(cap);
    G.push(row([i], [-1]));
    h.push(0);
  }
  if (nU) {
    for (let i = 0; i < n; i++) {
      G.push(row([i, n + i], [1, -1]));
      h.push(w0[i]);
      G.push(row([i, n + i], [-1, -1]));
      h.push(-w0[i]);
    }
    G.push(row(Array.from({ length: n }, (_, i) => n + i), new Array(n).fill(1)));
    h.push(2 * turnover); // the limit is one-way: buys (= sells) ≤ turnover
  }
  const A = [Float64Array.from({ length: nHead }, (_, i) => (i < n ? 1 : 0))],
    b = [equity];
  for (const band of bands) {
    const idx = [...band.vector.keys()],
      val = Array.from(band.vector);
    if (Number.isFinite(band.hi) && Number.isFinite(band.lo) && band.hi - band.lo < 1e-9) {
      A.push(Float64Array.from({ length: nHead }, (_, i) => (i < n ? band.vector[i] : 0)));
      b.push(band.lo);
      continue;
    }
    if (Number.isFinite(band.hi)) {
      G.push(row(idx, val));
      h.push(band.hi);
    }
    if (Number.isFinite(band.lo)) {
      G.push(row(idx, val.map((v) => -v)));
      h.push(-band.lo);
    }
  }
  return { nHead, nU, G, h, A, b };
}
function finish(inputs, result, extra = {}) {
  const { n } = inputs;
  if (result.status !== "optimal")
    return {
      issue:
        result.status === "infeasible"
          ? "No allocation meets every limit. Loosen the exposure bands, the weight cap or the turnover limit."
          : "The optimizer did not converge. Loosen the limits and try again.",
    };
  // Interior-point solutions approach zero bounds without touching them: drop positions under 0.005%
  // of the basket, then rescale so the sleeve sums exactly to its starting value.
  const w = Float64Array.from(result.x.subarray(0, n), (v) => (v < 5e-5 ? 0 : v));
  const total = sum(Array.from(w));
  if (total > 0) for (let i = 0; i < n; i++) w[i] *= inputs.equity / total;
  return { weights: w, iterations: result.iterations, ...extra };
}

// ---------------------------------------------------------------- 1. mean-variance (Markowitz)
// maximize μᵀw − λ wᵀΣw. With μ = 0 this is the minimum-variance portfolio.
export function meanVariance(inputs, sigma, mu, { riskAversion = 5, ...limits } = {}) {
  const c = constraints(inputs, limits);
  if (c.issue) return c;
  const { n } = inputs,
    P = matrix(c.nHead, c.nHead),
    q = zeros(c.nHead);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) P[i][j] = 2 * riskAversion * sigma[i][j];
    q[i] = mu ? -mu[i] : 0;
  }
  return finish(inputs, solveQP({ nHead: c.nHead, P, q, A: c.A, b: c.b, G: c.G, h: c.h, x0: padded(inputs, c.nHead) }));
}
export function efficientFrontier(inputs, sigma, mu, limits = {}, levels = [0.5, 1, 2, 3, 5, 8, 12, 20, 35, 60, 100]) {
  return levels
    .map((riskAversion) => {
      const out = meanVariance(inputs, sigma, mu, { ...limits, riskAversion });
      return out.weights ? { riskAversion, ...portfolioMoments(out.weights, sigma, mu) } : null;
    })
    .filter(Boolean);
}

// ---------------------------------------------------------------- 2. factor-exposure targeting
// Smallest risk-weighted change from the current basket that brings every exposure inside its band:
// minimize (w − w0)ᵀ Σ_factor (w − w0).
export function factorTarget(inputs, model, targets, limits = {}) {
  const bands = targets
    .filter((t) => Number.isFinite(t.lo) || Number.isFinite(t.hi))
    .map((t) => ({ vector: Float64Array.from(model.shrunk, (b) => b[t.factor]), lo: t.lo, hi: t.hi }));
  const c = constraints(inputs, { ...limits, bands: [...(limits.bands || []), ...bands] });
  if (c.issue) return c;
  const { n, w0 } = inputs,
    P = matrix(c.nHead, c.nHead),
    q = zeros(c.nHead);
  const Sw0 = matVec(model.sigma, w0);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) P[i][j] = 2 * model.sigma[i][j];
    q[i] = -2 * Sw0[i];
  }
  return finish(inputs, solveQP({ nHead: c.nHead, P, q, A: c.A, b: c.b, G: c.G, h: c.h, x0: padded(inputs, c.nHead) }));
}

// Lowest and highest exposure the weight cap and turnover limit allow (two small linear programs).
export function exposureRange(inputs, vector, limits = {}) {
  const c = constraints(inputs, { ...limits, bands: [] });
  if (c.issue) return null;
  const solve = (sign) => {
    const q = zeros(c.nHead);
    for (let i = 0; i < inputs.n; i++) q[i] = sign * vector[i];
    const r = solveQP({ nHead: c.nHead, q, A: c.A, b: c.b, G: c.G, h: c.h, x0: padded(inputs, c.nHead) });
    return r.status === "optimal" ? dot(vector, r.x.subarray(0, inputs.n)) : NaN;
  };
  return { lo: solve(1), hi: solve(-1) };
}

// ---------------------------------------------------------------- 3. minimum CVaR (Rockafellar-Uryasev)
// minimize t + 1/((1−β)S) Σ z_s  subject to  z_s ≥ −R_sᵀw − t,  z_s ≥ 0.
export function minCVaR(inputs, scenarios, confidence = 0.95, limits = {}) {
  const S = scenarios.length;
  if (S * (1 - confidence) < 1) return { issue: "Too few historical windows for this confidence level. Use a longer lookback or shorter horizon." };
  const c = constraints(inputs, limits, 1);
  if (c.issue) return c;
  const { n } = inputs,
    tIndex = c.nHead - 1,
    q = zeros(c.nHead + S);
  q[tIndex] = 1;
  for (let s = 0; s < S; s++) q[c.nHead + s] = 1 / ((1 - confidence) * S);
  const G = [...c.G],
    h = [...c.h];
  scenarios.forEach((R, s) => {
    const idx = [...Array(n).keys(), tIndex, c.nHead + s];
    G.push(row(idx, [...Array.from(R, (v) => -v), -1, -1]));
    h.push(0);
    G.push(row([c.nHead + s], [-1]));
    h.push(0);
  });
  const res = solveQP({ nHead: c.nHead, nTail: S, q, A: c.A, b: c.b, G, h, x0: padded(inputs, c.nHead + S) });
  return finish(inputs, res, { cvar: res.x ? dot(q, res.x) : null });
}

function padded(inputs, size) {
  const x = zeros(size);
  x.set(inputs.w0);
  return x;
}

// ---------------------------------------------------------------- reporting
export function portfolioMoments(w, sigma, mu) {
  const variance = dot(w, matVec(sigma, w));
  return { vol: Math.sqrt(Math.max(0, variance)), ret: mu ? dot(w, mu) : null };
}
// Each holding's share of portfolio variance (sums to 1).
export function riskContributions(w, sigma) {
  const Sw = matVec(sigma, w),
    total = dot(w, Sw);
  return Array.from(w, (v, i) => (total > 0 ? (v * Sw[i]) / total : 0));
}
export function tailLoss(w, scenarios, confidence) {
  return lossStats(scenarios.map((R) => dot(R, w)), confidence);
}
export function exposures(w, model) {
  return model.names.map((name, j) => ({ name, value: sum(Array.from(w, (v, i) => v * model.shrunk[i][j])) }));
}
// Factor returns for the factor model: the S&P 500 is always included as the market factor.
export function panelFactors(panel, extra = []) {
  const out = [];
  for (const [id, series] of Object.entries(panel?.sensitivity || {})) {
    const levels = series?.levels;
    if (!levels) continue;
    out.push({ id, label: series.label || series.source || id, returns: (i) => (levels[i - 1] > 0 && levels[i] > 0 ? levels[i] / levels[i - 1] - 1 : NaN) });
  }
  return [...extra, ...out];
}
