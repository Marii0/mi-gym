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

// ---------- Palabras y frases en otro idioma ----------
// Usa listas de las palabras más comunes de cada idioma (vendor/palabras). Una palabra "es" de otro idioma
// cuando es mucho más común allá que en el idioma del libro. Así "weekend" o "c'est la vie" en un libro en
// español se leen con una voz de inglés o de francés.
const DIC = {};
const AUSENTE = 80000;
export const IDIOMAS_DETECTABLES = ['es', 'en', 'fr'];

export function ponerDiccionario(l, texto) {
  const m = new Map();
  texto.split('\n').forEach((w, k) => { if (w && !m.has(w)) m.set(w, k); });
  DIC[l] = m;
}
export async function cargarDiccionarios(langs = IDIOMAS_DETECTABLES) {
  await Promise.all(langs.filter(l => !DIC[l]).map(async l => {
    try { ponerDiccionario(l, await (await fetch(new URL('../vendor/palabras/' + l + '.txt', import.meta.url))).text()); }
    catch (e) { DIC[l] = null; }
  }));
}

const rango = (l, w) => { const r = DIC[l] && DIC[l].get(w); return r == null ? AUSENTE : r; };
const ELISION_FR = /^(l|d|j|c|n|s|m|t|qu|jusqu|lorsqu|puisqu)'/;
const CONTRACCION_EN = /'(s|t|re|m|ll|ve|d)$/;

function puntaje(palabra, L, B) {
  let w = palabra.toLowerCase().replace(/’/g, "'");
  let extra = 0;
  const empuja = (lengua, cuanto) => { if (L === lengua) extra += cuanto; if (B === lengua) extra -= cuanto; };
  if (ELISION_FR.test(w)) { empuja('fr', 3); w = w.replace(ELISION_FR, ''); }
  if (CONTRACCION_EN.test(w)) { empuja('en', 3); w = w.replace(CONTRACCION_EN, ''); }
  if (/[çœèêàùûîôëï]/.test(w)) empuja('fr', 3);
  if (/[ñáíóú]/.test(w)) empuja('es', 2.5);
  if (!w) return extra;
  const rl = rango(L, w), rb = rango(B, w);
  if (rl === AUSENTE && rb === AUSENTE) return Math.max(-6, Math.min(6, extra));
  return Math.max(-6, Math.min(6, Math.log((rb + 10) / (rl + 10)) + extra));
}

const UNION = /^[\s,'’"«»“”‘\-–]*$/;
// Regresa [{ o, n, l }]: dónde empieza, cuánto mide y en qué idioma está cada pedazo que no es del idioma B.
export function detectar(texto, B, otros = IDIOMAS_DETECTABLES) {
  const toks = [];
  const re = /\p{L}+(?:['’]\p{L}+)*/gu;
  let m;
  while ((m = re.exec(texto))) toks.push({ w: m[0], o: m.index, n: m[0].length });
  if (!toks.length || !DIC[B]) return [];
  toks.forEach((t, k) => {
    const antes = k ? texto.slice(toks[k - 1].o + toks[k - 1].n, t.o) : '';
    t.nombre = k > 0 && /^\p{Lu}/u.test(t.w) && !/[.!?¿¡:«"“]/.test(antes);
  });
  const res = [];
  for (const L of otros) {
    if (L === B || !DIC[L]) continue;
    const xs = toks.map(t => puntaje(t.w, L, B));
    let k = 0;
    while (k < toks.length) {
      if (xs[k] <= -0.5) { k++; continue; }
      let j = k;
      while (j + 1 < toks.length && xs[j + 1] > -0.5 && UNION.test(texto.slice(toks[j].o + toks[j].n, toks[j + 1].o))) j++;
      let a = k, b = j;
      while (a <= b && xs[a] <= 0.7) a++;
      while (b >= a && xs[b] <= 0.7) b--;
      if (a <= b) {
        let suma = 0, fuertes = 0;
        for (let q = a; q <= b; q++) { suma += xs[q]; if (xs[q] > 0.7) fuertes++; }
        if (fuertes >= 2 && suma >= 4.5) res.push({ o: toks[a].o, n: toks[b].o + toks[b].n - toks[a].o, l: L, s: suma });
        else for (let q = a; q <= b; q++) {
          if (xs[q] >= 3.4 && toks[q].n >= 3 && !toks[q].nombre) res.push({ o: toks[q].o, n: toks[q].n, l: L, s: xs[q] });
        }
      }
      k = j + 1;
    }
  }
  res.sort((p, q) => q.s - p.s);
  const fin = [];
  for (const r of res) if (!fin.some(f => r.o < f.o + f.n && f.o < r.o + r.n)) fin.push(r);
  return fin.sort((p, q) => p.o - q.o).map(r => ({ o: r.o, n: r.n, l: r.l }));
}

// ---------- Pronunciación con la misma voz ----------
// vendor/pronuncia/xx.txt dice cómo sonaría cada palabra escrita "a la española" (weekend → uíkend),
// para que la voz en español la pronuncie bien sin cambiar de voz.
const PRON = {};
export function ponerPronunciacion(l, texto) {
  const m = new Map();
  texto.split('\n').forEach(x => { const t = x.indexOf('\t'); if (t > 0) m.set(x.slice(0, t), x.slice(t + 1)); });
  PRON[l] = m;
}
export async function cargarPronunciacion(langs = ['en', 'fr']) {
  await Promise.all(langs.filter(l => !(l in PRON)).map(async l => {
    try { ponerPronunciacion(l, await (await fetch(new URL('../vendor/pronuncia/' + l + '.txt', import.meta.url))).text()); }
    catch (e) { PRON[l] = null; }
  }));
}
export const sabePronunciar = l => !!PRON[l];

const ELISION = /^(l|d|j|c|n|s|m|t|qu)'/;
const ELISION_DICHA = { l: 'l', d: 'd', j: 'y', c: 's', n: 'n', s: 's', m: 'm', t: 't', qu: 'k' };
function unaPalabra(w, l) {
  const d = PRON[l]; if (!d) return null;
  const x = w.toLowerCase().replace(/’/g, "'");
  if (d.has(x)) return d.get(x);
  if (l === 'fr') { const m = ELISION.exec(x); if (m && d.has(x.slice(m[0].length))) return ELISION_DICHA[m[1]] + d.get(x.slice(m[0].length)); }
  if (l === 'en' && /'s$/.test(x) && d.has(x.slice(0, -2))) return d.get(x.slice(0, -2)) + 's';
  return null;
}
// Regresa el texto como lo debe decir la voz en español, o null si no conoce ninguna palabra.
export function pronunciar(texto, l) {
  if (!PRON[l]) return null;
  let alguna = false;
  const r = texto.replace(/\p{L}+(?:['’]\p{L}+)*/gu, w => { const p = unaPalabra(w, l); if (p) { alguna = true; return p; } return w; });
  return alguna ? r : null;
}


// ---------------- Números romanos ----------------
// "Apple II", "siglo XIX", "Chapter IV", "Enrique VIII": la voz los leía letra por letra. Se cambian por palabras.
const UNI = {
  es: ['', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve',
    'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'],
  en: ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'],
  fr: ['', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize', 'dix-sept', 'dix-huit', 'dix-neuf'],
};
const DEC = {
  es: ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'],
  en: ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'],
  fr: ['', '', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante', 'soixante', 'quatre-vingt', 'quatre-vingt'],
};
const CEN_ES = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];
function menosDeCien(n, l) {
  const u = UNI[l];
  if (l === 'es') return n < 30 ? u[n] : DEC.es[Math.floor(n / 10)] + (n % 10 ? ' y ' + u[n % 10] : '');
  if (n < 20) return u[n];
  const d = Math.floor(n / 10), r = n % 10;
  if (l === 'en') return DEC.en[d] + (r ? '-' + u[r] : '');
  if (d === 7 || d === 9) return DEC.fr[d] + (d === 7 && r === 1 ? ' et ' : '-') + u[10 + r];
  if (d === 8) return r ? 'quatre-vingt-' + u[r] : 'quatre-vingts';
  return DEC.fr[d] + (r === 1 ? ' et un' : r ? '-' + u[r] : '');
}
export function numeroEnPalabras(n, l = 'es') {
  if (!UNI[l]) l = 'es';
  if (n <= 0 || n > 3999) return String(n);
  const mil = Math.floor(n / 1000), cen = Math.floor(n % 1000 / 100), resto = n % 100;
  const p = [];
  if (mil) p.push(l === 'es' ? (mil === 1 ? 'mil' : UNI.es[mil] + ' mil') : l === 'en' ? UNI.en[mil] + ' thousand' : (mil === 1 ? 'mille' : UNI.fr[mil] + ' mille'));
  if (cen) {
    if (l === 'es') p.push(cen === 1 && !resto ? 'cien' : CEN_ES[cen]);
    else if (l === 'en') p.push(UNI.en[cen] + ' hundred' + (resto ? ' and' : ''));
    else p.push(cen === 1 ? 'cent' : UNI.fr[cen] + (resto ? ' cent' : ' cents'));
  }
  if (resto) p.push(menosDeCien(resto, l));
  return p.join(' ');
}
const ORD = {
  es: ['', 'primero', 'segundo', 'tercero', 'cuarto', 'quinto', 'sexto', 'séptimo', 'octavo', 'noveno', 'décimo'],
  en: ['', 'the first', 'the second', 'the third', 'the fourth', 'the fifth', 'the sixth', 'the seventh', 'the eighth', 'the ninth', 'the tenth', 'the eleventh', 'the twelfth', 'the thirteenth',
    'the fourteenth', 'the fifteenth', 'the sixteenth'],
  fr: ['', 'premier'],
};
function deRomano(s) {
  const V = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let n = 0;
  for (let k = 0; k < s.length; k++) { const a = V[s[k]], b = V[s[k + 1]] || 0; n += a < b ? -a : a; }
  return n;
}
// (sin lookbehind: Safari de iOS viejos no lo entiende)
const ROMANO = /(^|[^\p{L}\p{N}'’-])(?=[IVXLCDM])(M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3}))(?![\p{L}\p{N}'’-])/gu;
// Palabras antes del número que dejan claro que es un número: "siglo XX", "Chapter IV", "World War I"
const CLAVE = /(?:^|\s)(siglos?|cap[ií]tulos?|chapters?|partes?|parts?|tomos?|vol[úu]menes|vol(?:umen|ume)?\.?|libros?|books?|actos?|acts?|fases?|phases?|niveles?|levels?|war|guerra|mundial|section|secci[óo]n|lecci[óo]n|lesson|apartado|t[ií]tulo|title|art[íi]culo|article|anexo|appendix|ap[ée]ndice|grado|clase|class|tipo|type|era|siècle|chapitre|partie|livre|tome)\s*$/iu;
// Reyes, papas, etc.: en español e inglés se dicen como ordinal ("Felipe segundo", "Henry the Eighth")
const NOMBRES_REALES = /(?:^|\s)(Felipe|Carlos|Alfonso|Fernando|Isabel|Juan|Pablo|P[ií]o|Benedicto|Le[óo]n|Luis|Enrique|Jorge|Eduardo|Guillermo|Ricardo|Jaime|Pedro|Napole[óo]n|Gregorio|Clemente|Inocencio|Urbano|Alejandro|Henry|Elizabeth|George|Louis|Charles|Edward|James|William|Richard|John|Pius|Benedict|Leo|Gregory|Paul|Philip|Mary|Anne|Victoria|Henri|Napoléon|Frederick|Federico|Catalina|Catherine|Peter|Ivan|Iván|Nicol[aá]s|Nicholas)\s+$/u;
const NO_ROMANOS = new Set(['CD', 'DC', 'CV', 'CC', 'CL', 'DL', 'LV', 'MD', 'MC', 'MM', 'DM', 'MI', 'LI', 'CI', 'DI', 'DIX', 'MIX', 'MIL', 'CM', 'LX', 'XL', 'XXX', 'MCM']);
export function romanos(t, idioma = 'es') {
  if (!/[IVXLCDM]/.test(t)) return [];
  const r = [];
  const todoMayus = !/\p{Ll}/u.test(t);
  ROMANO.lastIndex = 0;
  let m;
  while ((m = ROMANO.exec(t))) {
    const s = m[2], ini = m.index + m[1].length;
    if (!s) { ROMANO.lastIndex = ini + 1; continue; }
    if (NO_ROMANOS.has(s)) continue;
    const antes = t.slice(0, ini), solo = !t.replace(s, '').replace(/[\s.,:;()\-–—]/g, '');
    const clave = CLAVE.test(antes);
    const prev = /(\p{L}+)\s+$/u.exec(antes);
    const nombre = prev && /^\p{Lu}/u.test(prev[1]) && !todoMayus;
    if (s.length === 1) { if (!clave && !solo && !(nombre && NOMBRES_REALES.test(antes))) continue; }
    else if (!clave && !solo && !nombre) continue;
    if (todoMayus && !clave && !solo) continue;
    const n = deRomano(s);
    if (!n) continue;
    let d;
    if (NOMBRES_REALES.test(antes) && !clave) d = idioma === 'en' ? ORD.en[n] : idioma === 'es' ? ORD.es[n] : (n === 1 ? 'premier' : null);
    if (!d) d = numeroEnPalabras(n, idioma === 'en' || idioma === 'fr' ? idioma : 'es');
    r.push({ o: ini, n: s.length, d });
    ROMANO.lastIndex = ini + s.length;
  }
  return r;
}
