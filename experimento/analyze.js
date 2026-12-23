// Análisis de los resultados v2. Lee seguridad_v2.csv y rendimiento_v2.csv y genera:
//   resultados/resumen_seguridad.csv    tasa de bloqueo por tratamiento y escenario, con IC exacto del 95 %
//   resultados/resumen_rendimiento.csv  media y desviación entre bloques por tratamiento y configuración
//   resultados/anova_rendimiento.csv    ANOVA de dos factores con bloques (autenticación x autorización)
//   articulo/tablas/*.tex               filas de tablas compartidas por las versiones en inglés y español
// Uso: node experimento/analyze.js
const fs = require('fs');
const path = require('path');
const cfg = require('./config');

const R = cfg.RESULTS_DIR;
const TABLAS = path.join(cfg.ROOT, 'articulo', 'tablas');
// Al terminar, las tablas se copian también a la versión IEEE Access del artículo (articulo_ieee/tablas).
process.on('exit', () => {
  const destino = path.join(cfg.ROOT, 'articulo_ieee', 'tablas');
  if (!fs.existsSync(TABLAS) || !fs.existsSync(path.dirname(destino))) return;
  fs.mkdirSync(destino, { recursive: true });
  for (const f of fs.readdirSync(TABLAS)) fs.copyFileSync(path.join(TABLAS, f), path.join(destino, f));
});
const T = cfg.TREATMENTS.map((t) => t.id);

function readCsv(file) {
  const text = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').trim();
  const [head, ...lines] = text.split(/\r?\n/);
  const cols = head.split(',');
  return lines.map((l) => {
    const cells = []; let cur = ''; let q = false;
    for (let i = 0; i < l.length; i++) {
      const ch = l[i];
      if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true; else if (ch === ',') { cells.push(cur); cur = ''; } else cur += ch;
    }
    cells.push(cur);
    return Object.fromEntries(cols.map((c, i) => [c, cells[i]]));
  });
}
const writeCsv = (file, header, rows) => fs.writeFileSync(file, '﻿' + [header.join(','), ...rows.map((r) => r.join(','))].join('\n') + '\n', 'utf8');
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };

// ── Funciones estadísticas ──────────────────────────────────────────────────
function lgamma(x) {
  const c = [76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5];
  let y = x; let tmp = x + 5.5; tmp -= (x + 0.5) * Math.log(tmp); let ser = 1.000000000190015;
  for (const cj of c) ser += cj / ++y;
  return -tmp + Math.log(2.5066282746310005 * ser / x);
}
function betacf(a, b, x) {
  const FPMIN = 1e-300; let qab = a + b, qap = a + 1, qam = a - 1, c = 1, d = 1 - qab * x / qap;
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
function betaInv(p, a, b) { let lo = 0, hi = 1; for (let i = 0; i < 200; i++) { const mid = (lo + hi) / 2; if (ibeta(a, b, mid) < p) lo = mid; else hi = mid; } return (lo + hi) / 2; }
// Intervalo exacto de Clopper-Pearson para una proporción x/n.
function clopperPearson(x, n, alpha = 0.05) {
  return [x === 0 ? 0 : betaInv(alpha / 2, x, n - x + 1), x === n ? 1 : betaInv(1 - alpha / 2, x + 1, n - x)];
}

fs.mkdirSync(TABLAS, { recursive: true });

// ── Seguridad ───────────────────────────────────────────────────────────────
// seguridad_v2_extra.csv contiene los escenarios añadidos después (ESC-07 y ESC-08, sin credencial),
// ejecutados aparte con ONLY=... para no sobrescribir la suite completa.
const extraSec = path.join(R, 'seguridad_v2_extra.csv');
const sec = readCsv(path.join(R, 'seguridad_v2.csv')).concat(fs.existsSync(extraSec) ? readCsv(extraSec) : []);
const scenarios = [...new Set(sec.map((r) => r.escenario))].sort();
const secRows = []; const texSec = [];
for (const s of scenarios) {
  const cells = [];
  for (const t of T) {
    const rs = sec.filter((r) => r.escenario === s && r.tratamiento === t);
    const ok = rs.filter((r) => r.seguro === '1').length; const n = rs.length;
    const [lo, hi] = clopperPearson(ok, n);
    const lat = rs.map((r) => parseFloat(r.latencia_ms));
    secRows.push([t, rs[0].autenticacion, rs[0].autorizacion, s, rs[0].grupo, rs[0].vector_owasp, n, ok, (100 * ok / n).toFixed(1), (100 * lo).toFixed(1), (100 * hi).toFixed(1),
      [...new Set(rs.map((r) => r.http_obtenido))].join('/'), rs[0].http_esperado, mean(lat).toFixed(2)]);
    cells.push(`${ok}/${n}`);
  }
  texSec.push(`${s} & ${cells.join(' & ')} \\\\`);
}
writeCsv(path.join(R, 'resumen_seguridad.csv'),
  ['tratamiento', 'autenticacion', 'autorizacion', 'escenario', 'grupo', 'vector_owasp', 'n', 'seguros', 'tasa_pct', 'ic95_inf_pct', 'ic95_sup_pct', 'http_obtenido', 'http_esperado', 'latencia_media_ms'], secRows);
fs.writeFileSync(path.join(TABLAS, 'matriz_seguridad.tex'), texSec.join('\n') + '\n', 'utf8');
console.log(`Seguridad: ${sec.length} filas, ${scenarios.length} escenarios`);
console.log(`IC 95 % exacto para 0/30: [0, ${(100 * clopperPearson(0, 30)[1]).toFixed(1)}] %; para 30/30: [${(100 * clopperPearson(30, 30)[0]).toFixed(1)}, 100] %`);

// ── Rendimiento ─────────────────────────────────────────────────────────────
// PERF_NAME elige el archivo (por defecto rendimiento_v3.csv, la medición con sondas de referencia).
const PERF_NAME = process.env.PERF_NAME || 'rendimiento_v3.csv';
const perfFile = path.join(R, PERF_NAME);
if (!fs.existsSync(perfFile)) { console.log(`${PERF_NAME} aún no existe; se omite el análisis de rendimiento.`); process.exit(0); }
const probeFile = perfFile.replace(/\.csv$/, '_sondas.csv');
const allPerf = readCsv(perfFile);
let usedBlocks;
if (fs.existsSync(probeFile)) {
  // Regla fijada de antemano: se conserva un bloque completo si sus sondas difieren menos de un 30 % entre sí
  // y su nivel medio difiere menos de un 30 % de la mediana de los bloques válidos.
  const MAX_PROBE_RATIO = 1.3;
  const probes = readCsv(probeFile);
  const complete = [...new Set(allPerf.map((r) => r.bloque))].filter((b) => allPerf.filter((r) => r.bloque === b).length === 30);
  const valid = complete.filter((b) => {
    const m = probes.filter((p) => p.bloque === b).map((p) => parseFloat(p.lat_mediana_ms));
    const ratio = Math.max(...m) / Math.min(...m);
    console.log(`Bloque ${b}: sondas ${m.map((x) => x.toFixed(2)).join(', ')} ms; razón ${ratio.toFixed(2)} -> ${ratio <= MAX_PROBE_RATIO ? 'válido' : 'descartado'}`);
    return ratio <= MAX_PROBE_RATIO;
  });
  const level = Object.fromEntries(valid.map((b) => [b, mean(probes.filter((p) => p.bloque === b).map((p) => parseFloat(p.lat_mediana_ms)))]));
  const ref = valid.map((b) => level[b]).sort((a, b) => a - b)[Math.floor(valid.length / 2)];
  usedBlocks = valid.filter((b) => level[b] / ref <= MAX_PROBE_RATIO && ref / level[b] <= MAX_PROBE_RATIO);
} else {
  // rendimiento_v2.csv (sin sondas): los bloques 1 y 6 se excluyeron porque el equipo cambió de régimen de
  // rendimiento dentro de ellos (entre las ejecuciones 20 y 21, y entre la 162 y la 163).
  usedBlocks = [...new Set(allPerf.map((r) => r.bloque))].filter((b) => !['1', '6'].includes(b));
}
console.log(`Bloques usados (${PERF_NAME}): ${usedBlocks.join(', ')}`);
const perf = allPerf.filter((r) => usedBlocks.includes(r.bloque));
const blocks = [...new Set(perf.map((r) => r.bloque))];
const configs = [...new Set(perf.map((r) => `${r.operacion}@${r.vus}`))].sort();
const AUTHN = [...new Set(cfg.TREATMENTS.map((t) => t.authn))];
const AUTHZ = [...new Set(cfg.TREATMENTS.map((t) => t.authz))];
const METRICS = [['lat_mediana_ms', 'mediana'], ['lat_p95_ms', 'p95'], ['rps', 'rps']];
const sumRows = []; const anovaRows = []; const texPerf = []; const texRps = []; const texAnova = [];
const badChecks = perf.filter((r) => parseFloat(r.tasa_checks) < 1 || parseFloat(r.tasa_error) > 0).length;

for (const c of configs) {
  const [op, vus] = c.split('@');
  const sub = perf.filter((r) => r.operacion === op && r.vus === vus);
  if (sub.length !== T.length * blocks.length) { console.log(`Config ${c}: datos incompletos (${sub.length} filas); se omite.`); continue; }
  const texCells = [];
  for (const t of T) {
    const rs = sub.filter((r) => r.tratamiento === t);
    const med = rs.map((r) => parseFloat(r.lat_mediana_ms)); const p95 = rs.map((r) => parseFloat(r.lat_p95_ms)); const rps = rs.map((r) => parseFloat(r.rps));
    sumRows.push([op, vus, t, rs[0].autenticacion, rs[0].autorizacion, rs.length, mean(med).toFixed(3), sd(med).toFixed(3), mean(p95).toFixed(3), sd(p95).toFixed(3), mean(rps).toFixed(1), sd(rps).toFixed(1),
      rs.reduce((s, r) => s + parseInt(r.peticiones, 10), 0)]);
    texCells.push(`${mean(med).toFixed(2)} $\\pm$ ${sd(med).toFixed(2)}`);
  }
  texPerf.push(`\\op${op} & ${vus} & ${texCells.join(' & ')} \\\\`);
  texRps.push(`\\op${op} & ${vus} & ${T.map((t) => { const v = sub.filter((r) => r.tratamiento === t).map((r) => parseFloat(r.rps)); return `${mean(v).toFixed(0)} $\\pm$ ${sd(v).toFixed(0)}`; }).join(' & ')} \\\\`);
  for (const [col, name] of [['lat_mediana_ms', 'lat'], ['rps', 'rps']]) {
    const pts = T.map((t) => { const v = sub.filter((r) => r.tratamiento === t).map((r) => parseFloat(r[col])); return `(${t},${mean(v).toFixed(3)}) +- (0,${sd(v).toFixed(3)})`; }).join(' ');
    fs.writeFileSync(path.join(TABLAS, `fig_${op}${vus}_${name}.tex`), `\\addplot+[error bars/.cd, y dir=both, y explicit] coordinates {${pts}};\n`, 'utf8');
  }

  for (const [col, label] of METRICS) {
    const y = (a, b, k) => parseFloat(sub.find((r) => r.autenticacion === a && r.autorizacion === b && r.bloque === k)[col]);
    const all = []; for (const a of AUTHN) for (const b of AUTHZ) for (const k of blocks) all.push(y(a, b, k));
    const g = mean(all); const nA = AUTHN.length, nB = AUTHZ.length, nK = blocks.length;
    const mA = Object.fromEntries(AUTHN.map((a) => [a, mean(AUTHZ.flatMap((b) => blocks.map((k) => y(a, b, k))))]));
    const mB = Object.fromEntries(AUTHZ.map((b) => [b, mean(AUTHN.flatMap((a) => blocks.map((k) => y(a, b, k))))]));
    const mK = Object.fromEntries(blocks.map((k) => [k, mean(AUTHN.flatMap((a) => AUTHZ.map((b) => y(a, b, k))))]));
    const mAB = (a, b) => mean(blocks.map((k) => y(a, b, k)));
    const ssT = all.reduce((s, v) => s + (v - g) ** 2, 0);
    const ssA = nB * nK * AUTHN.reduce((s, a) => s + (mA[a] - g) ** 2, 0);
    const ssB = nA * nK * AUTHZ.reduce((s, b) => s + (mB[b] - g) ** 2, 0);
    const ssK = nA * nB * blocks.reduce((s, k) => s + (mK[k] - g) ** 2, 0);
    let ssAB = 0; for (const a of AUTHN) for (const b of AUTHZ) ssAB += nK * (mAB(a, b) - mA[a] - mB[b] + g) ** 2;
    const ssE = ssT - ssA - ssB - ssK - ssAB; const dfE = (nA * nB - 1) * (nK - 1); const msE = ssE / dfE;
    for (const [name, ss, df] of [['autenticacion', ssA, nA - 1], ['autorizacion', ssB, nB - 1], ['interaccion', ssAB, (nA - 1) * (nB - 1)], ['bloque', ssK, nK - 1]]) {
      const F = (ss / df) / msE;
      const p = fPValue(F, df, dfE);
      anovaRows.push([op, vus, label, name, df, dfE, ss.toFixed(4), F.toFixed(3), p.toExponential(3), (ss / (ss + ssE)).toFixed(3)]);
      if (name !== 'bloque' && label === 'mediana') {
        texAnova.push(`\\op${op} & ${vus} & \\src${name} & ${df}, ${dfE} & ${F.toFixed(2)} & ${p < 0.001 ? '$<$0.001' : p.toFixed(3)} & ${(ss / (ss + ssE)).toFixed(2)} \\\\`);
      }
    }
  }
}
writeCsv(path.join(R, 'resumen_rendimiento.csv'),
  ['operacion', 'vus', 'tratamiento', 'autenticacion', 'autorizacion', 'bloques', 'mediana_media_ms', 'mediana_de_ms', 'p95_media_ms', 'p95_de_ms', 'rps_media', 'rps_de', 'peticiones_totales'], sumRows);
writeCsv(path.join(R, 'anova_rendimiento.csv'),
  ['operacion', 'vus', 'metrica', 'fuente', 'gl', 'gl_error', 'suma_cuadrados', 'F', 'p', 'eta2_parcial'], anovaRows);
fs.writeFileSync(path.join(TABLAS, 'latencia_mediana.tex'), texPerf.join('\n') + '\n', 'utf8');
fs.writeFileSync(path.join(TABLAS, 'rps.tex'), texRps.join('\n') + '\n', 'utf8');
fs.writeFileSync(path.join(TABLAS, 'anova.tex'), texAnova.join('\n') + '\n', 'utf8');
console.log(`Rendimiento: ${perf.length} ejecuciones de k6, ${blocks.length} bloques, ${perf.reduce((s, r) => s + parseInt(r.peticiones, 10), 0)} peticiones medidas, ejecuciones con errores: ${badChecks}`);
