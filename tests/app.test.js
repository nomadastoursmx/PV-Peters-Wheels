'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { crearApp } = require('./harness');
const E = require('../pw-engine.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));

function llanta(codigo = 'LL-1', pz = 5, extra = {}) {
  return Object.assign({ id: 'p-' + codigo, sucursal: 's1', codigo, descripcion: 'Llanta Test', marca: 'M', medida: '195/65R15', estado: 'Nuevo', pz, costo: 800, precio: 100 }, extra);
}
function rin(codigo = 'RN-1', pz = 4, extra = {}) {
  return Object.assign({ id: 'r-' + codigo, sucursal: 's1', codigo, marca: 'Enkei', medida_rin: '17', ancho: '7J', barrenacion: '5x114.3', offset: '40', centro: '73.1', material: 'Aluminio', estado: 'Nuevo', pz, costo: 1000, precio: 1800 }, extra);
}

async function loginAdmin() {
  const app = crearApp();
  const w = app.window;
  await app.login('admin');
  return app;
}
function ponerCatalogoBasico(app) {
  const db = app.db();
  db.sucursales = [{ id: 's1', nombre: 'Sucursal 1' }, { id: 's2', nombre: 'Sucursal 2' }];
  db.vendedores = ['Ana'];
  db.proveedores = ['Proveedor A'];
  db.metodosPago = [{ nombre: 'EFECTIVO', factor: null }];
  app.window.refreshSelectsGlobal();
  return db;
}

// Realiza una venta usando el formulario real (Punto de Venta).
function vender(app, { codigo = 'LL-1', tipo = 'lnt', pz = 1, precio = 100 } = {}) {
  const w = app.window, d = w.document;
  w.clearSaleForm();
  d.getElementById('pv-vendedor').value = app.db().vendedores[0];
  d.getElementById('pv-fecha').value = w.fechaLocal();
  const sel = d.getElementById('prow-codigo-1');
  sel.value = `${tipo}:${codigo}|s1`;
  assert.ok(sel.value, 'el producto debe estar disponible en la sucursal activa');
  w.onProductSelect(1, sel);
  d.getElementById('prow-pz-1').value = String(pz);
  d.getElementById('payrow-metodo-1').value = 'EFECTIVO';
  d.getElementById('payrow-monto-1').value = String(precio * pz);
  w.recalcTotals();
  w.saveSale();
  return app.db().ventas[app.db().ventas.length - 1];
}

test('fechas de negocio: fechaLocal/horaLocal usan hora local (no UTC) incluso a las 23:59', async () => {
  const app = await loginAdmin();
  try {
    const w = app.window;
    assert.equal(w.fechaLocal(new Date(2026, 11, 16, 23, 59)), '2026-12-16');
    assert.equal(w.horaLocal(new Date(2026, 11, 16, 23, 59)), '23:59');
    assert.equal(w.mesLocal(new Date(2026, 11, 16, 23, 59)), '2026-12');
  } finally { app.window.close(); }
});

test('venta: descuenta por kardex, solo permite la sucursal activa y bloquea sobreventa acumulada', async () => {
  const app = await loginAdmin();
  try {
    const w = app.window, d = w.document, db = ponerCatalogoBasico(app);
    db.inventario = [llanta('LL-1', 5, { sucursal: 's1' }), llanta('LL-1', 10, { id: 'p-s2', sucursal: 's2' })];
    db.rines = []; db.ventas = []; db.eventos = []; db.gastos = []; db.apartados = []; db.cortesCerrados = [];
    w.refreshSelectsGlobal();
    w.clearSaleForm();
    d.getElementById('pv-vendedor').value = 'Ana';
    d.getElementById('pv-fecha').value = w.fechaLocal();

    // El selector solo ofrece existencias de la sucursal activa (s1).
    const sel = d.getElementById('prow-codigo-1');
    const valores = Array.from(sel.options).map(o => o.value).filter(Boolean);
    assert.deepEqual(valores, ['lnt:LL-1|s1']);

    // Simula un formulario viejo que sí traía un producto de otra sucursal:
    // la validación de saveSale debe rechazarlo.
    const optS2 = d.createElement('option'); optS2.value = 'lnt:LL-1|s2'; sel.appendChild(optS2);
    sel.value = 'lnt:LL-1|s2'; w.onProductSelect(1, sel);
    d.getElementById('prow-pz-1').value = '1';
    d.getElementById('payrow-metodo-1').value = 'EFECTIVO'; d.getElementById('payrow-monto-1').value = '100';
    w.recalcTotals(); w.saveSale();
    assert.equal(db.ventas.length, 0);
    assert.match(d.getElementById('sale-alert').textContent, /otra sucursal/i);
    assert.equal(db.inventario[0].pz, 5); assert.equal(db.inventario[1].pz, 10);

    // Venta válida de 2 pz
    const v = vender(app, { pz: 2, precio: 100 });
    assert.ok(v && v.vale);
    assert.equal(db.ventas.length, 1);
    assert.equal(db.inventario.find(i => i.sucursal === 's1').pz, 3);
    assert.equal(db.inventario.find(i => i.sucursal === 's2').pz, 10, 'la otra sucursal no debe tocarse');
    assert.equal(db.eventos.length, 1);
    assert.equal(db.eventos[0].tipo, 'venta'); assert.equal(db.eventos[0].delta, -2);
    assert.equal(d.getElementById('sale-alert').textContent.includes('Venta registrada'), true);

    // Sobreventa acumulada: dos líneas de 3 pz cuando solo hay 3 en stock.
    w.clearSaleForm();
    d.getElementById('pv-vendedor').value = 'Ana'; d.getElementById('pv-fecha').value = w.fechaLocal();
    for (const id of [1, 2]) {
      if (id === 2) w.addProductRow();
      const s = d.getElementById('prow-codigo-' + id); s.value = 'lnt:LL-1|s1'; w.onProductSelect(id, s);
      d.getElementById('prow-pz-' + id).value = '3';
    }
    d.getElementById('payrow-metodo-1').value = 'EFECTIVO'; d.getElementById('payrow-monto-1').value = '600';
    w.recalcTotals(); w.saveSale();
    assert.equal(db.ventas.length, 1, 'la sobreventa no debe registrarse');
    assert.match(d.getElementById('sale-alert').textContent, /Stock insuficiente/i);
    assert.equal(db.inventario.find(i => i.sucursal === 's1').pz, 3, 'el stock no debe cambiar tras el rechazo');
    assert.equal(db.eventos.length, 1);
  } finally { app.window.close(); }
});

test('cancelar/eliminar venta: devuelve inventario una sola vez, por tipo correcto, y bloquea re-cancelar', async () => {
  const app = await loginAdmin();
  try {
    const w = app.window, d = w.document, db = ponerCatalogoBasico(app);
    db.inventario = [llanta('LL-1', 5)];
    db.rines = [rin('RN-1', 2)];
    db.ventas = []; db.eventos = []; db.apartados = []; db.gastos = []; db.cortesCerrados = [];
    w.refreshSelectsGlobal();

    const v1 = vender(app, { pz: 1 });
    assert.equal(db.inventario[0].pz, 4);
    const cancelar = (id, modo) => {
      w.showCancelarVentaModal(id, modo);
      d.getElementById('cancelar-motivo').value = 'Prueba';
      d.getElementById('cancelar-pin').value = '1234';
      w.confirmarCancelacion();
    };
    cancelar(v1.id, 'cancelar');
    assert.equal(v1.cancelada, true);
    assert.equal(v1.motivoCancelacion, 'Prueba');
    assert.equal(db.inventario[0].pz, 5, 'cancelar devuelve la pieza');
    assert.equal(db.rines[0].pz, 2, 'los rines no se tocan');
    assert.deepEqual(db.eventos.map(e => e.tipo), ['venta', 'devolucion_venta']);

    // Segundo intento: no debe volver a devolver stock.
    cancelar(v1.id, 'cancelar');
    assert.equal(db.inventario[0].pz, 5);
    assert.equal(db.eventos.length, 2);
    assert.match(d.getElementById('cancelar-error').textContent, /ya está cancelada/i);

    // Eliminar una venta YA cancelada no vuelve a restaurar inventario.
    cancelar(v1.id, 'eliminar');
    assert.equal(db.inventario[0].pz, 5);
    assert.equal(db.eventos.length, 2);
    assert.equal(db.ventas.length, 0);

    // Eliminar una venta no cancelada sí restaura (y solo la de llantas).
    const v2 = vender(app, { pz: 1 });
    assert.equal(db.inventario[0].pz, 4);
    cancelar(v2.id, 'eliminar');
    assert.equal(db.inventario[0].pz, 5);
    assert.equal(db.rines[0].pz, 2);
    assert.equal(db.ventas.length, 0);
    assert.equal(db.eventos.length, 4);
    assert.deepEqual(db.eventos.map(e => e.delta), [-1, 1, -1, 1]);
  } finally { app.window.close(); }
});

test('apartado: descuenta al crearse; al liquidar registra venta sin volver a descontar ni duplicar', async () => {
  const app = await loginAdmin();
  try {
    const w = app.window, d = w.document, db = ponerCatalogoBasico(app);
    db.inventario = [llanta('LL-1', 5, { precio: 100 })]; db.rines = []; db.ventas = []; db.apartados = []; db.eventos = []; db.gastos = []; db.cortesCerrados = [];
    w.refreshSelectsGlobal();
    w.clearSaleForm();
    d.getElementById('pv-vendedor').value = 'Ana'; d.getElementById('pv-fecha').value = w.fechaLocal();
    const sel = d.getElementById('prow-codigo-1'); sel.value = 'lnt:LL-1|s1'; w.onProductSelect(1, sel);
    d.getElementById('prow-pz-1').value = '2'; w.recalcTotals();
    w.showApartadoModal();
    d.getElementById('apt-cliente').value = 'Luis'; d.getElementById('apt-anticipo').value = '50';
    d.getElementById('apt-metodo-anticipo').value = 'EFECTIVO';
    w.saveApartado();
    assert.equal(db.apartados.length, 1);
    const a = db.apartados[0];
    assert.equal(a.estado, 'activo'); assert.equal(a.saldo, 150);
    assert.equal(db.inventario[0].pz, 3);
    assert.deepEqual(db.eventos.map(e => [e.tipo, e.delta]), [['apartado', -2]]);

    w.showLiquidarModal(a.id);
    d.getElementById('liq-metodo').value = 'EFECTIVO'; d.getElementById('liq-monto').value = '150';
    w.saveLiquidacion();
    assert.equal(a.estado, 'liquidado');
    assert.equal(db.ventas.length, 1);
    assert.equal(db.ventas[0].esLiquidacionApartado, true);
    assert.ok(db.ventas[0].uid, 'la venta de liquidación debe llevar uid');
    assert.equal(db.inventario[0].pz, 3, 'liquidar no descuenta otras 2 piezas');
    assert.equal(db.eventos.length, 1, 'liquidar no genera otro evento de inventario');

    // Segunda liquidación: no debe crear otra venta ni tocar stock.
    w.saveLiquidacion();
    assert.equal(db.ventas.length, 1); assert.equal(db.inventario[0].pz, 3);
    assert.match(app.alerts().slice(-1)[0], /ya no está activo/i);
  } finally { app.window.close(); }
});

test('reportes: renderReportes ya no lanza ReferenceError y el CSV excluye ventas canceladas', async () => {
  const app = await loginAdmin();
  try {
    const w = app.window, d = w.document, db = app.db();
    const hoy = w.fechaLocal();
    const base = { hora: '10:00', vendedor: 'Ana', sucursal: 's1', servicios: [], metodosPago: [{ metodo: 'EFECTIVO', monto: 20 }], subtotal: 20, precioTotal: 20, utilidad: 10, comisionTarjeta: 0, taxi: 0, comisionVendedor: 0 };
    db.ventas = [
      { ...base, id: 'v1', uid: 'v1', vale: 'ACTIVA-1', fecha: hoy, productos: [{ tipo: 'lnt', codigo: 'LL-1', pz: 1, desc: 'Llanta', costo: 10, precio: 20, subtotal: 20 }], cancelada: false },
      { ...base, id: 'v2', uid: 'v2', vale: 'CANCELADA-2', fecha: hoy, productos: [{ tipo: 'lnt', codigo: 'LL-1', pz: 1, desc: 'Llanta', costo: 10, precio: 20, subtotal: 20 }], cancelada: true },
    ];
    db.gastos = []; db.inventario = [llanta('LL-1', 3)]; db.rines = [];
    d.getElementById('rep-mes').value = w.mesLocal();
    assert.doesNotThrow(() => w.renderReportes());
    assert.match(d.getElementById('rep-analisis-texto').textContent, /producto mas vendido/i);
    let cap = null; w.downloadFile = (name, content) => { cap = { name, content }; };
    w.downloadReportCSV();
    assert.ok(cap && cap.content.includes('ACTIVA-1'));
    assert.equal(cap.content.includes('CANCELADA-2'), false);
  } finally { app.window.close(); }
});

test('CSV de inventario: exportar y volver a importar conserva datos, sucursal por id y acentos/comillas (llantas y rines)', async () => {
  const app = await loginAdmin();
  try {
    const w = app.window, db = app.db();
    ponerCatalogoBasico(app);
    db.inventario = [llanta('LL-1', 5, { descripcion: 'Llanta, "Test" con acentuación' })];
    db.rines = [rin('RN-1', 4)];
    const cap = {}; w.downloadFile = (name, content) => { cap[name] = content; };
    w.downloadInventarioCSV('llantas'); w.downloadInventarioCSV('rines');
    const capLl = Object.values(cap).find(x => x.startsWith('\uFEFF') && x.includes('Descripcion'));
    const capRn = Object.values(cap).find(x => x.includes('Medida_Rin') && x.includes('Barrenacion'));
    assert.ok(capLl); assert.ok(capRn); assert.ok(capLl.includes('"Llanta, ""Test"" con acentuación"'));

    db.inventario = []; db.rines = [];
    const leer = async (contenido, fn, inputFn) => {
      const file = new w.File([contenido], 'inv.csv', { type: 'text/csv' });
      inputFn(file);
      for (let i = 0; i < 40; i++) { await sleep(15); if (w.eval('csvBuffer.length + csvRinesBuffer.length') > 0) break; }
    };
    await leer(capLl, null, f => w.readCSVFile(f));
    w.processCSV('llantas'); w.confirmImport('merge');
    assert.equal(db.inventario.length, 1);
    const ll = db.inventario[0];
    assert.equal(ll.sucursal, 's1', 'no debe guardarse el NOMBRE de la sucursal como id');
    assert.equal(ll.codigo, 'LL-1'); assert.equal(ll.pz, 5); assert.equal(ll.descripcion, 'Llanta, "Test" con acentuación'); assert.equal(ll.marca, 'M');
    assert.ok(ll.id);

    await leer(capRn, null, f => w.readCSVFileRines(f));
    w.processCSV('rines'); w.confirmImport('merge');
    assert.equal(db.rines.length, 1);
    const rn = db.rines[0];
    assert.equal(rn.sucursal, 's1'); assert.equal(rn.codigo, 'RN-1'); assert.equal(String(rn.medida_rin), '17');
    assert.equal(rn.ancho, '7J'); assert.equal(rn.barrenacion, '5x114.3'); assert.equal(rn.marca, 'Enkei'); assert.equal(rn.pz, 4);
  } finally { app.window.close(); }
});

function ventaDemo(uid, vale, hora, pz) {
  return { id: uid, uid, vale, fecha: '2026-12-16', hora, vendedor: 'Ana', sucursal: 's1',
    productos: [{ tipo: 'lnt', codigo: 'LL-1', pz, desc: 'Llanta Test', costo: 800, precio: 100 }],
    cancelada: false, precioTotal: pz * 100 };
}

test('fusión v2 en la aplicación: aplica en orden cronológico, importa documentos, actualiza cancelaciones y es idempotente', async () => {
  const app = await loginAdmin();
  try {
    const w = app.window, db = ponerCatalogoBasico(app);
    db.inventario = [llanta('LL-1', 1)]; db.rines = []; db.ventas = []; db.gastos = []; db.apartados = []; db.eventos = []; db.fusionesAplicadas = []; db.importaciones = []; db.cortesCerrados = []; db.historialUnificado = [];
    const branch = JSON.parse(JSON.stringify(db));
    const v1 = ventaDemo('v1', 'MAT-20261216-001', '09:00', 2);
    const v2 = ventaDemo('v2', 'MAT-20261216-002', '11:00', 3);
    // En la sucursal: vendió 2 sin tener suficientes (queda -1), recibió 5, luego vendió 3 → 1.
    E.aplicarEventos(branch, E.eventosDeVenta(v1));
    E.aplicarEventos(branch, [{ id: 'compra-1', fecha: '2026-12-16', hora: '10:00', tipo: 'entrada', tipoProducto: 'llantas', codigo: 'LL-1', delta: 5, sucursal: 's1' }]);
    E.aplicarEventos(branch, E.eventosDeVenta(v2));
    branch.ventas.push(v1, v2);
    assert.equal(branch.inventario[0].pz, 1);

    const p1 = E.construirPaqueteSucursal(branch, 's1', { exportadoEn: '2026-12-16T20:00:00.000Z', exportadoPor: 'Ana' });
    w.analizarFusion(JSON.parse(JSON.stringify(p1)));
    assert.equal(w.document.getElementById('modalFusionSucursal').classList.contains('open'), true);
    const filas = Array.from(w.document.querySelectorAll('#fusion-traspasos-tbody tr')).map(tr => tr.textContent.replace(/\s+/g, ' '));
    assert.equal(filas.length, 3);
    assert.match(filas[0], /Venta/); assert.match(filas[0], /-2/); assert.match(filas[0], /-1 ⚠️/, 'la primera venta deja stock negativo visible');
    assert.match(filas[1], /Entrada/); assert.match(filas[1], /\+5/); assert.match(filas[1], /-1 → 4/);
    assert.match(filas[2], /Venta/); assert.match(filas[2], /-3/); assert.match(filas[2], /4 → 1/);
    assert.equal(w.document.querySelectorAll('#fusion-ventas-tbody tr').length, 2);
    assert.equal(w.document.querySelector('#fusion-reconciliar').checked, true);

    w.aplicarFusionSucursal();
    assert.equal(db.inventario[0].pz, 1, 'Matriz debe terminar con el mismo stock que la sucursal');
    assert.equal(db.ventas.length, 2);
    assert.deepEqual(db.eventos.map(e => [e.tipo, e.delta]), [['venta', -2], ['entrada', 5], ['venta', -3]]);
    assert.equal(db.importaciones.length, 1);
    assert.match(app.alerts().slice(-1)[0], /Importación aplicada/);
    assert.ok(db.historialUnificado.some(h => h.tipo === 'importacion'));

    // Reimportar el MISMO archivo: nada se duplica.
    w.analizarFusion(JSON.parse(JSON.stringify(p1)));
    assert.equal(w.document.querySelectorAll('#fusion-traspasos-tbody tr')[0].textContent.includes('Sin movimientos'), true);
    w.aplicarFusionSucursal();
    assert.equal(db.inventario[0].pz, 1); assert.equal(db.ventas.length, 2); assert.equal(db.eventos.length, 3);

    // La sucursal cancela la primera venta y reexporta: la matriz solo aplica la devolución (+2)
    // y actualiza el documento de la venta ya importada.
    v1.cancelada = true; v1.fechaCancelacion = '2026-12-16'; v1.horaCancelacion = '11:30';
    E.aplicarEventos(branch, E.eventosReversoVenta(v1));
    assert.equal(branch.inventario[0].pz, 3);
    const p2 = E.construirPaqueteSucursal(branch, 's1', { exportadoEn: '2026-12-16T21:00:00.000Z', exportadoPor: 'Ana' });
    w.analizarFusion(JSON.parse(JSON.stringify(p2)));
    assert.equal(w.document.querySelectorAll('#fusion-traspasos-tbody tr').length, 1);
    assert.match(w.document.querySelector('#fusion-traspasos-tbody tr').textContent, /Devolución/);
    w.aplicarFusionSucursal();
    assert.equal(db.inventario[0].pz, 3);
    assert.equal(db.ventas.find(v => v.uid === 'v1').cancelada, true, 'la cancelación debe reflejarse en la copia de la matriz');
    assert.equal(db.ventas.length, 2);
    assert.deepEqual(db.eventos.map(e => e.tipo), ['venta', 'entrada', 'venta', 'devolucion_venta']);
    assert.equal(db.importaciones.length, 3, 'también se registra la reimportación sin novedades para auditoría');
    assert.equal(db.importaciones[1].eventosAplicados, 0);
    assert.equal(db.importaciones[1].registrosNuevos, 0);
    assert.equal(db.importaciones[2].eventosAplicados, 1);
  } finally { app.window.close(); }
});

test('CSV de corte y JSON v2 de la misma venta comparten id de evento: no se descuenta dos veces', async () => {
  const app = await loginAdmin();
  try {
    const w = app.window, db = ponerCatalogoBasico(app);
    db.inventario = [llanta('LL-1', 5)]; db.rines = []; db.ventas = []; db.gastos = []; db.apartados = []; db.eventos = []; db.movimientos = []; db.fusionesAplicadas = []; db.importaciones = []; db.cortesCerrados = []; db.historialUnificado = [];
    // La sucursal (offline) parte del mismo stock: vende 2, luego recibe 4 → 7.
    const branch = JSON.parse(JSON.stringify(db));
    const v = ventaDemo('v-json-1', 'SUC-20261216-001', '09:30', 2);
    v.fecha = '2026-12-16'; v.productos[0].precio = 100; v.productos[0].costo = 800;
    E.aplicarEventos(branch, E.eventosDeVenta(v));
    E.aplicarEventos(branch, [{ id: 'compra-json-1', fecha: '2026-12-16', hora: '10:00', tipo: 'entrada', tipoProducto: 'llantas', codigo: 'LL-1', delta: 4, sucursal: 's1' }]);
    branch.ventas.push(v);
    const payload = E.construirPaqueteSucursal(branch, 's1', { exportadoEn: '2026-12-16T20:00:00.000Z' });

    // 1) La matriz recibe primero el CSV (solo la venta).
    const csv = [
      'CORTE DE CAJA — 2026-12-16 — Sucursal 1', '',
      'VENTAS',
      'Folio,Hora,Sucursal,Vendedor,Métodos de Pago,Productos,Servicios,Subtotal,Com.Tarjeta,Taxi,Utilidad,Total,TipoVenta',
      '"SUC-20261216-001","09:30","Sucursal 1","Ana","EFECTIVO:$200","LL-1 x2","",200,0,0,0,200,"CONTADO"', '',
      'TOTAL VENTAS,200.00', '', 'GASTOS', 'Concepto,Sucursal,Monto,Notas', 'TOTAL GASTOS,0.00',
    ].join('\n');
    w.parsearCorteSucursal(csv);
    const movs = w.eval('corteSucursalMovimientos');
    assert.equal(movs.length, 1); assert.equal(movs[0].sucursalId, 's1'); assert.equal(movs[0].tipo, 'llantas'); assert.equal(movs[0].hora, '09:30');
    w.aplicarCorteSucursal();
    assert.equal(db.inventario[0].pz, 3);
    assert.equal(db.eventos.length, 1);

    // 2) Reaplicar el mismo CSV: idempotente.
    w.parsearCorteSucursal(csv); w.aplicarCorteSucursal();
    assert.equal(db.inventario[0].pz, 3); assert.equal(db.eventos.length, 1);
    assert.match(app.alerts().slice(-1)[0], /0 movimiento\(s\).*ya estaban aplicados/s);

    // 3) Ahora llega el paquete JSON v2 con la venta + la compra: la venta se ignora
    //    (mismo id de evento) y solo se aplica la entrada de 4 → stock 3 + 4 = 7.
    w.analizarFusion(JSON.parse(JSON.stringify(payload)));
    assert.match(w.document.getElementById('fusion-stats').textContent.replace(/\s+/g, ' '), /1 ya aplicados/);
    w.aplicarFusionSucursal();
    assert.equal(db.inventario[0].pz, 7);
    assert.deepEqual(db.eventos.map(e => [e.tipo, e.delta]), [['venta', -2], ['entrada', 4]]);
    assert.equal(db.ventas.length, 1, 'la venta se importa al historial una sola vez');
    assert.match(app.alerts().slice(-1)[0], /aplicados: 1/);
  } finally { app.window.close(); }
});
