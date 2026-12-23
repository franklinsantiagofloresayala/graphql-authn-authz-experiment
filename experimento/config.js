// Configuración compartida del experimento v2 (suite de seguridad + pruebas de carga).
// Cada tratamiento tiene su propio ms-auth (310x) y su propia instancia de ms-data (320x).
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function readEnv(file) {
  const out = {};
  if (!fs.existsSync(file)) return out;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const dataEnv = readEnv(path.join(ROOT, 'ms-data', '.env'));
const jwtEnv = readEnv(path.join(ROOT, 'T3', '.env'));

const TREATMENTS = [
  { id: 'T1', authn: 'API Keys', authz: 'RBAC', mech: 'apikey', authPort: 3101, dataPort: 3201 },
  { id: 'T2', authn: 'API Keys', authz: 'ABAC', mech: 'apikey', authPort: 3102, dataPort: 3202 },
  { id: 'T3', authn: 'JWT', authz: 'RBAC', mech: 'jwt', authPort: 3103, dataPort: 3203 },
  { id: 'T4', authn: 'JWT', authz: 'ABAC', mech: 'jwt', authPort: 3104, dataPort: 3204 },
  { id: 'T5', authn: 'OAuth 2.0', authz: 'RBAC', mech: 'oauth', authPort: 3105, dataPort: 3205 },
  { id: 'T6', authn: 'OAuth 2.0', authz: 'ABAC', mech: 'oauth', authPort: 3106, dataPort: 3206 },
];

// Principales sembrados por los SeedService de T1..T6 (cada customer_id de Olist tiene 1 orden).
const CUSTOMERS = [
  { n: '01', username: 'customer01', customerId: '9ef432eb6251297304e76186b10a928d', orderId: 'e481f51cbdc54678b7cc49136f2d6af7' },
  { n: '02', username: 'customer02', customerId: 'ed0271e0b7da060a393796590e7b737a', orderId: '136cce7faa42fdb2cefd53fdc79a6098' },
  { n: '03', username: 'customer03', customerId: '8886130db0ea6e9e70ba0b03d7c0d286', orderId: 'a2e4c44360b4a57bdff22f3a4630c173' },
  { n: '04', username: 'customer04', customerId: '6d6b50b66d79f80827b6d96751528d30', orderId: '1b9ecfe83cdc259250e1a8aca174f0ad' },
  { n: '05', username: 'customer05', customerId: '65a227fbf7d798cdeadee8c0bea74993', orderId: 'e58b8168894c93cf61d36c90775acd85' },
];
for (const c of CUSTOMERS) c.secret = `tesis-customer${c.n}-key-2026`;

const SELLER = { username: 'seller01', secret: 'tesis-seller01-key-2026', sellerId: '3442f8959a84dea7ee197c632cb2df15' };

module.exports = {
  ROOT,
  TREATMENTS,
  CUSTOMERS,
  SELLER,
  JWT_SECRET: jwtEnv.JWT_SECRET || 'change-this-jwt-secret',
  DB: {
    host: dataEnv.DB_HOST || 'localhost',
    port: parseInt(dataEnv.DB_PORT || '5432', 10),
    user: dataEnv.DB_USERNAME || 'postgres',
    password: dataEnv.DB_PASSWORD,
    database: dataEnv.DB_DATABASE || 'olist_ecommerce',
  },
  RESULTS_DIR: path.join(__dirname, 'resultados'),
};
