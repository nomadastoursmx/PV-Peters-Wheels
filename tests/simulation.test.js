'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { runSimulation, APERTURA, ESPERADO, SUCURSALES } = require('../scripts/simular-red.js');

test('simulación de red: matriz + 4 sucursales, ventas offline, compras, traspasos, cancelación y apartado convergen', async () => {
  const r = await runSimulation();
  assert.equal(r.ok, true, r.errores.join('\n'));
  assert.equal(r.usuarios.length, 5);
  for (const s of SUCURSALES) {
    for (const cod of ['LL-DEP', 'LL-TUR', 'RN-17']) {
      const f = r.finales[s.id][cod];
      assert.equal(f.localSucursal, ESPERADO[s.id][cod], `${s.nombre}/${cod} local`);
      assert.equal(f.nube, ESPERADO[s.id][cod], `${s.nombre}/${cod} nube`);
      assert.equal(f.matriz, ESPERADO[s.id][cod], `${s.nombre}/${cod} matriz`);
    }
  }
  assert.ok(r.negativoAntesDeSincronizar < 0, 'Norte debe pasar por stock negativo antes de recibir la compra');
  assert.equal(r.eventosServidor, 27);
  assert.equal(r.docsServidor, 19);
  assert.equal(r.docsPorTipo.venta, 18);
  assert.equal(r.docsPorTipo.apartado, 1);
  assert.equal(r.eventosPorSucursal.s1, 4);
  assert.equal(r.eventosPorSucursal.s2, 9);
  assert.equal(r.eventosPorSucursal.s3, 5);
  assert.equal(r.eventosPorSucursal.s4, 4);
  assert.equal(r.eventosPorSucursal.s5, 5);
  // La última sincronización no debe tener nada pendiente ni reaplicar nada.
  assert.equal(r.ultimaSincronizacion.resumen.eventsPushed, 0);
  assert.equal(r.ultimaSincronizacion.resumen.docsPushed, 0);
  assert.equal(r.ultimaSincronizacion.resumen.eventsApplied, 0);
  assert.equal(r.ultimaSincronizacion.resumen.docsApplied, 0);
  // La copia de la matriz debe tener el kardex completo y los documentos de todas las tiendas.
  assert.equal(r.server.inventory_events.length, 27);
  assert.equal(r.server.documents.length, 19);
});
