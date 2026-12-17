# Peters Wheels — inventario, ventas y cortes (v3.1)

Aplicación web estática (HTML + JavaScript, sin servidor) para una matriz y varias sucursales. Cada dispositivo trabaja con su copia en `localStorage`, la administración comparte inventario y las sucursales devuelven un corte al final del día.

## Cómo funciona ahora (flujo recomendado)

1. **Matriz** carga/edita el inventario y comparte el inventario actualizado en CSV (`Inventario Global → Exportar CSV`). El CSV exportado ahora sí se puede volver a importar (llantas y rines), conservando sucursal por id, medida, marca y piezas.
2. **Sucursal** carga ese inventario, opera durante el día (ventas, compras/entradas, gastos, apartados, traspasos) y cierra su corte de caja.
3. **Sucursal → Exportar para Matriz** genera un paquete JSON **v2** que incluye:
   - ventas, gastos, apartados e historial de la sucursal;
   - su inventario final reportado (llantas y rines);
   - su **kardex**: la lista completa de eventos de inventario (`eventos`) con id único, fecha, hora, tipo, producto, sucursal y cantidad firmada (`+` entra, `−` sale).
4. **Matriz → Cargar JSON de Sucursal**. La vista previa muestra:
   - documentos nuevos y actualizados (por ejemplo, una venta que la sucursal canceló después);
   - los movimientos nuevos ordenados por **fecha y hora real** y el stock antes → después de cada uno;
   - las diferencias entre el stock calculado con los eventos y el inventario final reportado por la sucursal.
5. Al confirmar, la matriz aplica los eventos de forma **idempotente** (cada id se procesa una sola vez), actualiza los documentos y, si está marcada la casilla **Conciliar inventario**, genera ajustes de conciliación para las diferencias. Después la matriz puede volver a exportar el inventario CSV para las sucursales.

### Por qué antes descontaba “sin tener la carga”

El código anterior descontaba con `Math.max(0, stock - cantidad)`, buscaba el primer producto encontrado en cualquier sucursal y aplicaba las ventas en el orden del archivo (solo ventas del CSV), sin incluir compras ni entradas. Además, al fusionar el JSON **no tocaba el inventario de la matriz** salvo traspasos, y los traspasos se aplicaban incompletos si solo llegaba el archivo de una de las dos sucursales.

Ahora cada cambio de inventario es un **evento inmutable** con id determinista:

- los eventos se ordenan por `fecha`, `hora` y creación antes de aplicarse;
- si una venta ocurre antes de una compra, el saldo puede quedar negativo de forma temporal y **se muestra** (no se recorta a 0); la compra posterior lo compensa;
- si un producto no existía en la matriz, se crea una fila en negativo para no perder el movimiento; después se compensa o se concilia;
- los duplicados (mismo id de evento, misma venta, mismo apartado, mismo traspaso) se ignoran;
- los traspasos viajan con sus dos piernas (salida origen + entrada destino) en el paquete de **cualquiera** de las dos sucursales;
- cancelar una venta o un apartado genera un evento de reverso con id propio; cancelar dos veces no devuelve stock dos veces. La venta de liquidación de un apartado **no** vuelve a descontar porque el apartado ya descontó al crearse.

> La conciliación es opcional. Si la matriz ya tiene movimientos posteriores que la sucursal todavía no conoce, desmarca “Conciliar inventario” para no sobrescribir esos saldos. Las diferencias se listan antes de aplicar.

### Compatibilidad

- **Paquetes JSON v1** (sin `eventos`): se derivan movimientos de ventas, apartados y traspasos; las ventas canceladas generan su salida + devolución; las liquidaciones de apartado se omiten; los traspasos de una sola pierna se completan con el nombre de la contraparte en el motivo. La conciliación contra el inventario final cubre entradas históricas que el v1 no traía.
- **CSV de corte** (botón “Cargar Corte CSV”): se mantiene como apoyo. Solo contiene ventas, no compras; por eso el flujo recomendado es el JSON v2. El importador CSV ahora:
  - lee columnas por nombre (no por posición fija);
  - busca el producto en la sucursal de la venta (no en la primera que encuentre);
  - usa los **mismos ids de evento** que el JSON para la misma venta (`sucursal|fecha|folio`), así que importar CSV y luego JSON **no duplica el descuento**;
  - no recorta el stock a cero y avisa si quedaría negativo;
  - es idempotente al volver a cargar el mismo archivo.
- Los datos anteriores que no tenían eventos se conservan: su stock actual es el saldo de apertura del kardex. Los `uid`/`LEGACY-…` anteriores se respetan para no duplicar lo ya importado.

## Correcciones incluidas

| Área | Problema anterior | Corrección |
|---|---|---|
| Inventario al importar | Orden de archivo, solo ventas CSV, `Math.max(0, …)`, producto de otra sucursal, sin idempotencia | Kardex cronológico, eventos con id único, sin recorte, búsqueda por sucursal, conciliación opcional |
| Fusión JSON | Las ventas no movían inventario de matriz; traspasos incompletos; reimportar ignoraba cancelaciones/abonos | Paquete v2 con `eventos`; traspasos con ambas piernas; upsert de documentos importados; bitácora `importaciones` |
| Venta | Podía vender stock de otra sucursal; dos líneas del mismo producto validaban por separado; no bloqueaba corte cerrado; no validaba que lo pagado coincidiera con el total | Solo sucursal activa; suma cantidades por producto; bloqueo por corte cerrado; folio único por sucursal; pago cuadrado (±$0.50) |
| Cancelar / eliminar venta | Cancelar dos veces devolvía stock dos veces; al eliminar una venta no cancelada se sumaban las llantas a rines | Reversos idempotentes por tipo; guardas de estado; solo se revierte lo que corresponde |
| Apartados | Cancelar/liquidar repetidamente duplicaba ventas o devolvía stock; liquidar no llevaba `uid` | Guardas de estado; eventos de reverso; venta de liquidación con `uid` y sin segundo descuento |
| Movimientos / traspasos / movimientos masivos | `Math.max` silenciaba faltantes; una fila con error dejaba filas ya aplicadas; se podía mover stock de otra sucursal | Validación completa antes de aplicar; sin recorte; eventos de kardex; traspasos con id interno único y ambas piernas |
| Alta/edición/baja de producto | Cambios de piezas no quedaban en kardex; cambiar código/sucursal rompía trazabilidad | Ajustes registrados como eventos; no se permite cambiar identidad de un producto existente (eliminar y crear) |
| CSV de inventario | El CSV exportado no se podía reimportar (formato y sucursal por nombre); rines perdía `medida_rin`; comillas/comas rompían CSV | Exportación en formato importable, encabezados canónicos, celdas escapadas RFC 4180, sucursal resuelta a id |
| Fechas | `toISOString().slice(0,10)` usaba UTC: después de las 18:00 en México grababa el día siguiente | `fechaLocal`, `horaLocal`, `mesLocal` en todos los valores de negocio (ventas, cortes, folios, historial, reportes) |
| Reportes | `renderReportes()` lanzaba `ReferenceError: vendMap` al analizar ventas; el CSV incluía canceladas | Cálculo del vendedor top corregido; CSV excluye canceladas |
| Corte de caja | Una venta por liquidación de apartado se contaba como venta completa **y** su pago como anticipo (doble ingreso); el efectivo se inflaba | Se separaron “Ventas de contado”, “Liquidaciones de apartado (ya cobradas)” y “Anticipos/abonos del día”; las entradas de caja no se duplican |
| Respaldos / configuración | Restaurar JSON reemplazaba sin validar; borrar sucursal dejaba datos huérfanos | Validación + confirmación + migración al restaurar; bloqueo de borrado de sucursales con datos |

## Fase 2/3 — Nube Supabase y sincronización offline-first

La app incorpora un modo nube opcional (la operación local sigue funcionando igual si no hay sesión):

- `pw-config.js` — URL y publishable key pública del proyecto Supabase.
- `pw-cloud.js` — cliente de autenticación/RPC y gestor de sincronización offline-first.
- `supabase/migrations/20261216000001_pw_core.sql` — esquema PostgreSQL, RLS y RPC transaccionales.
- `supabase/README.md` — guía paso a paso de migración, usuarios, primera siembra desde la matriz, vinculación de sucursales, operación y límites.

En resumen: la matriz siembra la nube una vez; cada sucursal inicia sesión con su usuario de Supabase, descarga su snapshot central y desde entonces sincroniza automáticamente eventos y documentos. Sin internet se sigue trabajando local y el outbox se envía al recuperar conexión. El detalle operativo está en [`supabase/README.md`](supabase/README.md).

## Pruebas

```bash
npm install          # instala jsdom (solo para pruebas)
npm test             # 29 pruebas: 14 motor + 1 SQL real (PGlite) + 3 nube + 8 app + 2 UI nube + 1 simulación de red
# o directamente, sin el runner de npm:
node tests/engine.test.js
node tests/sql.test.js
node tests/cloud.test.js
node tests/app.test.js
node tests/app-cloud.test.js
node tests/simulation.test.js
```

Las pruebas del motor cubren: orden cronológico, desorden de llegada, idempotencia, stock negativo transitorio, producto inexistente en negativo, venta/cancelación, liquidación de apartado, traspasos con ambas piernas, compatibilidad v1, conciliación y ida y vuelta sucursal→matriz. Las de aplicación cargan el `index.html` real en jsdom y ejercitan venta, sobreventa, cancelación/eliminación, apartado/liquidación, reportes, CSV de inventario, fusión v2 y la convivencia CSV + JSON.

Archivos:

- `index.html` — aplicación (UI + lógica de negocio).
- `pw-engine.js` — motor puro de kardex e importación (también se usa desde Node en las pruebas).
- `pw-cloud.js` / `pw-config.js` — autenticación Supabase y sincronización offline-first.
- `supabase/` — migración SQL y guía de operación de la nube.
- `scripts/simular-red.js` — simulación reproducible 1 matriz + 4 sucursales (informe en [`docs/simulacion-4-sucursales.md`](docs/simulacion-4-sucursales.md)).
- `docs/Manual_Usuario_Peters_Wheels.pdf` — Manual de Usuario ilustrado (22 páginas). Fuente editable en [`docs/manual/manual-usuario.html`](docs/manual/manual-usuario.html).
- `tests/` — pruebas reproducibles.

## ¿Mejor seguir así o usar una base de datos?

**Respuesta corta: para varias sucursales + matriz, sí conviene migrar a una base de datos central; el modelo local puede quedarse como respaldo/operación offline.** Este proyecto ya quedó bastante más seguro para seguir trabajando un tiempo con el intercambio de JSON, pero el enfoque local tiene límites estructurales:

| Riesgo del modelo local | Por qué una BD/API lo resuelve |
|---|---|
| Cada dispositivo tiene su verdad en `localStorage`; dos usuarios en la misma sucursal se pisan (last write wins) | Una transacción en el servidor valida stock y pagos en el momento |
| El corte se comparte a mano; la matriz no ve ventas/stock en tiempo real y puede haber desfase hasta el cierre | Sincronización automática o cola offline que se sube al volver internet |
| `localStorage` se borra con caché/datos del navegador; límite ~5 MB; no hay historial de cambios entre dispositivos | Respaldo, auditoría y permisos reales del lado servidor |
| Login y PIN viven en el navegador en texto plano; cualquiera con DevTools puede leer/modificar todo o llamar funciones | Autenticación y autorización en servidor (RLS/roles), PIN con hash, sesiones |
| Los `innerHTML` con datos de usuarios/archivos importados pueden permitir XSS almacenado; el PIN por UI no es seguridad real | Backend + sanitización/escape en frontend, CSP, auditoría |
| No hay bloqueo real de corte si alguien borra el almacenamiento o edita la consola | Registro inmutable/auditoría en servidor |

### Ruta recomendada (sin reescribir todo de golpe)

1. **Corto plazo:** usar esta versión con el flujo JSON v2 + conciliación, respaldos frecuentes y una sola persona operando cada copia local. El motor de kardex ya está aislado en `pw-engine.js`, así que sirve como especificación.
2. **Siguiente paso:** backend pequeño (Node/Express o Supabase/PostgreSQL) con estas tablas mínimas: `sucursales`, `productos`, `inventario_saldos(sucursal, producto)`, `inventario_eventos` (id idempotente, fecha, tipo, delta), `ventas` + `venta_lineas`, `compras`, `traspasos`, `gastos`, `apartados/pagos`, `cortes`, `usuarios`. Las operaciones críticas (venta, cancelación, traspaso, importación) deben ser **una transacción** que valide stock y escriba el evento una sola vez.
3. **Offline real:** la sucursal puede seguir usando caché local (IndexedDB o este kardex) con una cola de operaciones con UUID; al recuperar conexión las envía y el servidor responde qué eventos ya tenía. El JSON/CSV queda como respaldo y reporte, no como fuente principal.
4. **Permisos:** roles `matriz/admin`, `sucursal`, `vendedor`; los usuarios de sucursal solo ven su tienda. En la versión actual la restricción es principalmente de UI.

Si la operación real es **una sola tienda, un dispositivo y sin internet**, el modelo local es aceptable. Con **varias sucursales, matriz y más de una persona capturando**, la base de datos deja de ser un lujo y pasa a ser la inversión correcta.
