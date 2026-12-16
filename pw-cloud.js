/*
 * Peters Wheels — cliente Supabase + sincronización offline-first.
 * Sin dependencias externas: usa fetch y el kardex pw-engine.js.
 *
 * El dispositivo sigue trabajando 100% local. Cada evento de inventario y cada
 * documento modificado se empuja a Supabase cuando hay sesión y conexión.
 * Los pulls son incrementales por server_seq y la aplicación de eventos es
 * idempotente por event_id (el mismo id determinista del kardex local).
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PWCloud = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  class CloudError extends Error {
    constructor(message, status, code, data) {
      super(message || 'Error de nube');
      this.name = 'CloudError';
      this.status = status || 0;
      this.code = code || '';
      this.data = data || null;
    }
  }

  function fallbackHash(str) {
    var s = String(str || ''), h = 0x811c9dc5;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function cleanPayload(doc) {
    var c = JSON.parse(JSON.stringify(doc || {}));
    Object.keys(c).forEach(function (k) { if (k.charAt(0) === '_') delete c[k]; });
    return c;
  }

  function createClient(options) {
    options = options || {};
    var baseUrl = String(options.url || '').replace(/\/+$/, '');
    var apiKey = String(options.key || '');
    var fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
    var storage = options.storage || root.localStorage;
    var sessionKey = options.sessionKey || 'pw_cloud_session_v1';
    if (!baseUrl || !apiKey) throw new Error('Falta URL o publishable key de Supabase');
    if (!fetchImpl) throw new Error('fetch no está disponible');
    if (!storage) throw new Error('storage no está disponible');

    var session = null;
    try { var raw = storage.getItem(sessionKey); if (raw) session = JSON.parse(raw); } catch (e) { session = null; }

    function persistSession(s) {
      session = s || null;
      try {
        if (s) storage.setItem(sessionKey, JSON.stringify(s));
        else storage.removeItem(sessionKey);
      } catch (e) { /* almacenamiento lleno: la sesión sigue en memoria */ }
    }

    function normalizeSession(rawSession, previous) {
      if (!rawSession || !rawSession.access_token) return null;
      var expiresAt = rawSession.expires_at;
      if (!expiresAt && rawSession.expires_in) expiresAt = Math.floor(Date.now() / 1000) + Number(rawSession.expires_in);
      var prevUser = previous && previous.user ? previous.user : {};
      var u = rawSession.user || {};
      return {
        access_token: rawSession.access_token,
        refresh_token: rawSession.refresh_token || (previous ? previous.refresh_token : null),
        token_type: rawSession.token_type || 'bearer',
        expires_at: expiresAt || null,
        user: {
          id: u.id || prevUser.id || rawSession.user_id || null,
          email: u.email || prevUser.email || '',
        },
        profile: previous && previous.profile ? previous.profile : null,
      };
    }

    async function request(path, opts) {
      opts = opts || {};
      var headers = Object.assign({ apikey: apiKey }, opts.headers || {});
      var body;
      if (opts.body !== undefined && opts.body !== null) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(opts.body);
      }
      var res;
      try {
        res = await fetchImpl(baseUrl + path, { method: opts.method || 'GET', headers: headers, body: body });
      } catch (networkError) {
        throw new CloudError('Sin conexión con Supabase: ' + (networkError && networkError.message ? networkError.message : networkError), 0, 'network_error');
      }
      var txt = '';
      try { txt = await res.text(); } catch (e) {}
      var data = null;
      if (txt) { try { data = JSON.parse(txt); } catch (e) { data = txt; } }
      if (!res.ok) {
        var msg = (data && (data.msg || data.message || data.error_description || data.error)) || ('HTTP ' + res.status);
        throw new CloudError(String(msg), res.status, (data && (data.code || data.error_code || data.error)) || '', data);
      }
      return data;
    }

    async function authRequest(path, opts) {
      opts = opts || {};
      var headers = Object.assign({ apikey: apiKey, Authorization: 'Bearer ' + apiKey }, opts.headers || {});
      var body;
      if (opts.body !== undefined && opts.body !== null) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(opts.body);
      }
      var res;
      try { res = await fetchImpl(baseUrl + path, { method: opts.method || 'POST', headers: headers, body: body }); }
      catch (e) { throw new CloudError('Sin conexión con Supabase: ' + (e && e.message ? e.message : e), 0, 'network_error'); }
      var txt = ''; try { txt = await res.text(); } catch (e) {}
      var data = null; if (txt) { try { data = JSON.parse(txt); } catch (e) { data = txt; } }
      if (!res.ok) {
        var msg = (data && (data.msg || data.message || data.error_description || data.error)) || ('HTTP ' + res.status);
        throw new CloudError(String(msg), res.status, (data && (data.code || data.error_code || data.error)) || '', data);
      }
      return data;
    }

    async function refreshSession() {
      var current = session || loadCachedSession();
      if (!current || !current.refresh_token) return null;
      try {
        var data = await authRequest('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: current.refresh_token } });
        var next = normalizeSession(data, current);
        if (next) persistSession(next);
        return next;
      } catch (e) {
        if (e && (e.status === 400 || e.status === 401)) { persistSession(null); return null; }
        throw e;
      }
    }

    function loadCachedSession() {
      if (session) return session;
      try { var raw = storage.getItem(sessionKey); if (raw) session = JSON.parse(raw); } catch (e) { session = null; }
      return session;
    }

    async function ensureSession() {
      var current = loadCachedSession();
      if (!current || !current.access_token) return null;
      if (current.expires_at && Number(current.expires_at) * 1000 <= Date.now() + 30000) {
        current = await refreshSession();
      }
      return current;
    }

    async function api(path, opts) {
      opts = opts || {};
      var s = await ensureSession();
      if (!s) throw new CloudError('No hay sesión en la nube. Inicia sesión.', 401, 'not_authenticated');
      var headers = Object.assign({ Authorization: 'Bearer ' + s.access_token }, opts.headers || {});
      return request(path, Object.assign({}, opts, { headers: headers }));
    }

    async function signIn(email, password) {
      var data = await authRequest('/auth/v1/token?grant_type=password', { body: { email: String(email || '').trim(), password: String(password || '') } });
      var s = normalizeSession(data, null);
      if (!s) throw new CloudError('Respuesta de autenticación inválida', 500, 'bad_session');
      persistSession(s);
      var profile = await getProfile(true);
      if (!profile) { persistSession(null); throw new CloudError('Tu usuario no tiene perfil en la nube. Pide al administrador que lo cree.', 403, 'profile_missing'); }
      if (!profile.active) { persistSession(null); throw new CloudError('Tu usuario está desactivado.', 403, 'profile_inactive'); }
      return { session: loadCachedSession(), profile: profile };
    }

    async function signUp(email, password, fullName) {
      var data = await authRequest('/auth/v1/signup', { body: { email: String(email || '').trim(), password: String(password || ''), options: { data: { full_name: fullName || '' } } } });
      if (data && data.access_token) {
        var s = normalizeSession(data, null);
        persistSession(s);
        return { needsConfirmation: false, session: s, profile: await getProfile(true) };
      }
      return { needsConfirmation: true, session: null, profile: null, user: data && data.user ? data.user : data };
    }

    async function signOut() {
      var s = loadCachedSession();
      if (s && s.access_token) {
        try { await request('/auth/v1/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + s.access_token } }); } catch (e) {}
      }
      persistSession(null);
    }

    async function getProfile(force) {
      var s = await ensureSession();
      if (!s) return null;
      if (!force && s.profile) return s.profile;
      var id = s.user && s.user.id;
      if (!id) return null;
      var rows = await api('/rest/v1/profiles?id=eq.' + encodeURIComponent(id) + '&select=id,email,full_name,role,branch_id,active');
      var profile = Array.isArray(rows) && rows.length ? rows[0] : null;
      var cur = loadCachedSession();
      if (cur) { cur.profile = profile; persistSession(cur); }
      return profile;
    }

    async function rpc(name, args) {
      return api('/rest/v1/rpc/' + encodeURIComponent(name), { method: 'POST', body: args || {} });
    }

    async function listAll(table, options) {
      options = options || {};
      var select = options.select || '*';
      var filters = options.filters || '';
      var order = options.order || '';
      var pageSize = Math.min(Number(options.pageSize) || 1000, 1000);
      var all = [], offset = 0;
      for (var guard = 0; guard < 1000; guard++) {
        var params = ['select=' + encodeURIComponent(select)];
        if (filters) params.push(filters);
        if (order) params.push('order=' + encodeURIComponent(order));
        params.push('limit=' + pageSize, 'offset=' + offset);
        var rows = await api('/rest/v1/' + encodeURIComponent(table) + '?' + params.join('&'));
        if (!Array.isArray(rows) || !rows.length) break;
        all = all.concat(rows);
        if (rows.length < pageSize) break;
        offset += rows.length;
      }
      return all;
    }

    async function pullEvents(afterSeq, options) {
      options = options || {};
      var pageSize = Math.min(Number(options.pageSize) || 1000, 1000);
      var cursor = Number(afterSeq) || 0, rowsAll = [], maxSeq = cursor;
      for (var guard = 0; guard < 100000; guard++) {
        var params = ['select=' + encodeURIComponent('event_id,server_seq,payload')];
        params.push('server_seq=gt.' + cursor, 'order=' + encodeURIComponent('server_seq.asc'), 'limit=' + pageSize);
        var rows = await api('/rest/v1/inventory_events?' + params.join('&'));
        if (!Array.isArray(rows) || !rows.length) break;
        rowsAll = rowsAll.concat(rows);
        rows.forEach(function (r) { var n = Number(r.server_seq); if (n > maxSeq) maxSeq = n; });
        cursor = maxSeq;
        if (rows.length < pageSize) break;
      }
      return { rows: rowsAll, maxSeq: maxSeq };
    }

    async function pullDocuments(afterSeq, options) {
      options = options || {};
      var pageSize = Math.min(Number(options.pageSize) || 1000, 1000);
      var cursor = Number(afterSeq) || 0, rowsAll = [], maxSeq = cursor;
      for (var guard = 0; guard < 100000; guard++) {
        var params = ['select=' + encodeURIComponent('uid,branch_id,kind,payload,deleted,updated_at,server_seq')];
        params.push('server_seq=gt.' + cursor, 'order=' + encodeURIComponent('server_seq.asc'), 'limit=' + pageSize);
        var rows = await api('/rest/v1/documents?' + params.join('&'));
        if (!Array.isArray(rows) || !rows.length) break;
        rowsAll = rowsAll.concat(rows);
        rows.forEach(function (r) { var n = Number(r.server_seq); if (n > maxSeq) maxSeq = n; });
        cursor = maxSeq;
        if (rows.length < pageSize) break;
      }
      return { rows: rowsAll, maxSeq: maxSeq };
    }

    async function pushEvents(events) {
      var list = Array.isArray(events) ? events : [];
      var total = { ok: true, received: 0, inserted: 0, duplicates: 0 };
      for (var i = 0; i < list.length; i += 500) {
        var r = await rpc('pw_push_events', { p_events: list.slice(i, i + 500) });
        total.received += Number(r && r.received) || 0;
        total.inserted += Number(r && r.inserted) || 0;
        total.duplicates += Number(r && r.duplicates) || 0;
      }
      return total;
    }

    async function pushDocuments(docs) {
      var list = Array.isArray(docs) ? docs : [];
      var total = { ok: true, received: 0, written: 0 };
      for (var i = 0; i < list.length; i += 200) {
        var r = await rpc('pw_push_documents', { p_docs: list.slice(i, i + 200) });
        total.received += Number(r && r.received) || 0;
        total.written += Number(r && r.written) || 0;
      }
      return total;
    }

    async function pushCatalog(branches, products) {
      return rpc('pw_push_catalog', { p_branches: branches || [], p_products: products || [] });
    }

    async function setBalances(balances) {
      return rpc('pw_set_balances', { p_balances: balances || [] });
    }

    return {
      signIn: signIn, signUp: signUp, signOut: signOut, refreshSession: refreshSession,
      ensureSession: ensureSession, getProfile: getProfile, rpc: rpc, listAll: listAll,
      pullEvents: pullEvents, pullDocuments: pullDocuments, pushEvents: pushEvents,
      pushDocuments: pushDocuments, pushCatalog: pushCatalog, setBalances: setBalances,
      getCachedSession: loadCachedSession,
      getCachedProfile: function () { var s = loadCachedSession(); return s ? s.profile || null : null; },
      isSignedIn: function () { return !!loadCachedSession(); },
    };
  }

  // ── Gestor de sincronización offline-first ────────────────────────
  var DOC_KINDS = [
    { kind: 'venta', prop: 'ventas' },
    { kind: 'gasto', prop: 'gastos' },
    { kind: 'apartado', prop: 'apartados' },
    { kind: 'corte', prop: 'cortesCerrados' },
  ];

  function createSyncManager(options) {
    options = options || {};
    var client = options.client;
    var getDB = options.getDB;
    var save = options.save || function () { return true; };
    var engine = options.engine || (root && root.PWEngine);
    var now = options.now || function () { return Date.now(); };
    var onProgress = options.onProgress || function () {};
    if (!client || !getDB) throw new Error('createSyncManager requiere client y getDB');
    if (!engine) throw new Error('createSyncManager requiere PWEngine');

    function hashPayload(payload) { return engine.hash(JSON.stringify(payload)); }

    function ensureState(db) {
      if (!db._sync || typeof db._sync !== 'object') db._sync = {};
      var st = db._sync;
      if (!st.deviceId) st.deviceId = engine.uid('dev');
      if (!Number.isFinite(Number(st.lastEventSeq))) st.lastEventSeq = 0; else st.lastEventSeq = Number(st.lastEventSeq);
      if (!Number.isFinite(Number(st.lastDocSeq))) st.lastDocSeq = 0; else st.lastDocSeq = Number(st.lastDocSeq);
      if (!st.docHashes || typeof st.docHashes !== 'object') st.docHashes = {};
      if (!Array.isArray(db.eventos)) db.eventos = [];
      return st;
    }

    function collectDocuments(db) {
      var out = [];
      DOC_KINDS.forEach(function (src) {
        var arr = db[src.prop];
        if (!Array.isArray(arr)) return;
        arr.forEach(function (doc) {
          if (!doc || typeof doc !== 'object') return;
          if (!doc.uid) doc.uid = doc.id || engine.uid(src.kind);
          var branch = src.kind === 'corte'
            ? (doc.sucursalId || doc.sucursal || doc.branch_id)
            : (doc.sucursal || doc.branch_id);
          if (!doc.uid || !branch) return;
          out.push({ uid: String(doc.uid), branch_id: String(branch), kind: src.kind, doc: doc });
        });
      });
      return out;
    }

    function eventForCloud(e) {
      var c = JSON.parse(JSON.stringify(e));
      Object.keys(c).forEach(function (k) { if (k.charAt(0) === '_') delete c[k]; });
      return c;
    }

    function targetArray(db, kind) {
      for (var i = 0; i < DOC_KINDS.length; i++) if (DOC_KINDS[i].kind === kind) return db[DOC_KINDS[i].prop];
      return null;
    }

    function branchesForCloud(db) {
      return (db.sucursales || []).map(function (s) {
        var item = { id: String(s.id), nombre: String(s.nombre || s.name || s.id) };
        if (s.kind) item.kind = s.kind;
        if (s.active !== undefined) item.active = !!s.active;
        return item;
      });
    }

    function productsForCloud(db) {
      var out = [];
      function add(item, kind) {
        if (!item || !item.sucursal || !item.codigo) return;
        var attrs = JSON.parse(JSON.stringify(item));
        delete attrs.pz; delete attrs.id; delete attrs.sucursal; delete attrs.codigo;
        delete attrs.costo; delete attrs.precio;
        out.push({
          branch_id: String(item.sucursal), kind: kind, codigo: String(item.codigo),
          descripcion: kind === 'rines'
            ? [item.marca || '', (item.medida_rin || '') + '"', item.ancho || '', item.barrenacion || ''].join(' ').trim() || String(item.codigo)
            : String(item.descripcion || item.marca || item.codigo),
          attributes: attrs, costo: Number(item.costo) || 0, precio: Number(item.precio) || 0,
        });
      }
      (db.inventario || []).forEach(function (i) { add(i, 'llantas'); });
      (db.rines || []).forEach(function (i) { add(i, 'rines'); });
      return out;
    }

    function balancesForCloud(db) {
      var out = [];
      (db.inventario || []).forEach(function (i) { if (i && i.sucursal && i.codigo) out.push({ branch_id: String(i.sucursal), kind: 'llantas', codigo: String(i.codigo), qty: Number(i.pz) || 0 }); });
      (db.rines || []).forEach(function (i) { if (i && i.sucursal && i.codigo) out.push({ branch_id: String(i.sucursal), kind: 'rines', codigo: String(i.codigo), qty: Number(i.pz) || 0 }); });
      return out;
    }

    function eventOutbox(db, profile, stamp) {
      var role = profile && profile.role;
      var branch = profile && profile.branch_id;
      var pending = (db.eventos || []).filter(function (e) {
        if (!e || e._syncAt) return false;
        if (role === 'admin') return true;
        return e.sucursal === branch;
      });
      return pending;
    }

    function applyRemoteDocument(db, profile, st, stamp, row, stats) {
      var arr = targetArray(db, row.kind);
      if (!arr) return;
      var uid = String(row.uid);
      var idx = -1;
      for (var i = 0; i < arr.length; i++) if (arr[i] && String(arr[i].uid) === uid) { idx = i; break; }
      if (row.deleted) {
        if (idx >= 0) arr.splice(idx, 1);
        delete st.docHashes[uid];
        stats.docsDeleted++;
        return;
      }
      var payload = row.payload || {};
      var hash = hashPayload(cleanPayload(payload));
      var known = st.docHashes[uid];
      if (idx >= 0 && known && known.hash === hash) {
        // Eco de nuestro propio push o ya aplicado: no reemplazar el objeto local.
        known.branch_id = row.branch_id; known.kind = row.kind;
        return;
      }
      var doc = JSON.parse(JSON.stringify(payload));
      var importedTag = null;
      if (idx >= 0 && arr[idx] && arr[idx]._importadaDe) importedTag = arr[idx]._importadaDe;
      if (idx < 0 && (profile.role === 'admin' || row.branch_id !== profile.branch_id)) importedTag = row.branch_id;
      if (idx < 0 && profile.role !== 'admin' && row.branch_id !== profile.branch_id) importedTag = row.branch_id;
      if (importedTag) doc._importadaDe = importedTag;
      if (idx >= 0) arr[idx] = doc; else arr.push(doc);
      st.docHashes[uid] = { hash: hash, branch_id: row.branch_id, kind: row.kind };
      stats.docsApplied++;
    }

    async function sync(opts) {
      opts = opts || {};
      var profile = await client.getProfile(true);
      if (!profile || !profile.active) throw new CloudError('Perfil de nube inactivo o inexistente', 403, 'profile_inactive');
      var db = getDB();
      var st = ensureState(db);
      var stamp = new Date(now()).toISOString();
      var summary = { ok: true, eventsPushed: 0, eventsInserted: 0, eventsPulled: 0, eventsApplied: 0, docsPushed: 0, docsPulled: 0, docsApplied: 0, docsDeleted: 0, tombstones: 0, seededBalances: false };
      onProgress('Iniciando sincronización…');

      if (opts.seedBalances && profile.role !== 'admin') throw new CloudError('Solo un administrador puede sembrar la nube', 403, 'admin_required');

      // El catálogo (sucursales, nombres, costos/precios) lo publica la matriz
      // cuando cambia. Se compara un hash para no reenviarlo en cada sync.
      var catalogPushed = false;
      if (profile.role === 'admin') {
        var catBranches = branchesForCloud(db), catProducts = productsForCloud(db);
        var catHash = hashPayload({ branches: catBranches, products: catProducts });
        if (opts.seedBalances || st.catalogHash !== catHash) {
          onProgress('Publicando catálogo de sucursales y productos…');
          await client.pushCatalog(catBranches, catProducts);
          st.catalogHash = catHash; catalogPushed = true;
        }
      }
      summary.catalogPushed = catalogPushed;

      // 1) OUTBOX de eventos locales → servidor
      var pending = eventOutbox(db, profile, stamp);
      if (pending.length) {
        onProgress('Subiendo ' + pending.length + ' movimiento(s) de inventario…');
        var payload = pending.map(eventForCloud);
        var resPush = await client.pushEvents(payload);
        pending.forEach(function (e) { e._syncAt = stamp; });
        summary.eventsPushed = pending.length;
        summary.eventsInserted = Number(resPush.inserted) || 0;
      }

      // 2) Documentos locales nuevos/modificados → servidor
      var docsLocal = collectDocuments(db).filter(function (d) { return profile.role === 'admin' || d.branch_id === profile.branch_id; });
      var dirtyDocs = [];
      docsLocal.forEach(function (d) {
        var clean = cleanPayload(d.doc);
        var h = hashPayload(clean);
        var known = st.docHashes[d.uid];
        if (!known || known.hash !== h) dirtyDocs.push({ uid: d.uid, branch_id: d.branch_id, kind: d.kind, payload: clean, deleted: false });
      });
      var present = {};
      docsLocal.forEach(function (d) { present[d.uid] = true; });
      var tombstones = [];
      Object.keys(st.docHashes).forEach(function (uid) {
        if (present[uid]) return;
        var known = st.docHashes[uid];
        if (!known || !known.kind || !known.branch_id) { delete st.docHashes[uid]; return; }
        if (profile.role !== 'admin' && known.branch_id !== profile.branch_id) return;
        tombstones.push({ uid: uid, branch_id: known.branch_id, kind: known.kind, payload: {}, deleted: true });
      });
      if (dirtyDocs.length) {
        onProgress('Subiendo ' + dirtyDocs.length + ' documento(s)…');
        await client.pushDocuments(dirtyDocs);
        dirtyDocs.forEach(function (d) { st.docHashes[d.uid] = { hash: hashPayload(d.payload), branch_id: d.branch_id, kind: d.kind }; });
        summary.docsPushed = dirtyDocs.length;
      }
      if (tombstones.length) {
        onProgress('Comunicando ' + tombstones.length + ' eliminación(es)…');
        await client.pushDocuments(tombstones);
        tombstones.forEach(function (d) { delete st.docHashes[d.uid]; });
        summary.tombstones = tombstones.length;
      }

      // 3) Sembrado inicial de saldos absolutos (solo admin, una vez)
      if (opts.seedBalances) {
        onProgress('Fijando saldos iniciales en la nube…');
        await client.setBalances(balancesForCloud(db));
        summary.seededBalances = true;
      }

      // 4) Pull de eventos del servidor (incremental por server_seq)
      var afterEv = Number(st.lastEventSeq) || 0;
      for (var guard = 0; guard < 10000; guard++) {
        var pe = await client.pullEvents(afterEv);
        if (!pe.rows.length) { if (pe.maxSeq > afterEv) { afterEv = pe.maxSeq; } break; }
        var evs = pe.rows.map(function (r) { var ev = Object.assign({}, r.payload || {}, { id: r.event_id }); return ev; });
        var res = engine.aplicarEventos(db, evs, { importadaDe: 'cloud' });
        summary.eventsPulled += pe.rows.length;
        summary.eventsApplied += res.aplicados.length;
        var pulledIds = new Set(pe.rows.map(function (r) { return r.event_id; }));
        db.eventos.forEach(function (e) { if (e && pulledIds.has(e.id)) e._syncAt = e._syncAt || stamp; });
        afterEv = pe.maxSeq;
        st.lastEventSeq = afterEv;
        if (pe.rows.length < 1000) break;
      }
      st.lastEventSeq = afterEv;

      // 5) Pull de documentos del servidor
      var afterDoc = Number(st.lastDocSeq) || 0;
      for (var guardD = 0; guardD < 10000; guardD++) {
        var pd = await client.pullDocuments(afterDoc);
        if (!pd.rows.length) { if (pd.maxSeq > afterDoc) afterDoc = pd.maxSeq; break; }
        pd.rows.forEach(function (row) { applyRemoteDocument(db, profile, st, stamp, row, summary); });
        summary.docsPulled += pd.rows.length;
        afterDoc = pd.maxSeq;
        st.lastDocSeq = afterDoc;
        if (pd.rows.length < 1000) break;
      }
      st.lastDocSeq = afterDoc;

      st.lastSyncAt = stamp;
      st.lastError = null;
      st.lastSummary = summary;
      save();
      onProgress('Sincronización completa');
      return summary;
    }

    async function bootstrapFromCloud() {
      var profile = await client.getProfile(true);
      if (!profile || !profile.active) throw new CloudError('Perfil inactivo o inexistente', 403, 'profile_inactive');
      var db = getDB();
      var st = ensureState(db);
      var stamp = new Date(now()).toISOString();
      onProgress('Descargando catálogo y saldos centrales…');
      var branches = await client.listAll('branches', { select: 'id,name,kind,active', order: 'id.asc' });
      var products = await client.listAll('products', { select: 'branch_id,kind,codigo,descripcion,attributes,costo,precio', order: 'branch_id.asc,kind.asc,codigo.asc' });
      var balances = await client.listAll('inventory_balances', { select: 'branch_id,kind,codigo,qty', order: 'branch_id.asc,kind.asc,codigo.asc' });
      var documents = await client.listAll('documents', { select: 'uid,branch_id,kind,payload,deleted,updated_at,server_seq', order: 'server_seq.asc' });
      var events = await client.listAll('inventory_events', { select: 'event_id,server_seq,payload', order: 'server_seq.asc' });

      if (Array.isArray(branches) && branches.length) {
        db.sucursales = branches.map(function (b) { return { id: b.id, nombre: b.name, kind: b.kind, active: b.active }; });
      }
      var balMap = {};
      (balances || []).forEach(function (b) { balMap[b.branch_id + '|' + b.kind + '|' + b.codigo] = Number(b.qty) || 0; });
      var inv = [], rines = [], seen = {};
      (products || []).forEach(function (p) {
        var key = p.branch_id + '|' + p.kind + '|' + p.codigo;
        seen[key] = true;
        var attrs = (p.attributes && typeof p.attributes === 'object') ? JSON.parse(JSON.stringify(p.attributes)) : {};
        var item = Object.assign({}, attrs, {
          id: engine.uid('prod'), sucursal: p.branch_id, codigo: p.codigo,
          pz: balMap[key] || 0, costo: Number(p.costo) || 0, precio: Number(p.precio) || 0,
        });
        if (p.kind === 'rines') {
          item.marca = item.marca || ''; item.estado = item.estado || 'Nuevo'; item.medida_rin = item.medida_rin || '';
          item.ancho = item.ancho || ''; item.barrenacion = item.barrenacion || ''; item.offset = item.offset || ''; item.centro = item.centro || ''; item.material = item.material || '';
          rines.push(item);
        } else {
          if (!item.descripcion) item.descripcion = p.descripcion || p.codigo;
          item.estado = item.estado || 'Nuevo'; item.medida = item.medida || '';
          inv.push(item);
        }
      });
      // Saldos que existan sin fila de catálogo (p. ej. eventos negativos de productos aún no sincronizados)
      (balances || []).forEach(function (b) {
        var key = b.branch_id + '|' + b.kind + '|' + b.codigo;
        if (seen[key]) return;
        var base = { id: engine.uid('prod'), sucursal: b.branch_id, codigo: b.codigo, pz: Number(b.qty) || 0, costo: 0, precio: 0, estado: 'Nuevo' };
        if (b.kind === 'rines') { base.marca = ''; base.medida_rin = ''; rines.push(base); }
        else { base.descripcion = b.codigo; inv.push(base); }
      });
      db.inventario = inv; db.rines = rines;

      db.eventos = (events || []).map(function (r) {
        var ev = Object.assign({}, r.payload || {}, { id: r.event_id });
        ev._importadaDe = 'cloud'; ev._syncAt = stamp;
        return ev;
      });
      db.ventas = []; db.gastos = []; db.apartados = []; db.cortesCerrados = [];
      st.docHashes = {};
      (documents || []).forEach(function (row) {
        if (row.deleted) return;
        var arr = targetArray(db, row.kind);
        if (!arr) return;
        var doc = JSON.parse(JSON.stringify(row.payload || {}));
        if (profile.role === 'admin' || row.branch_id !== profile.branch_id) doc._importadaDe = row.branch_id;
        arr.push(doc);
        st.docHashes[String(row.uid)] = { hash: hashPayload(cleanPayload(row.payload || {})), branch_id: row.branch_id, kind: row.kind };
      });
      var maxEv = 0; (events || []).forEach(function (r) { var n = Number(r.server_seq) || 0; if (n > maxEv) maxEv = n; });
      var maxDoc = 0; (documents || []).forEach(function (r) { var n = Number(r.server_seq) || 0; if (n > maxDoc) maxDoc = n; });
      st.lastEventSeq = maxEv; st.lastDocSeq = maxDoc;
      st.lastSyncAt = stamp; st.lastError = null; st.bootstrappedAt = stamp;
      save();
      return { ok: true, branches: (branches || []).length, products: (products || []).length, balances: (balances || []).length, events: (events || []).length, documents: (documents || []).length, maxEventSeq: maxEv, maxDocSeq: maxDoc };
    }

    return {
      sync: sync, bootstrapFromCloud: bootstrapFromCloud, ensureState: ensureState,
      collectDocuments: collectDocuments, eventForCloud: eventForCloud,
      branchesForCloud: branchesForCloud, productsForCloud: productsForCloud, balancesForCloud: balancesForCloud,
    };
  }

  return {
    CloudError: CloudError, createClient: createClient, createSyncManager: createSyncManager,
    cleanPayload: cleanPayload, fallbackHash: fallbackHash,
  };
});
