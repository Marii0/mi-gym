#!/usr/bin/env python3
"""Servidor de sincronización compatible con KOReader ("Sincronización de progreso") para Mi Lector.

Habla el mismo idioma que sync.koreader.rocks, así que KOReader y Mi Lector lo usan igual.
Guarda: usuario, una huella de la clave y, por libro, en qué parte vas.
Además tiene una carpeta de libros por usuario en /libros/ (WebDAV), para pasar los archivos entre
Mi Lector y KOReader (Almacenamiento en la nube › WebDAV).
Usa solo Python (sin instalar nada) y una base SQLite.

    python3 sincro.py [puerto] [ruta-base-de-datos]
"""
import base64
import email.utils
import hashlib
import mimetypes
import shutil
import urllib.parse
from xml.sax.saxutils import escape
import json
import os
import re
import sqlite3
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PUERTO = int(sys.argv[1]) if len(sys.argv) > 1 else 7200
BASE = sys.argv[2] if len(sys.argv) > 2 else '/var/lib/milector-sync/sincro.db'
MAX_USUARIOS = int(os.environ.get('MAX_USUARIOS', '10'))
LIBROS = os.path.join(os.path.dirname(BASE) or '.', 'libros')
MAX_ARCHIVO = 300 * 1024 * 1024
CORS = os.environ.get('MILECTOR_CORS') == '1'  # solo para probar la app en un navegador

os.makedirs(os.path.dirname(BASE) or '.', exist_ok=True)
db = sqlite3.connect(BASE, check_same_thread=False)
db.execute('CREATE TABLE IF NOT EXISTS usuarios (nombre TEXT PRIMARY KEY, huella TEXT NOT NULL, creado INTEGER)')
db.execute('''CREATE TABLE IF NOT EXISTS avances (
    usuario TEXT NOT NULL, documento TEXT NOT NULL, progreso TEXT, porcentaje REAL,
    dispositivo TEXT, dispositivo_id TEXT, momento INTEGER,
    PRIMARY KEY (usuario, documento))''')
db.commit()
candado = threading.Lock()

USUARIO_OK = re.compile(r'^[A-Za-z0-9._@\-]{1,64}$')
DOC_OK = re.compile(r'^[A-Za-z0-9]{1,64}$')


def huella(clave):
    return hashlib.sha256(('milector:' + clave).encode()).hexdigest()


def fecha_http(t):
    return email.utils.formatdate(t, usegmt=True)


class Manejador(BaseHTTPRequestHandler):
    server_version = 'MiLectorSync/1.1'
    protocol_version = 'HTTP/1.0'

    def end_headers(self):
        if CORS:
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Access-Control-Allow-Headers', 'x-auth-user, x-auth-key, content-type, depth, accept')
            self.send_header('Access-Control-Allow-Methods', 'GET, HEAD, PUT, POST, DELETE, PROPFIND, MKCOL, OPTIONS')
        super().end_headers()

    def responder(self, codigo, datos):
        cuerpo = json.dumps(datos).encode()
        self.send_response(codigo)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(cuerpo)))
        self.end_headers()
        self.wfile.write(cuerpo)

    def cuerpo(self):
        n = int(self.headers.get('Content-Length') or 0)
        if n <= 0 or n > 65536:
            return {}
        try:
            d = json.loads(self.rfile.read(n))
            return d if isinstance(d, dict) else {}
        except ValueError:
            return {}

    def usuario(self):
        u, k = self.headers.get('x-auth-user', ''), self.headers.get('x-auth-key', '')
        if not u or not k:
            return None
        with candado:
            fila = db.execute('SELECT huella FROM usuarios WHERE nombre = ?', (u,)).fetchone()
        return u if fila and fila[0] == huella(k) else None

    def no_autorizado(self):
        self.responder(401, {'code': 2001, 'message': 'Unauthorized'})

    # ---------- Biblioteca (WebDAV) ----------
    def usuario_dav(self):
        """Acepta las cabeceras de KOReader (x-auth-*) o usuario y contraseña normales (Basic)."""
        u = self.usuario()
        if u:
            return u
        a = self.headers.get('Authorization', '')
        if not a.startswith('Basic '):
            return None
        try:
            nombre, clave = base64.b64decode(a[6:]).decode('utf-8').split(':', 1)
        except (ValueError, UnicodeDecodeError):
            return None
        with candado:
            fila = db.execute('SELECT huella FROM usuarios WHERE nombre = ?', (nombre,)).fetchone()
        if not fila:
            return None
        md5 = hashlib.md5(clave.encode()).hexdigest()
        return nombre if fila[0] in (huella(md5), huella(clave)) else None

    def ruta_dav(self, u):
        """Convierte /libros/... en una ruta dentro de la carpeta del usuario, sin dejar salir de ella."""
        rel = urllib.parse.unquote(self.path.split('?')[0])[len('/libros'):]
        raiz = os.path.realpath(os.path.join(LIBROS, u))
        os.makedirs(raiz, exist_ok=True)
        real = os.path.realpath(os.path.join(raiz, rel.lstrip('/')))
        if real != raiz and not real.startswith(raiz + os.sep):
            return None, raiz, rel
        return real, raiz, rel

    def sin_permiso_dav(self):
        self.send_response(401)
        self.send_header('WWW-Authenticate', 'Basic realm="Mi Lector"')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def vacio(self, codigo, extra=None):
        self.send_response(codigo)
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.send_header('Content-Length', '0')
        self.end_headers()

    def es_dav(self):
        p = self.path.split('?')[0]
        return p == '/libros' or p.startswith('/libros/')

    def entrada_dav(self, href, real):
        st = os.stat(real)
        if os.path.isdir(real):
            tipo, extra = '<d:resourcetype><d:collection/></d:resourcetype>', ''
        else:
            tipo = '<d:resourcetype/>'
            extra = ('<d:getcontentlength>%d</d:getcontentlength><d:getcontenttype>%s</d:getcontenttype><d:getetag>"%x-%x"</d:getetag>'
                     % (st.st_size, mimetypes.guess_type(real)[0] or 'application/octet-stream', int(st.st_mtime), st.st_size))
        return ('<d:response><d:href>%s</d:href><d:propstat><d:prop>%s%s<d:getlastmodified>%s</d:getlastmodified></d:prop>'
                '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>') % (escape(urllib.parse.quote(href)), tipo, extra, fecha_http(st.st_mtime))

    def do_PROPFIND(self):
        if not self.es_dav():
            return self.responder(404, {'message': 'No existe'})
        u = self.usuario_dav()
        if not u:
            return self.sin_permiso_dav()
        self.cuerpo_crudo()
        real, raiz, rel = self.ruta_dav(u)
        if not real or not os.path.exists(real):
            return self.vacio(404)
        base_href = '/libros/' + os.path.relpath(real, raiz).replace(os.sep, '/') if real != raiz else '/libros/'
        if os.path.isdir(real) and not base_href.endswith('/'):
            base_href += '/'
        partes = [self.entrada_dav(base_href, real)]
        if os.path.isdir(real) and self.headers.get('Depth', '1') != '0':
            for nombre in sorted(os.listdir(real)):
                if nombre.startswith('.'):
                    continue
                hijo = os.path.join(real, nombre)
                partes.append(self.entrada_dav(base_href + nombre + ('/' if os.path.isdir(hijo) else ''), hijo))
        cuerpo = ('<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:">' + ''.join(partes) + '</d:multistatus>').encode()
        self.send_response(207)
        self.send_header('Content-Type', 'application/xml; charset=utf-8')
        self.send_header('Content-Length', str(len(cuerpo)))
        self.end_headers()
        self.wfile.write(cuerpo)

    def cuerpo_crudo(self):
        n = int(self.headers.get('Content-Length') or 0)
        if 0 < n <= 65536:
            self.rfile.read(n)

    def leer_a_archivo(self, destino):
        """Guarda lo que llega (con Content-Length o en pedazos) sin cargarlo todo en memoria."""
        total = 0
        with open(destino, 'wb') as f:
            if 'chunked' in self.headers.get('Transfer-Encoding', '').lower():
                while True:
                    tam = int(self.rfile.readline().split(b';')[0].strip() or b'0', 16)
                    if tam == 0:
                        self.rfile.readline()
                        break
                    total += tam
                    if total > MAX_ARCHIVO:
                        raise ValueError('grande')
                    f.write(self.rfile.read(tam))
                    self.rfile.readline()
            else:
                n = int(self.headers.get('Content-Length') or 0)
                if n > MAX_ARCHIVO:
                    raise ValueError('grande')
                while n > 0:
                    pedazo = self.rfile.read(min(n, 1 << 16))
                    if not pedazo:
                        break
                    f.write(pedazo)
                    n -= len(pedazo)

    def do_PUT_dav(self):
        u = self.usuario_dav()
        if not u:
            return self.sin_permiso_dav()
        real, raiz, rel = self.ruta_dav(u)
        if not real or real == raiz or rel.endswith('/'):
            return self.vacio(403)
        if not os.path.isdir(os.path.dirname(real)):
            return self.vacio(409)
        existia = os.path.exists(real)
        temporal = real + '.subiendo'
        try:
            self.leer_a_archivo(temporal)
            os.replace(temporal, real)
        except ValueError:
            if os.path.exists(temporal):
                os.remove(temporal)
            return self.vacio(413)
        self.vacio(204 if existia else 201)

    def do_DELETE(self):
        if not self.es_dav():
            return self.responder(404, {'message': 'No existe'})
        u = self.usuario_dav()
        if not u:
            return self.sin_permiso_dav()
        real, raiz, rel = self.ruta_dav(u)
        if not real or real == raiz or not os.path.exists(real):
            return self.vacio(404)
        shutil.rmtree(real) if os.path.isdir(real) else os.remove(real)
        self.vacio(204)

    def do_MKCOL(self):
        if not self.es_dav():
            return self.responder(404, {'message': 'No existe'})
        u = self.usuario_dav()
        if not u:
            return self.sin_permiso_dav()
        self.cuerpo_crudo()
        real, raiz, rel = self.ruta_dav(u)
        if not real or os.path.exists(real):
            return self.vacio(405)
        if not os.path.isdir(os.path.dirname(real)):
            return self.vacio(409)
        os.mkdir(real)
        self.vacio(201)

    def do_OPTIONS(self):
        self.vacio(200, {'DAV': '1', 'Allow': 'OPTIONS, GET, HEAD, PUT, DELETE, PROPFIND, MKCOL'})

    def enviar_archivo(self, solo_cabeceras):
        u = self.usuario_dav()
        if not u:
            return self.sin_permiso_dav()
        real, raiz, rel = self.ruta_dav(u)
        if not real or not os.path.isfile(real):
            return self.vacio(404)
        st = os.stat(real)
        self.send_response(200)
        self.send_header('Content-Type', mimetypes.guess_type(real)[0] or 'application/octet-stream')
        self.send_header('Content-Length', str(st.st_size))
        self.send_header('Last-Modified', fecha_http(st.st_mtime))
        self.end_headers()
        if not solo_cabeceras:
            with open(real, 'rb') as f:
                shutil.copyfileobj(f, self.wfile, 1 << 16)

    def do_HEAD(self):
        if self.es_dav():
            return self.enviar_archivo(True)
        self.vacio(404)

    def do_GET(self):
        if self.es_dav():
            return self.enviar_archivo(False)
        ruta = self.path.split('?')[0]
        if ruta == '/healthcheck':
            return self.responder(200, {'state': 'OK'})
        if ruta == '/users/auth':
            return self.responder(200, {'authorized': 'OK'}) if self.usuario() else self.no_autorizado()
        if ruta.startswith('/syncs/progress/'):
            u = self.usuario()
            if not u:
                return self.no_autorizado()
            doc = ruta[len('/syncs/progress/'):]
            if not DOC_OK.match(doc):
                return self.responder(403, {'code': 2004, 'message': 'Field "document" not provided.'})
            with candado:
                f = db.execute('SELECT progreso, porcentaje, dispositivo, dispositivo_id, momento FROM avances WHERE usuario = ? AND documento = ?', (u, doc)).fetchone()
            if not f:
                return self.responder(200, {})
            return self.responder(200, {'document': doc, 'progress': f[0], 'percentage': f[1], 'device': f[2], 'device_id': f[3], 'timestamp': f[4]})
        self.responder(404, {'message': 'No existe'})

    def do_POST(self):
        if self.path.split('?')[0] != '/users/create':
            return self.responder(404, {'message': 'No existe'})
        d = self.cuerpo()
        u, k = str(d.get('username', '')), str(d.get('password', ''))
        if not USUARIO_OK.match(u) or not k:
            return self.responder(403, {'code': 2003, 'message': 'Invalid request'})
        with candado:
            if db.execute('SELECT 1 FROM usuarios WHERE nombre = ?', (u,)).fetchone():
                return self.responder(402, {'code': 2002, 'message': 'Username is already registered.'})
            if db.execute('SELECT COUNT(*) FROM usuarios').fetchone()[0] >= MAX_USUARIOS:
                return self.responder(402, {'code': 2005, 'message': 'User registration is disabled.'})
            db.execute('INSERT INTO usuarios VALUES (?, ?, ?)', (u, huella(k), int(time.time())))
            db.commit()
        self.responder(201, {'username': u})

    def do_PUT(self):
        if self.es_dav():
            return self.do_PUT_dav()
        if self.path.split('?')[0] != '/syncs/progress':
            return self.responder(404, {'message': 'No existe'})
        u = self.usuario()
        if not u:
            return self.no_autorizado()
        d = self.cuerpo()
        doc = str(d.get('document', ''))
        if not DOC_OK.match(doc):
            return self.responder(403, {'code': 2004, 'message': 'Field "document" not provided.'})
        try:
            pct = float(d.get('percentage'))
        except (TypeError, ValueError):
            return self.responder(403, {'code': 2003, 'message': 'Invalid request'})
        ahora = int(time.time())
        with candado:
            db.execute('INSERT OR REPLACE INTO avances VALUES (?, ?, ?, ?, ?, ?, ?)',
                       (u, doc, str(d.get('progress', ''))[:2000], pct, str(d.get('device', ''))[:100], str(d.get('device_id', ''))[:100], ahora))
            db.commit()
        self.responder(200, {'document': doc, 'timestamp': ahora})

    def log_message(self, formato, *args):
        sys.stderr.write('%s %s\n' % (self.address_string(), formato % args))


if __name__ == '__main__':
    print('Sincronización de Mi Lector escuchando en 127.0.0.1:%d' % PUERTO, flush=True)
    ThreadingHTTPServer(('127.0.0.1', PUERTO), Manejador).serve_forever()
