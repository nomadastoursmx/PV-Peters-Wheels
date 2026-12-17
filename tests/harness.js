'use strict';
/*
 * Carga index.html en jsdom con el motor local incrustado (sin red) para
 * probar la aplicación real: DOM, login, ventas, fusión y reportes.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = path.resolve(__dirname, '..');

function crearApp(opciones = {}) {
  let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  // El motor se carga como script local en producción; en la prueba se incrusta
  // para no depender de recursos externos.
  for (const file of ['pw-engine.js', 'pw-config.js', 'pw-cloud.js']) {
    const code = fs.readFileSync(path.join(ROOT, file), 'utf8');
    html = html.replace('<script src="' + file + '"></script>', '<script>' + code + '</script>');
  }
  // Chart.js y jspdf se cargan de CDN: se sustituyen por stubs.
  html = html.replace(/<script src="https:\/\/cdnjs\.cloudflare\.com[^"]*"><\/script>/g, '');

  const errores = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', e => errores.push(String(e && e.stack || e)));
  virtualConsole.on('error', (...args) => { if (opciones.verbose) console.error('[page]', ...args); });

  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'http://localhost/',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      window.__alerts = [];
      window.__confirms = [];
      window.__prompts = [];
      window.alert = msg => window.__alerts.push(String(msg));
      window.confirm = msg => { window.__confirms.push(String(msg)); return typeof window.__confirmResponse === 'function' ? window.__confirmResponse(String(msg)) : true; };
      window.prompt = msg => { window.__prompts.push(String(msg)); return typeof window.__promptResponse === 'function' ? window.__promptResponse(String(msg)) : null; };
      window.open = () => null;
      window.Chart = class Chart { constructor(ctx, cfg) { this.cfg = cfg; this.destroyed = false; } destroy() { this.destroyed = true; } };
      window.jspdf = { jsPDF: class { constructor() { this.internal = { getNumberOfPages: () => 1 }; } setPage() {} setFontSize() {} setTextColor() {} setFont() {} text() {} save() {} addPage() {} rect() {} roundedRect() {} setFillColor() {} } };
      window.URL.createObjectURL = () => 'blob:test';
      window.URL.revokeObjectURL = () => {};
      window.scrollTo = () => {};
      if (opciones.beforeParse) opciones.beforeParse(window);
    },
  });
  const w = dom.window;
  const d = w.document;

  // Esperar a que termine la carga y los scripts inline.
  const esperar = async () => new Promise(resolve => setTimeout(resolve, opciones.wait ?? 30));

  async function login(rol = 'admin') {
    await esperar();
    w.eval(`usuarioActivo = DB.usuarios.find(u => u.rol === '${rol === 'admin' ? 'admin' : 'usuario'}') || DB.usuarios[0];
            init(); addProductRow(); addPaymentRow(); applyRoleUI();`);
    d.getElementById('login-overlay').style.display = 'none';
    return w.eval('usuarioActivo');
  }

  function evalEn(fn, ...args) { return w.eval(`(${fn.toString()})(...${JSON.stringify(args)})`); }
  function db() { return w.eval('DB'); }
  async function flush() { await new Promise(resolve => setTimeout(resolve, 15)); }

  return { dom, window: w, document: d, errores, login, evalEn, db, flush, esperar, alerts: () => w.__alerts, confirms: () => w.__confirms };
}

module.exports = { crearApp, ROOT };
