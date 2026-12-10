// Guarda los libros dentro del teléfono (IndexedDB). "libros" lleva lo que se ve en la biblioteca;
// "textos" lleva el contenido completo, que solo se carga al abrir el libro.
let conexion = null;

function abrir() {
  if (conexion) return conexion;
  conexion = new Promise((res, rej) => {
    const r = indexedDB.open('milector', 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('libros')) db.createObjectStore('libros', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('textos')) db.createObjectStore('textos', { keyPath: 'id' });
      // El archivo original (PDF/EPUB/TXT), para subirlo a tu servidor y pasarlo al Kindle
      if (!db.objectStoreNames.contains('archivos')) db.createObjectStore('archivos', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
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
