#!/usr/bin/env python3
"""Servidor de sincronización compatible con KOReader ("Sincronización de progreso") para Mi Lector.

Habla el mismo idioma que sync.koreader.rocks, así que KOReader y Mi Lector lo usan igual.
Solo guarda: usuario, una huella de la clave y, por libro, en qué parte vas. Nada del contenido de los libros.
Usa solo Python (sin instalar nada) y una base SQLite.

    python3 sincro.py [puerto] [ruta-base-de-datos]
"""
import hashlib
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


class Manejador(BaseHTTPRequestHandler):
    server_version = 'MiLectorSync/1.0'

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

    def do_GET(self):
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
