"""Erzeugt web/apple-touch-icon.png (180 px, vollflächig, ohne Transparenz), web/icon-192.png, web/icon-512.png
(Android, vollflächig) und web/favicon.ico (32 + 48 px) aus web/icon.svg. Aufruf: source ~/.local/browser-umgebung.sh; ~/.venvs/playwright/bin/python tools/symbole_erzeugen.py
"""
import os
import re
import struct

from playwright.sync_api import sync_playwright

WEB = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "web")
HINTERGRUND = "#c8202b"

svg = open(os.path.join(WEB, "icon.svg"), encoding="utf-8").read()
eckig = re.sub(r'rx="\d+"', 'rx="0"', svg, count=1)  # iOS rundet die Ecken selbst

with sync_playwright() as p:
    browser = p.chromium.launch()
    pngs = {}
    for name, groesse, quelle, deckend in (("apple", 180, eckig, True), ("192", 192, eckig, True), ("512", 512, eckig, True), ("32", 32, svg, False), ("48", 48, svg, False)):
        seite = browser.new_page(viewport={"width": groesse, "height": groesse})
        hg = HINTERGRUND if deckend else "transparent"
        seite.set_content(f'<html><body style="margin:0;background:{hg}">'
                          + quelle.replace("<svg ", f'<svg width="{groesse}" height="{groesse}" ', 1) + "</body></html>")
        pngs[name] = seite.screenshot(omit_background=not deckend)
        seite.close()
    browser.close()

# Touch-Symbol: Screenshots mit Hintergrund haben trotzdem einen Alphakanal (Farbtyp 6). iOS füllt Transparenz
# schwarz; das Bild ist ohnehin vollflächig deckend. Zur Sicherheit als RGB ohne Alpha neu schreiben.
import zlib


def ohne_alpha(png):
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
    pos, idat, kopf = 8, b"", None
    while pos < len(png):
        laenge = struct.unpack(">I", png[pos:pos + 4])[0]
        typ = png[pos + 4:pos + 8]
        daten = png[pos + 8:pos + 8 + laenge]
        if typ == b"IHDR":
            kopf = daten
        elif typ == b"IDAT":
            idat += daten
        pos += 12 + laenge
    breite, hoehe, tiefe, farbtyp = struct.unpack(">IIBB", kopf[:10])
    assert tiefe == 8 and farbtyp in (2, 6)
    bpp = 4 if farbtyp == 6 else 3
    roh = zlib.decompress(idat)
    zeile = breite * bpp
    vorher = bytearray(zeile)
    ausgabe = bytearray()
    i = 0
    for _ in range(hoehe):
        filt = roh[i]
        z = bytearray(roh[i + 1:i + 1 + zeile])
        i += 1 + zeile
        for x in range(zeile):
            a = z[x - bpp] if x >= bpp else 0
            b = vorher[x]
            c = vorher[x - bpp] if x >= bpp else 0
            if filt == 1:
                z[x] = (z[x] + a) & 255
            elif filt == 2:
                z[x] = (z[x] + b) & 255
            elif filt == 3:
                z[x] = (z[x] + (a + b) // 2) & 255
            elif filt == 4:
                pa, pb, pc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
                z[x] = (z[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        vorher = z
        ausgabe.append(0)
        for x in range(0, zeile, bpp):
            ausgabe += z[x:x + 3]

    def block(typ, daten):
        return struct.pack(">I", len(daten)) + typ + daten + struct.pack(">I", zlib.crc32(typ + daten) & 0xFFFFFFFF)

    return (b"\x89PNG\r\n\x1a\n" + block(b"IHDR", struct.pack(">IIBBBBB", breite, hoehe, 8, 2, 0, 0, 0))
            + block(b"IDAT", zlib.compress(bytes(ausgabe), 9)) + block(b"IEND", b""))


with open(os.path.join(WEB, "apple-touch-icon.png"), "wb") as datei:
    datei.write(ohne_alpha(pngs["apple"]))
for g in ("192", "512"):
    with open(os.path.join(WEB, f"icon-{g}.png"), "wb") as datei:
        datei.write(ohne_alpha(pngs[g]))

bilder = [(32, pngs["32"]), (48, pngs["48"])]
kopf = struct.pack("<HHH", 0, 1, len(bilder))
versatz = 6 + 16 * len(bilder)
eintraege, daten = b"", b""
for groesse, png in bilder:
    eintraege += struct.pack("<BBBBHHII", groesse, groesse, 0, 0, 1, 32, len(png), versatz + len(daten))
    daten += png
with open(os.path.join(WEB, "favicon.ico"), "wb") as datei:
    datei.write(kopf + eintraege + daten)
print("Symbole erzeugt: web/apple-touch-icon.png, web/icon-192.png, web/icon-512.png, web/favicon.ico")
