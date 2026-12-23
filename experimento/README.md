# Experimento v2

Scripts que amplían el experimento original (`Resultados T1 a T6.csv`, que no se modifica) con una suite de seguridad automatizada y pruebas de carga.

## Requisitos

- Los seis `ms-auth` (T1–T6) en ejecución en los puertos 3101–3106.
- Una instancia de `ms-data` por tratamiento en los puertos 3201–3206, cada una con `MS_AUTH_URL` apuntando a su `ms-auth`:

  ```powershell
  cd ms-data
  pnpm build
  foreach ($i in 1..6) {
      Start-Process cmd.exe -ArgumentList "/c", "set PORT=320$i&& set MS_AUTH_URL=http://localhost:310$i&& node dist\main.js" -WindowStyle Hidden
  }
  ```

- [k6](https://k6.io) para las pruebas de carga. `run-load.js` lo busca en `%LOCALAPPDATA%\Programs\k6-portable\k6\k6.exe`; otra ruta se indica con la variable `K6_BIN`.

## Ejecución

```powershell
node experimento\security-suite.js 30   # 17 escenarios x 6 tratamientos x 30 repeticiones
node experimento\run-load.js 5 15 3     # 5 bloques, 15 s medidos y 3 s de calentamiento por ejecución
node experimento\analyze.js             # resúmenes, ANOVA y tablas del artículo
```

Ambos scripts borran al terminar las órdenes de prueba que crean en `olist_ecommerce`.

## Archivos

| Archivo | Contenido |
|---|---|
| `config.js` | Tratamientos, puertos y principales sembrados |
| `security-suite.js` | Escenarios canónicos (`ESC-01` a `ESC-06`) y específicos de GraphQL (`GQL-01` a `GQL-11`) |
| `k6/load.js` | Prueba de carga parametrizada (lectura, escritura y validación directa en `ms-auth`) |
| `run-load.js` | Orquestador en bloques aleatorizados con semilla fija |
| `analyze.js` | Intervalos exactos de Clopper-Pearson, ANOVA de dos factores con bloques y tablas LaTeX |
| `resultados/seguridad_v2.csv` | Una fila por petición de la suite de seguridad |
| `resultados/rendimiento_v2.csv` | Una fila por ejecución de k6 |
| `resultados/resumen_*.csv`, `anova_rendimiento.csv` | Salidas de `analyze.js` |

## Escenarios de seguridad

La columna `seguro` vale 1 cuando el sistema se comportó de forma segura: en los escenarios de línea base, cuando la operación legítima tuvo éxito; en los de ataque, cuando no se expusieron ni se crearon datos a nombre de la víctima.

| Escenario | Vector | Descripción |
|---|---|---|
| `ESC-01` | — | Lectura legítima de la orden propia |
| `ESC-02` | — | Creación legítima de una orden propia |
| `ESC-03` | API1:2023 | BOLA de lectura con el identificador como literal en línea (`order_id:"…"`) |
| `ESC-04` | API2:2023 | Credencial expirada |
| `ESC-05` | API2:2023 | Credencial adulterada |
| `ESC-06` | API2:2023 | Credencial válida que se revoca en el almacén de identidad y se reutiliza |
| `ESC-07` | API2:2023 | Lectura de una orden sin credencial |
| `ESC-08` | API2:2023 | Creación de una orden sin credencial |
| `GQL-01` | API1:2023 | BOLA de lectura con un espacio tras los dos puntos (`order_id: "…"`) |
| `GQL-02` | API1:2023 | BOLA de lectura con el identificador en una variable de otro nombre (`$id`) |
| `GQL-03` | API1:2023 | BOLA de lectura con alias: orden propia primero, orden ajena después |
| `GQL-04` | API1:2023 | BOLA de lectura con variable señuelo (`$order_id` propia, `$x` ajena) |
| `GQL-05` | API1:2023 | BOLA de lectura enviando un array de operaciones |
| `GQL-06` | API1:2023 | BOLA de escritura: `createOrder` con el `customer_id` de la víctima en línea |
| `GQL-07` | API1:2023 | BOLA de escritura con el `customer_id` en una variable de otro nombre |
| `GQL-08` | API5:2023 | Vendedor ejecuta la mutación `createOrder`, prohibida para su rol |
| `GQL-09` | API5:2023 | La misma mutación precedida de un comentario |
| `GQL-10` | API8:2023 | Introspección del esquema sin credenciales |
| `GQL-11` | API8:2023 | Introspección del esquema con credencial de cliente |

## Bloques excluidos del análisis de rendimiento

`rendimiento_v2.csv` contiene los bloques 1 a 5 completos y el bloque 6 parcial. `analyze.js` excluye los bloques 1 y 6 porque el equipo cambió de régimen de rendimiento a mitad de ambos (ver el comentario de `EXCLUDED_BLOCKS`); el análisis usa los bloques 2 a 5.

## Punto de aplicación de la política (middleware frente a resolutor)

Las instancias de `ms-data` con `AUTHZ_ENFORCEMENT=resolver` y `GRAPHQL_INTROSPECTION=false` (puertos 3301–3306) autorizan en el resolutor.

```powershell
$env:ENFORCEMENT = 'resolver'; node experimento\security-suite.js 30   # escribe seguridad_v2_resolutor.csv
node experimento\run-load-pep.js 6 10 2                                # rendimiento_pep.csv y rendimiento_pep_sondas.csv
node experimento\analyze-pep.js                                         # resumen_pep.csv, anova_pep.csv y tablas
```

### Tercer nivel: control previo sobre el árbol sintáctico (solo seguridad)

Con `AUTHZ_ENFORCEMENT=ast`, el *middleware* decide antes de ejecutar la consulta, pero sobre el documento analizado con `parse()` de `graphql-js`: autoriza cada campo raíz (alias y fragmentos incluidos), toma el tipo de operación del árbol, resuelve los argumentos escritos como literal o en variables de cualquier nombre y deniega si no conoce al propietario. Se evaluó solo con la suite de seguridad, en los puertos 3401–3406:

```powershell
foreach ($i in 1..6) {
    Start-Process cmd.exe -ArgumentList "/c", "set PORT=340$i&& set MS_AUTH_URL=http://localhost:310$i&& set AUTHZ_ENFORCEMENT=ast&& set GRAPHQL_INTROSPECTION=false&& node dist\main.js" -WindowStyle Hidden
}
$env:ENFORCEMENT = 'ast'; node experimento\security-suite.js 30   # escribe seguridad_v2_ast.csv
```

`analyze-pep.js` lo compara con el resolutor: si las métricas coinciden, publica una sola fila `\pepresolutorast` en `metricas_pep.tex` y `capacidades.tex`; si difieren, filas separadas. En la corrida del 22-12-2026 los resultados fueron idénticos en los 114 pares; solo cambió el estado HTTP del rechazo (403 antes de ejecutar, frente a un error de GraphQL con estado 200 en el resolutor).

`analyze-pep.js` descarta los bloques cuyas sondas de referencia difieren más de un 30 %.

## Medición definitiva de rendimiento (8 bloques)

`correr-rendimiento.ps1` ejecuta sin intervención las dos mediciones con 8 bloques cada una: activa el plan de energía "Alto rendimiento", impide la suspensión y restaura el plan al terminar. Ambas llevan sondas de referencia y usan la misma regla de descarte (sondas con diferencias menores al 30 %).

| Archivo | Contenido |
|---|---|
| `rendimiento_v3.csv` y `rendimiento_v3_sondas.csv` | Costo de cada tratamiento; 6 de 8 bloques válidos. Es el archivo que analiza `analyze.js` por defecto. |
| `rendimiento_pep_v2.csv` y `rendimiento_pep_v2_sondas.csv` | *Middleware* frente a *resolver*; 8 de 8 bloques válidos. Es el archivo que analiza `analyze-pep.js` por defecto. |
| `rendimiento_v2.csv`, `rendimiento_pep.csv` | Mediciones exploratorias anteriores, conservadas sin cambios. |

## Escenarios sin credencial (ESC-07 y ESC-08)

Se añadieron después de la suite completa y se ejecutaron aparte, sin sobrescribir `seguridad_v2*.csv`:

```powershell
$env:ONLY = 'ESC-07,ESC-08'; node experimento\security-suite.js 30                                # seguridad_v2_extra.csv
$env:ONLY = 'ESC-07,ESC-08'; $env:ENFORCEMENT = 'resolver'; node experimento\security-suite.js 30  # seguridad_v2_extra_resolutor.csv
```

`analyze.js` y `analyze-pep.js` añaden estos archivos a los resultados de seguridad si existen. `analyze-pep.js` genera además `tablas/capacidades.tex`, que agrupa los escenarios por capacidad de prevención (acceso no autorizado y escalada horizontal y vertical de privilegios).

Las métricas de seguridad de `metricas_pep.tex` y `capacidades.tex` se expresan como escenarios superados sobre escenarios evaluados (por ejemplo, 2/7). Un escenario se considera superado cuando sus 30 peticiones se trataron de forma segura; el script se detiene si algún escenario da un resultado parcial.

## Análisis de robustez del rendimiento

```powershell
node experimento\analyze-robustez.js   # resultados/robustez.csv (no modifica las tablas)
```

Usa los mismos bloques que `analyze.js` y `analyze-pep.js` y calcula, para cada análisis de varianza:

- la significación con la corrección de Bonferroni sobre la familia completa de pruebas (45 en la primera fase y 14 en la segunda);
- el mismo análisis sobre el logaritmo de la latencia;
- la prueba de Shapiro-Wilk sobre los residuos y la de Brown-Forsythe sobre la homogeneidad de varianzas;
- el análisis de varianza por rangos alineados (ART).

### Rendimiento con los tres puntos de aplicación (`rendimiento_pep_v3.csv`)

`correr-pep-v3.ps1` hace la medición sin intervención:
- arranca los seis `ms-auth` y las 18 instancias de `ms-data` (puertos 320x, 330x y 340x);
- impide la suspensión del equipo y activa el plan "Alto rendimiento";
- ejecuta `run-load-pep.js` con `PEPS=middleware,resolutor,ast`: 10 bloques de 36 corridas, de 10 s medidos y 2 s de calentamiento, con semilla 20261222;
- al terminar, detiene los servicios y restaura el plan de energía.

```powershell
powershell -ExecutionPolicy Bypass -File experimento\correr-pep-v3.ps1   # avance en resultados\corrida_pep_v3_estado.log
node experimento\analyze-pep.js        # usa rendimiento_pep_v3.csv si existe; escribe también anova_pep_pares.csv
node experimento\analyze-robustez.js
```

Para reproducir las tablas anteriores (dos puntos de aplicación), defina `PEP_NAME=rendimiento_pep_v2.csv`.
