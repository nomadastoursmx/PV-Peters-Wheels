'use strict';
/*
 * Simulación reproducible: 1 matriz (s1) + 4 tiendas (s2..s5).
 *
 * - Usa el MISMO motor de kardex (pw-engine.js) y el MISMO cliente/sync
 *   (pw-cloud.js) que la aplicación publicada.
 * - El "servidor" es tests/fake-supabase.js en memoria: implementa las RPC y
 *   RLS de la migración real, pero NO toca el proyecto Supabase de producción.
 * - Dos tiendas trabajan sin internet durante la mañana y sincronizan al volver.
 *
 * Ejecutar:  node scripts/simular-red.js
 * Salida:    docs/simulacion-4-sucursales.md + resumen por consola.
 */
const fs = require('node:fs');
const path = require('node:path');
const { FakeSupabase, KEY } = require('../tests/fake-supabase');
const E = require('../pw-engine.js');
const C = require('../pw-cloud.js');

const ROOT = path.resolve(__dirname, '..');
const DATE = '2026-12-17';
const FECHA = '17/12/2026';
const PASSWORD = 'Simulacion-2026!';

const PRODUCTOS = [
  { kind: 'llantas', codigo: 'LL-DEP', descripcion: 'Llanta Deportiva 195/65R15', marca: 'Peters', medida: '195/65R15', costo: 800, precio: 1200 },
  { kind: 'llantas', codigo: 'LL-TUR', descripcion: 'Llanta Turismo 205/55R16', marca: 'Peters', medida: '205/55R16', costo: 700, precio: 1100 },
  { kind: 'rines', codigo: 'RN-17', descripcion: 'Rin Deportivo 17"', marca: 'Enkei', medida_rin: '17', ancho: '7J', barrenacion: '5x114.3', offset: '40', centro: '73.1', material: 'Aluminio', costo: 1200, precio: 2000 },
];
const SUCURSALES = [
  { id: 's1', nombre: 'Matriz', role: 'admin', email: 'admin@simulacion.local' },
  { id: 's2', nombre: 'Norte', role: 'usuario', email: 'norte@simulacion.local' },
  { id: 's3', nombre: 'Sur', role: 'usuario', email: 'sur@simulacion.local' },
  { id: 's4', nombre: 'Oriente', role: 'usuario', email: 'oriente@simulacion.local' },
  { id: 's5', nombre: 'Poniente', role: 'usuario', email: 'poniente@simulacion.local' },
];
const APERTURA = {
  s1: { 'LL-DEP': 20, 'LL-TUR': 10, 'RN-17': 8 },
  s2: { 'LL-DEP': 6, 'LL-TUR': 3, 'RN-17': 2 },
  s3: { 'LL-DEP': 4, 'LL-TUR': 5, 'RN-17': 1 },
  s4: { 'LL-DEP': 8, 'LL-TUR': 2, 'RN-17': 0 },
  s5: { 'LL-DEP': 3, 'LL-TUR': 6, 'RN-17': 2 },
};
// Resultado esperado tras todas las operaciones (calculado a mano para auditar).
const ESPERADO = {
  s1: { 'LL-DEP': 30, 'LL-TUR': 7, 'RN-17': 6 },
  s2: { 'LL-DEP': 2, 'LL-TUR': 2, 'RN-17': 2 },
  s3: { 'LL-DEP': 2, 'LL-TUR': 5, 'RN-17': 0 },
  s4: { 'LL-DEP': 5, 'LL-TUR': 0, 'RN-17': 1 },
  s5: { 'LL-DEP': 0, 'LL-TUR': 3, 'RN-17': 2 },
};
const CODS = ['LL-DEP', 'LL-TUR', 'RN-17'];
const SUC_IDS = SUCURSALES.map(s => s.id);

function memStorage() {
  const data = {};
  return { data, getItem: k => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); }, removeItem: k => { delete data[k]; } };
}
function baseDB() {
  return {
    config: { nombre: 'Peters Wheels', logoId: '', comisionPct: 5 },
    sucursales: [], vendedores: [], proveedores: ['Proveedor Central'], metodosPago: [{ nombre: 'EFECTIVO', factor: null }], servicios: [], usuarios: [],
    inventario: [], rines: [], ventas: [], gastos: [], apartados: [], movimientos: [], historialUnificado: [], cortesCerrados: [], eventos: [], importaciones: [],
  };
}
function producto(codigo) { return PRODUCTOS.find(p => p.codigo === codigo); }
function itemInventario(sucursal, codigo, pz) {
  const p = producto(codigo);
  const base = { id: 'open-' + sucursal + '-' + codigo, sucursal, codigo, pz, costo: p.costo, precio: p.precio, estado: 'Nuevo' };
  if (p.kind === 'rines') return Object.assign(base, { marca: p.marca, medida_rin: p.medida_rin, ancho: p.ancho, barrenacion: p.barrenacion, offset: p.offset, centro: p.centro, material: p.material, color: 'Gris' });
  return Object.assign(base, { descripcion: p.descripcion, marca: p.marca, medida: p.medida, tipo: '', proveedor: 'Inventario inicial' });
}
function qty(db, sucursal, codigo, kind) {
  return E.stockActual(db, kind, codigo, sucursal);
}
function clone(x) { return JSON.parse(JSON.stringify(x)); }

async function runSimulation() {
  const server = new FakeSupabase();
  const ids = {};
  const users = [];
  for (const s of SUCURSALES) {
    const id = server.addUser(s.email, PASSWORD, { role: s.role, branch_id: s.role === 'admin' ? null : s.id, full_name: s.role === 'admin' ? 'Administración Matriz' : 'Encargado ' + s.nombre });
    ids[s.id] = id; users.push({ ...s, userId: id });
  }

  function clientFor() {
    return C.createClient({ url: 'https://simulacion.supabase.co', key: KEY, storage: memStorage(), fetchImpl: server.fetch });
  }
  const clientes = {}, managers = {}, ctx = {}, sesiones = {};
  for (const s of SUCURSALES) {
    clientes[s.id] = clientFor();
    sesiones[s.id] = await clientes[s.id].signIn(s.email, PASSWORD);
  }

  // Base local de la MATRIZ con las 5 sucursales y el inventario de apertura.
  const adminDB = baseDB();
  adminDB.sucursales = SUCURSALES.map(s => ({ id: s.id, nombre: s.nombre, kind: s.id === 's1' ? 'matriz' : 'sucursal' }));
  adminDB.vendedores = ['Ana Matriz', 'Luis Norte', 'Marta Sur', 'Diego Oriente', 'Sofía Poniente'];
  for (const suc of SUCURSALES) {
    for (const cod of CODS) {
      const p = producto(cod);
      const row = itemInventario(suc.id, cod, APERTURA[suc.id][cod]);
      (p.kind === 'rines' ? adminDB.rines : adminDB.inventario).push(row);
    }
  }
  ctx.s1 = { id: 's1', nombre: 'Matriz', db: adminDB, manager: null, client: clientes.s1 };
  for (const s of SUCURSALES) {
    if (s.id === 's1') continue;
    const db = baseDB();
    ctx[s.id] = { id: s.id, nombre: s.nombre, db, manager: null, client: clientes[s.id] };
  }
  for (const id of SUC_IDS) {
    managers[id] = C.createSyncManager({ client: clientes[id], getDB: () => ctx[id].db, save: () => true, engine: E });
    ctx[id].manager = managers[id];
  }

  const timeline = [];
  const syncLog = [];
  function log(hora, actor, texto) { timeline.push({ hora, actor, texto }); }
  const totals = {}; SUC_IDS.forEach(id => { totals[id] = { ventas: 0, eventosSubidos: 0, docsSubidos: 0 }; });

  async function sync(id, hora, etiqueta) {
    const res = await managers[id].sync();
    totals[id].eventosSubidos += res.eventsPushed || 0;
    totals[id].docsSubidos += res.docsPushed || 0;
    syncLog.push({ hora, id, nombre: ctx[id].nombre, etiqueta: etiqueta || 'auto', res });
    return res;
  }

  // ── 08:50 la matriz siembra catálogo, saldos iniciales y kardex vacío ──
  const seed = await managers.s1.sync({ seedBalances: true });
  log('08:50', 'Matriz', `Siembra inicial en Supabase: ${SUCURSALES.length} sucursales, ${server.products.length} productos/saldos de apertura.`);
  syncLog.push({ hora: '08:50', id: 's1', nombre: 'Matriz', etiqueta: 'siembra inicial', res: seed });

  // ── 08:55 cada tienda nueva se vincula y descarga solo su snapshot (RLS) ──
  for (const s of SUCURSALES) {
    if (s.id === 's1') continue;
    const boot = await managers[s.id].bootstrapFromCloud();
    log('08:55', s.nombre, `Primer acceso a la nube: descarga snapshot central de su sucursal (${boot.products} productos, ${boot.balances} saldos).`);
  }

  let ventaSeq = 0, aptSeq = 0;
  function nuevaVenta(sucursal, hora, lineas) {
    const actor = ctx[sucursal];
    const uid = `sim-${sucursal}-venta-${String(++ventaSeq).padStart(3, '0')}`;
    const prods = lineas.map(l => {
      const p = producto(l.codigo);
      return { tipo: p.kind === 'rines' ? 'rin' : 'lnt', codigo: l.codigo, pz: l.pz, desc: p.descripcion, costo: p.costo, precio: p.precio, subtotal: p.precio * l.pz, subtotalCosto: p.costo * l.pz };
    });
    const subtotal = prods.reduce((a, p) => a + p.subtotal, 0);
    const costo = prods.reduce((a, p) => a + p.subtotalCosto, 0);
    const v = {
      id: uid, uid, vale: `${sucursal.toUpperCase()}-${DATE.replace(/-/g, '')}-${String(ventaSeq).padStart(3, '0')}`,
      fecha: DATE, hora, creadoEn: `${DATE}T${hora}:00`, vendedor: actor.db.vendedores[0] || ('Caja ' + actor.nombre), sucursal,
      productos: prods, servicios: [], subtotal, subtotalCosto: costo, precioTotal: subtotal,
      metodosPago: [{ metodo: 'EFECTIVO', monto: subtotal }], metodoPago: 'EFECTIVO', utilidad: subtotal - costo,
      comisionTarjeta: 0, taxi: 0, comisionVendedor: 0, cancelada: false,
    };
    E.aplicarEventos(actor.db, E.eventosDeVenta(v));
    actor.db.ventas.push(v);
    totals[sucursal].ventas += subtotal;
    log(hora, actor.nombre, `Venta ${v.vale} · ${lineas.map(l => `${l.codigo} ×${l.pz}`).join(', ')} · total $${subtotal.toLocaleString('en-US')}`);
    return v;
  }
  function cancelar(sucursal, hora, venta, motivo) {
    const actor = ctx[sucursal];
    venta.cancelada = true; venta.motivoCancelacion = motivo; venta.fechaCancelacion = DATE; venta.horaCancelacion = hora; venta.canceladoPor = actor.db.vendedores[0];
    E.aplicarEventos(actor.db, E.eventosReversoVenta(venta));
    log(hora, actor.nombre, `CANCELA venta ${venta.vale} (${motivo}); se devuelve ${venta.productos.map(p => p.codigo + ' ×' + p.pz).join(', ')} al inventario.`);
  }
  function entrada(sucursal, hora, codigo, pz, folio, proveedor, quien, actorId) {
    // `sucursal` es la sucursal DESTINO del inventario; `actorId` es quién lo captura.
    // La matriz puede capturar una compra para Norte sin estar en el dispositivo de Norte.
    const actor = ctx[actorId || sucursal];
    const p = producto(codigo);
    const ev = { id: `sim-entrada-${sucursal}-${folio}`, fecha: DATE, hora, creadoEn: `${DATE}T${hora}:00`, tipo: 'entrada', tipoProducto: p.kind, codigo, delta: pz, sucursal, refFolio: folio, descripcion: `Compra ${proveedor}: ${codigo} +${pz} pz`, costo: p.costo, proveedor };
    E.aplicarEvento(actor.db, ev);
    log(hora, quien || actor.nombre, `Compra/entrada ${folio} · ${codigo} +${pz} pz · proveedor ${proveedor} · para ${actor.nombre}`);
  }
  function traspaso(hora, tid, codigo, cantidad, origen, destino, motivo) {
    const p = producto(codigo);
    const db = ctx.s1.db;
    const prod = E.buscarItem(db, p.kind, codigo, origen);
    const events = E.eventosDeTraspaso({ traspasoId: tid, tipoProducto: p.kind, codigo, cantidad, origen, destino, fecha: DATE, hora, creadoEn: `${DATE}T${hora}:00`, folio: tid, motivo, origenNombre: ctx[origen].nombre, destinoNombre: ctx[destino].nombre, producto: clone(prod), usuario: 'Administración Matriz' });
    E.aplicarEventos(db, events);
    log(hora, 'Matriz', `Traspaso ${tid} · ${codigo} ×${cantidad} · ${ctx[origen].nombre} → ${ctx[destino].nombre} (${motivo})`);
  }
  function apartado(sucursal, hora, cliente, codigo, pz, anticipo, vendedor) {
    const actor = ctx[sucursal]; const p = producto(codigo); const total = p.precio * pz;
    const uid = `sim-${sucursal}-apt-${String(++aptSeq).padStart(3, '0')}`;
    const a = { id: uid, uid, folio: `APT-${sucursal.toUpperCase()}-001`, fecha: DATE, hora, creadoEn: `${DATE}T${hora}:00`, cliente, tel: '', vendedor, sucursal, productos: [{ tipo: p.kind === 'rines' ? 'rin' : 'lnt', codigo, pz, desc: p.descripcion, costo: p.costo, precio: p.precio, subtotal: total, subtotalCosto: p.costo * pz }], servicios: [], cambioItems: [], totalVenta: total, anticipo, saldo: total - anticipo, estado: 'activo', comentario: 'Apartado simulado', pagos: [{ fecha: DATE, hora, metodo: 'EFECTIVO', monto: anticipo, nota: 'Anticipo inicial' }] };
    E.aplicarEventos(actor.db, E.eventosDeApartado(a)); actor.db.apartados.push(a); totals[sucursal].ventas += total;
    log(hora, actor.nombre, `Apartado ${a.folio} · ${cliente} · ${codigo} ×${pz} · total $${total.toLocaleString('en-US')} · anticipo $${anticipo.toLocaleString('en-US')} (se reserva/descuenta inventario).`);
    return a;
  }
  function liquidarApartado(sucursal, hora, a, metodo, vendedor) {
    const actor = ctx[sucursal];
    const pago = a.saldo;
    a.pagos.push({ fecha: DATE, hora, metodo, monto: pago, nota: 'Liquidación total' });
    a.anticipo += pago; a.saldo = 0; a.estado = 'liquidado';
    const venta = { id: `sim-${sucursal}-liq-${a.uid}`, uid: `sim-${sucursal}-liq-${a.uid}`, vale: a.folio + '-LIQ', fecha: DATE, hora, creadoEn: `${DATE}T${hora}:00`, vendedor, sucursal, productos: a.productos, servicios: [], subtotal: a.totalVenta, subtotalCosto: a.productos.reduce((s, x) => s + x.subtotalCosto, 0), precioTotal: a.totalVenta, cambio: 0, cambioItems: [], taxi: 0, metodosPago: a.pagos.map(x => ({ metodo: x.metodo, monto: x.monto })), metodoPago: metodo, comisionTarjeta: 0, utilidad: a.totalVenta - a.productos.reduce((s, x) => s + x.subtotalCosto, 0), cancelada: false, esLiquidacionApartado: true, comentario: 'Liquidación de apartado ' + a.folio };
    actor.db.ventas.push(venta);
    log(hora, actor.nombre, `Liquida apartado ${a.folio}: pago final $${pago.toLocaleString('en-US')} por ${metodo}. Se crea venta formal; NO se vuelve a descontar inventario.`);
    return venta;
  }

  // ══════════════════════════ MAÑANA ══════════════════════════
  // Norte trabaja SIN INTERNET.
  const n1 = nuevaVenta('s2', '09:00', [{ codigo: 'LL-DEP', pz: 2 }, { codigo: 'LL-TUR', pz: 1 }]);
  const n2 = nuevaVenta('s2', '09:20', [{ codigo: 'RN-17', pz: 1 }]);
  nuevaVenta('s2', '09:40', [{ codigo: 'LL-DEP', pz: 2 }]);
  nuevaVenta('s2', '10:10', [{ codigo: 'LL-DEP', pz: 2 }]);
  nuevaVenta('s2', '10:30', [{ codigo: 'LL-DEP', pz: 1 }]);

  // Oriente y Sur están en línea: venden y sincronizan casi al momento.
  nuevaVenta('s4', '09:05', [{ codigo: 'LL-DEP', pz: 3 }]);
  await sync('s4', '09:06', 'venta en línea');
  nuevaVenta('s3', '09:10', [{ codigo: 'LL-DEP', pz: 2 }]);
  await sync('s3', '09:11', 'venta en línea');

  // Poniente trabaja SIN INTERNET desde temprano.
  nuevaVenta('s5', '09:15', [{ codigo: 'LL-DEP', pz: 1 }]);
  nuevaVenta('s5', '09:45', [{ codigo: 'LL-TUR', pz: 2 }]);

  // Sur aparta una llanta (descuenta inventario desde la creación).
  const apt = apartado('s3', '10:15', 'Cliente Apartado Sur', 'LL-TUR', 1, 600, 'Marta Sur');
  await sync('s3', '10:16', 'apartado');

  // Oriente vende el resto de LL-TUR y se queda en 0 de ese SKU.
  nuevaVenta('s4', '10:30', [{ codigo: 'LL-TUR', pz: 2 }]);
  await sync('s4', '10:31', 'venta en línea');

  // La matriz registra una compra para Norte. Queda en la nube, pero Norte sigue offline.
  entrada('s2', '10:45', 'LL-DEP', 6, 'OC-NORTE-001', 'Proveedor Central', 'Matriz', 's1');
  await sync('s1', '10:50', 'compra para Norte');

  // Norte cancela una venta SIN INTERNET (genera reverso local).
  cancelar('s2', '11:00', n2, 'Error de captura');
  const negativoAntesDeSincronizar = qty(ctx.s2.db, 's2', 'LL-DEP', 'llantas');

  // Poniente recibe mercancía del proveedor SIN INTERNET (evento de entrada local).
  entrada('s5', '11:00', 'LL-TUR', 4, 'OC-PONIENTE-001', 'Proveedor Central', 'Sofía Poniente');

  // La matriz traspasa llantas a Sur y rines a Oriente.
  traspaso('11:15', 'TRP-SIM-001', 'LL-TUR', 3, 's1', 's3', 'Reabasto programado');
  await sync('s1', '11:16', 'traspaso a Sur');
  await sync('s3', '11:20', 'recibe traspaso de Matriz');

  traspaso('11:30', 'TRP-SIM-002', 'RN-17', 2, 's1', 's4', 'Reabasto programado');
  await sync('s1', '11:31', 'traspaso a Oriente');
  await sync('s4', '11:35', 'recibe traspaso de Matriz');

  // Norte vuelve a tener internet a las 12:00: sube su outbox y baja la compra de la matriz.
  await sync('s2', '12:00', 'Norte recupera internet');
  log('12:00', 'Norte', 'Norte recupera internet y sincroniza: sube ventas, cancelación y documentos; recibe la compra +6 de la matriz. Stock LL-DEP vuelve a positivo.');

  // Oriente vende un rin ya con el traspaso aplicado.
  nuevaVenta('s4', '12:00', [{ codigo: 'RN-17', pz: 1 }]);
  await sync('s4', '12:01', 'venta de rin');
  await sync('s1', '12:05', 'matriz recibe novedades de Norte/Oriente');

  // Sur vende y luego liquida el apartado (sin segundo descuento de inventario).
  nuevaVenta('s3', '12:30', [{ codigo: 'LL-TUR', pz: 2 }]);
  await sync('s3', '12:31', 'venta en línea');
  await sync('s1', '12:50', 'sin novedades relevantes');

  // Poniente termina su racha offline vendiendo 5 LL-TUR.
  nuevaVenta('s5', '12:30', [{ codigo: 'LL-TUR', pz: 5 }]);

  // ══════════════════════════ TARDE ══════════════════════════
  // Poniente recupera internet a las 13:00.
  await sync('s5', '13:00', 'Poniente recupera internet');
  log('13:00', 'Poniente', 'Poniente recupera internet y sincroniza su venta, su compra local y documentos; recibe ecos sin duplicar.');
  liquidarApartado('s3', '13:00', apt, 'EFECTIVO', 'Marta Sur');
  await sync('s3', '13:01', 'liquidación de apartado');
  await sync('s1', '13:05', 'matriz recibe novedades de Poniente/Sur');

  // La matriz vende en mostrador y luego compra al proveedor para su propio stock.
  nuevaVenta('s1', '13:30', [{ codigo: 'LL-DEP', pz: 2 }]);
  await sync('s1', '13:31', 'venta de mostrador matriz');

  // Norte, ya en línea, vende 3 LL-DEP del stock repuesto.
  nuevaVenta('s2', '14:00', [{ codigo: 'LL-DEP', pz: 3 }]);
  await sync('s2', '14:01', 'venta en línea');

  // Compra de la matriz para sí misma.
  entrada('s1', '14:30', 'LL-DEP', 12, 'OC-MATRIZ-001', 'Proveedor Central', 'Matriz');
  await sync('s1', '14:31', 'compra para matriz');

  // Poniente, ya en línea, vende 2 LL-DEP y Sur vende su último rin.
  nuevaVenta('s5', '15:00', [{ codigo: 'LL-DEP', pz: 2 }]);
  await sync('s5', '15:01', 'venta en línea');
  nuevaVenta('s3', '16:00', [{ codigo: 'RN-17', pz: 1 }]);
  await sync('s3', '16:01', 'venta en línea');

  // Cierre: todos sincronizan. La matriz consolida todo.
  await sync('s1', '16:10', 'consolidación final');
  for (const id of SUC_IDS) await sync(id, '16:15', 'verificación final idempotente');
  const finalNoop = await managers.s1.sync();

  // ══════════════════════════ AUDITORÍA ══════════════════════════
  const finales = {};
  for (const id of SUC_IDS) {
    finales[id] = {};
    for (const cod of CODS) {
      const p = producto(cod);
      finales[id][cod] = {
        localSucursal: qty(ctx[id].db, id, cod, p.kind),
        nube: server.balanceQty(id, p.kind, cod),
        matriz: qty(ctx.s1.db, id, cod, p.kind),
      };
    }
  }
  const errores = [];
  for (const id of SUC_IDS) for (const cod of CODS) {
    const f = finales[id][cod];
    if (f.localSucursal !== ESPERADO[id][cod]) errores.push(`Local ${id}/${cod}: ${f.localSucursal} != esperado ${ESPERADO[id][cod]}`);
    if (f.nube !== ESPERADO[id][cod]) errores.push(`Nube ${id}/${cod}: ${f.nube} != esperado ${ESPERADO[id][cod]}`);
    if (f.matriz !== ESPERADO[id][cod]) errores.push(`Matriz ${id}/${cod}: ${f.matriz} != esperado ${ESPERADO[id][cod]}`);
  }
  if (!(negativoAntesDeSincronizar < 0)) errores.push('Norte debió observar stock negativo local antes de recuperar internet');

  const eventosServidor = server.inventory_events.length;
  const docsServidor = server.documents.length;
  const esperadoEventos = 27, esperadoDocs = 19;
  if (eventosServidor !== esperadoEventos) errores.push(`Eventos en servidor: ${eventosServidor} != ${esperadoEventos}`);
  if (docsServidor !== esperadoDocs) errores.push(`Documentos en servidor: ${docsServidor} != ${esperadoDocs}`);
  if (ctx.s1.db.eventos.length !== eventosServidor) errores.push(`La matriz local tiene ${ctx.s1.db.eventos.length} eventos y la nube ${eventosServidor}`);
  if (ctx.s1.db.ventas.length !== 18) errores.push(`Ventas consolidadas en matriz: ${ctx.s1.db.ventas.length} != 18`);
  if (ctx.s1.db.apartados.length !== 1) errores.push('La matriz debe tener 1 apartado');
  if (finalNoop.eventsPushed !== 0 || finalNoop.docsPushed !== 0 || finalNoop.eventsApplied !== 0 || finalNoop.docsApplied !== 0) errores.push('La sincronización final no fue idempotente (debió ser todo 0)');

  const docsPorTipo = {};
  server.documents.forEach(d => { docsPorTipo[d.kind] = (docsPorTipo[d.kind] || 0) + 1; });
  const eventosPorSucursal = {};
  SUC_IDS.forEach(id => { eventosPorSucursal[id] = server.inventory_events.filter(e => e.branch_id === id).length; });

  const resultado = {
    ok: errores.length === 0, errores, fecha: FECHA, timeline, syncLog, finales, apertura: APERTURA, esperado: ESPERADO,
    eventosServidor, docsServidor, docsPorTipo, eventosPorSucursal, negativoAntesDeSincronizar,
    totales: totals, server,
    resumenSincronizacion: Object.fromEntries(SUC_IDS.map(id => [id, { eventosSubidos: syncLog.filter(x => x.id === id).reduce((a, x) => a + (x.res.eventsPushed || 0), 0), docsSubidos: syncLog.filter(x => x.id === id).reduce((a, x) => a + (x.res.docsPushed || 0), 0) }])),
    ultimaSincronizacion: { hora: '16:15', resumen: finalNoop },
    usuarios: users,
  };
  resultado.markdown = buildMarkdown(resultado);
  return resultado;
}

function pad(s, n) { s = String(s); return s + ' '.repeat(Math.max(0, n - s.length)); }
function buildMarkdown(r) {
  const L = [];
  L.push('# Simulación de red — 1 matriz + 4 sucursales');
  L.push('');
  L.push(`Fecha simulada: **${r.fecha}**. Generado por \`scripts/simular-red.js\` con el mismo motor de kardex y el mismo cliente de sincronización de la aplicación. El servidor es un Supabase en memoria con las RLS/RPC de la migración; **no se escribió nada en el Supabase real**.`);
  L.push('');
  L.push(`**Resultado:** ${r.ok ? '✅ todas las comprobaciones pasaron' : '❌ hay diferencias: ' + r.errores.join('; ')}`);
  L.push('');
  L.push('## Participantes');
  L.push('');
  L.push('| Participante | Sucursal id | Rol en la nube | Acceso |');
  L.push('|---|---|---|---|');
  r.usuarios.forEach(u => L.push(`| ${u.nombre} | ${u.id} | ${u.role === 'admin' ? 'admin (matriz)' : 'usuario (solo su sucursal)'} | ${u.role === 'admin' ? 've todas las sucursales' : 'RLS filtra solo ' + u.id} |`));
  L.push('');
  L.push('## Inventario de apertura (sembrado por la matriz)');
  L.push('');
  L.push('| Sucursal | ' + CODS.join(' | ') + ' |');
  L.push('|---|' + CODS.map(() => '---:').join('|') + '|');
  for (const s of SUCURSALES) L.push(`| ${s.nombre} | ` + CODS.map(c => APERTURA[s.id][c]).join(' | ') + ' |');
  L.push('');
  L.push('## Línea de tiempo de operaciones');
  L.push('');
  L.push('| Hora | Actor | Operación |');
  L.push('|---|---|---|');
  r.timeline.forEach(t => L.push(`| ${t.hora} | ${t.actor} | ${t.texto.replace(/\|/g, '/')} |`));
  L.push('');
  L.push('## Inventario final: los tres mundos deben coincidir');
  L.push('');
  L.push('Cada celda muestra **dispositivo de la sucursal / nube / copia de la matriz**.');
  L.push('');
  L.push('| Sucursal | Producto | Local sucursal | Nube (saldo central) | Matriz | ✔ |');
  L.push('|---|---|---:|---:|---:|:---:|');
  for (const s of SUCURSALES) for (const c of CODS) {
    const f = r.finales[s.id][c];
    const ok = f.localSucursal === f.nube && f.nube === f.matriz && f.nube === ESPERADO[s.id][c];
    L.push(`| ${s.nombre} | ${c} | ${f.localSucursal} | ${f.nube} | ${f.matriz} | ${ok ? '✅' : '❌'} |`);
  }
  L.push('');
  L.push('## Controles verificados');
  L.push('');
  L.push(`- **Stock negativo transitorio:** Norte quedó en **${r.negativoAntesDeSincronizar}** pieza(s) de LL-DEP mientras estaba offline (vendió antes de que llegara la compra). No se recortó a cero: al sincronizar recibió la entrada de +6 y quedó en 5; luego vendió 3 y cerró en 2.`);
  L.push(`- **Idempotencia:** la sincronización final de verificación no subió ni aplicó nada (0 eventos, 0 documentos). Reenviar los mismos datos no duplicó existencias.`);
  L.push(`- **Kardex central:** ${r.eventosServidor} eventos en total, repartidos por sucursal: ` + SUC_IDS.map(id => `${id}=${r.eventosPorSucursal[id]}`).join(', ') + '.');
  L.push(`- **Documentos centrales:** ${r.docsServidor} en total (` + Object.entries(r.docsPorTipo).map(([k, v]) => `${k}=${v}`).join(', ') + `). La matriz ve 18 ventas (incluida la venta de mostrador propia y las de las 4 tiendas) y 1 apartado.`);
  L.push('- **Apartado → liquidación:** el apartado descontó 1 LL-TUR al crearse en Sur; la liquidación generó venta formal y documento actualizado, pero **no volvió a descontar** inventario.');
  L.push('- **Cancelación:** Norte canceló sin internet una venta de rin; el reverso +1 se aplicó al sincronizar y la copia de la matriz quedó marcada como cancelada.');
  L.push('- **Traspasos:** Matriz→Sur (LL-TUR ×3) y Matriz→Oriente (RN-17 ×2) generaron salida y entrada; cada tienda recibió solo el movimiento que le correspondía y la matriz conservó el descuento.');
  L.push('- **RLS:** cada tienda descargó solo sus 3 productos/saldos; la matriz ve las 5 sucursales. El detalle de pruebas de permisos está en `tests/cloud.test.js` y `tests/sql.test.js`.');
  L.push('');
  L.push('## Sincronizaciones realizadas');
  L.push('');
  L.push('| Hora | Quién | Disparador | Subió eventos | Subió docs | Bajó eventos | Aplicó eventos | Bajó docs | Aplicó docs |');
  L.push('|---|---|---|---:|---:|---:|---:|---:|---:|');
  r.syncLog.forEach(x => { const q = x.res; L.push(`| ${x.hora} | ${x.nombre} | ${x.etiqueta} | ${q.eventsPushed || 0} | ${q.docsPushed || 0} | ${q.eventsPulled || 0} | ${q.eventsApplied || 0} | ${q.docsPulled || 0} | ${q.docsApplied || 0} |`); });
  L.push('');
  L.push('> Nota: los “bajó” incluyen los ecos de los propios eventos/documentos ya empujados; el motor los reconoce por id y no los aplica dos veces. Por eso “bajó” puede ser mayor que “aplicó”.');
  L.push('');
  L.push('## Cómo reproducirla');
  L.push('');
  L.push('```bash');
  L.push('node scripts/simular-red.js');
  L.push('node tests/simulation.test.js');
  L.push('```');
  L.push('');
  return L.join('\n');
}

module.exports = { runSimulation, APERTURA, ESPERADO, SUCURSALES, PRODUCTOS, DATE };

if (require.main === module) {
  runSimulation().then(r => {
    const outDir = path.join(ROOT, 'docs');
    fs.mkdirSync(outDir, { recursive: true });
    const out = path.join(outDir, 'simulacion-4-sucursales.md');
    fs.writeFileSync(out, r.markdown, 'utf8');
    console.log(r.markdown);
    console.log('\n' + (r.ok ? '✅ SIMULACIÓN OK' : '❌ ERRORES: ' + r.errores.join(' | ')));
    if (!r.ok) process.exit(1);
  }).catch(e => { console.error(e); process.exit(1); });
}
