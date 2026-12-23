// Prueba de carga parametrizada (k6). La lanza run-load.js; no se ejecuta sola.
// Variables: MODE=read|write|validate, MECH=apikey|jwt|oauth, DATA_URL, AUTH_URL, VUS, DURATION, WARMUP, OUT
import http from 'k6/http';
import { check } from 'k6';

const MODE = __ENV.MODE || 'read';
const MECH = __ENV.MECH || 'apikey';
const DATA_URL = __ENV.DATA_URL;
const AUTH_URL = __ENV.AUTH_URL;
const VUS = parseInt(__ENV.VUS || '1', 10);
const WARMUP = parseInt(__ENV.WARMUP || '3', 10);
const DURATION = parseInt(__ENV.DURATION || '15', 10);

const CUSTOMERS = [
  { n: '01', customerId: '9ef432eb6251297304e76186b10a928d', orderId: 'e481f51cbdc54678b7cc49136f2d6af7' },
  { n: '02', customerId: 'ed0271e0b7da060a393796590e7b737a', orderId: '136cce7faa42fdb2cefd53fdc79a6098' },
  { n: '03', customerId: '8886130db0ea6e9e70ba0b03d7c0d286', orderId: 'a2e4c44360b4a57bdff22f3a4630c173' },
  { n: '04', customerId: '6d6b50b66d79f80827b6d96751528d30', orderId: '1b9ecfe83cdc259250e1a8aca174f0ad' },
  { n: '05', customerId: '65a227fbf7d798cdeadee8c0bea74993', orderId: 'e58b8168894c93cf61d36c90775acd85' },
];
const SELLER_ID = '3442f8959a84dea7ee197c632cb2df15';
const FIELDS = '{ orderId customerId orderStatus customer { customerUniqueId customerCity customerState } }';
const JSON_HDR = { 'Content-Type': 'application/json' };

export const options = {
  scenarios: {
    warm: { executor: 'constant-vus', vus: VUS, duration: `${WARMUP}s`, tags: { phase: 'warm' } },
    main: { executor: 'constant-vus', vus: VUS, duration: `${DURATION}s`, startTime: `${WARMUP}s`, tags: { phase: 'main' } },
  },
  // Los umbrales triviales solo sirven para que k6 publique las submétricas de la fase medida.
  thresholds: {
    'http_req_duration{phase:main}': ['max>=0'],
    'http_reqs{phase:main}': ['count>=0'],
    'http_req_failed{phase:main}': ['rate>=0'],
    'checks{phase:main}': ['rate>=0'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
};

export function setup() {
  // Una credencial válida por cliente, emitida una sola vez antes de medir.
  return CUSTOMERS.map((c) => {
    const secret = `tesis-customer${c.n}-key-2026`;
    if (MECH === 'apikey') return secret;
    const body = MECH === 'jwt'
      ? { username: `customer${c.n}`, api_key: secret }
      : { grant_type: 'client_credentials', client_id: `customer${c.n}`, client_secret: secret };
    const r = http.post(`${AUTH_URL}/auth/token`, JSON.stringify(body), { headers: JSON_HDR });
    const token = r.json('access_token');
    if (!token) throw new Error(`No se pudo emitir token: ${r.status} ${r.body}`);
    return token;
  });
}

export default function (creds) {
  const i = (__VU - 1) % CUSTOMERS.length;
  const c = CUSTOMERS[i];
  const cred = creds[i];
  let res;

  if (MODE === 'validate') {
    res = http.post(`${AUTH_URL}/auth/validate`,
      JSON.stringify({ credential: cred, action: 'query', resource: 'Order', resourceOwnerId: c.customerId }),
      { headers: JSON_HDR });
    check(res, { ok: (r) => r.status === 201 && r.json('isValid') === true });
    return;
  }

  const headers = MECH === 'apikey'
    ? { ...JSON_HDR, 'x-api-key': cred }
    : { ...JSON_HDR, Authorization: `Bearer ${cred}` };
  const query = MODE === 'write'
    ? `mutation { createOrder(customer_id:"${c.customerId}", product_ids:["load-v2"], seller_id:"${SELLER_ID}") { orderId customerId } }`
    : `{ getOrder(order_id:"${c.orderId}") ${FIELDS} }`;
  res = http.post(DATA_URL, JSON.stringify({ query }), { headers });
  check(res, { ok: (r) => r.status === 200 && r.body.indexOf('"errors"') === -1 && r.body.indexOf('orderId') !== -1 });
}

export function handleSummary(data) {
  const m = data.metrics;
  const d = (m['http_req_duration{phase:main}'] || {}).values || {};
  const out = {
    reqs: ((m['http_reqs{phase:main}'] || {}).values || {}).count,
    failed_rate: ((m['http_req_failed{phase:main}'] || {}).values || {}).rate,
    checks_rate: ((m['checks{phase:main}'] || {}).values || {}).rate,
    avg: d.avg, min: d.min, med: d.med, max: d.max, p90: d['p(90)'], p95: d['p(95)'], p99: d['p(99)'],
  };
  return { [__ENV.OUT]: JSON.stringify(out) };
}
