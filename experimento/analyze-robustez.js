// Análisis de robustez de los ANOVA de rendimiento (no modifica las tablas del artículo).
// 1. Corrección de Bonferroni sobre la familia completa de pruebas de cada fase.
// 2. ANOVA repetido sobre el logaritmo de la latencia mediana.
// 3. Normalidad de los residuos (Shapiro-Wilk, algoritmo de Royston) y homogeneidad de varianzas
//    entre condiciones (Brown-Forsythe), con la variable original y con su logaritmo.
// Usa los mismos bloques que analyze.js y analyze-pep.js. Escribe resultados/robustez.csv.
// Uso: node experimento/analyze-robustez.js
const fs = require('fs');
const path = require('path');
const cfg = require('./config');

const R = cfg.RESULTS_DIR;
const MAX_PROBE_RATIO = 1.3;

function readCsv(file) {
  const [head, ...lines] = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').trim().split(/\r?\n/);
  const cols = head.split(',');
  return lines.map((l) => { const c = l.split(','); return Object.fromEntries(cols.map((k, i) => [k, c[i]])); });
}
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };

// ── Distribuciones ──────────────────────────────────────────────────────────
function lgamma(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x; let tmp = x + 5.5; tmp -= (x + 0.5) * Math.log(tmp); let ser = 1.000000000190015;
  for (const cj of c) ser += cj / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}
function betacf(a, b, x) {
  const FPMIN = 1e-300; const qab = a + b, qap = a + 1, qam = a - 1; let c = 1, d = 1 - qab * x / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN; d = 1 / d; let h = d;
  for (let m = 1; m <= 300; m++) {
    const m2 = 2 * m; let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d; h *= d * c;
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN; c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN; d = 1 / d;
    const del = d * c; h *= del; if (Math.abs(del - 1) < 3e-14) break;
  }
  return h;
}
function ibeta(a, b, x) {
  if (x <= 0) return 0; if (x >= 1) return 1;
  const bt = Math.exp(lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  return x < (a + 1) / (a + b + 2) ? bt * betacf(a, b, x) / a : 1 - bt * betacf(b, a, 1 - x) / b;
}
const fPValue = (F, d1, d2) => (F <= 0 ? 1 : ibeta(d2 / 2, d1 / 2, d2 / (d2 + d1 * F)));
// Función de distribución normal estándar (Abramowitz y Stegun 7.1.26 mejorada con erfc de Numerical Recipes).
function pnorm(z) {
  const t = 1 / (1 + 0.5 * Math.abs(z) / Math.SQRT2);
  const y = t * Math.exp(-z * z / 2 - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return z >= 0 ? 1 - y / 2 : y / 2;
}
// Inversa de la normal estándar (algoritmo de Acklam).
function qnorm(p) {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.383577518672690e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p < pl) { const q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  if (p > 1 - pl) { const q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1); }
  const q = p - 0.5; const r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}
// Prueba de Shapiro-Wilk (Royston 1995, AS R94), válida para 12 <= n <= 5000.
function shapiroWilk(x) {
  const n = x.length; if (n < 12) throw new Error('Shapiro-Wilk implementado para n >= 12');
  const s = [...x].sort((u, v) => u - v);
  const m = s.map((_, i) => qnorm((i + 1 - 0.375) / (n + 0.25)));
  const mm = m.reduce((t, v) => t + v * v, 0); const u = 1 / Math.sqrt(n);
  const an = m[n - 1] / Math.sqrt(mm) + 0.221157 * u - 0.147981 * u ** 2 - 2.071190 * u ** 3 + 4.434685 * u ** 4 - 2.706056 * u ** 5;
  const an1 = m[n - 2] / Math.sqrt(mm) + 0.042981 * u - 0.293762 * u ** 2 - 1.752461 * u ** 3 + 5.682633 * u ** 4 - 3.582633 * u ** 5;
  const phi = (mm - 2 * m[n - 1] ** 2 - 2 * m[n - 2] ** 2) / (1 - 2 * an ** 2 - 2 * an1 ** 2);
  const a = m.map((v) => v / Math.sqrt(phi)); a[n - 1] = an; a[n - 2] = an1; a[0] = -an; a[1] = -an1;
  const xm = mean(s); const num = a.reduce((t, ai, i) => t + ai * s[i], 0) ** 2; const den = s.reduce((t, v) => t + (v - xm) ** 2, 0);
  const W = num / den; const ln = Math.log(n);
  const mu = 0.0038915 * ln ** 3 - 0.083751 * ln ** 2 - 0.31082 * ln - 1.5861;
  const sigma = Math.exp(0.0030302 * ln ** 2 - 0.082676 * ln - 0.4803);
  return { W, p: 1 - pnorm((Math.log(1 - W) - mu) / sigma) };
}

// ── ANOVA factorial equilibrado con bloques (igual que analyze-pep.js) ───────
function factorialAnova(rows, factors) {
  const g = mean(rows.map((r) => r.y));
  const groupMeans = (keys) => { const gr = new Map(); for (const r of rows) { const k = keys.map((f) => r[f]).join('|'); if (!gr.has(k)) gr.set(k, []); gr.get(k).push(r.y); } return gr; };
  const ssGroup = (keys) => { if (!keys.length) return 0; let ss = 0; for (const v of groupMeans(keys).values()) ss += v.length * (mean(v) - g) ** 2; return ss; };
  const levels = Object.fromEntries(factors.map((f) => [f, new Set(rows.map((r) => r[f])).size]));
  const nBlocks = new Set(rows.map((r) => r.block)).size;
  const cells = factors.reduce((p, f) => p * levels[f], 1);
  const ssT = rows.reduce((s, r) => s + (r.y - g) ** 2, 0);
  const ssE = ssT - ssGroup(['block']) - ssGroup(factors);
  const dfE = (cells - 1) * (nBlocks - 1);
  const subsets = (arr) => arr.reduce((acc, x) => acc.concat(acc.map((s) => [...s, x])), [[]]).filter((s) => s.length > 0);
  const effects = subsets(factors).map((S) => {
    let ss = 0; for (const Tt of [[], ...subsets(S)]) ss += (-1) ** (S.length - Tt.length) * ssGroup(Tt);
    const df = S.reduce((p, f) => p * (levels[f] - 1), 1); const F = (ss / df) / (ssE / dfE);
    return { effect: S.join(' x '), df, dfE, F, p: fPValue(F, df, dfE) };
  });
  // Residuos del modelo aditivo bloque + celda: y - media de celda - media de bloque + media global.
  const cellM = new Map([...groupMeans(factors)].map(([k, v]) => [k, mean(v)]));
  const blockM = new Map([...groupMeans(['block'])].map(([k, v]) => [k, mean(v)]));
  const resid = rows.map((r) => r.y - cellM.get(factors.map((f) => r[f]).join('|')) - blockM.get(r.block) + g);
  // Brown-Forsythe: ANOVA de una vía sobre |y - mediana de su celda|.
  const byCell = groupMeans(factors); const meds = new Map([...byCell].map(([k, v]) => [k, median(v)]));
  const z = rows.map((r) => { const k = factors.map((f) => r[f]).join('|'); return { k, v: Math.abs(r.y - meds.get(k)) }; });
  const zg = mean(z.map((e) => e.v)); const zc = new Map(); for (const e of z) { if (!zc.has(e.k)) zc.set(e.k, []); zc.get(e.k).push(e.v); }
  let ssb = 0, ssw = 0; for (const v of zc.values()) { const m = mean(v); ssb += v.length * (m - zg) ** 2; ssw += v.reduce((s, x) => s + (x - m) ** 2, 0); }
  const k = zc.size, N = z.length; const Fbf = (ssb / (k - 1)) / (ssw / (N - k));
  // ANOVA por rangos alineados (ART; Wobbrock et al., 2011): para cada efecto, se suma al residuo la
  // estimación de ese efecto, se ordenan los valores alineados y se ajusta el mismo ANOVA sobre los rangos;
  // de ese ajuste solo se lee el efecto alineado.
  const meanOf = new Map(); const mOf = (keys, r) => { const id = keys.join('|'); if (!meanOf.has(id)) meanOf.set(id, new Map([...groupMeans(keys)].map(([kk, v]) => [kk, mean(v)]))); return keys.length ? meanOf.get(id).get(keys.map((f) => r[f]).join('|')) : g; };
  const art = subsets(factors).map((S) => {
    const aligned = rows.map((r, i) => { let eff = 0; for (const Tt of [[], ...subsets(S)]) eff += (-1) ** (S.length - Tt.length) * mOf(Tt, r); return { i, v: resid[i] + eff }; });
    const sorted = [...aligned].sort((a, b) => a.v - b.v); const rank = new Array(rows.length);
    for (let j = 0; j < sorted.length;) { let k2 = j; while (k2 + 1 < sorted.length && sorted[k2 + 1].v === sorted[j].v) k2++; for (let q = j; q <= k2; q++) rank[sorted[q].i] = (j + k2) / 2 + 1; j = k2 + 1; }
    const e = factorialAnovaEffects(rows.map((r, i) => ({ ...r, y: rank[i] })), factors).find((x) => x.effect === S.join(' x '));
    return e;
  });
  return { effects, art, sw: shapiroWilk(resid), bf: { F: Fbf, df1: k - 1, df2: N - k, p: fPValue(Fbf, k - 1, N - k) } };
}
// Solo los efectos (sin diagnósticos), para el ajuste sobre rangos.
function factorialAnovaEffects(rows, factors) {
  const g = mean(rows.map((r) => r.y));
  const ssGroup = (keys) => { if (!keys.length) return 0; const gr = new Map(); for (const r of rows) { const k = keys.map((f) => r[f]).join('|'); if (!gr.has(k)) gr.set(k, []); gr.get(k).push(r.y); } let ss = 0; for (const v of gr.values()) ss += v.length * (mean(v) - g) ** 2; return ss; };
  const levels = Object.fromEntries(factors.map((f) => [f, new Set(rows.map((r) => r[f])).size]));
  const nBlocks = new Set(rows.map((r) => r.block)).size; const cells = factors.reduce((p, f) => p * levels[f], 1);
  const ssE = rows.reduce((s, r) => s + (r.y - g) ** 2, 0) - ssGroup(['block']) - ssGroup(factors); const dfE = (cells - 1) * (nBlocks - 1);
  const subsets = (arr) => arr.reduce((acc, x) => acc.concat(acc.map((s) => [...s, x])), [[]]).filter((s) => s.length > 0);
  return subsets(factors).map((S) => {
    let ss = 0; for (const Tt of [[], ...subsets(S)]) ss += (-1) ** (S.length - Tt.length) * ssGroup(Tt);
    const df = S.reduce((p, f) => p * (levels[f] - 1), 1); const F = (ss / df) / (ssE / dfE);
    return { effect: S.join(' x '), df, dfE, F, p: fPValue(F, df, dfE) };
  });
}

function usedBlocks(perf, probes, runsPerBlock) {
  const complete = [...new Set(perf.map((r) => r.bloque))].filter((b) => perf.filter((r) => r.bloque === b).length === runsPerBlock);
  const valid = complete.filter((b) => { const m = probes.filter((p) => p.bloque === b).map((p) => parseFloat(p.lat_mediana_ms)); return Math.max(...m) / Math.min(...m) <= MAX_PROBE_RATIO; });
  const level = Object.fromEntries(valid.map((b) => [b, mean(probes.filter((p) => p.bloque === b).map((p) => parseFloat(p.lat_mediana_ms)))]));
  const ref = valid.map((b) => level[b]).sort((a, b) => a - b)[Math.floor(valid.length / 2)];
  return valid.filter((b) => level[b] / ref <= MAX_PROBE_RATIO && ref / level[b] <= MAX_PROBE_RATIO);
}

const out = [];
const fmt = (p) => (p < 0.001 ? p.toExponential(2) : p.toFixed(4));

// ── Fase 1: seis tratamientos, cinco configuraciones, tres variables ─────────
{
  const all = readCsv(path.join(R, 'rendimiento_v3.csv'));
  const blocks = usedBlocks(all, readCsv(path.join(R, 'rendimiento_v3_sondas.csv')), 30);
  const perf = all.filter((r) => blocks.includes(r.bloque));
  const configs = [...new Set(perf.map((r) => `${r.operacion}@${r.vus}`))].sort();
  const VARS = [['lat_mediana_ms', 'mediana'], ['lat_p95_ms', 'p95'], ['rps', 'rps']];
  const family = configs.length * 3 * VARS.length; // configuraciones x efectos x variables
  const alpha = 0.05 / family;
  console.log(`Fase 1: bloques ${blocks.join(', ')}; familia = ${family} pruebas; alfa por prueba = ${alpha.toExponential(2)}`);
  for (const c of configs) {
    const [op, vus] = c.split('@'); const sub = perf.filter((r) => r.operacion === op && r.vus === vus);
    for (const [col, label] of [...VARS, ['lat_mediana_ms', 'log_mediana']]) {
      const rows = sub.map((r) => ({ y: label.startsWith('log') ? Math.log(parseFloat(r[col])) : parseFloat(r[col]), block: r.bloque, authn: r.autenticacion, authz: r.autorizacion }));
      const res = factorialAnova(rows, ['authn', 'authz']);
      for (const e of res.effects) {
        out.push(['1', c, label, e.effect, e.df, e.dfE, e.F.toFixed(3), fmt(e.p), e.p < 0.01 ? 'si' : 'no', e.p < alpha ? 'si' : 'no']);
        console.log(`  ${c.padEnd(12)} ${label.padEnd(12)} ${e.effect.padEnd(14)} F=${e.F.toFixed(2).padStart(8)} p=${fmt(e.p).padStart(9)}  sig(0.01)=${e.p < 0.01 ? 'si' : 'no'}  sig(familia)=${e.p < alpha ? 'si' : 'no'}`);
      }
      if (!label.startsWith('log')) for (const e of res.art) { out.push(['1', c, label, 'ART ' + e.effect, e.df, e.dfE, e.F.toFixed(3), fmt(e.p), e.p < 0.01 ? 'si' : 'no', e.p < alpha ? 'si' : 'no']); console.log(`  ${c.padEnd(12)} ${label.padEnd(12)} ART ${e.effect.padEnd(10)} F=${e.F.toFixed(2).padStart(8)} p=${fmt(e.p).padStart(9)}  sig(0.01)=${e.p < 0.01 ? 'si' : 'no'}  sig(familia)=${e.p < alpha ? 'si' : 'no'}`); }
      out.push(['1', c, label, 'shapiro_wilk_residuos', '', '', res.sw.W.toFixed(4), fmt(res.sw.p), '', '']);
      out.push(['1', c, label, 'brown_forsythe', res.bf.df1, res.bf.df2, res.bf.F.toFixed(3), fmt(res.bf.p), '', '']);
      console.log(`  ${c.padEnd(12)} ${label.padEnd(12)} Shapiro-Wilk W=${res.sw.W.toFixed(3)} p=${fmt(res.sw.p)}; Brown-Forsythe F=${res.bf.F.toFixed(2)} p=${fmt(res.bf.p)}`);
    }
  }
}

// ── Fase 2: doce condiciones, lectura y escritura, latencia mediana ──────────
{
  // Igual que analyze-pep.js: usa rendimiento_pep_v3.csv (tres puntos de aplicación) si existe.
  const pepName = process.env.PEP_NAME || (fs.existsSync(path.join(R, 'rendimiento_pep_v3.csv')) ? 'rendimiento_pep_v3.csv' : 'rendimiento_pep_v2.csv');
  const all = readCsv(path.join(R, pepName));
  const nPeps = new Set(all.map((r) => r.punto_aplicacion)).size;
  const blocks = usedBlocks(all, readCsv(path.join(R, pepName.replace(/\.csv$/, '_sondas.csv'))), 12 * nPeps);
  const perf = all.filter((r) => blocks.includes(r.bloque));
  // Siete efectos por operación y, con tres puntos de aplicación, tres contrastes por pares por operación.
  const family = 2 * 7 + (nPeps > 2 ? 2 * 3 : 0); const alpha = 0.05 / family;
  console.log(`Fase 2: bloques ${blocks.join(', ')}; familia = ${family} pruebas; alfa por prueba = ${alpha.toExponential(2)}`);
  for (const op of ['read', 'write']) {
    for (const label of ['mediana', 'log_mediana']) {
      const rows = perf.filter((r) => r.operacion === op).map((r) => ({ y: label === 'mediana' ? parseFloat(r.lat_mediana_ms) : Math.log(parseFloat(r.lat_mediana_ms)), block: r.bloque, authn: r.autenticacion, authz: r.autorizacion, pep: r.punto_aplicacion }));
      const res = factorialAnova(rows, ['authn', 'authz', 'pep']);
      for (const e of res.effects) {
        out.push(['2', op, label, e.effect, e.df, e.dfE, e.F.toFixed(3), fmt(e.p), e.p < 0.05 ? 'si' : 'no', e.p < alpha ? 'si' : 'no']);
        console.log(`  ${op.padEnd(6)} ${label.padEnd(12)} ${e.effect.padEnd(22)} F=${e.F.toFixed(2).padStart(8)} p=${fmt(e.p).padStart(9)}  sig(0.05)=${e.p < 0.05 ? 'si' : 'no'}  sig(familia)=${e.p < alpha ? 'si' : 'no'}`);
      }
      if (label === 'mediana') for (const e of res.art) { out.push(['2', op, label, 'ART ' + e.effect, e.df, e.dfE, e.F.toFixed(3), fmt(e.p), e.p < 0.05 ? 'si' : 'no', e.p < alpha ? 'si' : 'no']); console.log(`  ${op.padEnd(6)} ${label.padEnd(12)} ART ${e.effect.padEnd(18)} F=${e.F.toFixed(2).padStart(8)} p=${fmt(e.p).padStart(9)}  sig(0.05)=${e.p < 0.05 ? 'si' : 'no'}  sig(familia)=${e.p < alpha ? 'si' : 'no'}`); }
      out.push(['2', op, label, 'shapiro_wilk_residuos', '', '', res.sw.W.toFixed(4), fmt(res.sw.p), '', '']);
      out.push(['2', op, label, 'brown_forsythe', res.bf.df1, res.bf.df2, res.bf.F.toFixed(3), fmt(res.bf.p), '', '']);
      console.log(`  ${op.padEnd(6)} ${label.padEnd(12)} Shapiro-Wilk W=${res.sw.W.toFixed(3)} p=${fmt(res.sw.p)}; Brown-Forsythe F=${res.bf.F.toFixed(2)} p=${fmt(res.bf.p)}`);
    }
  }
}

fs.writeFileSync(path.join(R, 'robustez.csv'), '﻿' + [['fase', 'condicion', 'variable', 'prueba', 'gl', 'gl_error', 'estadistico', 'p', 'sig_umbral_original', 'sig_familia_completa'].join(','), ...out.map((r) => r.join(','))].join('\n') + '\n', 'utf8');
console.log('Escrito resultados/robustez.csv');
