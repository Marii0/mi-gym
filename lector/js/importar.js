// Convierte un PDF, EPUB o TXT en párrafos de texto, capítulos y portada. Todo pasa dentro del teléfono.
import * as pdfjs from '../vendor/pdf.min.mjs';
import { idioma } from './texto.js';
import { md5, md5Parcial } from './md5.js';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;

const limpiar = s => String(s || '').replace(/[­​﻿]/g, '').replace(/\s+/g, ' ').trim();
const sinExt = n => n.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
const FIN = /[.!?…:;»”"')\]]\s*$/;

export async function importar(archivo, avance = () => {}) {
  const nombre = archivo.name || 'Libro';
  const ext = (/\.([a-z0-9]+)$/i.exec(nombre) || [])[1]?.toLowerCase() || '';
  const buf = await archivo.arrayBuffer();
  // Huellas para reconocer el mismo archivo en KOReader (por contenido o por nombre). Van antes de leerlo,
  // porque pdf.js se queda con los bytes.
  const huella = md5Parcial(new Uint8Array(buf)), huellaNombre = md5(nombre);
  const cab = new Uint8Array(buf.slice(0, 5));
  let r;
  if (ext === 'pdf' || (cab[0] === 0x25 && cab[1] === 0x50 && cab[2] === 0x44 && cab[3] === 0x46)) r = await leerPdf(buf, nombre, avance);
  else if (ext === 'epub' || (cab[0] === 0x50 && cab[1] === 0x4b)) r = await leerEpub(buf, nombre, avance);
  else if (['txt', 'md', 'text', ''].includes(ext)) r = leerTxt(buf, nombre);
  else throw new Error('formato');
  r.parrafos = r.parrafos.filter(p => p.t && /[\p{L}\p{N}]/u.test(p.t));
  if (!r.parrafos.length) throw new Error(r.tipo === 'pdf' ? 'escaneado' : 'vacio');
  r.idioma = (r.idioma || '').slice(0, 2).toLowerCase() || idioma(r.parrafos.slice(0, 200).map(p => p.t).join(' '));
  if (!['es', 'en', 'pt', 'fr', 'it', 'de'].includes(r.idioma)) r.idioma = idioma(r.parrafos.slice(0, 200).map(p => p.t).join(' '));
  if (!r.capitulos.length) r.capitulos = capitulosPorTitulos(r.parrafos);
  r.md5 = huella;
  r.md5Nombre = huellaNombre;
  r.archivo = nombre;
  return r;
}

function capitulosPorTitulos(parrafos) {
  const caps = [];
  parrafos.forEach((p, i) => { if (p.h) caps.push({ t: p.t.slice(0, 90), p: i, n: 0 }); });
  return caps.length >= 2 && caps.length <= 400 ? caps : [];
}

// ---------------- PDF ----------------
async function leerPdf(buf, nombre, avance) {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf.slice(0)), isEvalSupported: false, useSystemFonts: true, disableFontFace: false }).promise;
  const n = doc.numPages;
  const paginas = [];
  let letras = 0;
  for (let k = 1; k <= n; k++) {
    const pg = await doc.getPage(k);
    const tc = await pg.getTextContent();
    paginas.push(lineasDePagina(tc.items));
    letras += paginas[k - 1].reduce((s, l) => s + l.t.length, 0);
    pg.cleanup();
    if (k % 3 === 0 || k === n) { avance(k / n * 0.9, 'Página ' + k + ' de ' + n); await new Promise(r => setTimeout(r, 0)); }
  }
  if (letras < n * 25) { await doc.destroy(); throw new Error('escaneado'); }
  const hTexto = mediana(paginas.flatMap(ls => ls.map(l => l.h))) || 10;
  quitarEncabezados(paginas, hTexto);
  const parrafos = armarParrafos(paginas);

  // Capítulos: el índice del PDF (si trae)
  let capitulos = [];
  try {
    const outline = await doc.getOutline();
    if (outline && outline.length) {
      const planos = [];
      const recorrer = (items, nivel) => items.forEach(it => { planos.push({ it, nivel }); if (nivel < 1 && it.items && it.items.length) recorrer(it.items, nivel + 1); });
      recorrer(outline, 0);
      for (const { it, nivel } of planos.slice(0, 600)) {
        try {
          let dest = it.dest;
          if (typeof dest === 'string') dest = await doc.getDestination(dest);
          if (!Array.isArray(dest)) continue;
          const pi = typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0]);
          let p = parrafos.findIndex(x => x.pg >= pi + 1);
          if (p < 0) continue;
          const t = limpiar(it.title);
          if (t) capitulos.push({ t: t.slice(0, 90), p, n: nivel });
        } catch (e) { /* entrada rota del índice */ }
      }
      capitulos.sort((a, b) => a.p - b.p);
    }
  } catch (e) { capitulos = []; }

  let titulo = '', autor = '';
  try {
    const meta = await doc.getMetadata();
    titulo = limpiar(meta.info && meta.info.Title).replace(/^Microsoft (Word|PowerPoint) - /i, '').replace(/\.(docx?|pptx?|pdf)$/i, '');
    autor = limpiar(meta.info && meta.info.Author);
  } catch (e) { /* sin datos */ }
  if (!titulo || titulo.length < 2 || /^untitled$|^sin título$/i.test(titulo)) titulo = sinExt(nombre);

  avance(0.95, 'Portada');
  let portada = '';
  try {
    const pg = await doc.getPage(1);
    const v1 = pg.getViewport({ scale: 1 });
    const vp = pg.getViewport({ scale: 360 / v1.width });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    portada = c.toDataURL('image/jpeg', 0.78);
  } catch (e) { portada = ''; }
  await doc.destroy();
  return { tipo: 'pdf', titulo, autor, portada, parrafos, capitulos, paginas: n };
}

function lineasDePagina(items) {
  const lineas = [];
  let a = null;
  for (const it of items) {
    if (typeof it.str !== 'string') continue;
    const x = it.transform[4], y = it.transform[5];
    const h = Math.abs(it.transform[3]) || Math.abs(it.transform[0]) || it.height || 10;
    if (it.str) {
      if (a && Math.abs(a.y - y) <= Math.max(2, Math.min(a.h, h) * 0.55) && x >= a.x - 2) {
        const hueco = x - a.xf;
        if (a.t && !/\s$/.test(a.t) && !/^\s/.test(it.str) && hueco > h * 0.12) a.t += ' ';
        a.t += it.str; a.xf = Math.max(a.xf, x + (it.width || 0)); a.h = Math.max(a.h, h);
      } else {
        if (a) lineas.push(a);
        a = { t: it.str, x, y, xf: x + (it.width || 0), h };
      }
    }
    if (it.hasEOL && a) { lineas.push(a); a = null; }
  }
  if (a) lineas.push(a);
  return lineas.map(l => ({ ...l, t: l.t.replace(/\s+/g, ' ').trim() })).filter(l => l.t);
}

function quitarEncabezados(paginas, hTexto) {
  const n = paginas.length;
  const clave = t => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
  const cuenta = new Map();
  paginas.forEach(ls => {
    const vistas = new Set();
    [0, 1, ls.length - 2, ls.length - 1].forEach(i => { if (i >= 0 && i < ls.length) vistas.add(clave(ls[i].t)); });
    vistas.forEach(k => cuenta.set(k, (cuenta.get(k) || 0) + 1));
  });
  const repetidas = new Set([...cuenta].filter(([k, c]) => n >= 4 && c >= Math.max(3, n * 0.3) && k.length < 120).map(([k]) => k));
  const esNumero = t => /^[-–—\s]*(\d{1,4}|[ivxlcdm]{1,7})[-–—\s]*$/i.test(t) || /^(página|pág\.?|page)\s*\d+(\s*(de|of)\s*\d+)?$/i.test(t);
  paginas.forEach((ls, k) => {
    const borrar = new Set();
    [0, 1, ls.length - 2, ls.length - 1].forEach(i => {
      if (i < 0 || i >= ls.length) return;
      // Los títulos (letra grande) no se borran aunque se repitan, p. ej. "Capítulo 1", "Capítulo 2"…
      if ((repetidas.has(clave(ls[i].t)) && ls[i].h <= hTexto * 1.1) || esNumero(ls[i].t)) borrar.add(i);
    });
    paginas[k] = ls.filter((_, i) => !borrar.has(i));
  });
}

function mediana(arr) { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; }

function unir(a, b) {
  if (/[A-Za-zÁÉÍÓÚÑáéíóúñü]-$/.test(a) && /^[a-záéíóúñü]/.test(b)) return a.slice(0, -1) + b;
  return a + ' ' + b;
}

function armarParrafos(paginas) {
  const todasH = [];
  paginas.forEach(ls => ls.forEach(l => todasH.push(l.h)));
  const hTexto = mediana(todasH) || 10;
  const parrafos = [];
  let actual = null;
  const cerrar = () => { if (actual && actual.t) parrafos.push(actual); actual = null; };

  paginas.forEach((ls, k) => {
    if (!ls.length) return;
    const saltos = [];
    for (let i = 1; i < ls.length; i++) { const d = ls[i - 1].y - ls[i].y; if (d > 0 && d < hTexto * 4) saltos.push(d); }
    const inter = mediana(saltos) || hTexto * 1.3;
    const anchos = ls.map(l => l.xf - l.x).sort((a, b) => a - b);
    const anchoTipico = anchos[Math.floor(anchos.length * 0.85)] || anchos[anchos.length - 1];
    const margen = mediana(ls.map(l => l.x));

    ls.forEach((l, i) => {
      const titulo = l.h >= hTexto * 1.25 && l.t.length < 140;
      if (i === 0) {
        // ¿El párrafo viene de la página anterior?
        const sigue = actual && !actual.h && !titulo && !FIN.test(actual.t);
        if (!sigue) cerrar();
      } else {
        const prev = ls[i - 1];
        const d = prev.y - l.y;
        const prevTitulo = prev.h >= hTexto * 1.25 && prev.t.length < 140;
        const nuevo = d < 0 || d > inter * 1.45 || titulo !== prevTitulo ||
          (FIN.test(prev.t) && (prev.xf - prev.x) < anchoTipico * 0.82) ||
          (FIN.test(prev.t) && l.x - margen > hTexto * 1.1 && l.x - margen < anchoTipico * 0.3);
        if (nuevo) cerrar();
      }
      if (!actual) actual = { t: l.t, pg: k + 1 };
      else actual.t = unir(actual.t, l.t);
      if (titulo) actual.h = 1;
    });
  });
  cerrar();
  return parrafos.map(p => ({ ...p, t: limpiar(p.t) }));
}

// ---------------- EPUB ----------------
function xml(texto) {
  const P = new DOMParser();
  let d = P.parseFromString(texto, 'application/xhtml+xml');
  if (d.getElementsByTagName('parsererror').length) d = P.parseFromString(texto, 'text/html');
  return d;
}
function porNombre(d, local) {
  let r = Array.from(d.getElementsByTagNameNS('*', local));
  if (!r.length) r = Array.from(d.getElementsByTagName(local));
  return r;
}
function resolver(base, href) {
  const partes = (base + href).split('/');
  const out = [];
  for (const p of partes) { if (p === '..') out.pop(); else if (p !== '.' && p !== '') out.push(p); }
  return out.join('/');
}
const dir = p => p.includes('/') ? p.replace(/[^/]*$/, '') : '';

const BLOQUE = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'pre', 'section', 'article', 'td', 'th', 'dd', 'dt',
  'figcaption', 'header', 'footer', 'aside', 'nav', 'table', 'tr', 'tbody', 'thead', 'ul', 'ol', 'dl', 'figure', 'hr', 'main', 'body', 'center', 'caption']);
const IGNORAR = new Set(['script', 'style', 'head', 'title', 'svg', 'math', 'noscript', 'rt', 'rp']);

async function leerEpub(buf, nombre, avance) {
  if (!window.JSZip) throw new Error('formato');
  const zip = await window.JSZip.loadAsync(buf);
  const leer = async p => { const f = zip.file(p) || zip.file(decodeURIComponent(p)); return f ? f.async('string') : null; };
  const cont = await leer('META-INF/container.xml');
  if (!cont) throw new Error('formato');
  const opfPath = (/full-path="([^"]+)"/.exec(cont) || [])[1];
  const opfTxt = opfPath && await leer(opfPath);
  if (!opfTxt) throw new Error('formato');
  const base = dir(opfPath);
  const opf = new DOMParser().parseFromString(opfTxt, 'application/xml');
  const dato = l => limpiar((porNombre(opf, l)[0] || {}).textContent);
  const titulo = dato('title') || sinExt(nombre), autor = dato('creator'), lengua = dato('language');

  const manifiesto = {};
  porNombre(opf, 'item').forEach(it => {
    const href = it.getAttribute('href'); if (!href) return;
    manifiesto[it.getAttribute('id')] = { href: resolver(base, decodeURIComponent(href)), tipo: it.getAttribute('media-type') || '', prop: it.getAttribute('properties') || '' };
  });
  const spineEl = porNombre(opf, 'spine')[0];
  // n = número de DocFragment que usa KOReader para este archivo (orden en el spine, desde 1)
  const spine = porNombre(opf, 'itemref').map((r, k) => manifiesto[r.getAttribute('idref')] && { ...manifiesto[r.getAttribute('idref')], n: k + 1 }).filter(x => x && /html|xml/.test(x.tipo));

  let clases = new Set();
  for (const m of Object.values(manifiesto)) {
    if (!/css/.test(m.tipo)) continue;
    try { clasesTachadas(await leer(m.href)).forEach(c => clases.add(c)); } catch (e) { /* CSS ilegible */ }
  }
  const parrafos = [], inicioArchivo = {}, anclas = {};
  for (let k = 0; k < spine.length; k++) {
    const archivo = spine[k].href;
    const txt = await leer(archivo);
    if (!txt) continue;
    inicioArchivo[archivo] = parrafos.length;
    const d = xml(txt);
    const body = d.body || porNombre(d, 'body')[0] || d.documentElement;
    const raizLang = corto(d.documentElement && (d.documentElement.getAttribute('xml:lang') || d.documentElement.getAttribute('lang'))) || corto(lengua);
    let clasesAqui = clases;
    const estilos = porNombre(d, 'style').map(x => x.textContent).join('\n');
    if (/line-through/i.test(estilos)) { clasesAqui = new Set(clases); clasesTachadas(estilos).forEach(c => clasesAqui.add(c)); }
    extraer(body, parrafos, id => { anclas[archivo + '#' + id] = parrafos.length; }, raizLang, spine[k].n, clasesAqui);
    if (k % 2 === 0) { avance((k + 1) / spine.length * 0.85, 'Capítulo ' + (k + 1) + ' de ' + spine.length); await new Promise(r => setTimeout(r, 0)); }
  }

  // Índice: EPUB 3 (nav) o EPUB 2 (ncx)
  let entradas = [];
  try {
    const nav = Object.values(manifiesto).find(m => /\bnav\b/.test(m.prop));
    if (nav) {
      const d = xml(await leer(nav.href));
      const navs = porNombre(d, 'nav');
      const toc = navs.find(n => /toc/.test(n.getAttribute('epub:type') || n.getAttributeNS('http://www.idpf.org/2007/ops', 'type') || '')) || navs[0];
      if (toc) {
        const recorrer = (ol, nivel) => Array.from(ol.children).forEach(li => {
          if (li.localName !== 'li') return;
          const a = Array.from(li.children).find(c => c.localName === 'a' || c.localName === 'span');
          if (a && a.getAttribute('href')) entradas.push({ t: limpiar(a.textContent), href: a.getAttribute('href'), base: dir(nav.href), n: nivel });
          const sub = Array.from(li.children).find(c => c.localName === 'ol');
          if (sub && nivel < 1) recorrer(sub, nivel + 1);
        });
        const ol = porNombre(toc, 'ol')[0];
        if (ol) recorrer(ol, 0);
      }
    }
    if (!entradas.length) {
      const ncxId = spineEl && spineEl.getAttribute('toc');
      const ncx = (ncxId && manifiesto[ncxId]) || Object.values(manifiesto).find(m => /ncx/.test(m.tipo));
      if (ncx) {
        const d = new DOMParser().parseFromString(await leer(ncx.href), 'application/xml');
        const recorrer = (el, nivel) => Array.from(el.children).forEach(np => {
          if (np.localName !== 'navPoint') return;
          const label = porNombre(np, 'text')[0], cont = Array.from(np.children).find(c => c.localName === 'content');
          if (label && cont) entradas.push({ t: limpiar(label.textContent), href: cont.getAttribute('src'), base: dir(ncx.href), n: nivel });
          if (nivel < 1) recorrer(np, nivel + 1);
        });
        const mapa = porNombre(d, 'navMap')[0];
        if (mapa) recorrer(mapa, 0);
      }
    }
  } catch (e) { entradas = []; }
  const capitulos = [];
  entradas.forEach(e => {
    if (!e.t || !e.href) return;
    const [f, frag] = e.href.split('#');
    const archivo = resolver(e.base, decodeURIComponent(f));
    let p = frag != null && anclas[archivo + '#' + frag] != null ? anclas[archivo + '#' + frag] : inicioArchivo[archivo];
    if (p == null || p >= parrafos.length) return;
    capitulos.push({ t: e.t.slice(0, 90), p, n: e.n });
  });
  capitulos.sort((a, b) => a.p - b.p);

  avance(0.95, 'Portada');
  let portada = '';
  try {
    let item = Object.values(manifiesto).find(m => /cover-image/.test(m.prop));
    if (!item) {
      const meta = porNombre(opf, 'meta').find(m => m.getAttribute('name') === 'cover');
      if (meta) item = manifiesto[meta.getAttribute('content')];
    }
    if (!item) item = Object.values(manifiesto).find(m => /^image\//.test(m.tipo) && /cover|portada/i.test(m.href));
    if (item && /^image\//.test(item.tipo)) {
      const f = zip.file(item.href);
      if (f) portada = await reducirImagen(new Blob([await f.async('uint8array')], { type: item.tipo }));
    }
  } catch (e) { portada = ''; }
  return { tipo: 'epub', titulo, autor, portada, parrafos, capitulos, idioma: lengua };
}

const corto = l => (l || '').slice(0, 2).toLowerCase();
const idiomaDe = el => el.getAttribute && corto(el.getAttribute('xml:lang') || el.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'lang') || el.getAttribute('lang'));

// Las marcas \uE000xx\uE001 … \uE002 señalan texto en otro idioma; aquí se quitan y se guardan sus posiciones.
function sacarMarcas(t) {
  let out = '', abierto = null, tachado = null;
  const l = [], ta = [];
  for (let k = 0; k < t.length; k++) {
    const c = t[k];
    if (c === '\uE000') { const f = t.indexOf('\uE001', k); abierto = { o: out.length, l: t.slice(k + 1, f) }; k = f; }
    else if (c === '\uE002') { if (abierto && out.length > abierto.o) l.push([abierto.o, out.length - abierto.o, abierto.l]); abierto = null; }
    else if (c === '\uE003') { if (tachado == null) tachado = out.length; }
    else if (c === '\uE004') { if (tachado != null && out.length > tachado) ta.push([tachado, out.length - tachado, 'x']); tachado = null; }
    else out += c;
  }
  const izq = out.length - out.replace(/^\s+/, '').length;
  out = out.trim();
  const ajustar = lista => lista.map(([o, n, x]) => [o - izq, n, x]).map(([o, n, x]) => {
    const a = Math.max(0, o), b = Math.min(out.length, o + n);
    let a2 = a, b2 = b;
    while (a2 < b2 && /\s/.test(out[a2])) a2++;
    while (b2 > a2 && /\s/.test(out[b2 - 1])) b2--;
    return [a2, b2 - a2, x];
  }).filter(x => x[1] > 0);
  return { t: out, l: ajustar(l), ta: ajustar(ta).map(([o, n]) => [o, n]) };
}

// Cada párrafo guarda x = "n:ruta", la ruta del elemento dentro del <body> (div/p[5]), igual que la escribe KOReader.
// Tachado: <del>, <s>, <strike>, style="text-decoration: line-through" o una clase del CSS del libro que lo hace.
function esTachado(n, clases) {
  const tag = (n.localName || '').toLowerCase();
  if (tag === 'del' || tag === 's' || tag === 'strike') return true;
  const st = n.getAttribute && n.getAttribute('style');
  if (st && /line-through/i.test(st)) return true;
  const cl = n.getAttribute && n.getAttribute('class');
  return !!(cl && clases && clases.size && cl.split(/\s+/).some(c => clases.has(c)));
}
function clasesTachadas(css) {
  const r = new Set();
  String(css || '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/([^{}]+)\{([^{}]*)\}/g, (_, sel, cuerpo) => {
    if (!/text-decoration[^;]*line-through/i.test(cuerpo)) return;
    sel.split(',').forEach(x => { const m = /\.([\w-]+)\s*$/.exec(x.trim()); if (m) r.add(m[1]); });
  });
  return r;
}

function extraer(raiz, parrafos, ancla, raizLang, fragmento, clases) {
  let buf = '', esTitulo = false, ruta = '', rutaBuf = null;
  const vaciar = () => {
    const limpio = limpiar(buf);
    if (limpio.replace(/\uE000[^\uE001]*\uE001|[\uE000-\uE004]/g, '').trim()) {
      const { t, l, ta } = /[\uE000-\uE004]/.test(limpio) ? sacarMarcas(limpio) : { t: limpio, l: [], ta: [] };
      if (t) { const p = esTitulo ? { t, h: 1 } : { t }; if (l.length) p.l = l; if (ta.length) p.ta = ta; if (fragmento) p.x = fragmento + ':' + (rutaBuf != null ? rutaBuf : ruta); parrafos.push(p); }
    }
    buf = ''; esTitulo = false; rutaBuf = null;
  };
  let otro = 0, tach = 0; // dentro de cuántos elementos en otro idioma / tachados vamos
  const visitar = (nodo, enTitulo) => {
    const hijos = Array.from(nodo.childNodes);
    const total = {}, vistos = {};
    hijos.forEach(h => { if (h.nodeType === 1) { const t = (h.localName || '').toLowerCase(); total[t] = (total[t] || 0) + 1; } });
    for (const n of hijos) {
      if (n.nodeType === 3) {
        if (rutaBuf == null && n.nodeValue.trim()) rutaBuf = ruta;
        buf += n.nodeValue; if (enTitulo && n.nodeValue.trim()) esTitulo = true; continue;
      }
      if (n.nodeType !== 1) continue;
      const tag = (n.localName || '').toLowerCase();
      vistos[tag] = (vistos[tag] || 0) + 1;
      const paso = tag + (total[tag] > 1 ? '[' + vistos[tag] + ']' : '');
      if (IGNORAR.has(tag)) continue;
      const id = n.getAttribute && n.getAttribute('id');
      if (tag === 'br') { buf += ' '; continue; }
      const lg = idiomaDe(n);
      const marca = !otro && lg && raizLang && lg !== raizLang;
      const raya = !tach && esTachado(n, clases);
      if (BLOQUE.has(tag)) {
        vaciar();
        if (id) ancla(id);
        const antes = ruta;
        ruta = ruta ? ruta + '/' + paso : paso;
        if (marca) { otro++; buf += '\uE000' + lg + '\uE001'; }
        if (raya) { tach++; buf += '\uE003'; }
        visitar(n, enTitulo || /^h[1-6]$/.test(tag));
        if (raya) { tach--; buf += '\uE004'; }
        if (marca) { otro--; buf += '\uE002'; }
        vaciar();
        ruta = antes;
      } else {
        if (id) { if (!buf.trim()) ancla(id); }
        if (marca) { otro++; buf += '\uE000' + lg + '\uE001'; }
        if (raya) { tach++; buf += '\uE003'; }
        visitar(n, enTitulo);
        if (raya) { tach--; buf += '\uE004'; }
        if (marca) { otro--; buf += '\uE002'; }
      }
    }
  };
  visitar(raiz, false);
  vaciar();
}

function reducirImagen(blob) {
  return new Promise(res => {
    const url = URL.createObjectURL(blob), img = new Image();
    img.onload = () => {
      const w = Math.min(360, img.naturalWidth || 360), h = Math.round(w * (img.naturalHeight / img.naturalWidth || 1.5));
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      try { res(c.toDataURL('image/jpeg', 0.8)); } catch (e) { res(''); }
    };
    img.onerror = () => { URL.revokeObjectURL(url); res(''); };
    img.src = url;
  });
}

// ---------------- TXT ----------------
function leerTxt(buf, nombre) {
  let t = new TextDecoder('utf-8').decode(buf);
  if ((t.match(/�/g) || []).length > 5) t = new TextDecoder('windows-1252').decode(buf);
  t = t.replace(/\r\n?/g, '\n');
  const bloques = /\n\s*\n/.test(t) ? t.split(/\n\s*\n+/) : t.split('\n');
  const parrafos = [];
  bloques.forEach(b => {
    const s = limpiar(b);
    if (!s) return;
    const titulo = /^(cap[íi]tulo|chapter|parte|part|libro|pr[óo]logo|ep[íi]logo|introducci[óo]n)\b/i.test(s) && s.length < 100;
    const p = titulo ? { t: s, h: 1 } : { t: s };
    if (/~~[^~]+~~/.test(s)) { const m = sacarMarcas(s.replace(/~~([^~]+)~~/g, '\uE003$1\uE004')); p.t = m.t; if (m.ta.length) p.ta = m.ta; }
    parrafos.push(p);
  });
  return { tipo: 'txt', titulo: sinExt(nombre), autor: '', portada: '', parrafos, capitulos: [] };
}
