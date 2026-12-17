# Simulación de red — 1 matriz + 4 sucursales

Fecha simulada: **17/12/2026**. Generado por `scripts/simular-red.js` con el mismo motor de kardex y el mismo cliente de sincronización de la aplicación. El servidor es un Supabase en memoria con las RLS/RPC de la migración; **no se escribió nada en el Supabase real**.

**Resultado:** ✅ todas las comprobaciones pasaron

## Participantes

| Participante | Sucursal id | Rol en la nube | Acceso |
|---|---|---|---|
| Matriz | s1 | admin (matriz) | ve todas las sucursales |
| Norte | s2 | usuario (solo su sucursal) | RLS filtra solo s2 |
| Sur | s3 | usuario (solo su sucursal) | RLS filtra solo s3 |
| Oriente | s4 | usuario (solo su sucursal) | RLS filtra solo s4 |
| Poniente | s5 | usuario (solo su sucursal) | RLS filtra solo s5 |

## Inventario de apertura (sembrado por la matriz)

| Sucursal | LL-DEP | LL-TUR | RN-17 |
|---|---:|---:|---:|
| Matriz | 20 | 10 | 8 |
| Norte | 6 | 3 | 2 |
| Sur | 4 | 5 | 1 |
| Oriente | 8 | 2 | 0 |
| Poniente | 3 | 6 | 2 |

## Línea de tiempo de operaciones

| Hora | Actor | Operación |
|---|---|---|
| 08:50 | Matriz | Siembra inicial en Supabase: 5 sucursales, 15 productos/saldos de apertura. |
| 08:55 | Norte | Primer acceso a la nube: descarga snapshot central de su sucursal (3 productos, 3 saldos). |
| 08:55 | Sur | Primer acceso a la nube: descarga snapshot central de su sucursal (3 productos, 3 saldos). |
| 08:55 | Oriente | Primer acceso a la nube: descarga snapshot central de su sucursal (3 productos, 3 saldos). |
| 08:55 | Poniente | Primer acceso a la nube: descarga snapshot central de su sucursal (3 productos, 3 saldos). |
| 09:00 | Norte | Venta S2-20261217-001 · LL-DEP ×2, LL-TUR ×1 · total $3,500 |
| 09:20 | Norte | Venta S2-20261217-002 · RN-17 ×1 · total $2,000 |
| 09:40 | Norte | Venta S2-20261217-003 · LL-DEP ×2 · total $2,400 |
| 10:10 | Norte | Venta S2-20261217-004 · LL-DEP ×2 · total $2,400 |
| 10:30 | Norte | Venta S2-20261217-005 · LL-DEP ×1 · total $1,200 |
| 09:05 | Oriente | Venta S4-20261217-006 · LL-DEP ×3 · total $3,600 |
| 09:10 | Sur | Venta S3-20261217-007 · LL-DEP ×2 · total $2,400 |
| 09:15 | Poniente | Venta S5-20261217-008 · LL-DEP ×1 · total $1,200 |
| 09:45 | Poniente | Venta S5-20261217-009 · LL-TUR ×2 · total $2,200 |
| 10:15 | Sur | Apartado APT-S3-001 · Cliente Apartado Sur · LL-TUR ×1 · total $1,100 · anticipo $600 (se reserva/descuenta inventario). |
| 10:30 | Oriente | Venta S4-20261217-010 · LL-TUR ×2 · total $2,200 |
| 10:45 | Matriz | Compra/entrada OC-NORTE-001 · LL-DEP +6 pz · proveedor Proveedor Central · para Matriz |
| 11:00 | Norte | CANCELA venta S2-20261217-002 (Error de captura); se devuelve RN-17 ×1 al inventario. |
| 11:00 | Sofía Poniente | Compra/entrada OC-PONIENTE-001 · LL-TUR +4 pz · proveedor Proveedor Central · para Poniente |
| 11:15 | Matriz | Traspaso TRP-SIM-001 · LL-TUR ×3 · Matriz → Sur (Reabasto programado) |
| 11:30 | Matriz | Traspaso TRP-SIM-002 · RN-17 ×2 · Matriz → Oriente (Reabasto programado) |
| 12:00 | Norte | Norte recupera internet y sincroniza: sube ventas, cancelación y documentos; recibe la compra +6 de la matriz. Stock LL-DEP vuelve a positivo. |
| 12:00 | Oriente | Venta S4-20261217-011 · RN-17 ×1 · total $2,000 |
| 12:30 | Sur | Venta S3-20261217-012 · LL-TUR ×2 · total $2,200 |
| 12:30 | Poniente | Venta S5-20261217-013 · LL-TUR ×5 · total $5,500 |
| 13:00 | Poniente | Poniente recupera internet y sincroniza su venta, su compra local y documentos; recibe ecos sin duplicar. |
| 13:00 | Sur | Liquida apartado APT-S3-001: pago final $500 por EFECTIVO. Se crea venta formal; NO se vuelve a descontar inventario. |
| 13:30 | Matriz | Venta S1-20261217-014 · LL-DEP ×2 · total $2,400 |
| 14:00 | Norte | Venta S2-20261217-015 · LL-DEP ×3 · total $3,600 |
| 14:30 | Matriz | Compra/entrada OC-MATRIZ-001 · LL-DEP +12 pz · proveedor Proveedor Central · para Matriz |
| 15:00 | Poniente | Venta S5-20261217-016 · LL-DEP ×2 · total $2,400 |
| 16:00 | Sur | Venta S3-20261217-017 · RN-17 ×1 · total $2,000 |

## Inventario final: los tres mundos deben coincidir

Cada celda muestra **dispositivo de la sucursal / nube / copia de la matriz**.

| Sucursal | Producto | Local sucursal | Nube (saldo central) | Matriz | ✔ |
|---|---|---:|---:|---:|:---:|
| Matriz | LL-DEP | 30 | 30 | 30 | ✅ |
| Matriz | LL-TUR | 7 | 7 | 7 | ✅ |
| Matriz | RN-17 | 6 | 6 | 6 | ✅ |
| Norte | LL-DEP | 2 | 2 | 2 | ✅ |
| Norte | LL-TUR | 2 | 2 | 2 | ✅ |
| Norte | RN-17 | 2 | 2 | 2 | ✅ |
| Sur | LL-DEP | 2 | 2 | 2 | ✅ |
| Sur | LL-TUR | 5 | 5 | 5 | ✅ |
| Sur | RN-17 | 0 | 0 | 0 | ✅ |
| Oriente | LL-DEP | 5 | 5 | 5 | ✅ |
| Oriente | LL-TUR | 0 | 0 | 0 | ✅ |
| Oriente | RN-17 | 1 | 1 | 1 | ✅ |
| Poniente | LL-DEP | 0 | 0 | 0 | ✅ |
| Poniente | LL-TUR | 3 | 3 | 3 | ✅ |
| Poniente | RN-17 | 2 | 2 | 2 | ✅ |

## Controles verificados

- **Stock negativo transitorio:** Norte quedó en **-1** pieza(s) de LL-DEP mientras estaba offline (vendió antes de que llegara la compra). No se recortó a cero: al sincronizar recibió la entrada de +6 y quedó en 5; luego vendió 3 y cerró en 2.
- **Idempotencia:** la sincronización final de verificación no subió ni aplicó nada (0 eventos, 0 documentos). Reenviar los mismos datos no duplicó existencias.
- **Kardex central:** 27 eventos en total, repartidos por sucursal: s1=4, s2=9, s3=5, s4=4, s5=5.
- **Documentos centrales:** 19 en total (venta=18, apartado=1). La matriz ve 18 ventas (incluida la venta de mostrador propia y las de las 4 tiendas) y 1 apartado.
- **Apartado → liquidación:** el apartado descontó 1 LL-TUR al crearse en Sur; la liquidación generó venta formal y documento actualizado, pero **no volvió a descontar** inventario.
- **Cancelación:** Norte canceló sin internet una venta de rin; el reverso +1 se aplicó al sincronizar y la copia de la matriz quedó marcada como cancelada.
- **Traspasos:** Matriz→Sur (LL-TUR ×3) y Matriz→Oriente (RN-17 ×2) generaron salida y entrada; cada tienda recibió solo el movimiento que le correspondía y la matriz conservó el descuento.
- **RLS:** cada tienda descargó solo sus 3 productos/saldos; la matriz ve las 5 sucursales. El detalle de pruebas de permisos está en `tests/cloud.test.js` y `tests/sql.test.js`.

## Sincronizaciones realizadas

| Hora | Quién | Disparador | Subió eventos | Subió docs | Bajó eventos | Aplicó eventos | Bajó docs | Aplicó docs |
|---|---|---|---:|---:|---:|---:|---:|---:|
| 08:50 | Matriz | siembra inicial | 0 | 0 | 0 | 0 | 0 | 0 |
| 09:06 | Oriente | venta en línea | 1 | 1 | 1 | 0 | 1 | 0 |
| 09:11 | Sur | venta en línea | 1 | 1 | 1 | 0 | 1 | 0 |
| 10:16 | Sur | apartado | 1 | 1 | 1 | 0 | 1 | 0 |
| 10:31 | Oriente | venta en línea | 1 | 1 | 1 | 0 | 1 | 0 |
| 10:50 | Matriz | compra para Norte | 1 | 0 | 5 | 4 | 4 | 4 |
| 11:16 | Matriz | traspaso a Sur | 2 | 0 | 2 | 0 | 0 | 0 |
| 11:20 | Sur | recibe traspaso de Matriz | 0 | 0 | 1 | 1 | 0 | 0 |
| 11:31 | Matriz | traspaso a Oriente | 2 | 0 | 2 | 0 | 0 | 0 |
| 11:35 | Oriente | recibe traspaso de Matriz | 0 | 0 | 1 | 1 | 0 | 0 |
| 12:00 | Norte | Norte recupera internet | 7 | 5 | 8 | 1 | 5 | 0 |
| 12:01 | Oriente | venta de rin | 1 | 1 | 1 | 0 | 1 | 0 |
| 12:05 | Matriz | matriz recibe novedades de Norte/Oriente | 0 | 0 | 8 | 8 | 6 | 6 |
| 12:31 | Sur | venta en línea | 1 | 1 | 1 | 0 | 1 | 0 |
| 12:50 | Matriz | sin novedades relevantes | 0 | 0 | 1 | 1 | 1 | 1 |
| 13:00 | Poniente | Poniente recupera internet | 4 | 3 | 4 | 0 | 3 | 0 |
| 13:01 | Sur | liquidación de apartado | 0 | 2 | 0 | 0 | 2 | 0 |
| 13:05 | Matriz | matriz recibe novedades de Poniente/Sur | 0 | 0 | 4 | 4 | 5 | 5 |
| 13:31 | Matriz | venta de mostrador matriz | 1 | 1 | 1 | 0 | 1 | 0 |
| 14:01 | Norte | venta en línea | 1 | 1 | 1 | 0 | 1 | 0 |
| 14:31 | Matriz | compra para matriz | 1 | 0 | 2 | 1 | 1 | 1 |
| 15:01 | Poniente | venta en línea | 1 | 1 | 1 | 0 | 1 | 0 |
| 16:01 | Sur | venta en línea | 1 | 1 | 1 | 0 | 1 | 0 |
| 16:10 | Matriz | consolidación final | 0 | 0 | 2 | 2 | 2 | 2 |
| 16:15 | Matriz | verificación final idempotente | 0 | 0 | 0 | 0 | 0 | 0 |
| 16:15 | Norte | verificación final idempotente | 0 | 0 | 0 | 0 | 0 | 0 |
| 16:15 | Sur | verificación final idempotente | 0 | 0 | 0 | 0 | 0 | 0 |
| 16:15 | Oriente | verificación final idempotente | 0 | 0 | 0 | 0 | 0 | 0 |
| 16:15 | Poniente | verificación final idempotente | 0 | 0 | 0 | 0 | 0 | 0 |

> Nota: los “bajó” incluyen los ecos de los propios eventos/documentos ya empujados; el motor los reconoce por id y no los aplica dos veces. Por eso “bajó” puede ser mayor que “aplicó”.

## Cómo reproducirla

```bash
node scripts/simular-red.js
node tests/simulation.test.js
```
