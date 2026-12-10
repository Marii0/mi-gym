// Guarda los libros dentro del teléfono (IndexedDB). "libros" lleva lo que se ve en la biblioteca;
// "textos" lleva el contenido completo, que solo se carga al abrir el libro.
let conexion = null;

// En el iPhone (WKWebView) IndexedDB a veces no responde al abrir la app, sobre todo justo después de
// actualizarla: indexedDB.open() se queda colgado para siempre. El arreglo conocido es "despertarlo"
// llamando indexedDB.databases() hasta que conteste, y además reintentar si open() tarda demasiado.
function despertar() {
  if (!indexedDB.databases) return Promise.resolve();
  return new Promise(res => {
    let listo = false, vueltas = 0;
    const fin = () => { if (!listo) { listo = true; clearInterval(t); res(); } };
    const intento = () => { vueltas++; indexedDB.databases().then(fin, fin); if (vueltas > 40) fin(); };
    const t = setInterval(intento, 100);
    intento();
  });
}
function abrirUnaVez(ms) {
  return new Promise((res, rej) => {
    const r = indexedDB.open('milector', 2);
    const reloj = setTimeout(() => rej(new Error('idb-lento')), ms);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('libros')) db.createObjectStore('libros', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('textos')) db.createObjectStore('textos', { keyPath: 'id' });
      // El archivo original (PDF/EPUB/TXT), para subirlo a tu servidor y pasarlo al Kindle
      if (!db.objectStoreNames.contains('archivos')) db.createObjectStore('archivos', { keyPath: 'id' });
    };
    r.onsuccess = () => {
      clearTimeout(reloj);
      const db = r.result;
      // Si iOS cierra la conexión por debajo, la próxima vez se abre de nuevo.
      db.onclose = () => { conexion = null; };
      db.onversionchange = () => { try { db.close(); } catch (e) { /* ya cerrada */ } conexion = null; };
      res(db);
    };
    r.onerror = () => { clearTimeout(reloj); rej(r.error); };
    r.onblocked = () => { /* otra pestaña la tiene abierta; el reloj decide */ };
  });
}
function abrir() {
  if (conexion) return conexion;
  conexion = (async () => {
    await despertar();
    for (let k = 0; k < 4; k++) {
      try { return await abrirUnaVez(k === 0 ? 3000 : 5000); }
      catch (e) { if (k === 3) throw e; await despertar(); }
    }
  })();
  conexion.catch(() => { conexion = null; });
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (e) { /* opcional */ }
  return conexion;
}

function tx(almacen, modo, fn) {
  return abrir().then(db => new Promise((res, rej) => {
    const t = db.transaction(almacen, modo);
    const r = fn(t);
    t.oncomplete = () => res(r && 'result' in r ? r.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  }));
}

export const libros = () => tx('libros', 'readonly', t => t.objectStore('libros').getAll());
export const texto = id => tx('textos', 'readonly', t => t.objectStore('textos').get(id));
export const guardarLibro = libro => tx('libros', 'readwrite', t => t.objectStore('libros').put(libro));
export const guardarNuevo = (libro, contenido, archivo) => tx(['libros', 'textos', 'archivos'], 'readwrite', t => {
  t.objectStore('textos').put(contenido);
  t.objectStore('libros').put(libro);
  if (archivo) t.objectStore('archivos').put({ id: libro.id, nombre: libro.archivo, datos: archivo });
});
export const archivo = id => tx('archivos', 'readonly', t => t.objectStore('archivos').get(id));
export const borrar = id => tx(['libros', 'textos', 'archivos'], 'readwrite', t => {
  t.objectStore('libros').delete(id);
  t.objectStore('textos').delete(id);
  t.objectStore('archivos').delete(id);
});

export async function espacio() {
  try { const e = await navigator.storage.estimate(); return e.usage || 0; } catch (e) { return 0; }
}
