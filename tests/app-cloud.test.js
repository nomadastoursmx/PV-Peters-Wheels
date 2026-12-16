'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { crearApp } = require('./harness');
const { FakeSupabase, KEY } = require('./fake-supabase');
const CLOUD_CONFIG = { supabaseUrl: 'https://fake.supabase.co', supabaseKey: KEY, syncEnabled: true, syncIntervalMs: 60000 };

function llanta(codigo, sucursal, pz) {
  return { id: 'p-' + sucursal + '-' + codigo, sucursal, codigo, descripcion: 'Llanta Test', marca: 'M', medida: '195/65R15', estado: 'Nuevo', pz, costo: 800, precio: 100 };
}
async function hacerAdmin(app) {
  const w = app.window, d = w.document, db = app.db();
  db.sucursales = [{ id: 's1', nombre: 'Matriz' }, { id: 's2', nombre: 'Norte' }];
  db.vendedores = ['Ana']; db.proveedores = ['Proveedor A']; db.metodosPago = [{ nombre: 'EFECTIVO', factor: null }];
  db.inventario = [llanta('LL-1', 's1', 5), llanta('LL-1', 's2', 4)]; db.rines = []; db.ventas = []; db.gastos = []; db.apartados = []; db.cortesCerrados = []; db.eventos = []; db.movimientos = []; db.historialUnificado = []; db.importaciones = [];
  db._sync = undefined;
  if (db.usuarios[0]) db.usuarios[0].sucursal = '';
  w.refreshSelectsGlobal();
  w.downloadFile = () => {};
  return db;
}

test('UI nube: admin siembra desde la matriz; sucursal entra por Supabase, descarga snapshot, vende offline, sincroniza y la matriz lo recibe', async () => {
  const server = new FakeSupabase();
  server.addUser('admin@test.com', 'AdminPass1', { role: 'admin', full_name: 'Admin Matriz' });
  server.addUser('norte@test.com', 'NortePass1', { role: 'usuario', branch_id: 's2', full_name: 'Encargado Norte' });
  const admin = crearApp({ beforeParse(w) { w.PW_CONFIG = { ...CLOUD_CONFIG }; w.fetch = (input, init) => server.fetch(input, init); } });
  let branch = null;
  try {
    const w = admin.window, d = w.document;
    await admin.login('admin');
    const db = await hacerAdmin(admin);

    // Login de nube desde Configuración → Datos
    d.getElementById('cloud-email').value = 'admin@test.com';
    d.getElementById('cloud-password').value = 'AdminPass1';
    await w.cloudSignInFromConfig();
    assert.equal(w.cloudCachedProfile().role, 'admin');
    assert.match(admin.alerts().slice(-1)[0], /Sesión de nube iniciada/i);
    assert.equal(d.getElementById('cloud-password').value, '', 'no debe quedar la contraseña en el input');

    // Sembrar nube desde la matriz (el respaldo se descarga antes)
    let backup = null; w.downloadFile = (name, content) => { if (/backup/.test(name)) backup = { name, content }; };
    await w.cloudSeedFromLocal();
    assert.ok(backup && backup.content.includes('"inventario"'));
    assert.equal(server.branches.length, 2);
    assert.equal(server.products.length, 2);
    assert.equal(server.balanceQty('s1', 'llantas', 'LL-1'), 5);
    assert.equal(server.balanceQty('s2', 'llantas', 'LL-1'), 4);
    assert.equal(admin.db()._sync.seededToCloud, true);
    assert.match(admin.alerts().slice(-1)[0], /Nube sembrada desde la matriz/i);
    assert.match(d.getElementById('cloudStatusBadge').textContent, /Al día|Pendiente/);

    // Dispositivo de sucursal nuevo, sin datos locales
    branch = crearApp({ beforeParse(w2) { w2.PW_CONFIG = { ...CLOUD_CONFIG }; w2.fetch = (input, init) => server.fetch(input, init); } });
    const wb = branch.window, dbEl = (id) => wb.document.getElementById(id);
    assert.ok(dbEl('login-cloud-toggle').style.display !== 'none');
    wb.cloudShowLoginStep();
    assert.equal(dbEl('login-step-cloud').style.display, '');
    dbEl('cloud-login-email').value = 'norte@test.com'; dbEl('cloud-login-password').value = 'NortePass1';
    await wb.cloudLoginFromOverlay();
    assert.equal(dbEl('login-overlay').style.display, 'none');
    assert.equal(wb.eval('usuarioActivo.cloud'), true);
    assert.equal(wb.eval('usuarioActivo.sucursal'), 's2');
    assert.equal(wb.eval('usuarioActivo.rol'), 'usuario');
    let dbB = wb.eval('DB');
    assert.ok(dbB._sync && dbB._sync.bootstrappedAt, 'el dispositivo debe quedar vinculado');
    assert.equal(dbB.inventario.length, 1);
    assert.equal(dbB.inventario[0].sucursal, 's2');
    assert.equal(dbB.inventario[0].pz, 4);
    assert.equal(dbEl('sucursalBadge').textContent, 'NORTE');
    assert.match(dbEl('cloudStatusBadge').textContent, /Al día|Pendiente/);
    // Un usuario de sucursal no ve Configuración ni puede sembrar la nube.
    assert.equal(wb.eval('usuarioActivo.rol') === 'admin', false);

    // Vende 2 piezas con el formulario real, estando SIN INTERNET.
    server.offline = true;
    dbB = wb.eval('DB'); dbB.vendedores = ['Ana']; dbB.metodosPago = [{ nombre: 'EFECTIVO', factor: null }]; wb.refreshSelectsGlobal();
    wb.clearSaleForm();
    dbEl('pv-vendedor').value = 'Ana'; dbEl('pv-fecha').value = wb.fechaLocal();
    const sel = dbEl('prow-codigo-1');
    assert.deepEqual(Array.from(sel.options).map(o => o.value).filter(Boolean), ['lnt:LL-1|s2']);
    sel.value = 'lnt:LL-1|s2'; wb.onProductSelect(1, sel);
    dbEl('prow-pz-1').value = '2'; dbEl('payrow-metodo-1').value = 'EFECTIVO'; dbEl('payrow-monto-1').value = '200';
    wb.recalcTotals(); wb.saveSale();
    dbB = wb.eval('DB');
    assert.equal(dbB.ventas.length, 1);
    assert.equal(dbB.inventario[0].pz, 2, 'el descuento local debe funcionar aunque no haya internet');
    assert.equal(server.balanceQty('s2', 'llantas', 'LL-1'), 4, 'el servidor aún no tiene la venta');
    assert.equal(dbB.eventos.filter(e => !e._syncAt).length, 1);

    const failed = await wb.cloudSyncNow({ silent: true });
    assert.equal(failed, null);
    assert.match(wb.eval('DB')._sync.lastError, /Sin conexión/i);
    assert.equal(server.balanceQty('s2', 'llantas', 'LL-1'), 4);
    assert.match(dbEl('cloudStatusBadge').textContent, /Error de sync/i);

    // Vuelve internet: el outbox se envía y el stock central cambia.
    server.offline = false;
    const pushed = await wb.cloudSyncNow({ silent: true });
    assert.ok(pushed, 'sync debe completarse al volver internet');
    assert.equal(pushed.eventsPushed, 1);
    assert.equal(pushed.docsPushed, 1);
    assert.equal(server.balanceQty('s2', 'llantas', 'LL-1'), 2);
    assert.equal(wb.eval('DB').inventario[0].pz, 2);
    assert.equal(wb.eval('DB').ventas.length, 1);
    assert.match(dbEl('cloudStatusBadge').textContent, /Al día/i);

    // La matriz sincroniza y ve la venta de la sucursal con su stock actualizado.
    const got = await w.cloudSyncNow({ silent: true });
    assert.ok(got);
    assert.equal(got.eventsApplied, 1);
    assert.equal(got.docsApplied, 1);
    const dbA = admin.db();
    assert.equal(dbA.inventario.find(i => i.sucursal === 's2').pz, 2, 'la matriz debe ver el stock central de la sucursal');
    assert.equal(dbA.inventario.find(i => i.sucursal === 's1').pz, 5, 'la otra sucursal no cambia');
    assert.equal(dbA.ventas.length, 1);
    assert.equal(dbA.ventas[0].sucursal, 's2');
    assert.equal(dbA.ventas[0]._importadaDe, 's2', 'la venta de una sucursal es de solo lectura en la matriz');
    assert.equal((admin.errores || []).length, 0);
    assert.equal((branch.errores || []).length, 0);
  } finally {
    if (branch) branch.window.close();
    admin.window.close();
  }
});

test('UI nube: usuario inactivo o contraseña incorrecta no inicia sesión y no rompe la app local', async () => {
  const server = new FakeSupabase();
  server.addUser('inactivo@test.com', 'Pass1234', { role: 'usuario', branch_id: 's2', active: false });
  const app = crearApp({ beforeParse(w) { w.PW_CONFIG = { ...CLOUD_CONFIG }; w.fetch = (input, init) => server.fetch(input, init); } });
  try {
    const w = app.window, d = w.document;
    w.cloudShowLoginStep();
    d.getElementById('cloud-login-email').value = 'inactivo@test.com'; d.getElementById('cloud-login-password').value = 'mala';
    await w.cloudLoginFromOverlay();
    assert.match(d.getElementById('cloud-login-msg').textContent, /inválidas|incorrect|Invalid login/i);
    assert.notEqual(d.getElementById('login-overlay').style.display, 'none');
    d.getElementById('cloud-login-password').value = 'Pass1234';
    await w.cloudLoginFromOverlay();
    assert.equal(w.cloudCachedProfile(), null, 'un perfil inactivo no debe quedar con sesión');
    assert.notEqual(d.getElementById('login-overlay').style.display, 'none');
    // El acceso local con PIN sigue funcionando.
    await app.login('admin');
    assert.equal(w.eval('usuarioActivo.rol'), 'admin');
    assert.equal(w.eval('document.getElementById("login-overlay").style.display'), 'none');
  } finally { app.window.close(); }
});
