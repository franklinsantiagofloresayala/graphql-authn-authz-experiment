// Costo de mover el punto de aplicación de la política: compara, en la misma sesión, las instancias de
// ms-data que autorizan en el middleware (puertos 320x) con las que autorizan en el resolutor (330x).
// Diseño en bloques aleatorizados: 6 tratamientos x 2 puntos de aplicación x 2 operaciones por bloque.
// Cada bloque intercala sondas de referencia (validación JWT directa en T3) para detectar cambios de
// régimen del equipo; analyze.js descarta los bloques cuyas sondas difieren entre sí.
// PEPS elige los puntos de aplicación (por defecto middleware,resolutor). Con PEPS=middleware,resolutor,ast se
// añaden las instancias que autorizan antes de ejecutar sobre el árbol sintáctico (puertos 340x).
// Uso: node experimento/run-load-pep.js [bloques=6] [duracion_s=10] [calentamiento_s=2]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createRequire } = require('module');
const cfg = require('./config');

const { Client } = createRequire(path.join(cfg.ROOT, 'ms-data', 'package.json'))('pg');
const BLOCKS = parseInt(process.argv[2] || '6', 10);
const DURATION = parseInt(process.argv[3] || '10', 10);
const WARMUP = parseInt(process.argv[4] || '2', 10);
const K6 = process.env.K6_BIN || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'k6-portable', 'k6', 'k6.exe');
const OUT_CSV = path.join(cfg.RESULTS_DIR, process.env.OUT_NAME || 'rendimiento_pep.csv');
const PROBE_CSV = OUT_CSV.replace(/\.csv$/, '_sondas.csv');

let seed = parseInt(process.env.SEED || '20261210', 10);
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const shuffle = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };
const f = (x) => (typeof x === 'number' ? x.toFixed(3) : '');

const PEPS = (process.env.PEPS || 'middleware,resolutor').split(',').map((x) => x.trim());
const PORT_OFFSET = { middleware: 0, resolutor: 100, ast: 200 };
for (const p of PEPS) if (!(p in PORT_OFFSET)) throw new Error(`Punto de aplicación desconocido: ${p}`);
const CONDITIONS = [];
for (const t of cfg.TREATMENTS) for (const pep of PEPS) for (const mode of ['read', 'write']) CONDITIONS.push({ t, pep, mode });

(async () => {
  if (!fs.existsSync(K6)) throw new Error(`No se encontró k6 en ${K6} (defina K6_BIN)`);
  fs.mkdirSync(cfg.RESULTS_DIR, { recursive: true });
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  fs.writeFileSync(OUT_CSV, '﻿' + 'run_id,bloque,orden,tratamiento,autenticacion,autorizacion,punto_aplicacion,operacion,vus,duracion_s,peticiones,rps,tasa_error,tasa_checks,lat_media_ms,lat_mediana_ms,lat_p95_ms,lat_p99_ms\n', 'utf8');
  fs.writeFileSync(PROBE_CSV, '﻿' + 'run_id,bloque,posicion,lat_mediana_ms,rps\n', 'utf8');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'k6-pep-'));
  const db = new Client(cfg.DB);
  await db.connect();
  let n = 0;

  const k6 = (env, duration, warmup) => {
    const out = path.join(tmp, `s-${++n}.json`);
    const r = spawnSync(K6, ['run', '--quiet', '--no-usage-report', path.join(__dirname, 'k6', 'load.js')], {
      env: { ...process.env, ...env, VUS: '10', DURATION: String(duration), WARMUP: String(warmup), OUT: out }, encoding: 'utf8',
    });
    if (!fs.existsSync(out)) throw new Error(`k6 falló: ${r.stderr || r.stdout}`);
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  };
  const probe = (b, pos) => {
    const s = k6({ MODE: 'validate', MECH: 'jwt', AUTH_URL: 'http://localhost:3103', DATA_URL: 'http://localhost:3203/graphql' }, 4, 1);
    fs.appendFileSync(PROBE_CSV, [runId, b, pos, f(s.med), f(s.reqs / 4)].join(',') + '\n', 'utf8');
    console.log(`[${new Date().toLocaleTimeString()}] B${b} sonda ${pos}: med=${f(s.med)} ms`);
  };
  const cleanup = async () => {
    await db.query('BEGIN');
    await db.query('SET LOCAL session_replication_role = replica');
    await db.query("DELETE FROM orders WHERE length(order_id) = 36 AND order_status = 'created'");
    await db.query('COMMIT');
    await db.query('VACUUM ANALYZE orders');
  };

  try {
    let order = 0;
    for (let b = 1; b <= BLOCKS; b++) {
      const seq = shuffle(CONDITIONS);
      for (let i = 0; i < seq.length; i++) {
        if (i % 6 === 0) probe(b, i / 6);
        const { t, pep, mode } = seq[i];
        const port = t.dataPort + PORT_OFFSET[pep];
        const s = k6({ MODE: mode, MECH: t.mech, DATA_URL: `http://localhost:${port}/graphql`, AUTH_URL: `http://localhost:${t.authPort}` }, DURATION, WARMUP);
        order++;
        fs.appendFileSync(OUT_CSV, [runId, b, order, t.id, t.authn, t.authz, pep, mode, 10, DURATION, s.reqs, f(s.reqs / DURATION), f(s.failed_rate), f(s.checks_rate), f(s.avg), f(s.med), f(s.p95), f(s.p99)].join(',') + '\n', 'utf8');
        console.log(`[${new Date().toLocaleTimeString()}] B${b} #${order} ${t.id} ${pep.padEnd(10)} ${mode.padEnd(5)} rps=${f(s.reqs / DURATION)} med=${f(s.med)} checks=${f(s.checks_rate)}`);
        if (mode === 'write') await cleanup();
      }
      probe(b, seq.length / 6);
      console.log(`Bloque ${b} terminado.`);
    }
  } finally {
    await cleanup().catch(() => {});
    await db.end();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`Listo -> ${OUT_CSV}`);
})().catch((e) => { console.error(e); process.exit(1); });
