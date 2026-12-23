// Análisis de la comparación entre puntos de aplicación de la política (middleware frente a resolutor).
// Lee seguridad_v2.csv, seguridad_v2_resolutor.csv, rendimiento_pep.csv y rendimiento_pep_sondas.csv.
// Genera resumen_pep.csv, anova_pep.csv y las tablas LaTeX correspondientes en articulo/tablas/.
// Uso: node experimento/analyze-pep.js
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
// Un bloque se considera homogéneo si la mayor mediana de sus sondas no supera en más de un 30 % a la menor.
const MAX_PROBE_RATIO = 1.3;

function readCsv(file) {
  const [head, ...lines] = fs.readFileSync(file, 'utf8').replace(/^﻿/, '').trim().split(/\r?\n/);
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

// ANOVA factorial equilibrado con bloques. rows: [{y, block, <factor>: nivel, ...}].
function factorialAnova(rows, factors) {
  const g = mean(rows.map((r) => r.y));
  const ssGroup = (keys) => {
    if (keys.length === 0) return 0;
    const groups = new Map();
    for (const r of rows) { const k = keys.map((f) => r[f]).join('|'); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r.y); }
    let ss = 0; for (const v of groups.values()) ss += v.length * (mean(v) - g) ** 2; return ss;
  };
  const levels = Object.fromEntries(factors.map((f) => [f, new Set(rows.map((r) => r[f])).size]));
  const nBlocks = new Set(rows.map((r) => r.block)).size;
  const cells = factors.reduce((p, f) => p * levels[f], 1);
  const ssT = rows.reduce((s, r) => s + (r.y - g) ** 2, 0);
  const ssE = ssT - ssGroup(['block']) - ssGroup(factors);
  const dfE = (cells - 1) * (nBlocks - 1);
  const subsets = (arr) => arr.reduce((acc, x) => acc.concat(acc.map((s) => [...s, x])), [[]]).filter((s) => s.length > 0);
  return subsets(factors).map((S) => {
    // Suma de cuadrados del efecto por inclusión-exclusión sobre las sumas de cuadrados de los subgrupos.
    let ss = 0; for (const Tt of [[], ...subsets(S)]) ss += (-1) ** (S.length - Tt.length) * ssGroup(Tt);
    const df = S.reduce((p, f) => p * (levels[f] - 1), 1); const F = (ss / df) / (ssE / dfE);
    return { effect: S.join(' x '), df, dfE, ss, F, p: fPValue(F, df, dfE), eta: ss / (ss + ssE) };
  });
}

fs.mkdirSync(TABLAS, { recursive: true });

// ── Seguridad: middleware frente a resolutor ────────────────────────────────
// Los escenarios ESC-07 y ESC-08 (sin credencial) se ejecutaron aparte y están en seguridad_v2_extra*.csv.
const withExtra = (base) => {
  const extra = path.join(R, base.replace('seguridad_v2', 'seguridad_v2_extra'));
  return readCsv(path.join(R, base)).concat(fs.existsSync(extra) ? readCsv(extra) : []);
};
const secM = withExtra('seguridad_v2.csv');
const secR = withExtra('seguridad_v2_resolutor.csv');
// Tercer nivel, evaluado solo en seguridad: control previo a la ejecución sobre el árbol sintáctico
// (AUTHZ_ENFORCEMENT=ast). Cuando sus métricas coinciden con las del resolutor en una fila, se
// publica una sola fila conjunta (\pepresolutorast); si alguna difiere, se publican filas separadas.
const astFile = path.join(R, 'seguridad_v2_ast.csv');
const secA = fs.existsSync(astFile) ? readCsv(astFile) : null;
const pepRows = (label, set) => {
  const res = T.map((t) => rate(secR, set, t));
  const ast = secA ? T.map((t) => rate(secA, set, t)) : null;
  if (!ast) return [` & \\pepresolutor & ${res.join(' & ')} \\\\`];
  if (ast.join() === res.join()) return [` & \\pepresolutorast & ${res.join(' & ')} \\\\`];
  return [` & \\pepresolutor & ${res.join(' & ')} \\\\`, ` & \\pepast & ${ast.join(' & ')} \\\\`];
};
const scenarios = [...new Set(secR.map((r) => r.escenario))].sort();
const count = (rows, s, t) => { const rs = rows.filter((r) => r.escenario === s && r.tratamiento === t); return `${rs.filter((r) => r.seguro === '1').length}/${rs.length}`; };
fs.writeFileSync(path.join(TABLAS, 'matriz_seguridad_resolutor.tex'), scenarios.map((s) => `${s} & ${T.map((t) => count(secR, s, t)).join(' & ')} \\\\`).join('\n') + '\n', 'utf8');
// GQL-05 (lote de operaciones) no se cuenta como BOLA: el servidor lo rechaza con 400 antes de que
// intervenga la politica de autorizacion, asi que se agrupa con la configuracion del servidor.
const BOLA = ['ESC-03', 'GQL-01', 'GQL-02', 'GQL-03', 'GQL-04', 'GQL-06', 'GQL-07'];
const SERVIDOR = ['GQL-05', 'GQL-10', 'GQL-11'];
// Las métricas se expresan como escenarios superados sobre escenarios evaluados: los resultados son
// deterministas (cada escenario da 0/30 o 30/30), así que las repeticiones solo verifican la estabilidad.
const rate = (rows, set, t) => {
  let passed = 0;
  for (const s of set) {
    const rs = rows.filter((r) => r.escenario === s && r.tratamiento === t); const ok = rs.filter((r) => r.seguro === '1').length;
    if (rs.length === 0 || (ok !== 0 && ok !== rs.length)) throw new Error(`Resultado no determinista o ausente en ${s}/${t}: ${ok}/${rs.length}`);
    if (ok === rs.length) passed++;
  }
  return `${passed}/${set.length}`;
};
const metricRows = [
  ['\\metbola', BOLA], ['\\metauth', ['ESC-04', 'ESC-05', 'ESC-06', 'ESC-07', 'ESC-08']], ['\\metbfla', ['GQL-08', 'GQL-09']], ['\\metintro', SERVIDOR],
].flatMap(([label, set]) => [
  `${label} & \\pepmiddleware & ${T.map((t) => rate(secM, set, t)).join(' & ')} \\\\`,
  ...pepRows(label, set),
]);
fs.writeFileSync(path.join(TABLAS, 'metricas_pep.tex'), metricRows.join('\n') + '\n', 'utf8');

// Tabla de capacidades de seguridad: agrupa los escenarios por la capacidad de prevención que
// demuestran (acceso no autorizado, escalada horizontal y vertical de privilegios) y por punto de
// aplicación. Las etiquetas son macros definidas en cada versión del artículo.
const CAPACIDADES = [
  ['\\capacceso', [['\\subsincred', ['ESC-07', 'ESC-08']], ['\\subcredinv', ['ESC-04', 'ESC-05', 'ESC-06']]]],
  ['\\caphoriz', [['\\subcanon', ['ESC-03', 'GQL-06']], ['\\subvariantes', ['GQL-01', 'GQL-02', 'GQL-03', 'GQL-04', 'GQL-07']]]],
  ['\\capvert', [['\\subdirecta', ['GQL-08']], ['\\subcomentario', ['GQL-09']]]],
  ['\\capserv', [['\\sublote', ['GQL-05']], ['\\subintro', ['GQL-10', 'GQL-11']]]],
];
const capRows = [];
CAPACIDADES.forEach(([cap, subs], i) => {
  if (i > 0) capRows.push('\\midrule');
  capRows.push(`\\multicolumn{8}{l}{\\textbf{${cap}}} \\\\`);
  for (const [sub, set] of subs) {
    capRows.push(`\\quad ${sub} & \\pepmiddleware & ${T.map((t) => rate(secM, set, t)).join(' & ')} \\\\`);
    capRows.push(...pepRows(sub, set));
  }
});
fs.writeFileSync(path.join(TABLAS, 'capacidades.tex'), capRows.join('\n') + '\n', 'utf8');
if (secA) {
  const diff = scenarios.flatMap((s) => T.filter((t) => count(secA, s, t) !== count(secR, s, t)).map((t) => `${s}/${t}`));
  console.log(`Seguridad AST frente a resolutor: ${diff.length ? 'difieren ' + diff.join(', ') : 'idénticos en los ' + scenarios.length * T.length + ' pares'}`);
}
console.log('Seguridad (resolutor), escenarios no seguros por tratamiento:');
for (const t of T) console.log(`  ${t}: ${scenarios.filter((s) => !count(secR, s, t).startsWith('30/')).join(', ') || 'ninguno'}`);

// ── Rendimiento: middleware frente a resolutor ──────────────────────────────
// PEP_NAME elige el archivo. Por defecto, rendimiento_pep_v3.csv (middleware, resolutor y AST en la misma sesión)
// si existe; si no, rendimiento_pep_v2.csv (middleware y resolutor, 8 bloques).
const PEP_NAME = process.env.PEP_NAME || (fs.existsSync(path.join(R, 'rendimiento_pep_v3.csv')) ? 'rendimiento_pep_v3.csv' : 'rendimiento_pep_v2.csv');
const perfFile = path.join(R, PEP_NAME);
if (!fs.existsSync(perfFile)) { console.log(`${PEP_NAME} aún no existe.`); process.exit(0); }
const probes = readCsv(perfFile.replace(/\.csv$/, '_sondas.csv'));
const allPerf = readCsv(perfFile);
const PEPS = ['middleware', 'resolutor', 'ast'].filter((p) => allPerf.some((r) => r.punto_aplicacion === p));
const RUNS_PER_BLOCK = T.length * PEPS.length * 2;
const complete = [...new Set(allPerf.map((r) => r.bloque))].filter((b) => allPerf.filter((r) => r.bloque === b).length === RUNS_PER_BLOCK);
const valid = complete.filter((b) => {
  const m = probes.filter((p) => p.bloque === b).map((p) => parseFloat(p.lat_mediana_ms));
  const ratio = Math.max(...m) / Math.min(...m);
  console.log(`Bloque ${b}: sondas ${m.map((x) => x.toFixed(2)).join(', ')} ms; razón ${ratio.toFixed(2)} -> ${ratio <= MAX_PROBE_RATIO ? 'válido' : 'descartado'}`);
  return ratio <= MAX_PROBE_RATIO;
});
// Además, todos los bloques válidos deben estar en el mismo régimen: se conserva el grupo mayoritario.
const blockLevel = Object.fromEntries(valid.map((b) => [b, mean(probes.filter((p) => p.bloque === b).map((p) => parseFloat(p.lat_mediana_ms)))]));
const ref = valid.map((b) => blockLevel[b]).sort((a, b) => a - b)[Math.floor(valid.length / 2)];
const used = valid.filter((b) => blockLevel[b] / ref <= MAX_PROBE_RATIO && ref / blockLevel[b] <= MAX_PROBE_RATIO);
console.log(`Bloques usados: ${used.join(', ')} (de ${complete.length} completos)`);
const perf = allPerf.filter((r) => used.includes(r.bloque));

// Porcentaje redondeado, sin "-0" y con el signo menos tipográfico.
const pct = (x) => { const r = Math.round(x); return r < 0 ? `$-$${-r}\\%` : `${r}\\%`; };
const sumRows = []; const anovaRows = []; const pairRows = []; const texLat = []; const texAnova = [];
for (const op of ['read', 'write']) {
  const tex = [];
  for (const pep of PEPS) {
    const cells = T.map((t) => { const v = perf.filter((r) => r.operacion === op && r.punto_aplicacion === pep && r.tratamiento === t).map((r) => parseFloat(r.lat_mediana_ms)); const q = perf.filter((r) => r.operacion === op && r.punto_aplicacion === pep && r.tratamiento === t).map((r) => parseFloat(r.rps));
      sumRows.push([op, pep, t, v.length, mean(v).toFixed(3), sd(v).toFixed(3), mean(q).toFixed(1), sd(q).toFixed(1)]); return `${mean(v).toFixed(2)} $\\pm$ ${sd(v).toFixed(2)}`; });
    tex.push(`${pep === 'middleware' ? `\\op${op}` : ''} & \\pep${pep} & ${cells.join(' & ')} \\\\`);
  }
  const m = (pep, t) => mean(perf.filter((r) => r.operacion === op && r.punto_aplicacion === pep && r.tratamiento === t).map((r) => parseFloat(r.lat_mediana_ms)));
  // Aumento relativo de cada punto de aplicación respecto del middleware. Con un solo punto adicional se
  // conserva la etiqueta original (\\pepaumento); con dos, se indica a cuál corresponde cada fila.
  for (const pep of PEPS.filter((p) => p !== 'middleware')) {
    const label = PEPS.length > 2 ? `\\pepaumento{} (\\pep${pep})` : '\\pepaumento';
    tex.push(` & ${label} & ${T.map((t) => `${pct(100 * (m(pep, t) / m('middleware', t) - 1))}`).join(' & ')} \\\\`);
  }
  if (texLat.length) texLat.push('\\midrule');
  texLat.push(...tex);
  // Contrastes por pares de puntos de aplicación (mismo ANOVA con bloques, restringido a dos niveles).
  for (let i = 0; i < PEPS.length; i++) for (let j = i + 1; j < PEPS.length; j++) {
    if (PEPS.length < 3) break;
    const sub = perf.filter((r) => r.operacion === op && [PEPS[i], PEPS[j]].includes(r.punto_aplicacion)).map((r) => ({ y: parseFloat(r.lat_mediana_ms), block: r.bloque, authn: r.autenticacion, authz: r.autorizacion, pep: r.punto_aplicacion }));
    const e = factorialAnova(sub, ['authn', 'authz', 'pep']).find((x) => x.effect === 'pep');
    const meanOf = (p) => mean(sub.filter((r) => r.pep === p).map((r) => r.y));
    pairRows.push([op, `${PEPS[i]} vs ${PEPS[j]}`, meanOf(PEPS[i]).toFixed(3), meanOf(PEPS[j]).toFixed(3), (100 * (meanOf(PEPS[j]) / meanOf(PEPS[i]) - 1)).toFixed(1), e.df, e.dfE, e.F.toFixed(3), e.p.toExponential(3), e.eta.toFixed(3)]);
  }
  const rows = perf.filter((r) => r.operacion === op).map((r) => ({ y: parseFloat(r.lat_mediana_ms), block: r.bloque, authn: r.autenticacion, authz: r.autorizacion, pep: r.punto_aplicacion }));
  for (const e of factorialAnova(rows, ['authn', 'authz', 'pep'])) {
    anovaRows.push([op, e.effect, e.df, e.dfE, e.ss.toFixed(4), e.F.toFixed(3), e.p.toExponential(3), e.eta.toFixed(3)]);
    const name = { authn: '\\srcautenticacion', authz: '\\srcautorizacion', pep: '\\srcpep', 'authn x pep': '\\srcautenticacion{} $\\times$ \\srcpep', 'authz x pep': '\\srcautorizacion{} $\\times$ \\srcpep' }[e.effect];
    if (name) texAnova.push(`\\op${op} & ${name} & ${e.df}, ${e.dfE} & ${e.F.toFixed(2)} & ${e.p < 0.001 ? '$<$0.001' : e.p.toFixed(3)} & ${e.eta.toFixed(2)} \\\\`);
  }
}
writeCsv(path.join(R, 'resumen_pep.csv'), ['operacion', 'punto_aplicacion', 'tratamiento', 'bloques', 'mediana_media_ms', 'mediana_de_ms', 'rps_media', 'rps_de'], sumRows);
writeCsv(path.join(R, 'anova_pep.csv'), ['operacion', 'efecto', 'gl', 'gl_error', 'suma_cuadrados', 'F', 'p', 'eta2_parcial'], anovaRows);
fs.writeFileSync(path.join(TABLAS, 'latencia_pep.tex'), texLat.join('\n') + '\n', 'utf8');
if (pairRows.length) writeCsv(path.join(R, 'anova_pep_pares.csv'), ['operacion', 'contraste', 'media_1_ms', 'media_2_ms', 'aumento_pct', 'gl', 'gl_error', 'F', 'p', 'eta2_parcial'], pairRows);
fs.writeFileSync(path.join(TABLAS, 'anova_pep.tex'), texAnova.join('\n') + '\n', 'utf8');
console.log(`Rendimiento PEP: ${perf.length} ejecuciones en ${used.length} bloques, ${perf.reduce((s, r) => s + parseInt(r.peticiones, 10), 0)} peticiones, con errores: ${perf.filter((r) => parseFloat(r.tasa_checks) < 1).length}`);
console.log(sumRows.map((r) => r.join('  ')).join('\n'));
console.log(anovaRows.map((r) => r.join('  ')).join('\n'));
if (pairRows.length) console.log('Contrastes por pares:\n' + pairRows.map((r) => r.join('  ')).join('\n'));
