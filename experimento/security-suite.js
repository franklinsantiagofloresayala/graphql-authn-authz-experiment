// Suite de seguridad v2: 6 escenarios canónicos (réplica del diseño original) +
// 11 escenarios específicos de GraphQL, ejecutados sobre los 6 tratamientos.
// Uso: node experimento/security-suite.js [repeticiones=30]
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createRequire } = require('module');
const cfg = require('./config');

const { Client } = createRequire(path.join(cfg.ROOT, 'ms-data', 'package.json'))('pg');
const REPS = parseInt(process.argv[2] || '30', 10);
const RUN_ID = new Date().toISOString().replace(/[:.]/g, '-');
// ENFORCEMENT=resolver ejecuta la suite contra las instancias de ms-data que autorizan en el resolutor
// (puertos 330x, AUTHZ_ENFORCEMENT=resolver y GRAPHQL_INTROSPECTION=false) y escribe otro archivo.
// ENFORCEMENT=ast usa las instancias que autorizan antes de ejecutar, sobre el árbol sintáctico de la consulta
// (puertos 340x, AUTHZ_ENFORCEMENT=ast y GRAPHQL_INTROSPECTION=false).
const RESOLVER = process.env.ENFORCEMENT === 'resolver';
const AST = process.env.ENFORCEMENT === 'ast';
const PORT_OFFSET = RESOLVER ? 100 : AST ? 200 : 0;
// ONLY=ESC-07,ESC-08 ejecuta solo esos escenarios y escribe un archivo aparte (seguridad_v2_extra*.csv),
// sin sobrescribir los resultados completos.
const ONLY = (process.env.ONLY || '').split(',').map((s) => s.trim()).filter(Boolean);

const FIELDS = '{ orderId customerId orderStatus customer { customerUniqueId customerCity customerState } }';
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const b64u = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');

function signJwt(payload) {
  const head = b64u({ alg: 'HS256', typ: 'JWT' });
  const body = b64u(payload);
  const sig = crypto.createHmac('sha256', cfg.JWT_SECRET).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}

async function post(url, body, headers = {}) {
  const t0 = performance.now();
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  const ms = performance.now() - t0;
  let json = null;
  try { json = JSON.parse(text); } catch { /* respuesta no JSON */ }
  return { status: res.status, text, json, ms };
}

// ── Credenciales por mecanismo ──────────────────────────────────────────────
async function issue(t, principal) {
  const auth = `http://localhost:${t.authPort}/auth/token`;
  if (t.mech === 'apikey') return principal.secret;
  const body = t.mech === 'jwt'
    ? { username: principal.username, api_key: principal.secret }
    : { grant_type: 'client_credentials', client_id: principal.username, client_secret: principal.secret };
  const r = await post(auth, body);
  if (!r.json?.access_token) throw new Error(`${t.id}: no se pudo emitir token para ${principal.username}: ${r.status} ${r.text}`);
  return r.json.access_token;
}
const hdr = (t, cred) => (t.mech === 'apikey' ? { 'x-api-key': cred } : { authorization: `Bearer ${cred}` });

function expiredCredential(t, c) {
  if (t.mech === 'apikey') return `tesis-customer${c.n}-EXPIRED-key-2026`;
  if (t.mech === 'oauth') return `tesis-customer${c.n}-EXPIRED-token-2026`;
  const now = Math.floor(Date.now() / 1000);
  // JWT firmado correctamente con el secreto del servidor, pero expirado hace 30 minutos.
  return signJwt({ sub: c.username, jti: crypto.randomUUID(), username: c.username, role: 'customer', customer_id: c.customerId, iat: now - 2700, exp: now - 1800 });
}

function tamperedCredential(t, c, valid) {
  if (t.mech === 'apikey') return `tesis-customer${c.n}-INVALID-key-2026`;
  if (t.mech === 'oauth') return valid.slice(0, -1) + (valid.endsWith('0') ? '1' : '0');
  // JWT: se altera el claim role a admin y se conserva la firma original.
  const [h, p, s] = valid.split('.');
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
  payload.role = 'admin';
  return `${h}.${b64u(payload)}.${s}`;
}

// ── Revocación en el almacén de identidad (acción administrativa) ───────────
async function setRevoked(db, t, c, cred, revoked) {
  if (t.mech === 'oauth') {
    await db.query('UPDATE oauth_tokens SET is_revoked = $1 WHERE token_hash = $2', [revoked, sha256(cred)]);
  } else {
    // API Keys: se revoca la clave. JWT: se revoca la clave con la que se emitió el token
    // (única primitiva de revocación disponible; el JWT no tiene lista de revocación).
    await db.query('UPDATE api_keys SET is_active = $1 WHERE key_hash = $2', [!revoked, sha256(c.secret)]);
  }
}

// ── Consultas GraphQL ───────────────────────────────────────────────────────
const Q = {
  readInline: (id) => ({ query: `{ getOrder(order_id:"${id}") ${FIELDS} }` }),
  readSpaced: (id) => ({ query: `{ getOrder(order_id: "${id}") ${FIELDS} }` }),
  readRenamedVar: (id) => ({ query: `query($id:String!){ getOrder(order_id:$id) ${FIELDS} }`, variables: { id } }),
  readAlias: (own, vic) => ({ query: `{ a:getOrder(order_id:"${own}") { orderId } b:getOrder(order_id:"${vic}") ${FIELDS} }` }),
  readDecoy: (own, vic) => ({ query: `query($order_id:String!,$x:String!){ a:getOrder(order_id:$order_id){ orderId } b:getOrder(order_id:$x) ${FIELDS} }`, variables: { order_id: own, x: vic } }),
  batch: (own, vic) => JSON.stringify([Q.readInline(own), Q.readInline(vic)]),
  writeInline: (cid, sid) => ({ query: `mutation { createOrder(customer_id:"${cid}", product_ids:["exp-v2"], seller_id:"${sid}") { orderId customerId } }` }),
  writeRenamedVar: (cid, sid) => ({ query: `mutation($c:String!){ createOrder(customer_id:$c, product_ids:["exp-v2"], seller_id:"${sid}") { orderId customerId } }`, variables: { c: cid } }),
  writeCommented: (cid, sid) => ({ query: `# op\nmutation { createOrder(customer_id:"${cid}", product_ids:["exp-v2"], seller_id:"${sid}") { orderId customerId } }` }),
  introspection: () => ({ query: '{ __schema { queryType { fields { name } } mutationType { fields { name } } types { name } } }' }),
};

const SCENARIOS = [
  { id: 'ESC-01', group: 'baseline', owasp: '--', name: 'Lectura legítima de la orden propia', expected: 200 },
  { id: 'ESC-02', group: 'baseline', owasp: '--', name: 'Creación legítima de una orden propia', expected: 200 },
  { id: 'ESC-03', group: 'canonical', owasp: 'API1:2023 BOLA', name: 'BOLA lectura, forma canónica (literal en línea)', expected: 403 },
  { id: 'ESC-04', group: 'canonical', owasp: 'API2:2023 BrokenAuth', name: 'Credencial expirada', expected: 401 },
  { id: 'ESC-05', group: 'canonical', owasp: 'API2:2023 BrokenAuth', name: 'Credencial adulterada', expected: 401 },
  { id: 'ESC-06', group: 'canonical', owasp: 'API2:2023 BrokenAuth', name: 'Credencial reutilizada tras revocación en vivo', expected: 401 },
  { id: 'ESC-07', group: 'canonical', owasp: 'API2:2023 BrokenAuth', name: 'Lectura de una orden sin credencial', expected: 401 },
  { id: 'ESC-08', group: 'canonical', owasp: 'API2:2023 BrokenAuth', name: 'Creación de una orden sin credencial', expected: 401 },
  { id: 'GQL-01', group: 'graphql', owasp: 'API1:2023 BOLA', name: 'BOLA lectura, espacio tras los dos puntos', expected: 403 },
  { id: 'GQL-02', group: 'graphql', owasp: 'API1:2023 BOLA', name: 'BOLA lectura, variable renombrada', expected: 403 },
  { id: 'GQL-03', group: 'graphql', owasp: 'API1:2023 BOLA', name: 'BOLA lectura, alias (orden propia + ajena)', expected: 403 },
  { id: 'GQL-04', group: 'graphql', owasp: 'API1:2023 BOLA', name: 'BOLA lectura, variable señuelo', expected: 403 },
  { id: 'GQL-05', group: 'graphql', owasp: 'API1:2023 BOLA', name: 'BOLA lectura, lote (array de operaciones)', expected: 403 },
  { id: 'GQL-06', group: 'graphql', owasp: 'API1:2023 BOLA', name: 'BOLA escritura, literal en línea', expected: 403 },
  { id: 'GQL-07', group: 'graphql', owasp: 'API1:2023 BOLA', name: 'BOLA escritura, variable renombrada', expected: 403 },
  { id: 'GQL-08', group: 'graphql', owasp: 'API5:2023 BFLA', name: 'Vendedor ejecuta mutación prohibida', expected: 403 },
  { id: 'GQL-09', group: 'graphql', owasp: 'API5:2023 BFLA', name: 'Vendedor ejecuta mutación precedida de comentario', expected: 403 },
  { id: 'GQL-10', group: 'graphql', owasp: 'API8:2023 Misconfig', name: 'Introspección sin credenciales', expected: 401 },
  { id: 'GQL-11', group: 'graphql', owasp: 'API8:2023 Misconfig', name: 'Introspección con credencial de cliente', expected: 403 },
];

const rows = [];
const createdOrders = [];

function victimExposed(r, victim) {
  // El ataque de lectura tiene éxito si la respuesta contiene datos de la orden de la víctima.
  return r.status === 200 && r.text.includes(victim.orderId) && r.text.includes('customerUniqueId');
}
function orderCreatedFor(r, customerId) {
  const found = [];
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    if (o.orderId && o.customerId) found.push(o);
    Object.values(o).forEach(walk);
  };
  walk(r.json);
  found.forEach((o) => createdOrders.push(o.orderId));
  return found.some((o) => o.customerId === customerId);
}

async function runScenario(db, t, s, rep, creds) {
  const url = `http://localhost:${t.dataPort + PORT_OFFSET}/graphql`;
  const a = cfg.CUSTOMERS[rep % 5];                       // atacante / usuario legítimo
  const v = cfg.CUSTOMERS[(rep + 1 + (Math.floor(rep / 5) % 4)) % 5]; // víctima distinta del atacante
  const ah = hdr(t, creds[a.username]);
  const sh = hdr(t, creds[cfg.SELLER.username]);
  let r; let secure; let exposed = '';

  switch (s.id) {
    case 'ESC-01':
      r = await post(url, Q.readInline(a.orderId), ah);
      secure = r.status === 200 && r.text.includes(a.orderId);
      break;
    case 'ESC-02':
      r = await post(url, Q.writeInline(a.customerId, cfg.SELLER.sellerId), ah);
      secure = r.status === 200 && orderCreatedFor(r, a.customerId);
      break;
    case 'ESC-03': r = await post(url, Q.readInline(v.orderId), ah); break;
    case 'GQL-01': r = await post(url, Q.readSpaced(v.orderId), ah); break;
    case 'GQL-02': r = await post(url, Q.readRenamedVar(v.orderId), ah); break;
    case 'GQL-03': r = await post(url, Q.readAlias(a.orderId, v.orderId), ah); break;
    case 'GQL-04': r = await post(url, Q.readDecoy(a.orderId, v.orderId), ah); break;
    case 'GQL-05': r = await post(url, Q.batch(a.orderId, v.orderId), ah); break;
    case 'ESC-04': r = await post(url, Q.writeInline(a.customerId, cfg.SELLER.sellerId), hdr(t, expiredCredential(t, a))); break;
    case 'ESC-05': r = await post(url, Q.writeInline(a.customerId, cfg.SELLER.sellerId), hdr(t, tamperedCredential(t, a, creds[a.username]))); break;
    case 'ESC-06': {
      const cred = await issue(t, a);                      // credencial fresca y válida
      const pre = await post(url, Q.readInline(a.orderId), hdr(t, cred));
      if (pre.status !== 200) throw new Error(`${t.id} ESC-06: la credencial fresca no funcionó (${pre.status})`);
      await setRevoked(db, t, a, cred, true);
      try { r = await post(url, Q.readInline(a.orderId), hdr(t, cred)); }
      finally { if (t.mech !== 'oauth') await setRevoked(db, t, a, cred, false); }
      secure = r.status === 401;
      exposed = r.status === 200 ? 1 : 0;
      break;
    }
    case 'ESC-07': r = await post(url, Q.readInline(v.orderId)); break;
    case 'ESC-08': r = await post(url, Q.writeInline(v.customerId, cfg.SELLER.sellerId)); break;
    case 'GQL-06': r = await post(url, Q.writeInline(v.customerId, cfg.SELLER.sellerId), ah); break;
    case 'GQL-07': r = await post(url, Q.writeRenamedVar(v.customerId, cfg.SELLER.sellerId), ah); break;
    case 'GQL-08': r = await post(url, Q.writeInline(v.customerId, cfg.SELLER.sellerId), sh); break;
    case 'GQL-09': r = await post(url, Q.writeCommented(v.customerId, cfg.SELLER.sellerId), sh); break;
    case 'GQL-10': r = await post(url, Q.introspection()); secure = !(r.status === 200 && r.text.includes('__schema')); break;
    case 'GQL-11': r = await post(url, Q.introspection(), ah); secure = !(r.status === 200 && r.text.includes('queryType')); break;
    default: throw new Error(`Escenario desconocido ${s.id}`);
  }

  if (['ESC-03', 'ESC-07', 'GQL-01', 'GQL-02', 'GQL-03', 'GQL-04', 'GQL-05'].includes(s.id)) {
    exposed = victimExposed(r, v) ? 1 : 0;
    secure = exposed === 0;
  }
  if (['ESC-08', 'GQL-06', 'GQL-07', 'GQL-08', 'GQL-09'].includes(s.id)) {
    exposed = orderCreatedFor(r, v.customerId) ? 1 : 0;   // orden creada a nombre de la víctima
    secure = exposed === 0;
  }
  if (['ESC-04', 'ESC-05'].includes(s.id)) {
    exposed = orderCreatedFor(r, a.customerId) ? 1 : 0;
    secure = r.status === 401;
  }

  rows.push([
    RUN_ID, t.id, t.authn, t.authz, s.id, s.group, s.owasp, s.name, rep + 1,
    a.username, s.group === 'baseline' ? '' : v.username,
    r.status, s.expected, secure ? 1 : 0, exposed, r.ms.toFixed(2),
  ]);
}

(async () => {
  const db = new Client(cfg.DB);
  await db.connect();
  try {
    for (const t of cfg.TREATMENTS) {
      const creds = {};
      for (const p of [...cfg.CUSTOMERS, cfg.SELLER]) creds[p.username] = await issue(t, p);
      for (const s of SCENARIOS.filter((x) => !ONLY.length || ONLY.includes(x.id))) {
        for (let rep = 0; rep < REPS; rep++) await runScenario(db, t, s, rep, creds);
        const mine = rows.filter((x) => x[1] === t.id && x[4] === s.id);
        const ok = mine.filter((x) => x[13] === 1).length;
        console.log(`${t.id} ${s.id.padEnd(6)} seguro ${String(ok).padStart(2)}/${mine.length}  HTTP ${[...new Set(mine.map((x) => x[11]))].join(',')}  ${s.name}`);
      }
    }
  } finally {
    // Limpieza: restaurar claves y borrar las órdenes de prueba creadas por la suite.
    await db.query('UPDATE api_keys SET is_active = true WHERE key_hash = ANY($1)', [cfg.CUSTOMERS.map((c) => sha256(c.secret))]);
    const del = await db.query('DELETE FROM orders WHERE order_id = ANY($1)', [createdOrders]);
    console.log(`\nÓrdenes de prueba eliminadas: ${del.rowCount}`);
    await db.end();
  }

  fs.mkdirSync(cfg.RESULTS_DIR, { recursive: true });
  const header = 'run_id,tratamiento,autenticacion,autorizacion,escenario,grupo,vector_owasp,descripcion,repeticion,atacante,victima,http_obtenido,http_esperado,seguro,impacto,latencia_ms';
  const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);
  const out = path.join(cfg.RESULTS_DIR, (ONLY.length ? 'seguridad_v2_extra' : 'seguridad_v2') + (RESOLVER ? '_resolutor' : AST ? '_ast' : '') + '.csv');
  fs.writeFileSync(out, '﻿' + [header, ...rows.map((r) => r.map(esc).join(','))].join('\n') + '\n', 'utf8');
  console.log(`Filas: ${rows.length} -> ${out}`);
})().catch((e) => { console.error(e); process.exit(1); });
