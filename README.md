# Autenticación y autorización en APIs GraphQL sobre microservicios

Entorno experimental, guiones y datos de resultados de un experimento computacional controlado que compara mecanismos de autenticación, modelos de autorización y puntos de aplicación de la política en una API GraphQL sobre microservicios.

*Experimental testbed, scripts, and result data for a controlled computational experiment comparing authentication mechanisms, authorization models, and policy enforcement points in a GraphQL API over microservices.*

> Artículo asociado: en preparación. La referencia se añadirá cuando se publique.

## Diseño del experimento

| Tratamiento | Carpeta | Autenticación | Autorización | Puerto `ms-auth` |
|:---:|:---:|---|---|:---:|
| T1 | `T1/` | Claves de API | RBAC | 3101 |
| T2 | `T2/` | Claves de API | ABAC | 3102 |
| T3 | `T3/` | JWT (HS256) | RBAC | 3103 |
| T4 | `T4/` | JWT (HS256) | ABAC | 3104 |
| T5 | `T5/` | OAuth 2.0 (tokens opacos) | RBAC | 3105 |
| T6 | `T6/` | OAuth 2.0 (tokens opacos) | ABAC | 3106 |

`ms-data/` es la API GraphQL protegida. Su variable `AUTHZ_ENFORCEMENT` elige el punto de aplicación de la política de autorización:

| Valor | Punto de aplicación | Puertos usados en el experimento |
|---|---|:---:|
| *(sin definir)* | *Middleware* que decide antes de ejecutar, a partir del texto de la consulta | 3201–3206 |
| `resolver` | *Resolvers*, durante la ejecución, sobre la operación que analiza el motor GraphQL | 3301–3306 |
| `ast` | *Middleware* que decide antes de ejecutar, sobre el árbol sintáctico de la consulta (`graphql-js`) | 3401–3406 |

Con `resolver` y `ast` el experimento usa además `GRAPHQL_INTROSPECTION=false`.

La suite de seguridad tiene 19 escenarios: ocho generales de OWASP API Security Top 10 (2023) y once variantes propias de GraphQL. Las pruebas de carga se hacen con k6 en bloques aleatorizados. El detalle está en [`experimento/README.md`](experimento/README.md).

## Requisitos

- Node.js ≥ 20 y pnpm
- PostgreSQL ≥ 13, con `psql` en el `PATH`
- [k6](https://k6.io), para las pruebas de carga
- Windows y PowerShell para los orquestadores `experimento/*.ps1`. Los guiones `.js` funcionan en cualquier sistema.

## Reproducción

### 1. Base de datos

El conjunto de datos [Brazilian E-Commerce Public Dataset by Olist](https://www.kaggle.com/datasets/olistbr/brazilian-ecommerce) no se redistribuye aquí. Descargue sus nueve archivos CSV en `dataset/Brazilian E-Commerce Public Dataset by Olist/` y ejecute:

```powershell
cd dataset
psql -U postgres -f setup_database.sql   # crea olist_ecommerce, carga los CSV y ejecuta init-db.sql
```

### 2. Variables de entorno

```powershell
Copy-Item ms-data\.env.example ms-data\.env
foreach ($t in 'T1','T2','T3','T4','T5','T6') { Copy-Item "$t\.env.example" "$t\.env" }
```

Ajuste `DB_PASSWORD` y los secretos (`JWT_SECRET`, `OAUTH_SECRET`) en cada `.env`.

### 3. Compilación

```powershell
foreach ($d in 'ms-data','T1','T2','T3','T4','T5','T6') { Push-Location $d; pnpm install; pnpm build; Pop-Location }
```

Al arrancar, cada `ms-auth` siembra los principales de prueba (cinco clientes y un vendedor).

### 4. Experimento

Las instrucciones para arrancar las instancias y ejecutar cada medición están en [`experimento/README.md`](experimento/README.md). En resumen:

```powershell
node experimento\security-suite.js 30                                # middleware
$env:ENFORCEMENT='resolver'; node experimento\security-suite.js 30   # resolver
$env:ENFORCEMENT='ast';      node experimento\security-suite.js 30   # AST
powershell -ExecutionPolicy Bypass -File experimento\correr-rendimiento.ps1   # rendimiento, fase 1
powershell -ExecutionPolicy Bypass -File experimento\correr-pep-v3.ps1        # rendimiento con los tres puntos de aplicación
node experimento\analyze.js; node experimento\analyze-pep.js; node experimento\analyze-robustez.js
```

## Resultados incluidos

`experimento/resultados/` contiene los datos en bruto y los resúmenes con los que se elaboró el artículo:

| Archivo | Contenido |
|---|---|
| `seguridad_v2*.csv` | Una fila por petición de la suite de seguridad: `middleware`, `_resolutor` y `_ast`. Los archivos `_extra` contienen ESC-07 y ESC-08. |
| `rendimiento_v3.csv`, `_sondas.csv` | Rendimiento por tratamiento (fase 1) |
| `rendimiento_pep_v3.csv`, `_sondas.csv` | Rendimiento con los tres puntos de aplicación (fase 2) |
| `rendimiento_v2*.csv`, `rendimiento_pep*.csv` | Mediciones anteriores, que se conservan como trazabilidad |
| `resumen_*.csv`, `anova_*.csv`, `robustez.csv` | Salidas de los guiones de análisis |
| `resultados_originales_T1_T6.csv` | Experimento inicial con colecciones de Postman (carpeta `postman/`) |
| `*.log` | Bitácoras de las corridas |

Los guiones de análisis también escriben las tablas en LaTeX en `articulo/tablas/`, carpeta que no se incluye en el repositorio.

## Licencia

- **Código:** MIT (ver [`LICENSE`](LICENSE)).
- **Datos de resultados** (`experimento/resultados/`): CC BY 4.0.
- **Conjunto de datos de Olist:** CC BY-NC-SA 4.0, de sus autores; no forma parte de este repositorio.
