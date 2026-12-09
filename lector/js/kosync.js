// Sincronización del avance con KOReader (su "Sincronización de progreso").
// Habla con el mismo servidor que KOReader: guarda "este libro va en tal parte" y lo lee el otro aparato.
import { md5 } from './md5.js';

export const SERVIDOR_KOREADER = 'https://sync.koreader.rocks';
const LLAVE = 'milector.kosync';

function leer() {
  let c = {};
  try { c = JSON.parse(localStorage.getItem(LLAVE)) || {}; } catch (e) { c = {}; }
  if (!c.servidor) c.servidor = SERVIDOR_KOREADER;
  if (!c.dispositivo) c.dispositivo = md5(String(Date.now()) + Math.random()).toUpperCase();
  if (!c.metodo) c.metodo = 'binario';
  if (c.auto == null) c.auto = true;
  return c;
}

export const Sync = {
  cfg: leer(),
  guardar() { try { localStorage.setItem(LLAVE, JSON.stringify(this.cfg)); } catch (e) { /* lleno */ } },
  conectado() { return !!(this.cfg.usuario && this.cfg.clave); },

  async pedir(metodo, ruta, cuerpo, conClave = true) {
    const url = this.cfg.servidor.replace(/\/+$/, '') + ruta;
    const headers = { Accept: 'application/vnd.koreader.v1+json', 'Content-Type': 'application/json' };
    if (conClave) { headers['x-auth-user'] = this.cfg.usuario; headers['x-auth-key'] = this.cfg.clave; }
    const C = window.Capacitor;
    const H = C && C.isNativePlatform && C.isNativePlatform() && C.Plugins && C.Plugins.CapacitorHttp;
    if (H) {
      // Desde el iPhone la petición sale por el lado nativo (el navegador interno bloquearía otros sitios).
      const r = await H.request({ url, method: metodo, headers, data: cuerpo || undefined, connectTimeout: 10000, readTimeout: 10000 });
      let datos = r.data;
      if (typeof datos === 'string') { try { datos = JSON.parse(datos || '{}'); } catch (e) { datos = {}; } }
      return { status: r.status, datos: datos || {} };
    }
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 10000);
    try {
      const r = await fetch(url, { method: metodo, headers, body: cuerpo ? JSON.stringify(cuerpo) : undefined, signal: ctl.signal });
      let datos = {};
      try { datos = await r.json(); } catch (e) { datos = {}; }
      return { status: r.status, datos };
    } finally { clearTimeout(t); }
  },

  // crear = true registra la cuenta nueva; si no, solo inicia sesión.
  async entrar({ servidor, usuario, contrasena, crear }) {
    const anterior = { ...this.cfg };
    this.cfg.servidor = (servidor || SERVIDOR_KOREADER).trim();
    this.cfg.usuario = usuario.trim();
    this.cfg.clave = md5(contrasena);
    try {
      if (crear) {
        const r = await this.pedir('POST', '/users/create', { username: this.cfg.usuario, password: this.cfg.clave }, false);
        if (r.status === 402) throw new Error('existe');
        if (r.status !== 201 && r.status !== 200) throw new Error('servidor');
      }
      const r = await this.pedir('GET', '/users/auth');
      if (r.status === 401) throw new Error('clave');
      if (r.status !== 200) throw new Error('servidor');
      this.guardar();
      return true;
    } catch (e) {
      this.cfg = anterior;
      throw e.message === 'existe' || e.message === 'clave' || e.message === 'servidor' ? e : new Error('red');
    }
  },
  salir() { delete this.cfg.usuario; delete this.cfg.clave; this.guardar(); },

  documento(libro) { return this.cfg.metodo === 'nombre' ? libro.md5Nombre : libro.md5; },

  async subir(libro, progreso, porcentaje) {
    const doc = this.documento(libro);
    if (!this.conectado() || !doc || progreso == null) return null;
    const r = await this.pedir('PUT', '/syncs/progress', {
      document: doc, progress: String(progreso), percentage: Math.round(porcentaje * 10000) / 10000,
      device: 'Mi Lector', device_id: this.cfg.dispositivo
    });
    if (r.status === 401) throw new Error('clave');
    return r.datos;
  },

  async bajar(libro) {
    const doc = this.documento(libro);
    if (!this.conectado() || !doc) return null;
    const r = await this.pedir('GET', '/syncs/progress/' + doc);
    if (r.status === 401) throw new Error('clave');
    const d = r.datos || {};
    if (d.percentage == null || d.progress == null) return null;
    d.mio = d.device_id === this.cfg.dispositivo;
    return d;
  }
};
