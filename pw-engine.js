/*
 * Peters Wheels — motor de inventario (kardex)
 * ------------------------------------------------------------------
 * Librería pura (sin DOM) utilizada por index.html y por las pruebas.
 *
 * Idea central:
 *   - El stock de cada producto/sucursal es un saldo materializado (pz).
 *   - Cada cambio de stock es un EVENTO inmutable con un id único.
 *   - Al importar el corte de una sucursal los eventos se ordenan por
 *     fecha/hora real y se aplican UNA sola vez (idempotencia por id).
 *   - Nunca se recorta el stock a 0: si un evento deja existencias
 *     negativas se conserva el saldo negativo para que sea visible y
 *     para que una entrada posterior lo compense correctamente.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.PWEngine = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var SCHEMA_VERSION = '2.0';

  // ── utilidades básicas ────────────────────────────────────────────
  function texto(v) { return (v === undefined || v === null) ? '' : String(v); }
  function numero(v) {
    var n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }
  function redondear(n) { return Math.round(numero(n) * 10000) / 10000; }
  function clonar(o) { return o === undefined ? undefined : JSON.parse(JSON.stringify(o)); }

  function normalizarTipo(t) {
    var s = texto(t).trim().toLowerCase();
    if (s === 'rin' || s === 'rines' || s === '⚙️ rin' || s === 'rin ') return 'rines';
    return 'llantas';
  }
  function esRin(t) { return normalizarTipo(t) === 'rines'; }

  function invDe(db, tipo) {
    return normalizarTipo(tipo) === 'rines' ? db.rines : db.inventario;
  }

  // Hash determinista (dos semillas FNV-1a de 32 bits) para ids estables
  // sin depender de btoa (que falla con acentos) ni de crypto.
  function hash(str) {
    var s = texto(str);
    var h1 = 0x811c9dc5, h2 = 0x9e3779b9;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 ^= c; h1 = Math.imul(h1, 0x01000193);
      h2 ^= c + h1; h2 = Math.imul(h2, 0x85ebca6b);
    }
    return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
  }

  function uid(prefijo) {
    return (prefijo ? prefijo + '-' : '') +
      Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  function fechaHoraISO(fecha, hora) {
    var f = texto(fecha).slice(0, 10) || '1970-01-01';
    var h = texto(hora).trim().slice(0, 5);
    if (!/^\d{2}:\d{2}$/.test(h)) h = '00:00';
    return f + 'T' + h + ':00';
  }

  function claveStock(tipoProducto, codigo, sucursal) {
    return normalizarTipo(tipoProducto) + '|' + texto(sucursal) + '|' + texto(codigo);
  }

  // ── estructura / migración ────────────────────────────────────────
  function asegurarEstructura(db) {
    if (!db || typeof db !== 'object') throw new Error('Base de datos inválida');
    if (!Array.isArray(db.eventos)) db.eventos = [];
    if (!Array.isArray(db.importaciones)) db.importaciones = [];
    if (!Array.isArray(db.inventario)) db.inventario = [];
    if (!Array.isArray(db.rines)) db.rines = [];
    return db;
  }

  function normTxt(s) { return texto(s).trim().toLowerCase(); }

  /**
   * Migración no destructiva. Se llama al cargar/restaurar la base local.
   * - Crea las colecciones nuevas.
   * - Normaliza sucursales que quedaron guardadas con el NOMBRE en lugar del id
   *   (bug de versiones anteriores al importar el CSV exportado).
   * - Asigna id a filas de inventario que no lo tenían.
   */
  function migrarDB(db) {
    asegurarEstructura(db);
    var cambio = false;
    if (!db._schemaVersion || db._schemaVersion < 2) { db._schemaVersion = 2; cambio = true; }

    var sucs = Array.isArray(db.sucursales) ? db.sucursales : [];
    var resolver = function (val) {
      if (val === undefined || val === null || val === '') return val;
      if (sucs.some(function (s) { return s && s.id === val; })) return val;
      var n = normTxt(val);
      var byName = sucs.find(function (s) {
        return s && (normTxt(s.nombre) === n || normTxt(s.id) === n);
      });
      return byName ? byName.id : val;
    };

    var normalizarSucursal = function (item) {
      if (!item || typeof item !== 'object') return;
      if (item.sucursal !== undefined) {
        var r = resolver(item.sucursal);
        if (r !== item.sucursal) { item.sucursal = r; cambio = true; }
      }
      if (item.sucursalDestino !== undefined) {
        var rd = resolver(item.sucursalDestino);
        if (rd !== item.sucursalDestino) { item.sucursalDestino = rd; cambio = true; }
      }
    };

    ['inventario', 'rines', 'ventas', 'gastos', 'apartados', 'movimientos', 'historialUnificado', 'eventos', 'cortesCerrados']
      .forEach(function (k) {
        if (Array.isArray(db[k])) db[k].forEach(normalizarSucursal);
      });
    if (Array.isArray(db.cortesCerrados)) {
      db.cortesCerrados.forEach(function (c) {
        if (c && c.sucursalId !== undefined) {
          var r = resolver(c.sucursalId);
          if (r !== c.sucursalId) { c.sucursalId = r; cambio = true; }
        }
      });
    }
    ['inventario', 'rines', 'ventas', 'gastos', 'apartados', 'movimientos', 'historialUnificado', 'eventos'].forEach(function (k) {
      if (!Array.isArray(db[k])) return;
      db[k].forEach(function (item) {
        if (item && typeof item === 'object' && !item.id) {
          item.id = uid(k === 'inventario' || k === 'rines' ? 'prod' : 'reg');
          cambio = true;
        }
      });
    });
    return cambio;
  }

  // ── eventos ───────────────────────────────────────────────────────
  var CAMPOS_OPCIONALES = ['refFolio', 'refId', 'descripcion', 'usuario', 'traspasoId',
    'descripcionProducto', 'proveedor', 'motivo'];

  /** Devuelve un evento normalizado o null si es inválido. */
  function normalizarEvento(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var codigo = texto(raw.codigo).trim();
    var delta = Number(raw.delta);
    if (!codigo || !Number.isFinite(delta) || delta === 0) return null;
    var tipoProducto = normalizarTipo(raw.tipoProducto || raw.tipo_producto || raw.tipoProd);
    var fecha = texto(raw.fecha).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) fecha = '1970-01-01';
    var hora = texto(raw.hora).trim().slice(0, 5);
    var ev = {
      id: texto(raw.id || raw.uid).trim(),
      fecha: fecha,
      hora: hora,
      creadoEn: texto(raw.creadoEn) || fechaHoraISO(fecha, hora),
      tipo: texto(raw.tipo || 'ajuste'),
      tipoProducto: tipoProducto,
      codigo: codigo,
      delta: redondear(delta),
      sucursal: texto(raw.sucursal || raw.sucursalId || ''),
    };
    for (var i = 0; i < CAMPOS_OPCIONALES.length; i++) {
      var k = CAMPOS_OPCIONALES[i];
      if (raw[k] !== undefined && raw[k] !== null) ev[k] = texto(raw[k]);
    }
    if (raw.costo !== undefined && Number.isFinite(Number(raw.costo))) ev.costo = numero(raw.costo);
    if (raw.producto && typeof raw.producto === 'object') ev.producto = clonar(raw.producto);
    if (!ev.id) {
      ev.id = 'evt:' + hash(JSON.stringify([
        ev.fecha, ev.hora, ev.tipo, ev.tipoProducto, ev.codigo, ev.delta, ev.sucursal,
        ev.refFolio || '', ev.refId || '', ev.traspasoId || '',
      ]));
    }
    return ev;
  }

  function compararEventos(a, b) {
    return texto(a.fecha).localeCompare(texto(b.fecha)) ||
      texto(a.hora).localeCompare(texto(b.hora)) ||
      texto(a.creadoEn).localeCompare(texto(b.creadoEn)) ||
      texto(a.id).localeCompare(texto(b.id));
  }

  function buscarItem(db, tipoProducto, codigo, sucursal) {
    var inv = invDe(db, tipoProducto);
    var c = texto(codigo), s = texto(sucursal);
    return inv.find(function (i) { return i && texto(i.codigo) === c && texto(i.sucursal) === s; }) || null;
  }

  function stockActual(db, tipoProducto, codigo, sucursal) {
    var it = buscarItem(db, tipoProducto, codigo, sucursal);
    return it ? numero(it.pz) : 0;
  }

  function crearItemDesdeEvento(db, ev) {
    var tipo = normalizarTipo(ev.tipoProducto);
    var inv = invDe(db, tipo);
    var base = ev.producto && typeof ev.producto === 'object' ? clonar(ev.producto) : {};
    var item = tipo === 'rines'
      ? Object.assign({
          id: '', sucursal: ev.sucursal, codigo: ev.codigo, marca: '', estado: 'Nuevo',
          medida_rin: '', ancho: '', barrenacion: '', offset: '', centro: '', material: '',
          color: '', costo: 0, precio: 0, pz: 0,
        }, base)
      : Object.assign({
          id: '', sucursal: ev.sucursal, codigo: ev.codigo, descripcion: '', marca: '',
          medida: '', estado: 'Nuevo', costo: 0, precio: 0, pz: 0,
        }, base);
    item.id = uid('prod');
    item.sucursal = ev.sucursal;
    item.codigo = ev.codigo;
    item.pz = 0;
    item.costo = numero(item.costo);
    item.precio = numero(item.precio);
    if (tipo === 'llantas' && !item.descripcion) {
      item.descripcion = ev.descripcionProducto || ev.descripcion || ev.codigo;
    }
    if (ev.costo !== undefined && !item.costo) item.costo = numero(ev.costo);
    inv.push(item);
    return item;
  }

  function _aplicarNormalizado(db, ev, opciones) {
    var item = buscarItem(db, ev.tipoProducto, ev.codigo, ev.sucursal);
    if (!item) item = crearItemDesdeEvento(db, ev);
    var antes = numero(item.pz);
    item.pz = redondear(antes + ev.delta);
    var guardado = Object.assign({}, ev);
    if (guardado.producto) guardado.producto = clonar(guardado.producto);
    guardado._aplicadoEn = new Date().toISOString();
    if (opciones && opciones.importadaDe) guardado._importadaDe = opciones.importadaDe;
    db.eventos.push(guardado);
    return {
      aplicado: true, duplicado: false, evento: guardado, item: item,
      tipoProducto: ev.tipoProducto, codigo: ev.codigo, sucursal: ev.sucursal,
      delta: ev.delta, stockAntes: antes, stockDespues: item.pz,
    };
  }

  /**
   * Aplica un solo evento de forma idempotente (si su id ya existe se ignora).
   * Nunca recorta el stock: los saldos negativos son válidos y visibles.
   */
  function aplicarEvento(db, evento, opciones) {
    asegurarEstructura(db);
    var ev = normalizarEvento(evento);
    if (!ev) return { aplicado: false, duplicado: false, invalido: true };
    if (db.eventos.some(function (e) { return e && e.id === ev.id; })) {
      return { aplicado: false, duplicado: true, evento: ev };
    }
    return _aplicarNormalizado(db, ev, opciones || {});
  }

  /**
   * Aplica un lote de eventos en orden cronológico real. Los eventos
   * duplicados (mismo id) se ignoran. Nunca recorta stock a cero.
   */
  function aplicarEventos(db, eventos, opciones) {
    asegurarEstructura(db);
    opciones = opciones || {};
    var vistos = new Set(db.eventos.map(function (e) { return e && e.id; }));
    var nuevos = [], duplicados = [], invalidos = 0;
    (Array.isArray(eventos) ? eventos : []).forEach(function (raw) {
      var ev = normalizarEvento(raw);
      if (!ev) { invalidos++; return; }
      if (vistos.has(ev.id)) { duplicados.push(ev); return; }
      vistos.add(ev.id);
      nuevos.push(ev);
    });
    nuevos.sort(compararEventos);
    var aplicados = nuevos.map(function (ev) { return _aplicarNormalizado(db, ev, opciones); });
    return { aplicados: aplicados, duplicados: duplicados, invalidos: invalidos };
  }

  // ── ids deterministas de documentos ───────────────────────────────
  function idBaseVenta(v) {
    // La misma venta produce el mismo id venga del JSON o del CSV de corte.
    return hash([texto(v.sucursal), texto(v.fecha), texto(v.vale || v.folio || '')].join('|'));
  }

  function idEventoVenta(v, tipoProducto, codigo, ocurrencia, sufijo) {
    return 'venta:' + idBaseVenta(v) + ':' + (sufijo || 'out') + ':' +
      normalizarTipo(tipoProducto) + ':' + hash(codigo) + ':' + (ocurrencia || 0);
  }

  function lineasStock(doc) {
    var counts = {};
    var out = [];
    (Array.isArray(doc && doc.productos) ? doc.productos : []).forEach(function (p) {
      if (!p) return;
      var codigo = texto(p.codigo).trim();
      var pz = numero(p.pz);
      if (!codigo || pz <= 0) return;
      var tipo = normalizarTipo(p.tipo);
      var k = tipo + '|' + codigo;
      var occ = counts[k] || 0;
      counts[k] = occ + 1;
      out.push({ producto: p, codigo: codigo, tipo: tipo, pz: pz, occ: occ });
    });
    return out;
  }

  function eventosDeVenta(v) {
    if (!v || v.esLiquidacionApartado) return []; // el apartado ya descontó al crearse
    var out = [];
    lineasStock(v).forEach(function (l) {
      out.push(normalizarEvento({
        id: idEventoVenta(v, l.tipo, l.codigo, l.occ, 'out'),
        fecha: v.fecha, hora: v.hora || '00:00', creadoEn: v.creadoEn || fechaHoraISO(v.fecha, v.hora),
        tipo: 'venta', tipoProducto: l.tipo, codigo: l.codigo, delta: -l.pz,
        sucursal: v.sucursal, refId: v.id || v.uid || v.vale || '', refFolio: v.vale || '',
        descripcion: 'Venta ' + (v.vale || '') + (v.vendedor ? ' — ' + v.vendedor : ''),
        usuario: v.vendedor || '', descripcionProducto: l.producto.desc || '',
        costo: l.producto.costo, precio: l.producto.precio,
      }));
    });
    return out.filter(Boolean);
  }

  function eventosReversoVenta(v) {
    if (!v || v.esLiquidacionApartado) return [];
    var out = [];
    var fecha = texto(v.fechaCancelacion).slice(0, 10) || v.fecha;
    var hora = v.horaCancelacion || (texto(v.fechaCancelacion).includes('T') ? texto(v.fechaCancelacion).slice(11, 16) : v.hora) || '23:59';
    lineasStock(v).forEach(function (l) {
      out.push(normalizarEvento({
        id: idEventoVenta(v, l.tipo, l.codigo, l.occ, 'rev'),
        fecha: fecha, hora: hora, creadoEn: v.creadoEn || fechaHoraISO(fecha, hora),
        tipo: 'devolucion_venta', tipoProducto: l.tipo, codigo: l.codigo, delta: l.pz,
        sucursal: v.sucursal, refId: v.id || v.uid || v.vale || '', refFolio: v.vale || '',
        descripcion: 'Cancelación de venta ' + (v.vale || ''),
        usuario: v.canceladoPor || v.vendedor || '', descripcionProducto: l.producto.desc || '',
        costo: l.producto.costo, precio: l.producto.precio,
      }));
    });
    return out.filter(Boolean);
  }

  function idBaseApartado(a) {
    return hash(texto((a && (a.id || a.uid || a.folio)) || ''));
  }

  function eventosDeApartado(a) {
    if (!a) return [];
    var out = [];
    var base = idBaseApartado(a);
    var lineas = lineasStock(a);
    lineas.forEach(function (l) {
      out.push(normalizarEvento({
        id: 'apartado:' + base + ':out:' + l.tipo + ':' + hash(l.codigo) + ':' + l.occ,
        fecha: a.fecha, hora: a.hora || '00:00', creadoEn: a.creadoEn || fechaHoraISO(a.fecha, a.hora),
        tipo: 'apartado', tipoProducto: l.tipo, codigo: l.codigo, delta: -l.pz,
        sucursal: a.sucursal, refId: a.id || a.uid || a.folio || '', refFolio: a.folio || '',
        descripcion: 'Apartado ' + (a.folio || '') + ' — ' + (a.cliente || ''),
        usuario: a.vendedor || '', descripcionProducto: l.producto.desc || '',
        costo: l.producto.costo, precio: l.producto.precio,
      }));
    });
    if (a.estado === 'cancelado') {
      var fecha = texto(a.fechaCancelacion).slice(0, 10) || texto(a.fecha);
      var hora = a.horaCancelacion ||
        (texto(a.fechaCancelacion).includes('T') ? texto(a.fechaCancelacion).slice(11, 16) : '23:59');
      lineas.forEach(function (l) {
        out.push(normalizarEvento({
          id: 'apartado:' + base + ':rev:' + l.tipo + ':' + hash(l.codigo) + ':' + l.occ,
          fecha: fecha, hora: hora || '23:59', creadoEn: fechaHoraISO(fecha, hora || '23:59'),
          tipo: 'cancelacion_apartado', tipoProducto: l.tipo, codigo: l.codigo, delta: l.pz,
          sucursal: a.sucursal, refId: a.id || a.uid || a.folio || '', refFolio: a.folio || '',
          descripcion: 'Cancelación de apartado ' + (a.folio || '') + ' — ' + (a.cliente || ''),
          usuario: a.canceladoPor || a.vendedor || '', descripcionProducto: l.producto.desc || '',
        }));
      });
    }
    return out.filter(Boolean);
  }

  /**
   * Genera el par de eventos de un traspaso (salida en origen + entrada en
   * destino) con un traspasoId común. Ambos eventos deben viajar juntos en
   * el paquete para que la matriz pueda aplicar el movimiento completo.
   */
  function eventosDeTraspaso(t) {
    if (!t) return [];
    var tid = texto(t.traspasoId || t.id).trim();
    var cantidad = Math.abs(numero(t.cantidad));
    var origen = texto(t.origen || t.sucursal || '');
    var destino = texto(t.destino || t.sucursalDestino || '');
    var codigo = texto(t.codigo).trim();
    if (!tid || !cantidad || !codigo || !origen || !destino) return [];
    var tipo = normalizarTipo(t.tipoProducto);
    var base = {
      fecha: t.fecha, hora: t.hora || '00:00', creadoEn: t.creadoEn || fechaHoraISO(t.fecha, t.hora),
      tipoProducto: tipo, codigo: codigo, traspasoId: tid, refFolio: t.folio || tid,
      usuario: t.usuario || '', motivo: t.motivo || '', costo: t.costo,
    };
    var out = normalizarEvento(Object.assign({}, base, {
      id: 'traspaso:' + tid + ':out', tipo: 'traspaso_salida', delta: -cantidad,
      sucursal: origen,
      descripcion: 'Traspaso ' + codigo + ' x' + cantidad + ' → ' + (t.destinoNombre || destino) + (t.motivo ? ' — ' + t.motivo : ''),
    }));
    var entradaData = Object.assign({}, base, {
      id: 'traspaso:' + tid + ':in', tipo: 'traspaso_entrada', delta: cantidad,
      sucursal: destino,
      descripcion: 'Traspaso ' + codigo + ' x' + cantidad + ' ← ' + (t.origenNombre || origen) + (t.motivo ? ' — ' + t.motivo : ''),
    });
    if (t.producto && typeof t.producto === 'object') entradaData.producto = t.producto;
    var entrada = normalizarEvento(entradaData);
    return [out, entrada].filter(Boolean);
  }

  // ── compatibilidad con exportaciones v1 (sin eventos) ─────────────
  function extraerContraparte(textoMotivo) {
    var m = texto(textoMotivo).match(/Traspaso\s*[→←]\s*(.+?)\s*:/);
    return m ? m[1].trim() : '';
  }

  function resolverPorNombreOSid(lista, valor) {
    var n = normTxt(valor);
    if (!n) return '';
    var hit = (lista || []).find(function (s) {
      return s && (normTxt(s.id) === n || normTxt(s.nombre) === n);
    });
    return hit ? hit.id : '';
  }

  function derivarEventosLegacy(data, db) {
    var eventos = [];
    var advertencias = [];
    (data.ventas || []).forEach(function (v) {
      if (!v || v.esLiquidacionApartado) return;
      eventos = eventos.concat(eventosDeVenta(v));
      if (v.cancelada) eventos = eventos.concat(eventosReversoVenta(v));
    });
    (data.apartados || []).forEach(function (a) {
      eventos = eventos.concat(eventosDeApartado(a));
    });

    var grupos = new Map();
    (data.movimientos || []).forEach(function (m) {
      if (!m || m.tipo !== 'traspaso' || !m.traspasoId) return;
      if (!grupos.has(m.traspasoId)) grupos.set(m.traspasoId, []);
      grupos.get(m.traspasoId).push(m);
    });
    var sucs = (data.sucursales && data.sucursales.length) ? data.sucursales : ((db && db.sucursales) || []);
    grupos.forEach(function (legs, tid) {
      // Los traspasos ya aplicados por la versión anterior se registraban en traspasoIds.
      if (db && db.traspasoIds && db.traspasoIds[tid]) return;
      var salida = legs.find(function (m) { return m.subTipo === 'salida'; }) ||
        legs.find(function (m) { return texto(m.descripcion).includes('→'); }) || null;
      var entrada = legs.find(function (m) { return m.subTipo === 'entrada'; }) ||
        legs.find(function (m) { return texto(m.descripcion).includes('←'); }) || null;
      var ref = salida || entrada || legs[0];
      var tipo = normalizarTipo(ref.tipoProducto);
      var codigo = texto(ref.codigo).trim();
      var cantidad = Math.abs(numero(ref.cantidad));
      if (!codigo || !cantidad) return;
      var origen = salida ? texto(salida.sucursal) : '';
      var destino = entrada ? texto(entrada.sucursal) : '';
      if (!origen && entrada) {
        origen = resolverPorNombreOSid(sucs, extraerContraparte(entrada.motivo) || extraerContraparte(entrada.descripcion));
      }
      if (!destino && salida) {
        destino = resolverPorNombreOSid(sucs, extraerContraparte(salida.motivo) || extraerContraparte(salida.descripcion));
      }
      if (!destino && !origen) {
        advertencias.push('Traspaso ' + tid + ': no se pudo determinar origen/destino; se omite. Usa el paquete JSON v2.');
        return;
      }
      // Snapshot del producto para poder crearlo en destino si no existe.
      var invData = tipo === 'rines' ? (data.rines || []) : (data.inventario || []);
      var snap = invData.find(function (i) { return i && i.codigo === codigo && i.sucursal === destino; }) ||
        invData.find(function (i) { return i && i.codigo === codigo; }) ||
        (db ? buscarItem(db, tipo, codigo, destino) || invData.find(function (i) { return i && i.codigo === codigo; }) : null);
      var base = {
        traspasoId: tid, tipoProducto: tipo, codigo: codigo, cantidad: cantidad,
        fecha: ref.fecha, hora: ref.hora || '00:00', creadoEn: fechaHoraISO(ref.fecha, ref.hora),
        folio: ref.folio || tid, motivo: ref.motivo || '', producto: snap ? clonar(snap) : undefined,
      };
      if (origen && destino) {
        eventos = eventos.concat(eventosDeTraspaso(Object.assign({}, base, { origen: origen, destino: destino })));
      } else if (origen) {
        advertencias.push('Traspaso ' + tid + ': destino desconocido; solo se aplicó la salida de ' + origen + '.');
        var outOnly = normalizarEvento({
          id: 'traspaso:' + tid + ':out', traspasoId: tid, tipoProducto: tipo, codigo: codigo,
          cantidad: cantidad, fecha: ref.fecha, hora: ref.hora || '00:00', creadoEn: fechaHoraISO(ref.fecha, ref.hora),
          tipo: 'traspaso_salida', delta: -cantidad, sucursal: origen,
          refFolio: ref.folio || tid, descripcion: 'Traspaso ' + codigo + ' x' + cantidad + ' (destino desconocido)',
        });
        if (outOnly) eventos.push(outOnly);
      } else {
        advertencias.push('Traspaso ' + tid + ': origen desconocido; solo se aplicó la entrada a ' + destino + '.');
        var inOnly = normalizarEvento({
          id: 'traspaso:' + tid + ':in', traspasoId: tid, tipoProducto: tipo, codigo: codigo,
          cantidad: cantidad, fecha: ref.fecha, hora: ref.hora || '00:00', creadoEn: fechaHoraISO(ref.fecha, ref.hora),
          tipo: 'traspaso_entrada', delta: cantidad, sucursal: destino,
          refFolio: ref.folio || tid, descripcion: 'Traspaso ' + codigo + ' x' + cantidad + ' (origen desconocido)',
          producto: snap ? clonar(snap) : undefined,
        });
        if (inOnly) eventos.push(inOnly);
      }
    });
    return { eventos: eventos.filter(Boolean), advertencias: advertencias };
  }

  // ── planificación de importación ──────────────────────────────────
  /**
   * Calcula, SIN mutar la base, qué eventos son nuevos, cómo evolucionaría
   * el stock en orden cronológico y qué diferencias hay contra el inventario
   * reportado por la sucursal.
   */
  function planificarImportacion(db, data, opciones) {
    asegurarEstructura(db);
    opciones = opciones || {};
    var meta = data._meta || {};
    var esV2 = Array.isArray(data.eventos);
    var derivados;
    var advertencias = [];
    if (esV2) {
      derivados = { eventos: data.eventos, advertencias: [] };
    } else {
      derivados = derivarEventosLegacy(data, db);
      advertencias = derivados.advertencias;
    }
    var existentes = new Set(db.eventos.map(function (e) { return e && e.id; }));
    var vistos = new Set();
    var nuevos = [], duplicados = 0, invalidos = 0;
    derivados.eventos.forEach(function (raw) {
      var ev = normalizarEvento(raw);
      if (!ev) { invalidos++; return; }
      if (existentes.has(ev.id) || vistos.has(ev.id)) { duplicados++; return; }
      vistos.add(ev.id);
      nuevos.push(ev);
    });
    nuevos.sort(compararEventos);

    var sim = new Map();
    function stockEn(tipo, codigo, sucursal) {
      var k = claveStock(tipo, codigo, sucursal);
      if (sim.has(k)) return sim.get(k);
      return stockActual(db, tipo, codigo, sucursal);
    }
    var timeline = nuevos.map(function (ev) {
      var k = claveStock(ev.tipoProducto, ev.codigo, ev.sucursal);
      var antes = stockEn(ev.tipoProducto, ev.codigo, ev.sucursal);
      var despues = redondear(antes + ev.delta);
      sim.set(k, despues);
      return { evento: ev, antes: antes, despues: despues, negativo: despues < 0 };
    });

    // ── diferencias contra el inventario final reportado por la sucursal ──
    var diferencias = [], soloEnMatriz = [];
    var sucursalMeta = texto(meta.sucursalId);
    if (sucursalMeta && (Array.isArray(data.inventario) || Array.isArray(data.rines))) {
      var reportado = new Map();
      function leerReportadas(arr, tipo) {
        (arr || []).forEach(function (row) {
          if (!row || !texto(row.codigo).trim()) return;
          var suc = texto(row.sucursal) && texto(row.sucursal) !== sucursalMeta ? sucursalMeta : sucursalMeta;
          var k = claveStock(tipo, row.codigo, suc);
          var prev = reportado.get(k);
          if (prev) { prev.pz = redondear(prev.pz + numero(row.pz)); }
          else reportado.set(k, { tipoProducto: tipo, codigo: texto(row.codigo), sucursal: suc, pz: numero(row.pz), producto: clonar(row) });
        });
      }
      leerReportadas(data.inventario, 'llantas');
      leerReportadas(data.rines, 'rines');
      reportado.forEach(function (r) {
        var calculado = stockEn(r.tipoProducto, r.codigo, r.sucursal);
        var dif = redondear(r.pz - calculado);
        if (Math.abs(dif) > 0.00001) {
          diferencias.push({
            tipoProducto: r.tipoProducto, codigo: r.codigo, sucursal: r.sucursal,
            actual: stockActual(db, r.tipoProducto, r.codigo, r.sucursal),
            calculado: calculado, reportado: r.pz, diferencia: dif,
            producto: r.producto,
          });
        }
      });
      ['llantas', 'rines'].forEach(function (tipo) {
        invDe(db, tipo).forEach(function (item) {
          if (!item || texto(item.sucursal) !== sucursalMeta || !numero(item.pz)) return;
          var k = claveStock(tipo, item.codigo, sucursalMeta);
          if (!reportado.has(k)) {
            soloEnMatriz.push({ tipoProducto: tipo, codigo: item.codigo, sucursal: sucursalMeta, pz: numero(item.pz) });
          }
        });
      });
    }

    return {
      esV2: esV2, meta: meta, eventosNuevos: nuevos, timeline: timeline,
      totalEventosArchivo: derivados.eventos.length,
      eventosDuplicados: duplicados, eventosInvalidos: invalidos,
      diferencias: diferencias, soloEnMatriz: soloEnMatriz, advertencias: advertencias,
    };
  }

  /**
   * Convierte las diferencias calculadas en eventos de conciliación.
   * El id es determinista por paquete + producto para que reimportar el mismo
   * archivo no duplique ajustes.
   */
  function eventosDeConciliacion(diferencias, meta, fecha, hora) {
    var out = [];
    (diferencias || []).forEach(function (d) {
      var id = 'conciliacion:' + texto(meta && meta.sucursalId) + ':' +
        hash([texto(meta && meta.exportadoEn), d.tipoProducto, d.sucursal, d.codigo].join('|'));
      var ev = normalizarEvento({
        id: id, fecha: fecha, hora: hora, tipo: 'conciliacion',
        tipoProducto: d.tipoProducto, codigo: d.codigo, delta: d.diferencia, sucursal: d.sucursal,
        refFolio: 'CONC-' + texto(meta && meta.exportadoEn).slice(0, 10),
        descripcion: 'Conciliación con ' + (texto(meta && meta.sucursalNombre) || 'sucursal') +
          ': reportado ' + d.reportado + ' vs calculado ' + d.calculado + ' (' + (d.diferencia > 0 ? '+' : '') + d.diferencia + ')',
        producto: d.producto,
        costo: d.producto && d.producto.costo,
      });
      if (ev) out.push(ev);
    });
    return out;
  }

  // ── exportación de paquete de sucursal ────────────────────────────
  function construirPaqueteSucursal(db, sucId, metaExtra) {
    asegurarEstructura(db);
    metaExtra = metaExtra || {};
    var suc = (db.sucursales || []).find(function (s) { return s && s.id === sucId; }) || { id: sucId, nombre: sucId };
    // Se incluyen los eventos propios y AMBAS piernas de cualquier traspaso
    // que toque la sucursal. Así la matriz puede aplicar el traspaso completo
    // aunque solo reciba el archivo de una de las dos sucursales.
    var propios = db.eventos.filter(function (e) { return e && texto(e.sucursal) === texto(sucId); });
    var tids = new Set(propios.filter(function (e) { return e.traspasoId; }).map(function (e) { return e.traspasoId; }));
    var eventos = db.eventos.filter(function (e) {
      return e && (texto(e.sucursal) === texto(sucId) || (e.traspasoId && tids.has(e.traspasoId)));
    }).map(function (e) { return normalizarEvento(e); }).filter(Boolean);

    return {
      _meta: {
        tipo: 'exportacion_sucursal',
        version: SCHEMA_VERSION,
        sucursalId: suc.id,
        sucursalNombre: suc.nombre || suc.id,
        exportadoEn: metaExtra.exportadoEn || new Date().toISOString(),
        exportadoPor: metaExtra.exportadoPor || '',
      },
      sucursales: db.sucursales || [],
      vendedores: db.vendedores || [],
      proveedores: db.proveedores || [],
      metodosPago: db.metodosPago || [],
      servicios: db.servicios || [],
      ventas: (db.ventas || []).filter(function (v) { return v && v.sucursal === sucId; }),
      gastos: (db.gastos || []).filter(function (g) { return g && g.sucursal === sucId; }),
      apartados: (db.apartados || []).filter(function (a) { return a && a.sucursal === sucId; }),
      movimientos: (db.movimientos || []).filter(function (m) { return m && (m.sucursal === sucId || m.sucursalDestino === sucId); }),
      historialUnificado: (db.historialUnificado || []).filter(function (h) { return h && h.sucursal === sucId; }),
      inventario: (db.inventario || []).filter(function (i) { return i && i.sucursal === sucId; }),
      rines: (db.rines || []).filter(function (i) { return i && i.sucursal === sucId; }),
      eventos: eventos,
    };
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    texto: texto, numero: numero, redondear: redondear, clonar: clonar,
    normalizarTipo: normalizarTipo, esRin: esRin, invDe: invDe, hash: hash, uid: uid,
    fechaHoraISO: fechaHoraISO, claveStock: claveStock,
    asegurarEstructura: asegurarEstructura, migrarDB: migrarDB,
    normalizarEvento: normalizarEvento, compararEventos: compararEventos,
    buscarItem: buscarItem, stockActual: stockActual,
    aplicarEvento: aplicarEvento, aplicarEventos: aplicarEventos,
    idBaseVenta: idBaseVenta, idEventoVenta: idEventoVenta, lineasStock: lineasStock,
    eventosDeVenta: eventosDeVenta, eventosReversoVenta: eventosReversoVenta,
    eventosDeApartado: eventosDeApartado, eventosDeTraspaso: eventosDeTraspaso,
    derivarEventosLegacy: derivarEventosLegacy,
    planificarImportacion: planificarImportacion, eventosDeConciliacion: eventosDeConciliacion,
    construirPaqueteSucursal: construirPaqueteSucursal,
  };
});
