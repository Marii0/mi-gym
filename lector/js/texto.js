// Divide los párrafos de un libro en oraciones: la voz lee una por una y la pantalla resalta la que va.
const ABREVS = new Set(['sr', 'sra', 'srta', 'sres', 'dr', 'dra', 'lic', 'ing', 'prof', 'arq', 'etc', 'pág', 'págs', 'p', 'pp', 'cap', 'caps', 'vol', 'núm', 'no', 'art',
  'fig', 'ej', 'ed', 'eds', 'av', 'col', 'cía', 'ud', 'uds', 'vd', 'mr', 'mrs', 'ms', 'st', 'vs', 'jr', 'dept', 'approx', 'e.g', 'i.e', 'a.c', 'd.c', 'a.m', 'p.m', 'ee.uu', 'ee', 'ca', 'cf', 'op', 'cit']);
const MAX = 260; // oraciones más largas se parten en comas o punto y coma

// Corta en ". ", "? ", "! ", "… " salvo abreviaturas (Sr., p. m.) o cuando sigue minúscula ("—preguntó él").
function cortarPorPuntos(txt) {
  const r = [];
  const re = /[.!?…]+["'»”’)\]]*\s+/g;
  let desde = 0, m;
  while ((m = re.exec(txt))) {
    const fin = m.index + m[0].length;
    const antes = txt.slice(Math.max(0, m.index - 12), m.index);
    const palabra = ((/([\p{L}.]+)$/u.exec(antes) || [])[1] || '').toLowerCase();
    const punto = m[0][0] === '.';
    if (punto && (ABREVS.has(palabra) || ABREVS.has(palabra.replace(/^.*\./, '')) || /^\p{L}$/u.test(palabra))) continue;
    const sig = txt.slice(fin, fin + 3);
    if (/^[—–-]?\s?[\p{Ll}]/u.test(sig)) continue;      // sigue en minúscula: no es fin de oración
    if (punto && /\d$/.test(antes) && /^\d/.test(sig)) continue;
    r.push({ t: txt.slice(desde, fin), ini: desde });
    desde = fin;
  }
  if (desde < txt.length) r.push({ t: txt.slice(desde), ini: desde });
  return r.length ? r : [{ t: txt, ini: 0 }];
}

function partirLarga(t, ini, salida) {
  while (t.length > MAX) {
    let corte = -1;
    const re = /[;:,—–)]\s+/g;
    let m;
    while ((m = re.exec(t))) {
      if (m.index > 120 && m.index < MAX) corte = m.index + m[0].length;
      if (m.index >= MAX) break;
    }
    if (corte < 0) { const sp = t.lastIndexOf(' ', MAX); corte = sp > 80 ? sp + 1 : MAX; }
    salida.push({ t: t.slice(0, corte), ini });
    ini += corte; t = t.slice(corte);
  }
  if (t) salida.push({ t, ini });
}

// parrafos: [{ t: texto, h?: 1 si es título }]
// Regresa { ors: [{ t, p, ini }], primera: [índice de la primera oración de cada párrafo] }
export function dividir(parrafos) {
  const ors = [], primera = new Array(parrafos.length);
  parrafos.forEach((par, p) => {
    primera[p] = ors.length;
    const txt = par.t;
    const crudas = par.h ? [{ t: txt, ini: 0 }] : cortarPorPuntos(txt);
    // Junta pedazos que no son oraciones de verdad ("1.", comillas sueltas)
    const unidas = [];
    for (const c of crudas) {
      const prev = unidas[unidas.length - 1];
      if (prev && (prev.t.trim().length < 3 || c.t.trim().length < 3)) prev.t += c.t;
      else unidas.push({ t: c.t, ini: c.ini });
    }
    const finales = [];
    for (const u of unidas) partirLarga(u.t, u.ini, finales);
    for (const f of finales) {
      const ant = f.t.length, t = f.t.replace(/^\s+/, '');
      const ini = f.ini + (ant - t.length), limpio = t.replace(/\s+$/, '');
      if (/[\p{L}\p{N}]/u.test(limpio)) ors.push({ t: limpio, p, ini });
    }
  });
  return { ors, primera };
}

// Adivina el idioma con palabras comunes (sirve para escoger la voz).
export function idioma(texto) {
  const t = ' ' + texto.slice(0, 6000).toLowerCase() + ' ';
  const cuenta = ws => ws.reduce((n, w) => n + (t.split(' ' + w + ' ').length - 1), 0);
  const es = cuenta(['el', 'la', 'de', 'que', 'y', 'en', 'los', 'se', 'del', 'las', 'por', 'una', 'para', 'con', 'no', 'es']);
  const en = cuenta(['the', 'and', 'of', 'to', 'is', 'in', 'that', 'it', 'with', 'for', 'as', 'was', 'you', 'this', 'are']);
  const pt = cuenta(['não', 'uma', 'com', 'para', 'os', 'as', 'do', 'da', 'em', 'que', 'é']);
  const fr = cuenta(['le', 'les', 'des', 'et', 'est', 'une', 'pour', 'dans', 'pas', 'qui', 'du']);
  const max = Math.max(es, en, pt, fr);
  if (max < 5) return 'es';
  return max === es ? 'es' : max === en ? 'en' : max === pt ? 'pt' : 'fr';
}
