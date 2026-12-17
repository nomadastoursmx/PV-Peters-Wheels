'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { FakeSupabase, KEY } = require('./fake-supabase');
const E = require('../pw-engine.js');
const C = require('../pw-cloud.js');

function memStorage() {
  const data = {};
  return { data, getItem: k => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); }, removeItem: k => { delete data[k]; } };
}
function baseDB() {
  return {
    config: { nombre: 'Peters Wheels', comisionPct: 5 }, sucursales: [{ id: 's1', nombre: 'Matriz' }, { id: 's2', nombre: 'Norte' }],
    vendedores: ['Ana'], proveedores: [], metodosPago: [], servicios: [], usuarios: [],
    inventario: [], rines: [], ventas: [], gastos: [], apartados: [], movimientos: [], historialUnificado: [], cortesCerrados: [], eventos: [], importaciones: [],
  };
}
function llanta(codigo, sucursal, pz) {
  return { id: 'p-' + sucursal + '-' + codigo, sucursal, codigo, descripcion: 'Llanta ' + codigo, marca: 'M', medida: '195/65R15', estado: 'Nuevo', pz, costo: 800, precio: 1200 };
}
function venta(uid, sucursal, vale, hora, pz) {
  return { id: uid, uid, vale, fecha: '2026-12-16', hora, vendedor: 'Ana', sucursal, productos: [{ tipo: 'lnt', codigo: 'LL-1', pz, desc: 'Llanta LL-1', costo: 800, precio: 1200 }], cancelada: false, precioTotal: pz * 1200 };
}
function makeEnv() {
  const server = new FakeSupabase();
  const adminId = server.addUser('admin@test.com', 'AdminPass1', { role: 'admin', branch_id: null, full_name: 'Admin' });
  const branchId = server.addUser('norte@test.com', 'NortePass1', { role: 'usuario', branch_id: 's2', full_name: 'Norte' });
  const adminStorage = memStorage(), branchStorage = memStorage();
  const adminClient = C.createClient({ url: 'https://fake.supabase.co', key: KEY, storage: adminStorage, fetchImpl: server.fetch });
  const branchClient = C.createClient({ url: 'https://fake.supabase.co', key: KEY, storage: branchStorage, fetchImpl: server.fetch });
  return { server, adminId, branchId, adminStorage, branchStorage, adminClient, branchClient };
}

test('cliente Supabase: login por correo, perfil RLS, refresh de sesión y logout', async () => {
  const env = makeEnv();
  const { adminClient, server, adminStorage } = env;
  await assert.rejects(() => adminClient.signIn('admin@test.com', 'mala'), e => e instanceof C.CloudError && e.status === 400);
  const out = await adminClient.signIn('admin@test.com', 'AdminPass1');
  assert.equal(out.profile.role, 'admin');
  assert.equal(adminClient.isSignedIn(), true);
  const saved = JSON.parse(adminStorage.data.pw_cloud_session_v1);
  assert.ok(saved.access_token); assert.equal(saved.profile.email, 'admin@test.com');
  // expirar la sesión a mano → ensureSession debe usar refresh_token
  saved.expires_at = 1; adminStorage.setItem('pw_cloud_session_v1', JSON.stringify(saved));
  const freshClient = C.createClient({ url: 'https://fake.supabase.co', key: KEY, storage: adminStorage, fetchImpl: server.fetch });
  const s = await freshClient.ensureSession();
  assert.ok(s && s.access_token && s.access_token !== saved.access_token);
  assert.ok(JSON.parse(adminStorage.data.pw_cloud_session_v1).access_token !== saved.access_token);
  await freshClient.signOut();
  assert.equal(freshClient.isSignedIn(), false);
  assert.equal(await freshClient.ensureSession(), null);
});

test('offline-first: matriz siembra nube, sucursal descarga snapshot, vende offline, sincroniza y la matriz lo ve; cancelación se propaga', async () => {
  const env = makeEnv();
  const { server, adminClient, branchClient, adminId, branchId } = env;
  await adminClient.signIn('admin@test.com', 'AdminPass1');
  await branchClient.signIn('norte@test.com', 'NortePass1');

  // Matriz: stock inicial 5 en s1 y 4 en s2. Ya tiene eventos históricos:
  // - venta propia en s1 (-2) → 3
  // - venta de s2 importada por JSON antiguo (_importadaDe=s2, -1) → 3 en s2
  const adminDB = baseDB();
  adminDB.inventario = [llanta('LL-1', 's1', 5), llanta('LL-1', 's2', 4)];
  const vAdmin = venta('venta-admin-1', 's1', 'MAT-20261216-001', '09:00', 2); vAdmin.fecha = '2026-12-15';
  const vImported = venta('venta-s2-0', 's2', 'NOR-20261215-001', '10:00', 1); vImported.fecha = '2026-12-15';
  E.aplicarEventos(adminDB, E.eventosDeVenta(vAdmin));
  const importedEvents = E.eventosDeVenta(vImported).map(e => ({ ...e, _importadaDe: 's2' }));
  E.aplicarEventos(adminDB, importedEvents, { importadaDe: 's2' });
  adminDB.ventas.push(vAdmin, { ...vImported, _importadaDe: 's2' });
  assert.equal(E.stockActual(adminDB, 'llantas', 'LL-1', 's1'), 3);
  assert.equal(E.stockActual(adminDB, 'llantas', 'LL-1', 's2'), 3);

  const adminSync = C.createSyncManager({ client: adminClient, getDB: () => adminDB, save: () => true, engine: E });
  const seed = await adminSync.sync({ seedBalances: true });
  assert.equal(seed.seededBalances, true);
  assert.equal(seed.eventsPushed, 2, 'debe empujar el evento propio y también el importado para que el servidor no los desconozca');
  assert.equal(seed.docsPushed, 2);
  assert.equal(server.branches.length, 2);
  assert.equal(server.inventory_events.length, 2);
  assert.equal(server.balanceQty('s1', 'llantas', 'LL-1'), 3);
  assert.equal(server.balanceQty('s2', 'llantas', 'LL-1'), 3);
  assert.equal(server.documents.length, 2);
  assert.ok(adminDB.eventos.every(e => !!e._syncAt));
  assert.equal(adminDB._sync.lastEventSeq, 2);

  // Reiniciar sincronización de la matriz: no vuelve a empujar nada.
  const again = await adminSync.sync();
  assert.equal(again.eventsPushed, 0); assert.equal(again.docsPushed, 0);
  assert.equal(server.inventory_events.length, 2);

  // Sucursal nueva: su base local solo tiene configuración, descarga snapshot central (RLS: solo s2).
  const branchDB = baseDB(); branchDB.sucursales = []; branchDB.inventario = []; branchDB.ventas = [];
  const branchSync = C.createSyncManager({ client: branchClient, getDB: () => branchDB, save: () => true, engine: E });
  const boot = await branchSync.bootstrapFromCloud();
  assert.equal(boot.products, 1, 'RLS solo le permite ver productos de s2');
  assert.equal(branchDB.inventario.length, 1);
  assert.equal(branchDB.inventario[0].sucursal, 's2');
  assert.equal(branchDB.inventario[0].pz, 3);
  assert.equal(branchDB.ventas.length, 1);
  assert.equal(branchDB.ventas[0]._importadaDe, undefined, 'un documento de su propia sucursal no debe marcarse importado');
  assert.ok(branchDB.eventos.every(e => e._syncAt && e._importadaDe === 'cloud'));
  assert.equal(branchDB.sucursales.length, 2);

  // Sucursal vende 2 piezas SIN INTERNET: solo toca su kardex local.
  const vNorte = venta('venta-norte-1', 's2', 'NOR-20261216-001', '11:00', 2);
  E.aplicarEventos(branchDB, E.eventosDeVenta(vNorte));
  branchDB.ventas.push(vNorte);
  assert.equal(E.stockActual(branchDB, 'llantas', 'LL-1', 's2'), 1);
  assert.equal(server.balanceQty('s2', 'llantas', 'LL-1'), 3, 'el servidor aún no sabe nada');

  // Vuelve internet: empuja su outbox y recibe ecos sin duplicar.
  const pushed = await branchSync.sync();
  assert.equal(pushed.eventsPushed, 1);
  assert.equal(pushed.docsPushed, 1);
  assert.equal(server.balanceQty('s2', 'llantas', 'LL-1'), 1);
  assert.equal(E.stockActual(branchDB, 'llantas', 'LL-1', 's2'), 1);
  assert.equal(branchDB.ventas.length, 2, 'su venta nueva + la venta de su propia sucursal que ya venía en el snapshot');
  assert.equal(branchDB.ventas.filter(v => v.uid === 'venta-norte-1').length, 1, 'el eco del push no debe duplicar el documento');

  // La matriz sincroniza: ve la venta de la sucursal y su stock baja de 3 a 1.
  const adminPull = await adminSync.sync();
  assert.equal(adminPull.eventsPulled, 1);
  assert.equal(adminPull.eventsApplied, 1);
  assert.equal(E.stockActual(adminDB, 'llantas', 'LL-1', 's2'), 1);
  assert.equal(adminDB.ventas.length, 3);
  assert.equal(adminDB.ventas.find(v => v.uid === 'venta-norte-1')._importadaDe, 's2');

  // Sucursal cancela offline: genera reverso (+2) y actualiza el documento.
  vNorte.cancelada = true; vNorte.fechaCancelacion = '2026-12-16'; vNorte.horaCancelacion = '12:00';
  E.aplicarEventos(branchDB, E.eventosReversoVenta(vNorte));
  assert.equal(E.stockActual(branchDB, 'llantas', 'LL-1', 's2'), 3);
  const cancelPush = await branchSync.sync();
  assert.equal(cancelPush.eventsPushed, 1);
  assert.equal(cancelPush.docsPushed, 1, 'el documento cambió (cancelada=true) y debe reenviarse');
  assert.equal(server.balanceQty('s2', 'llantas', 'LL-1'), 3);

  const adminPull2 = await adminSync.sync();
  assert.equal(adminPull2.eventsApplied, 1);
  assert.equal(adminPull2.docsApplied, 1);
  assert.equal(E.stockActual(adminDB, 'llantas', 'LL-1', 's2'), 3);
  assert.equal(adminDB.ventas.find(v => v.uid === 'venta-norte-1').cancelada, true);
  assert.equal(adminDB.ventas.length, 3, 'no debe duplicar el documento');
  // La matriz NO debe reenviar como propios los eventos/documentos que bajó de la nube.
  const adminAgain = await adminSync.sync();
  assert.equal(adminAgain.eventsPushed, 0); assert.equal(adminAgain.docsPushed, 0);
  assert.equal(server.inventory_events.length, 4, '2 históricos sembrados + venta de la sucursal + su reverso');
});

test('RLS/RPC: una sucursal no puede empujar eventos ni documentos de otra sucursal', async () => {
  const env = makeEnv();
  const { server, branchClient, adminClient } = env;
  await adminClient.signIn('admin@test.com', 'AdminPass1');
  await branchClient.signIn('norte@test.com', 'NortePass1');
  await adminClient.rpc('pw_push_catalog', { p_branches: [{ id: 's1', nombre: 'Matriz' }, { id: 's2', nombre: 'Norte' }], p_products: [] });
  await assert.rejects(() => branchClient.pushEvents([{ id: 'ajeno', tipoProducto: 'llantas', codigo: 'X', delta: -1, sucursal: 's1', fecha: '2026-12-16', hora: '10:00' }]), e => e instanceof C.CloudError && e.status === 403);
  await assert.rejects(() => branchClient.pushDocuments([{ uid: 'doc-ajeno', branch_id: 's1', kind: 'venta', payload: { x: 1 } }]), e => e instanceof C.CloudError && e.status === 403);
  await assert.rejects(() => branchClient.rpc('pw_set_balances', { p_balances: [] }), e => e.status === 403);
  await assert.rejects(() => branchClient.rpc('pw_push_catalog', { p_branches: [], p_products: [] }), e => e.status === 403);
  // Un usuario inactivo no puede sincronizar.
  server.setProfile('norte@test.com', { active: false });
  await assert.rejects(() => branchClient.pushEvents([{ id: 'inactivo', tipoProducto: 'llantas', codigo: 'X', delta: 1, sucursal: 's2' }]), e => e.status === 403);
});
