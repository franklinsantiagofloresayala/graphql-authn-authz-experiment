// Orquestador de las pruebas de carga: diseño en bloques aleatorizados.
// En cada bloque se recorren los 6 tratamientos en orden aleatorio y, dentro de cada uno,
// las configuraciones de carga. Cada ejecución de k6 produce una fila en rendimiento_v2.csv.
// Uso: node experimento/run-load.js [bloques=5] [duracion_s=15] [calentamiento_s=3]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { createRequire } = require('module');
const cfg = require('./config');

const { Client } = createRequire(path.join(cfg.ROOT, 'ms-data', 'package.json'))('pg');
const BLOCKS = parseInt(process.argv[2] || '5', 10);
const DURATION = parseInt(process.argv[3] || '15', 10);
const WARMUP = parseInt(process.argv[4] || '3', 10);
const K6 = process.env.K6_BIN || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'k6-portable', 'k6', 'k6.exe');
const OUT_CSV = path.join(cfg.RESULTS_DIR, process.env.OUT_NAME || 'rendimiento_v2.csv');
// Sondas de referencia (validación JWT directa en T3, 4 s): una antes de cada tratamiento y otra al cerrar
// el bloque. Permiten detectar cambios de régimen del equipo y descartar bloques con una regla fija.
const PROBE_CSV = OUT_CSV.replace(/\.csv$/, '_sondas.csv');

const CONFIGS = [
  { mode: 'read', vus: 1 }, { mode: 'read', vus: 10 }, { mode: 'read', vus: 50 },
  { mode: 'write', vus: 10 },
  { mode: 'validate', vus: 10 },
];

// Generador pseudoaleatorio con semilla fija: el orden de ejecución es reproducible.
let seed = parseInt(process.env.SEED || '20261209', 10);
// FIRST_BLOCK, FIRST_ORDER y APPEND permiten añadir bloques a un archivo existente
// (por ejemplo, para reponer un bloque descartado).
const FIRST_BLOCK = parseInt(process.env.FIRST_BLOCK || '1', 10);
const APPEND = process.env.APPEND === '1';
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const shuffle = (a) => { const b = [...a]; for (let i = b.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [b[i], b[j]] = [b[j], b[i]]; } return b; };

const HEADER = 'run_id,bloque,orden,tratamiento,autenticacion,autorizacion,operacion,vus,duracion_s,peticiones,rps,tasa_error,tasa_checks,lat_media_ms,lat_min_ms,lat_mediana_ms,lat_p90_ms,lat_p95_ms,lat_p99_ms,lat_max_ms';

(async () => {
  if (!fs.existsSync(K6)) throw new Error(`No se encontró k6 en ${K6} (defina K6_BIN)`);
  fs.mkdirSync(cfg.RESULTS_DIR, { recursive: true });
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  if (!APPEND) fs.writeFileSync(OUT_CSV, '﻿' + HEADER + '\n', 'utf8');
  if (!APPEND) fs.writeFileSync(PROBE_CSV, '﻿' + 'run_id,bloque,posicion,lat_mediana_ms,rps\n', 'utf8');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'k6-run-'));
  let probeN = 0;
  const probe = (b, pos) => {
    const out = path.join(tmp, `p-${++probeN}.json`);
    spawnSync(K6, ['run', '--quiet', '--no-usage-report', path.join(__dirname, 'k6', 'load.js')], {
      env: { ...process.env, MODE: 'validate', MECH: 'jwt', VUS: '10', DURATION: '4', WARMUP: '1',
        AUTH_URL: 'http://localhost:3103', DATA_URL: 'http://localhost:3203/graphql', OUT: out },
      encoding: 'utf8',
    });
    if (!fs.existsSync(out)) throw new Error('La sonda de referencia falló');
    const s = JSON.parse(fs.readFileSync(out, 'utf8'));
    fs.appendFileSync(PROBE_CSV, [runId, b, pos, s.med.toFixed(3), (s.reqs / 4).toFixed(3)].join(',') + '\n', 'utf8');
    console.log(`[${new Date().toLocaleTimeString()}] B${b} sonda ${pos}: med=${s.med.toFixed(3)} ms`);
  };
  const db = new Client(cfg.DB);
  await db.connect();
  let order = parseInt(process.env.FIRST_ORDER || '0', 10);
  const f = (x) => (typeof x === 'number' ? x.toFixed(3) : '');
  // Borra las órdenes de prueba (UUID de 36 caracteres; las de Olist tienen 32). Estas órdenes no tienen
  // filas hijas, así que se omiten las comprobaciones de llave foránea, que requieren recorrer order_reviews.
  const cleanup = async () => {
    await db.query('BEGIN');
    await db.query('SET LOCAL session_replication_role = replica');
    const del = await db.query("DELETE FROM orders WHERE length(order_id) = 36 AND order_status = 'created'");
    await db.query('COMMIT');
    await db.query('VACUUM ANALYZE orders');
    return del.rowCount;
  };

  try {
    for (let b = FIRST_BLOCK; b < FIRST_BLOCK + BLOCKS; b++) {
      let pos = 0;
      for (const t of shuffle(cfg.TREATMENTS)) {
        probe(b, pos++);
        for (const c of shuffle(CONFIGS)) {
          order++;
          const out = path.join(tmp, `s-${order}.json`);
          const r = spawnSync(K6, ['run', '--quiet', '--no-usage-report', path.join(__dirname, 'k6', 'load.js')], {
            env: { ...process.env, MODE: c.mode, MECH: t.mech, VUS: String(c.vus), DURATION: String(DURATION), WARMUP: String(WARMUP),
              DATA_URL: `http://localhost:${t.dataPort}/graphql`, AUTH_URL: `http://localhost:${t.authPort}`, OUT: out },
            encoding: 'utf8',
          });
          if (!fs.existsSync(out)) throw new Error(`k6 falló (${t.id} ${c.mode} ${c.vus}): ${r.stderr || r.stdout}`);
          const s = JSON.parse(fs.readFileSync(out, 'utf8'));
          const row = [runId, b, order, t.id, t.authn, t.authz, c.mode, c.vus, DURATION, s.reqs, f(s.reqs / DURATION), f(s.failed_rate), f(s.checks_rate),
            f(s.avg), f(s.min), f(s.med), f(s.p90), f(s.p95), f(s.p99), f(s.max)];
          fs.appendFileSync(OUT_CSV, row.join(',') + '\n', 'utf8');
          console.log(`[${new Date().toLocaleTimeString()}] B${b} #${order} ${t.id} ${c.mode.padEnd(8)} vus=${String(c.vus).padStart(2)} rps=${f(s.reqs / DURATION)} med=${f(s.med)} p95=${f(s.p95)} checks=${f(s.checks_rate)}`);
          // Tras cada ejecución de escritura se restablece la tabla, para que todas partan del mismo estado.
          if (c.mode === 'write') await cleanup();
        }
      }
      probe(b, pos);
      console.log(`Bloque ${b} terminado.`);
    }
  } finally {
    await cleanup().catch(() => {});
    await db.end();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`Listo -> ${OUT_CSV}`);
})().catch((e) => { console.error(e); process.exit(1); });
