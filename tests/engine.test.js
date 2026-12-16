'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('../pw-engine.js');

function baseDB() {
  return {
    sucursales: [{ id: 's1', nombre: 'Matriz' }, { id: 's2', nombre: 'Norte' }],
    inventario: [], rines: [], ventas: [], gastos: [], apartados: [], movimientos: [],
    historialUnificado: [], eventos: [], importaciones: [], cortesCerrados: [], config: {},
  };
}
function llanta(codigo, pz, extra = {}) {
  return Object.assign({ id: 'p-' + codigo, sucursal: 's1', codigo, descripcion: 'Llanta ' + codigo, marca: 'Marca', medida: '195/65R15', estado: 'Nuevo', costo: 800, precio: 1200, pz }, extra);
}
function ev(id, fecha, hora, delta, extra = {}) {
  return Object.assign({ id, fecha, hora, tipo: delta > 0 ? 'entrada' : 'venta', tipoProducto: 'llantas', codigo: 'LL-1', sucursal: 's1', delta }, extra);
}
function stock(db, codigo = 'LL-1', sucursal = 's1', tipo = 'llantas') {
  return E.stockActual(db, tipo, codigo, sucursal);
}

test('ordena por fecha/hora real y no recorta stock a cero (venta antes de la compra)', () => {
  const db = baseDB(); db.inventario.push(llanta('LL-1', 1));
  // Se entregan deliberadamente desordenados: venta 09:00, venta 11:00, compra 10:00.
  const eventos = [
    ev('venta-tarde', '2026-12-16', '11:00', -3),
    ev('venta-temprana', '2026-12-16', '09:00', -2),
    ev('compra', '2026-12-16', '10:00', 5),
  ];
  const r = E.aplicarEventos(db, eventos);
  assert.equal(r.aplicados.length, 3);
  // 1 - 2 = -1 (permitido), -1 + 5 = 4, 4 - 3 = 1.
  assert.equal(stock(db), 1);
  assert.deepEqual(db.eventos.map(e => e.id), ['venta-temprana', 'compra', 'venta-tarde']);
  const ventaTemprana = r.aplicados.find(x => x.evento.id === 'venta-temprana');
  assert.equal(ventaTemprana.stockAntes, 1);
  assert.equal(ventaTemprana.stockDespues, -1, 'el saldo negativo no debe recortarse a 0');
  assert.equal(r.aplicados.find(x => x.evento.id === 'compra').stockDespues, 4);
});

test('el resultado final es el mismo aunque los eventos lleguen en desorden', () => {
  const eventos = [
    ev('a', '2026-12-16', '09:00', -4),
    ev('b', '2026-12-16', '10:00', 2),
    ev('c', '2026-12-16', '11:00', 5),
    ev('d', '2026-12-16', '12:00', -1),
  ];
  const db1 = baseDB(); db1.inventario.push(llanta('LL-1', 0));
  E.aplicarEventos(db1, eventos);
  const db2 = baseDB(); db2.inventario.push(llanta('LL-1', 0));
  E.aplicarEventos(db2, eventos.slice().reverse());
  assert.equal(stock(db1), 2);
  assert.equal(stock(db1), stock(db2));
  assert.deepEqual(db2.eventos.map(e => e.id), ['a', 'b', 'c', 'd']);
});

test('idempotencia: aplicar dos veces el mismo lote no duplica movimientos ni descuentos', () => {
  const db = baseDB(); db.inventario.push(llanta('LL-1', 10));
  const eventos = [ev('v1', '2026-12-16', '09:00', -3), ev('e1', '2026-12-16', '10:00', 5)];
  E.aplicarEventos(db, eventos);
  assert.equal(stock(db), 12);
  const r2 = E.aplicarEventos(db, eventos);
  assert.equal(r2.aplicados.length, 0);
  assert.equal(r2.duplicados.length, 2);
  assert.equal(stock(db), 12);
  assert.equal(db.eventos.length, 2);
  const single = E.aplicarEvento(db, eventos[0]);
  assert.equal(single.duplicado, true);
  assert.equal(single.aplicado, false);
});

test('un descuento sin existencias crea saldo negativo visible; una entrada posterior lo compensa', () => {
  const db = baseDB(); db.rines.push({ id: 'r1', sucursal: 's1', codigo: 'RN-1', marca: 'Enkei', medida_rin: 17, ancho: '7J', barrenacion: '5x114.3', estado: 'Nuevo', pz: 0, costo: 1000, precio: 1800 });
  E.aplicarEvento(db, { id: 'r-venta', fecha: '2026-12-16', hora: '09:00', tipo: 'venta', tipoProducto: 'rines', codigo: 'RN-1', delta: -2, sucursal: 's1' });
  assert.equal(stock(db, 'RN-1', 's1', 'rines'), -2);
  E.aplicarEvento(db, { id: 'r-compra', fecha: '2026-12-16', hora: '10:00', tipo: 'entrada', tipoProducto: 'rines', codigo: 'RN-1', delta: 5, sucursal: 's1' });
  assert.equal(stock(db, 'RN-1', 's1', 'rines'), 3);
  assert.equal(db.rines.length, 1, 'no debe duplicar la fila del producto');
});

test('un evento de venta por un producto inexistente crea el placeholder en negativo (no se pierde el movimiento)', () => {
  const db = baseDB();
  const r = E.aplicarEvento(db, ev('v-missing', '2026-12-16', '09:00', -4, { codigo: 'NUEVO-99', descripcionProducto: 'Llanta nueva' }));
  assert.equal(r.aplicado, true);
  assert.equal(db.inventario.length, 1);
  assert.equal(stock(db, 'NUEVO-99'), -4);
  E.aplicarEvento(db, ev('compra-missing', '2026-12-16', '10:00', 10, { codigo: 'NUEVO-99' }));
  assert.equal(stock(db, 'NUEVO-99'), 6);
  assert.equal(db.inventario.length, 1);
});

function venta(extra = {}) {
  return Object.assign({
    id: 'v1', uid: 'v1', vale: 'MAT-20261216-001', fecha: '2026-12-16', hora: '09:15', vendedor: 'Ana', sucursal: 's1',
    productos: [{ tipo: 'lnt', codigo: 'LL-1', pz: 2, desc: 'Llanta', costo: 800, precio: 1200 }], cancelada: false,
  }, extra);
}

test('eventos de venta, liquidación de apartado y cancelación', () => {
  const v = venta();
  const outs = E.eventosDeVenta(v);
  assert.equal(outs.length, 1);
  assert.equal(outs[0].delta, -2);
  assert.equal(outs[0].tipo, 'venta');
  // Mismo id si se deriva del CSV (mismos campos sucursal/fecha/folio)
  const idCsv = E.idEventoVenta({ sucursal: 's1', fecha: '2026-12-16', vale: 'MAT-20261216-001' }, 'llantas', 'LL-1', 0, 'out');
  assert.equal(outs[0].id, idCsv);

  // La venta que genera la liquidación de un apartado NO debe descontar otra vez.
  assert.equal(E.eventosDeVenta({ ...v, esLiquidacionApartado: true }).length, 0);
  // La cancelación devuelve exactamente las mismas piezas, con otro id.
  const rev = E.eventosReversoVenta({ ...v, cancelada: true, fechaCancelacion: '2026-12-16', horaCancelacion: '10:00' });
  assert.equal(rev.length, 1);
  assert.equal(rev[0].delta, 2);
  assert.equal(rev[0].tipo, 'devolucion_venta');
  assert.notEqual(rev[0].id, outs[0].id);

  const db = baseDB(); db.inventario.push(llanta('LL-1', 5));
  E.aplicarEventos(db, [...outs, ...rev]);
  assert.equal(stock(db), 5);
});

test('apartado y su cancelación generan eventos simétricos; el liquidado no vuelve a descontar', () => {
  const a = {
    id: 'a1', uid: 'a1', folio: 'APT-1', fecha: '2026-12-16', hora: '10:00', cliente: 'Luis', sucursal: 's1', vendedor: 'Ana',
    productos: [{ tipo: 'rin', codigo: 'RN-9', pz: 1, desc: 'Rin', costo: 800, precio: 1500 }], estado: 'activo',
  };
  const out = E.eventosDeApartado(a);
  assert.equal(out.length, 1); assert.equal(out[0].tipo, 'apartado'); assert.equal(out[0].delta, -1); assert.equal(out[0].tipoProducto, 'rines');
  assert.equal(E.eventosDeApartado({ ...a, estado: 'liquidado' }).length, 1, 'liquidado no genera otro descuento');
  const canc = E.eventosDeApartado({ ...a, estado: 'cancelado', fechaCancelacion: '2026-12-17', horaCancelacion: '12:00' });
  assert.equal(canc.length, 2);
  assert.deepEqual(canc.map(e => e.delta).sort((x, y) => x - y), [-1, 1]);
  const rev = canc.filter(e => e.tipo === 'cancelacion_apartado');
  assert.equal(rev.length, 1); assert.equal(rev[0].fecha, '2026-12-17');

  const db = baseDB(); db.rines.push({ id: 'r', sucursal: 's1', codigo: 'RN-9', marca: 'X', estado: 'Nuevo', medida_rin: 17, ancho: '7J', barrenacion: '5x114.3', offset: '40', centro: '73.1', material: 'Aluminio', costo: 800, precio: 1500, pz: 2 });
  E.aplicarEventos(db, out); assert.equal(stock(db, 'RN-9', 's1', 'rines'), 1);
  E.aplicarEventos(db, rev); assert.equal(stock(db, 'RN-9', 's1', 'rines'), 2);
  const r2 = E.aplicarEventos(db, rev); assert.equal(r2.duplicados.length, 1); assert.equal(stock(db, 'RN-9', 's1', 'rines'), 2);
});

test('traspaso: aplica ambas piernas una sola vez y crea el producto en destino con metadatos', () => {
  const db = baseDB(); db.inventario.push(llanta('LL-1', 5, { id: 'origen-id', sucursal: 's1' }));
  const eventos = E.eventosDeTraspaso({
    traspasoId: 'TRP-TEST-1', tipoProducto: 'llantas', codigo: 'LL-1', cantidad: 3, origen: 's1', destino: 's2',
    fecha: '2026-12-16', hora: '11:30', origenNombre: 'Matriz', destinoNombre: 'Norte', motivo: 'Traspaso', folio: 'REF-1',
    producto: E.clonar(db.inventario[0]),
  });
  assert.equal(eventos.length, 2);
  assert.deepEqual(eventos.map(e => [e.tipo, e.delta, e.sucursal]).sort(), [['traspaso_entrada', 3, 's2'], ['traspaso_salida', -3, 's1']].sort());
  const r = E.aplicarEventos(db, eventos);
  assert.equal(r.aplicados.length, 2);
  assert.equal(stock(db, 'LL-1', 's1'), 2);
  assert.equal(stock(db, 'LL-1', 's2'), 3);
  const destino = E.buscarItem(db, 'llantas', 'LL-1', 's2');
  assert.notEqual(destino.id, 'origen-id', 'la fila creada en destino no debe compartir id con la de origen');
  assert.equal(destino.descripcion, 'Llanta LL-1');
  assert.equal(destino.marca, 'Marca');
  // Reimportar no duplica
  E.aplicarEventos(db, eventos);
  assert.equal(stock(db, 'LL-1', 's1'), 2);
  assert.equal(stock(db, 'LL-1', 's2'), 3);
});

test('el paquete de CUALQUIERA de las dos sucursales incluye ambas piernas del traspaso', () => {
  const db = baseDB(); db.inventario.push(llanta('LL-1', 5));
  const eventos = E.eventosDeTraspaso({
    traspasoId: 'TRP-TEST-2', tipoProducto: 'llantas', codigo: 'LL-1', cantidad: 3, origen: 's1', destino: 's2',
    fecha: '2026-12-16', hora: '11:30', producto: E.clonar(db.inventario[0]),
  });
  E.aplicarEventos(db, eventos);
  // También se registra la salida/entrada como movimientos de la versión anterior (no relevantes aquí).
  const pDesdeOrigen = E.construirPaqueteSucursal(db, 's1', { exportadoEn: '2026-12-16T18:00:00.000Z' });
  const pDesdeDestino = E.construirPaqueteSucursal(db, 's2', { exportadoEn: '2026-12-16T18:00:00.000Z' });
  assert.deepEqual(pDesdeOrigen.eventos.map(e => e.id).sort(), ['traspaso:TRP-TEST-2:in', 'traspaso:TRP-TEST-2:out']);
  assert.deepEqual(pDesdeDestino.eventos.map(e => e.id).sort(), ['traspaso:TRP-TEST-2:in', 'traspaso:TRP-TEST-2:out']);

  // La matriz tenía el stock inicial (5 en origen) y ninguno en destino.
  const admin = baseDB(); admin.inventario.push(llanta('LL-1', 5, { id: 'origen-id' }));
  const plan = E.planificarImportacion(admin, pDesdeDestino);
  assert.equal(plan.timeline.length, 2);
  E.aplicarEventos(admin, plan.eventosNuevos);
  assert.equal(stock(admin, 'LL-1', 's1'), 2);
  assert.equal(stock(admin, 'LL-1', 's2'), 3);
});

function legacyPayload() {
  const normal = venta();
  const cancelada = venta({ id: 'v2', uid: 'v2', vale: 'MAT-20261216-002', hora: '10:00', cancelada: true, fechaCancelacion: '2026-12-16', horaCancelacion: '10:30' });
  const liquidacion = venta({ id: 'v3', uid: 'v3', vale: 'MAT-20261216-003', hora: '11:00', esLiquidacionApartado: true });
  const aptActivo = { id: 'a1', uid: 'a1', folio: 'APT-1', fecha: '2026-12-16', hora: '12:00', cliente: 'Luis', sucursal: 's1', estado: 'activo', productos: [{ tipo: 'rin', codigo: 'RN-9', pz: 1, desc: 'Rin' }] };
  const aptCancelado = { id: 'a2', uid: 'a2', folio: 'APT-2', fecha: '2026-12-16', hora: '13:00', cliente: 'Ana', sucursal: 's1', estado: 'cancelado', fechaCancelacion: '2026-12-16', horaCancelacion: '14:00', productos: [{ tipo: 'rin', codigo: 'RN-9', pz: 2, desc: 'Rin' }] };
  return {
    _meta: { tipo: 'exportacion_sucursal', version: '1.0', sucursalId: 's1', sucursalNombre: 'Matriz', exportadoEn: '2026-12-16T20:00:00.000Z', exportadoPor: 'Ana' },
    sucursales: [{ id: 's1', nombre: 'Matriz' }, { id: 's2', nombre: 'Norte' }],
    ventas: [normal, cancelada, liquidacion], gastos: [], apartados: [aptActivo, aptCancelado], historialUnificado: [],
    movimientos: [
      { tipo: 'traspaso', traspasoId: 'TRP-OLD-1', subTipo: 'salida', tipoProducto: 'llantas', sucursal: 's1', codigo: 'LL-1', cantidad: 1, fecha: '2026-12-16', hora: '15:00', motivo: 'Traspaso → Norte: cambio', descripcion: 'Llanta — Traspaso → Norte: cambio' },
      { tipo: 'traspaso', traspasoId: 'TRP-OLD-1', subTipo: 'entrada', tipoProducto: 'llantas', sucursal: 's2', codigo: 'LL-1', cantidad: 1, fecha: '2026-12-16', hora: '15:00', motivo: 'Traspaso ← Matriz: cambio', descripcion: 'Llanta — Traspaso ← Matriz: cambio' },
    ],
    inventario: [llanta('LL-1', 1)], rines: [],
  };
}

test('compatibilidad v1: deriva ventas, devoluciones, apartados y traspasos; ignora liquidaciones de apartado', () => {
  const db = baseDB();
  const { eventos, advertencias } = E.derivarEventosLegacy(legacyPayload(), db);
  assert.equal(advertencias.length, 0);
  const count = t => eventos.filter(e => e.tipo === t).length;
  assert.equal(count('venta'), 2, 'venta normal + venta cancelada (su salida original)');
  assert.equal(count('devolucion_venta'), 1);
  assert.equal(count('apartado'), 2);
  assert.equal(count('cancelacion_apartado'), 1);
  assert.equal(count('traspaso_salida'), 1);
  assert.equal(count('traspaso_entrada'), 1);
  assert.equal(eventos.filter(e => e.refFolio === 'MAT-20261216-003').length, 0, 'la venta de liquidación de apartado no genera salida');
  // El traspaso v1 de una sola pierna se completa con la pierna que falta.
  const onlyOne = legacyPayload(); onlyOne.movimientos = onlyOne.movimientos.filter(m => m.subTipo === 'salida');
  const d2 = E.derivarEventosLegacy(onlyOne, baseDB());
  assert.equal(d2.eventos.filter(e => e.tipo === 'traspaso_entrada').length, 1, 'infiere el destino desde el motivo');
  assert.equal(d2.eventos.find(e => e.tipo === 'traspaso_entrada').sucursal, 's2');
});

test('v1: reimportar tras una cancelación solo aplica la devolución nueva (no vuelve a descontar)', () => {
  const data = legacyPayload();
  // Simplificamos: solo la venta normal, sin apartados ni traspasos.
  data.ventas = [data.ventas[0]]; data.apartados = []; data.movimientos = []; data.inventario = [];
  const admin = baseDB(); admin.inventario.push(llanta('LL-1', 10));
  E.aplicarEventos(admin, E.planificarImportacion(admin, data).eventosNuevos);
  assert.equal(stock(admin), 8);
  // Simula que la sucursal canceló la venta y reexportó (aún en formato v1).
  data.ventas[0] = { ...data.ventas[0], cancelada: true, fechaCancelacion: '2026-12-16', horaCancelacion: '11:00' };
  data._meta.exportadoEn = '2026-12-16T21:00:00.000Z';
  const plan2 = E.planificarImportacion(admin, data);
  assert.equal(plan2.timeline.length, 1);
  assert.equal(plan2.timeline[0].evento.tipo, 'devolucion_venta');
  E.aplicarEventos(admin, plan2.eventosNuevos);
  assert.equal(stock(admin), 10);
});

test('conciliación: las diferencias contra el inventario reportado se aplican una sola vez y convergen', () => {
  const data = legacyPayload();
  data.ventas = [venta({ cancelada: false })]; data.apartados = []; data.movimientos = [];
  // La sucursal dice tener 4 pz; el cálculo desde la matriz da 10 - 2 = 8 → diferencia -4.
  data.inventario = [llanta('LL-1', 4)];
  const admin = baseDB(); admin.inventario.push(llanta('LL-1', 10));
  const plan = E.planificarImportacion(admin, data);
  assert.equal(plan.timeline.length, 1);
  assert.equal(plan.diferencias.length, 1);
  assert.deepEqual([plan.diferencias[0].calculado, plan.diferencias[0].reportado, plan.diferencias[0].diferencia], [8, 4, -4]);
  const conc = E.eventosDeConciliacion(plan.diferencias, data._meta, '2026-12-16', '20:05');
  assert.equal(conc.length, 1); assert.equal(conc[0].tipo, 'conciliacion'); assert.equal(conc[0].delta, -4);
  const r = E.aplicarEventos(admin, [...plan.eventosNuevos, ...conc]);
  assert.equal(r.aplicados.length, 2);
  assert.equal(stock(admin), 4);
  // Reimportar el mismo paquete no genera eventos nuevos ni diferencias.
  const plan2 = E.planificarImportacion(admin, data);
  assert.equal(plan2.timeline.length, 0);
  assert.equal(plan2.diferencias.length, 0);
  assert.equal(plan2.eventosDuplicados, 1);
});

test('paquete v2: ida y vuelta sucursal→matriz con venta, compra y cancelación; sin duplicar', () => {
  const admin = baseDB(); admin.inventario.push(llanta('LL-1', 3));
  const branch = E.clonar(admin);
  const v = venta({ uid: 'venta-uid-1', id: 'venta-uid-1', vale: 'MAT-20261216-010', productos: [{ tipo: 'lnt', codigo: 'LL-1', pz: 1, desc: 'Llanta', costo: 800, precio: 1200 }] });
  // La sucursal vende 1 (por kardex) y luego recibe 4 piezas compradas.
  E.aplicarEventos(branch, E.eventosDeVenta(v));
  E.aplicarEventos(branch, [{ id: 'compra-1', fecha: '2026-12-16', hora: '10:00', tipo: 'entrada', tipoProducto: 'llantas', codigo: 'LL-1', delta: 4, sucursal: 's1' }]);
  assert.equal(stock(branch), 6);
  branch.ventas.push(v);
  branch._meta = null;
  const p1 = E.construirPaqueteSucursal(branch, 's1', { exportadoEn: '2026-12-16T18:00:00.000Z', exportadoPor: 'Ana' });
  const plan = E.planificarImportacion(admin, p1);
  assert.equal(plan.esV2, true);
  assert.equal(plan.timeline.length, 2);
  assert.deepEqual(plan.timeline.map(t => t.evento.tipo), ['venta', 'entrada'], 'la venta fue a las 09:15 y la compra a las 10:00');
  E.aplicarEventos(admin, plan.eventosNuevos);
  assert.equal(stock(admin), 6);
  assert.equal(stock(admin), stock(branch));

  // Reimportar el mismo paquete no hace nada.
  const planDup = E.planificarImportacion(admin, p1);
  assert.equal(planDup.timeline.length, 0);
  assert.equal(planDup.diferencias.length, 0);

  // La sucursal cancela la venta y reexporta: la matriz solo debe aplicar la devolución.
  E.aplicarEventos(branch, E.eventosReversoVenta({ ...v, cancelada: true, fechaCancelacion: '2026-12-16', horaCancelacion: '11:00' }));
  v.cancelada = true; v.fechaCancelacion = '2026-12-16'; v.horaCancelacion = '11:00';
  assert.equal(stock(branch), 7);
  const p2 = E.construirPaqueteSucursal(branch, 's1', { exportadoEn: '2026-12-16T19:00:00.000Z' });
  const plan2 = E.planificarImportacion(admin, p2);
  assert.equal(plan2.timeline.length, 1);
  assert.equal(plan2.timeline[0].evento.tipo, 'devolucion_venta');
  E.aplicarEventos(admin, plan2.eventosNuevos);
  assert.equal(stock(admin), 7);
  assert.equal(stock(admin), stock(branch));
});

test('migrarDB normaliza sucursales guardadas por nombre y crea las colecciones nuevas', () => {
  const db = { sucursales: [{ id: 's1', nombre: 'Matriz' }], inventario: [{ codigo: 'A', sucursal: 'Matriz', pz: 1 }], rines: [], ventas: [{ id: 1, sucursal: 'Matriz' }], config: {} };
  const cambio = E.migrarDB(db);
  assert.equal(cambio, true);
  assert.equal(db.inventario[0].sucursal, 's1');
  assert.equal(db.ventas[0].sucursal, 's1');
  assert.ok(db.inventario[0].id);
  assert.deepEqual(db.eventos, []);
  assert.deepEqual(db.importaciones, []);
});
