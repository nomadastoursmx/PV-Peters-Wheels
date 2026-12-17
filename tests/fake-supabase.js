'use strict';
/*
 * Supabase falso en memoria para probar pw-cloud.js sin red ni credenciales.
 * Implementa lo justo de GoTrue/PostgREST/RPC que usa la aplicación.
 */
const KEY = 'sb_publishable_test_key';

function json(status, body) {
  return new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}
function clone(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }

class FakeSupabase {
  constructor() {
    this.users = [];
    this.profiles = [];
    this.branches = [];
    this.products = [];
    this.inventory_balances = [];
    this.inventory_events = [];
    this.documents = [];
    this.sessions = new Map();
    this.refresh = new Map();
    this.seq = { events: 0, docs: 0 };
    this.calls = [];
    this.offline = false;
    this.fetch = this.fetch.bind(this);
  }

  addUser(email, password, profile = {}) {
    const id = profile.id || ('00000000-0000-4000-8000-' + String(this.users.length + 1).padStart(12, '0'));
    this.users.push({ id, email, password });
    this.profiles.push({ id, email, full_name: profile.full_name || email.split('@')[0], role: profile.role || 'usuario', branch_id: profile.branch_id || null, active: profile.active !== false });
    return id;
  }
  setProfile(email, patch) { const p = this.profiles.find(x => x.email === email); if (!p) throw new Error('perfil no existe'); Object.assign(p, patch); return p; }
  issueToken(profile) {
    const token = 'tok-' + profile.id + '-' + Math.random().toString(36).slice(2);
    const refresh = 'ref-' + profile.id + '-' + Math.random().toString(36).slice(2);
    this.sessions.set(token, profile.id);
    this.refresh.set(refresh, profile.id);
    return { access_token: token, refresh_token: refresh, token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: profile.id, email: profile.email } };
  }
  authProfile(headers) {
    const auth = headers.get('authorization') || '';
    if (!auth.startsWith('Bearer ')) return null;
    const id = this.sessions.get(auth.slice(7));
    return this.profiles.find(p => p.id === id) || null;
  }
  getBal(branch, kind, codigo) { return this.inventory_balances.find(b => b.branch_id === branch && b.kind === kind && b.codigo === codigo); }
  balanceQty(branch, kind, codigo) { const b = this.getBal(branch, kind, codigo); return b ? Number(b.qty) : 0; }

  async fetch(input, init = {}) {
    if (this.offline) throw new TypeError('Failed to fetch (fake offline)');
    const url = new URL(typeof input === 'string' ? input : input.url);
    const method = (init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers || {});
    const path = url.pathname;
    this.calls.push({ method, path, query: url.search, body: init.body ? JSON.parse(init.body) : undefined });
    if (headers.get('apikey') !== KEY) return json(401, { message: 'Invalid API key' });
    const body = init.body ? JSON.parse(init.body) : {};
    try {
      // ── Auth ──────────────────────────────────────────────────────
      if (path === '/auth/v1/token') {
        const grant = url.searchParams.get('grant_type');
        if (grant === 'password') {
          const u = this.users.find(x => x.email === body.email && x.password === body.password);
          if (!u) return json(400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
          const p = this.profiles.find(x => x.id === u.id);
          if (!p.active) return json(400, { error: 'invalid_grant', error_description: 'User is inactive' });
          return json(200, this.issueToken(p));
        }
        if (grant === 'refresh_token') {
          const id = this.refresh.get(body.refresh_token);
          if (!id) return json(400, { error: 'invalid_grant', error_description: 'Invalid refresh token' });
          const p = this.profiles.find(x => x.id === id);
          return json(200, this.issueToken(p));
        }
        return json(400, { error: 'unsupported_grant_type' });
      }
      if (path === '/auth/v1/logout') { this.sessions.delete((headers.get('authorization') || '').slice(7)); return new Response(null, { status: 204 }); }
      if (path === '/auth/v1/signup') {
        if (this.users.some(u => u.email === body.email)) return json(422, { msg: 'User already registered' });
        const id = this.addUser(body.email, body.password, { full_name: body.options && body.options.data && body.options.data.full_name });
        // El proyecto real tiene confirmación de correo activa: no devuelve sesión.
        return json(200, { user: { id, email: body.email } });
      }

      // ── RPC ───────────────────────────────────────────────────────
      if (path.startsWith('/rest/v1/rpc/')) {
        const fn = path.slice('/rest/v1/rpc/'.length);
        const me = this.authProfile(headers);
        if (!me) return json(401, { message: 'not_authenticated' });
        if (!me.active) return json(403, { message: 'profile_missing_or_inactive' });
        const isAdmin = me.role === 'admin';
        if (fn === 'pw_is_admin') return json(200, isAdmin);
        if (fn === 'pw_branch_id') return json(200, me.branch_id);
        if (fn === 'pw_push_events') {
          const events = body.p_events;
          if (!Array.isArray(events)) return json(400, { message: 'p_events debe ser un arreglo JSON' });
          let inserted = 0, duplicates = 0;
          for (const ev of events) {
            if (!ev.id || !ev.codigo || !ev.sucursal || !Number.isFinite(Number(ev.delta)) || Number(ev.delta) === 0) return json(400, { message: 'evento inválido' });
            if (!isAdmin && ev.sucursal !== me.branch_id) return json(403, { message: 'forbidden_branch' });
            if (!this.branches.some(b => b.id === ev.sucursal)) return json(400, { message: 'sucursal inexistente' });
            if (this.inventory_events.some(e => e.event_id === ev.id)) { duplicates++; continue; }
            const kind = (String(ev.tipoProducto || '').toLowerCase() === 'rines' || String(ev.tipoProducto || '').toLowerCase() === 'rin') ? 'rines' : 'llantas';
            const row = { event_id: ev.id, branch_id: ev.sucursal, kind, codigo: ev.codigo, delta: Number(ev.delta), event_type: ev.tipo || 'ajuste', fecha: ev.fecha || '1970-01-01', hora: ev.hora || '00:00', payload: clone(ev), server_seq: ++this.seq.events, received_at: new Date().toISOString() };
            this.inventory_events.push(row);
            let bal = this.getBal(ev.sucursal, kind, ev.codigo);
            if (!bal) { bal = { branch_id: ev.sucursal, kind, codigo: ev.codigo, qty: 0 }; this.inventory_balances.push(bal); }
            bal.qty = Number(bal.qty) + Number(ev.delta);
            if (!this.products.some(p => p.branch_id === ev.sucursal && p.kind === kind && p.codigo === ev.codigo)) {
              const prod = ev.producto && typeof ev.producto === 'object' ? ev.producto : {};
              this.products.push({ branch_id: ev.sucursal, kind, codigo: ev.codigo, descripcion: prod.descripcion || prod.marca || ev.codigo, attributes: clone(prod), costo: 0, precio: 0 });
            }
            inserted++;
          }
          return json(200, { ok: true, received: events.length, inserted, duplicates });
        }
        if (fn === 'pw_push_documents') {
          const docs = body.p_docs;
          if (!Array.isArray(docs)) return json(400, { message: 'p_docs debe ser un arreglo JSON' });
          let written = 0;
          for (const d of docs) {
            if (!d.uid || !d.branch_id || !['venta', 'gasto', 'apartado', 'corte', 'movimiento'].includes(d.kind)) return json(400, { message: 'documento inválido' });
            if (!isAdmin && d.branch_id !== me.branch_id) return json(403, { message: 'forbidden_branch' });
            const idx = this.documents.findIndex(x => x.uid === d.uid);
            if (idx >= 0) {
              if (!isAdmin && this.documents[idx].branch_id !== me.branch_id) return json(403, { message: 'forbidden_branch' });
              this.documents[idx] = { uid: d.uid, branch_id: d.branch_id, kind: d.kind, payload: clone(d.payload || {}), deleted: !!d.deleted, updated_at: new Date().toISOString(), server_seq: ++this.seq.docs };
            } else {
              this.documents.push({ uid: d.uid, branch_id: d.branch_id, kind: d.kind, payload: clone(d.payload || {}), deleted: !!d.deleted, updated_at: new Date().toISOString(), server_seq: ++this.seq.docs });
            }
            written++;
          }
          return json(200, { ok: true, received: docs.length, written });
        }
        if (fn === 'pw_push_catalog') {
          if (!isAdmin) return json(403, { message: 'solo_admin' });
          let nb = 0, np = 0;
          for (const b of (body.p_branches || [])) {
            const idx = this.branches.findIndex(x => x.id === b.id);
            const row = { id: b.id, name: b.nombre || b.name, kind: b.kind || (idx >= 0 ? this.branches[idx].kind : 'sucursal'), active: b.active !== false, updated_at: new Date().toISOString() };
            if (idx >= 0) this.branches[idx] = row; else this.branches.push(row);
            nb++;
          }
          for (const p of (body.p_products || [])) {
            const idx = this.products.findIndex(x => x.branch_id === p.branch_id && x.kind === p.kind && x.codigo === p.codigo);
            const row = { branch_id: p.branch_id, kind: p.kind, codigo: p.codigo, descripcion: p.descripcion || p.codigo, attributes: clone(p.attributes || {}), costo: Number(p.costo) || 0, precio: Number(p.precio) || 0 };
            if (idx >= 0) this.products[idx] = row; else this.products.push(row);
            np++;
          }
          return json(200, { ok: true, branches: nb, products: np });
        }
        if (fn === 'pw_set_balances') {
          if (!isAdmin) return json(403, { message: 'solo_admin' });
          let n = 0;
          for (const b of (body.p_balances || [])) {
            const kind = (b.kind === 'rines') ? 'rines' : 'llantas';
            let bal = this.getBal(b.branch_id, kind, b.codigo);
            if (!bal) { bal = { branch_id: b.branch_id, kind, codigo: b.codigo, qty: 0 }; this.inventory_balances.push(bal); }
            bal.qty = Number(b.qty) || 0; n++;
          }
          return json(200, { ok: true, balances: n });
        }
        if (fn === 'pw_admin_set_profile') {
          if (!isAdmin) return json(403, { message: 'solo_admin' });
          const p = this.profiles.find(x => x.id === body.p_user);
          if (!p) return json(400, { message: 'perfil inexistente' });
          if (body.p_role) p.role = body.p_role;
          if (body.p_branch !== null && body.p_branch !== undefined) p.branch_id = body.p_branch;
          if (body.p_full_name !== null && body.p_full_name !== undefined) p.full_name = body.p_full_name;
          if (body.p_active !== null && body.p_active !== undefined) p.active = body.p_active;
          return json(200, { ok: true, id: p.id, role: p.role, branch_id: p.branch_id, active: p.active });
        }
        return json(404, { message: 'función no encontrada: ' + fn });
      }

      // ── PostgREST GET ─────────────────────────────────────────────
      const table = path.replace('/rest/v1/', '');
      if (!['branches', 'profiles', 'products', 'inventory_balances', 'inventory_events', 'documents'].includes(table)) return json(404, { code: 'PGRST205', message: 'tabla no encontrada' });
      if (method !== 'GET') return json(405, { message: 'escritura directa no permitida' });
      const me = this.authProfile(headers);
      if (!me) return json(401, { message: 'JWT required' });
      let rows = clone(this[table]);
      const isAdmin = me.role === 'admin';
      if (table === 'profiles') rows = rows.filter(r => isAdmin || r.id === me.id);
      else if (['products', 'inventory_balances', 'inventory_events', 'documents'].includes(table)) rows = rows.filter(r => isAdmin || r.branch_id === me.branch_id);
      const reserved = new Set(['select', 'order', 'limit', 'offset', 'apikey']);
      for (const [key, value] of url.searchParams.entries()) {
        if (reserved.has(key)) continue;
        if (value.startsWith('eq.')) rows = rows.filter(r => String(r[key]) === value.slice(3));
        else if (value.startsWith('gt.')) rows = rows.filter(r => Number(r[key]) > Number(value.slice(3)));
      }
      if (url.searchParams.has('order')) {
        const [field, dir] = url.searchParams.get('order').split('.');
        rows.sort((a, b) => (a[field] > b[field] ? 1 : a[field] < b[field] ? -1 : 0) * (dir === 'desc' ? -1 : 1));
      }
      const offset = Number(url.searchParams.get('offset') || 0);
      const limit = Number(url.searchParams.get('limit') || 1000);
      rows = rows.slice(offset, offset + limit);
      return json(200, rows);
    } catch (e) {
      console.error('FakeSupabase error', e);
      return json(500, { message: e.message });
    }
  }
}

module.exports = { FakeSupabase, KEY };
