# Mi Lector

App de iPhone que lee en voz alta tus libros (PDF, EPUB o TXT). Todo pasa dentro del teléfono: no necesita internet ni cuentas.

## Qué hace

- Biblioteca con portadas, avance de cada libro y el tiempo que falta.
- Lector con la oración actual resaltada (y la palabra, en iOS 17.2 o más nuevo). Tocas cualquier oración y empieza a leer desde ahí.
- Voz de mujer o de hombre, con las voces del propio iPhone.
- Varios idiomas: escoges si el libro está en español, inglés o francés (al agregarlo lo adivina). Las palabras y frases en otro idioma ("c'est la vie", "weekend", "The End") se detectan solas y se ven subrayadas. Con **Misma voz** (la opción de siempre) la voz del libro las dice bien pronunciadas: la app las reescribe como sonarían en español («weekend» → «uíkend», «c'est la vie» → «se la vi»). Con **Voz del idioma** las dice una voz de ese idioma. La misma voz solo aplica a libros en español; si no conoce una palabra, usa la voz del idioma. En los EPUB que marcan el idioma de un pedazo, se usa esa marca. Se puede apagar en Voz › Palabras en otros idiomas.
- Sigue leyendo con la pantalla bloqueada. Se controla desde la pantalla de bloqueo y los audífonos (pausa, ±15 segundos y capítulo siguiente o anterior).
- Velocidad de 0.5× a 3×, índice de capítulos (o de páginas en los PDF que no traen índice) y temporizador para dormir (minutos o fin del capítulo).
- Temas oscuro, sepia, claro y negro, con tamaño de letra y espacio entre líneas.
- Guarda dónde te quedaste, también si cierras la app.

## Voces más naturales

Las voces "Básicas" suenan robóticas. En el iPhone ve a **Ajustes › Accesibilidad › Contenido leído › Voces › Español** y descarga las que digan **Mejorada** o **Premium** (por ejemplo Paulina o Mónica de mujer, y Jorge o Juan de hombre). Se bajan una vez y después funcionan sin internet; la app las muestra solas.

## Instalar

La app se compila sola en GitHub cada vez que cambia algo en `lector/` (pestaña Actions) y queda en
<https://github.com/Marii0/mi-gym/releases/download/lector/MiLector.ipa>.

Aparece en SideStore dentro de la misma fuente de My Gym (`fuente.json`): abre SideStore › Browse, busca **Mi Lector** e instálala.
Con un Apple ID gratuito caben 3 apps a la vez (contando SideStore).

## Límites

- Los PDF escaneados (hechos de fotos) no traen texto y no se pueden leer.
- Los EPUB con candado (DRM, como los de Kindle o Apple Books) no se pueden abrir.
- En los PDF con columnas o muchas tablas, el orden del texto puede salir revuelto.

## Dónde está cada cosa

| Archivo | Para qué |
| --- | --- |
| `js/app.js` | Pantallas y botones |
| `js/importar.js` | Saca el texto, los capítulos y la portada de PDF, EPUB y TXT |
| `js/texto.js` | Divide el texto en oraciones y detecta pedazos en otro idioma |
| `js/voz.js` | Habla con el motor de voz (nativo en el iPhone, del navegador para probar) |
| `js/db.js` | Guarda los libros en el teléfono |
| `native/VozMotor.swift` | Motor de voz del iPhone: segundo plano, pantalla de bloqueo y audífonos |
| `native/VozPlugin.swift` | Puente entre la app y el motor de voz |
| `vendor/` | pdf.js (Mozilla, Apache 2.0) y JSZip (MIT) |
| `vendor/pronuncia/` | Cómo se dicen ~35 mil palabras en inglés y ~30 mil en francés, escritas «a la española». Se generan con `herramientas/pronunciacion.py` a partir de [CMUdict](https://github.com/cmusphinx/cmudict) (BSD) e [ipa-dict](https://github.com/open-dict-data/ipa-dict) (MIT) |
| `vendor/palabras/` | Las ~50 mil palabras más comunes de español, inglés y francés, para detectar el idioma ([FrequencyWords](https://github.com/hermitdave/FrequencyWords) de Hermit Dave, MIT; datos de OpenSubtitles) |

Para probarla en la compu: abre la carpeta `lector` con Live Server en VS Code (usa las voces del navegador).
