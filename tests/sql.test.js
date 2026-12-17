'use strict';
/*
 * Pruebas reales de la migración SQL usando PostgreSQL en WebAssembly (PGlite).
 * Simulan el esquema auth de Supabase (auth.users + auth.uid()), los roles
 * anon/authenticated y ejecutan el mismo archivo que se pega en SQL Editor.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');

const MIGRATION = fs.readFileSync(path.join(__dirname, '..', 'supabase', 'migrations', '20261216000001_pw_core.sql'), 'utf8');
const ADMIN = '00000000-0000-4000-8000-000000000001';
const NORTE = '00000000-0000-4000-8000-000000000002';
const SUR = '00000000-0000-4000-8000-000000000003';
const INACTIVO = '00000000-0000-4000-8000-000000000004';

function ev(id, branch, code, delta, extra = {}) {
  return Object.assign({ id, tipoProducto: 'llantas', codigo: code, delta, sucursal: branch, tipo: delta > 0 ? 'entrada' : 'venta', fecha: '2026-12-16', hora: '10:00' }, extra);
}

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create schema if not exists auth;
    create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
    create or replace function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid
    $$;
    do $$ begin
      if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
    end $$;
    grant usage on schema public to authenticated;
  `);
  await db.exec(MIGRATION);
  for (const [id, email, name] of [[ADMIN, 'admin@test.com', 'Admin Matriz'], [NORTE, 'norte@test.com', 'Norte'], [SUR, 'sur@test.com', 'Sur'], [INACTIVO, 'off@test.com', 'Off']]) {
    await db.query('insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,$3::jsonb)', [id, email, JSON.stringify({ full_name: name })]);
  }
  return db;
}

async function as(db, uid, fn) {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid]);
  await db.exec('set role authenticated');
  try { return await fn(); } finally { await db.exec('reset role'); }
}
const val = r => (typeof r === 'string' ? JSON.parse(r) : r);

test('migración SQL: trigger de perfiles, catálogo/saldos admin, RPC idempotentes, RLS y transaccionalidad', async () => {
  const db = await setup();
  try {
    // Trigger de alta de perfil
    let r = await db.query('select email, role, active, branch_id from public.profiles order by email');
    assert.equal(r.rows.length, 4);
    assert.ok(r.rows.every(x => x.role === 'usuario' && x.active === true && x.branch_id === null));

    // Promover admin directamente (como en la guía)
    await db.query("update public.profiles set role='admin' where id=$1", [ADMIN]);

    // Admin publica catálogo
    let res = await as(db, ADMIN, () => db.query('select public.pw_push_catalog($1::jsonb,$2::jsonb) as r', [
      JSON.stringify([{ id: 's1', nombre: 'Matriz', kind: 'matriz' }, { id: 's2', nombre: 'Norte' }]),
      JSON.stringify([
        { branch_id: 's1', kind: 'llantas', codigo: 'LL-1', descripcion: 'Llanta test', costo: 800, precio: 1200, attributes: { medida: '195/65R15', marca: 'M' } },
        { branch_id: 's2', kind: 'llantas', codigo: 'LL-1', descripcion: 'Llanta test', costo: 800, precio: 1200, attributes: { medida: '195/65R15', marca: 'M' } },
      ]),
    ]));
    assert.equal(val(res.rows[0].r).branches, 2);
    assert.equal(val(res.rows[0].r).products, 2);

    // Asignar sucursales a perfiles de tienda
    res = await as(db, ADMIN, () => db.query("select public.pw_admin_set_profile($1::uuid,'usuario','s2','Encargado Norte',true) as r", [NORTE]));
    assert.equal(val(res.rows[0].r).branch_id, 's2');
    await as(db, ADMIN, () => db.query("select public.pw_admin_set_profile($1::uuid,'usuario','s2','Sur',true) as r", [SUR]));
    await as(db, ADMIN, () => db.query("select public.pw_set_balances($1::jsonb) as r", [JSON.stringify([{ branch_id: 's1', kind: 'llantas', codigo: 'LL-1', qty: 5 }, { branch_id: 's2', kind: 'llantas', codigo: 'LL-1', qty: 4 }])]));
    r = await db.query("select branch_id, qty from public.inventory_balances order by branch_id");
    assert.deepEqual(r.rows.map(x => [x.branch_id, Number(x.qty)]), [['s1', 5], ['s2', 4]]);

    // Admin empuja eventos propios e importados (sembrado): saldos suman deltas.
    const seeded = [ev('e-admin-s1', 's1', 'LL-1', -2), ev('e-importado-s2', 's2', 'LL-1', -1, { tipoProducto: 'llantas' })];
    res = await as(db, ADMIN, () => db.query('select public.pw_push_events($1::jsonb) as r', [JSON.stringify(seeded)]));
    let out = val(res.rows[0].r);
    assert.deepEqual([out.received, out.inserted, out.duplicates], [2, 2, 0]);
    // Admin fija saldos absolutos al inventario actual de su matriz (3 y 3)
    await as(db, ADMIN, () => db.query("select public.pw_set_balances($1::jsonb) as r", [JSON.stringify([{ branch_id: 's1', kind: 'llantas', codigo: 'LL-1', qty: 3 }, { branch_id: 's2', kind: 'llantas', codigo: 'LL-1', qty: 3 }])]));

    // Idempotencia: reenviar lo mismo no vuelve a mover saldos.
    res = await as(db, ADMIN, () => db.query('select public.pw_push_events($1::jsonb) as r', [JSON.stringify(seeded)]));
    out = val(res.rows[0].r);
    assert.deepEqual([out.inserted, out.duplicates], [0, 2]);
    r = await db.query('select branch_id, qty from public.inventory_balances order by branch_id');
    assert.deepEqual(r.rows.map(x => [x.branch_id, Number(x.qty)]), [['s1', 3], ['s2', 3]]);

    // Sucursal Norte empuja su propia venta: su saldo baja.
    res = await as(db, NORTE, () => db.query('select public.pw_push_events($1::jsonb) as r', [JSON.stringify([ev('e-norte-1', 's2', 'LL-1', -2)])]));
    assert.equal(val(res.rows[0].r).inserted, 1);
    r = await db.query("select qty from public.inventory_balances where branch_id='s2' and codigo='LL-1'");
    assert.equal(Number(r.rows[0].qty), 1);

    // Una sucursal NO puede empujar eventos de otra ni sembrar saldos/catálogo/perfiles.
    await assert.rejects(() => as(db, NORTE, () => db.query('select public.pw_push_events($1::jsonb) as r', [JSON.stringify([ev('e-ajeno', 's1', 'LL-1', -1)])])), /forbidden_branch/);
    await assert.rejects(() => as(db, NORTE, () => db.query("select public.pw_set_balances('[]'::jsonb)")), /solo_admin/);
    await assert.rejects(() => as(db, NORTE, () => db.query("select public.pw_push_catalog('[]'::jsonb,'[]'::jsonb)")), /solo_admin/);
    await assert.rejects(() => as(db, NORTE, () => db.query("select public.pw_admin_set_profile($1::uuid,'admin',null,null,true)", [NORTE])), /solo_admin/);

    // Transaccionalidad: un evento inválido en el lote revierte también los válidos anteriores.
    await assert.rejects(() => as(db, NORTE, () => db.query('select public.pw_push_events($1::jsonb) as r', [JSON.stringify([ev('e-valido-rollback', 's2', 'LL-1', 10), ev('e-malo', 's2', 'LL-1', 0)])])), /delta inválido/);
    r = await db.query("select 1 from public.inventory_events where event_id in ('e-valido-rollback','e-malo')");
    assert.equal(r.rows.length, 0);
    r = await db.query("select qty from public.inventory_balances where branch_id='s2' and codigo='LL-1'");
    assert.equal(Number(r.rows[0].qty), 1, 'el saldo debe seguir en 1');

    // RLS de lectura: Norte solo ve su sucursal; admin ve ambas.
    r = await as(db, NORTE, () => db.query('select event_id, branch_id from public.inventory_events order by event_id'));
    assert.ok(r.rows.length >= 2);
    assert.ok(r.rows.every(x => x.branch_id === 's2'));
    r = await as(db, NORTE, () => db.query('select branch_id from public.inventory_balances'));
    assert.ok(r.rows.every(x => x.branch_id === 's2'));
    r = await as(db, NORTE, () => db.query('select id,email from public.profiles'));
    assert.equal(r.rows.length, 1); assert.equal(r.rows[0].id, NORTE);
    r = await as(db, NORTE, () => db.query('select id,name from public.branches order by id'));
    assert.equal(r.rows.length, 2, 'catálogo de sucursales es visible para rutas/transferencias');
    r = await as(db, ADMIN, () => db.query('select branch_id from public.inventory_events'));
    assert.ok(new Set(r.rows.map(x => x.branch_id)).size === 2);
    // Escritura directa denegada
    await assert.rejects(() => as(db, NORTE, () => db.query("insert into public.inventory_events(event_id,branch_id,kind,codigo,delta,event_type,fecha,hora,occurred_at,payload) values ('hack','s2','llantas','X',999,'ajuste','2026-12-16','10:00','2026-12-16 10:00','{}')")), /permission denied|permiso denegado/i);

    // Documentos: upsert, server_seq cambia al actualizar, RLS y tombstone.
    res = await as(db, NORTE, () => db.query('select public.pw_push_documents($1::jsonb) as r', [JSON.stringify([{ uid: 'venta-norte-1', branch_id: 's2', kind: 'venta', payload: { uid: 'venta-norte-1', total: 100, cancelada: false } }])]));
    assert.equal(val(res.rows[0].r).written, 1);
    let d1 = await db.query("select server_seq, payload from public.documents where uid='venta-norte-1'");
    const seq1 = Number(d1.rows[0].server_seq);
    await as(db, NORTE, () => db.query('select public.pw_push_documents($1::jsonb) as r', [JSON.stringify([{ uid: 'venta-norte-1', branch_id: 's2', kind: 'venta', payload: { uid: 'venta-norte-1', total: 100, cancelada: true } }])]));
    let d2 = await db.query("select server_seq, payload from public.documents where uid='venta-norte-1'");
    assert.ok(Number(d2.rows[0].server_seq) > seq1, 'server_seq debe aumentar al actualizar para el pull incremental');
    assert.equal(d2.rows[0].payload.cancelada, true);
    await assert.rejects(() => as(db, NORTE, () => db.query('select public.pw_push_documents($1::jsonb) as r', [JSON.stringify([{ uid: 'doc-ajeno', branch_id: 's1', kind: 'venta', payload: {} }])])), /forbidden_branch/);
    r = await as(db, NORTE, () => db.query('select uid,branch_id from public.documents'));
    assert.equal(r.rows.length, 1); assert.equal(r.rows[0].branch_id, 's2');
    await as(db, ADMIN, () => db.query('select public.pw_push_documents($1::jsonb) as r', [JSON.stringify([{ uid: 'venta-norte-1', branch_id: 's2', kind: 'venta', payload: {}, deleted: true }])]));
    let d3 = await db.query("select deleted from public.documents where uid='venta-norte-1'");
    assert.equal(d3.rows[0].deleted, true);

    // Usuario desactivado no puede escribir.
    await as(db, ADMIN, () => db.query("select public.pw_admin_set_profile($1::uuid,'usuario','s2','Off',false) as r", [INACTIVO]));
    await assert.rejects(() => as(db, INACTIVO, () => db.query('select public.pw_push_events($1::jsonb) as r', [JSON.stringify([ev('e-inactivo', 's2', 'LL-1', 1)])])), /profile_missing_or_inactive/);
  } finally {
    await db.close();
  }
});
