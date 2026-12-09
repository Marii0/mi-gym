"""Genera vendor/pronuncia/en.txt y fr.txt: cómo diría una voz en español cada palabra en inglés o francés.

Fuentes (se descargan aparte):
  cmudict.dict  https://github.com/cmusphinx/cmudict  (BSD)
  fr_FR.txt     https://github.com/open-dict-data/ipa-dict (MIT)
Uso: python3 pronunciacion.py cmudict.dict fr_FR.txt ../vendor/palabras ../vendor/pronuncia
"""
import re, sys, os, unicodedata

ACENTO = {'a': 'á', 'e': 'é', 'i': 'í', 'o': 'ó', 'u': 'ú'}

def armar(unidades):
    """unidades: lista de (texto, es_vocal, tonica). Agrega tilde donde el español no la pondría solo."""
    # g suave antes de e/i
    for k, (t, v, s) in enumerate(unidades):
        sig = unidades[k + 1][0] if k + 1 < len(unidades) else ''
        if t in ('g', 'ng') and sig[:1] in ('e', 'i'):
            unidades[k] = (t + 'u', v, s)
    nucleos = [k for k, u in enumerate(unidades) if u[1]]
    texto = ''.join(u[0] for u in unidades)
    tonicas = [k for k in nucleos if unidades[k][2]]
    if len(nucleos) < 2 or not tonicas:
        return texto
    t = tonicas[0]
    natural = nucleos[-2] if texto[-1:] in 'aeiouns' else nucleos[-1]
    if t == natural:
        return texto
    salida = ''
    for k, (x, v, s) in enumerate(unidades):
        if k == t:
            x = ACENTO.get(x[0], x[0]) + x[1:]
        salida += x
    return salida

# ---------- Inglés (ARPAbet) ----------
VOC = {'AA': 'a', 'AE': 'a', 'AH': 'a', 'AO': 'o', 'AW': 'au', 'AY': 'ai', 'EH': 'e', 'ER': 'er', 'EY': 'ei',
       'IH': 'i', 'IY': 'i', 'OW': 'ou', 'OY': 'oi', 'UH': 'u', 'UW': 'u'}
CONS = {'B': 'b', 'CH': 'ch', 'D': 'd', 'DH': 'd', 'F': 'f', 'G': 'g', 'HH': 'j', 'JH': 'y', 'K': 'k', 'L': 'l',
        'M': 'm', 'N': 'n', 'NG': 'ng', 'P': 'p', 'R': 'r', 'S': 's', 'SH': 'ch', 'T': 't', 'TH': 't', 'V': 'v',
        'W': 'u', 'Y': 'y', 'Z': 's', 'ZH': 'y'}
FIJAS_EN = {'the': 'de', 'of': 'of', 'to': 'tu', 'a': 'a', 'and': 'and', 'you': 'iu', 'i': 'ai', 'is': 'is', 'it': 'it',
            'in': 'in', 'on': 'on', 'for': 'for', 'my': 'mai', 'me': 'mi', 'we': 'ui', 'what': 'uat', 'love': 'lov',
            'read': 'rid', 'live': 'liv', 'lead': 'lid', 'wind': 'uind', 'tear': 'tir', 'close': 'clous', 'use': 'ius'}

def ingles(palabra, fonos):
    if palabra in FIJAS_EN:
        return FIJAS_EN[palabra]
    u = []
    # La vocal "débil" (schwa) se escribe con la letra que trae la palabra, si se puede alinear: computer → kompiúter
    grupos = re.findall(r'[aeiouy]+', palabra)
    nvoc = sum(1 for f in fonos if re.match(r'[A-Z]+', f).group() in VOC)
    j = -1
    for k, f in enumerate(fonos):
        base, tono = re.match(r'([A-Z]+)(\d?)', f).groups()
        if base in VOC:
            j += 1
            t = VOC[base]
            if base == 'AH' and tono == '0':
                letra = grupos[j][0] if len(grupos) == nvoc else ''
                t = letra if letra in ('a', 'e', 'o', 'u') else ('a' if k == len(fonos) - 1 and palabra.endswith('a') else 'e')
            u.append((t, True, tono == '1'))
        else:
            t = CONS[base]
            if base == 'Y' and u and not u[-1][1]:
                t = 'i'
            u.append((t, False, False))
    return armar(u)

# ---------- Francés (IPA) ----------
NASAL = {'ɑ̃': 'an', 'ɛ̃': 'en', 'ɔ̃': 'on', 'œ̃': 'en', 'ã': 'an', 'õ': 'on'}
VOC_FR = {'a': 'a', 'ɑ': 'a', 'e': 'e', 'ɛ': 'e', 'i': 'i', 'o': 'o', 'ɔ': 'o', 'u': 'u', 'y': 'u', 'ø': 'e', 'œ': 'e', 'ə': 'e'}
CONS_FR = {'b': 'b', 'd': 'd', 'f': 'f', 'g': 'g', 'ɡ': 'g', 'k': 'k', 'l': 'l', 'm': 'm', 'n': 'n', 'p': 'p', 's': 's', 't': 't',
           'v': 'v', 'z': 's', 'ʃ': 'ch', 'ʒ': 'y', 'ʁ': 'r', 'r': 'r', 'ɲ': 'ñ', 'ŋ': 'ng', 'x': 'j'}

FIJAS_FR = {'est': 'e', "c'est": 'se', "n'est": 'ne', "qu'est": 'ke', "s'est": 'se', "l'est": 'le'}

def frances(ipa):
    ipa = unicodedata.normalize('NFC', ipa)
    ipa = re.sub(r"[ˈˌ‿.ʼ'ː]", '', ipa)
    u = []
    k = 0
    while k < len(ipa):
        dos = unicodedata.normalize('NFC', ipa[k:k + 2])
        c = ipa[k]
        if k + 1 < len(ipa) and ipa[k + 1] == '̃':
            u.append((NASAL.get(c + '̃', 'an'), True, False)); k += 2; continue
        if c in NASAL:
            u.append((NASAL[c], True, False)); k += 1; continue
        if c in VOC_FR:
            u.append((VOC_FR[c], True, False))
        elif c in ('j',):
            u.append(('i' if u and not u[-1][1] else 'y', False, False))
        elif c in ('w', 'ɥ'):
            u.append(('u', False, False))
        elif c == 'ʒ' and k == len(ipa) - 1:
            u.append(('ch', False, False))
        elif c in CONS_FR:
            u.append((CONS_FR[c], False, False))
        k += 1
    nucleos = [i for i, x in enumerate(u) if x[1]]
    if nucleos:  # el francés carga la voz en la última sílaba
        t, v, _ = u[nucleos[-1]]
        u[nucleos[-1]] = (t, v, True)
    return armar(u)

def main(cmu, fr, palabras, salida):
    os.makedirs(salida, exist_ok=True)
    comunes = lambda l, n: open(os.path.join(palabras, l + '.txt'), encoding='utf-8').read().split('\n')[:n]
    en_ok = set(comunes('en', 40000))
    dic = {}
    for linea in open(cmu, encoding='utf-8'):
        p = linea.split('#')[0].split()
        if not p or '(' in p[0]:
            continue
        w = p[0].lower()
        if w in en_ok and w not in dic:
            dic[w] = ingles(w, p[1:])
    with open(os.path.join(salida, 'en.txt'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(w + '\t' + r for w, r in dic.items()))
    fr_ok = set(comunes('fr', 40000))
    dic = {}
    for linea in open(fr, encoding='utf-8'):
        if '\t' not in linea:
            continue
        w, ipa = linea.rstrip('\n').split('\t', 1)
        w = unicodedata.normalize('NFC', w.lower())
        ipa = ipa.split(',')[0].strip().strip('/')
        if w in fr_ok and w not in dic:
            dic[w] = FIJAS_FR.get(w) or frances(ipa)
    for w, r in FIJAS_FR.items():
        dic[w] = r
    with open(os.path.join(salida, 'fr.txt'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(w + '\t' + r for w, r in dic.items()))

if __name__ == '__main__':
    main(*sys.argv[1:5])
