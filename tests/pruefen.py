"""Browser-Tests von „Tanz mit mir“. Grün = Exit 0 und mindestens eine Prüfung ausgeführt.

Aufruf (CT 103):  source ~/.local/browser-umgebung.sh && ~/.venvs/playwright/bin/python tests/pruefen.py [reihe …]
Startet einen eigenen Webserver auf einem freien Port für web/ (nur lesend). Jede Reihe hat einen eigenen
Browser-Kontext (eigener Speicher). Testdaten und Musik sind erfunden.
"""
import atexit
import base64
import functools
import http.server
import io
import json
import os
import re
import traceback
import shutil
import signal
import struct
import sys
import tempfile
import threading
import time
import urllib.request
import wave

from playwright.sync_api import Error as PlaywrightError, Page, TimeoutError as PlaywrightTimeout, sync_playwright

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from testmusik import _wav, aufnahme, musik_zufall, wav_bytes, zufall_toene  # noqa: E402
from testvideo import testvideo  # noqa: E402

HIER = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HIER, "..", "web")
AUSGABE = os.path.join(HIER, "ausgabe")
TIMEOUT = 12000
ARGS = ["--autoplay-policy=no-user-gesture-required"]
# Am Mac (alle.sh setzt CHROME=1) das installierte Google Chrome, sonst das Chromium von Playwright
START = {"args": ARGS, **({"channel": "chrome"} if os.environ.get("CHROME") else {})}
# BROWSER=webkit: Safari-Technik statt Chromium. WEBKIT_START zeigt auf CT 103 auf das Startskript (~/.local/webkit-umgebung.sh)
WEBKIT = os.environ.get("BROWSER") == "webkit"
if WEBKIT:  # WebKit meldet die Schriften erst nach dem vollständigen Laden als bereit; ein Bild davor hinge sonst fest
    os.environ.setdefault("PW_TEST_SCREENSHOT_NO_FONTS_READY", "1")


def browser_starten(p, webkit=WEBKIT):
    if not webkit:
        return p.chromium.launch(**START)
    return p.webkit.launch(**({"executable_path": os.environ["WEBKIT_START"]} if os.environ.get("WEBKIT_START") else {}))


geprueft = 0
fehlschlaege = []
TMP = tempfile.mkdtemp(prefix="tanz-mit-mir-test-")
atexit.register(shutil.rmtree, TMP, ignore_errors=True)
signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))  # Abbruch per Timeout: trotzdem aufräumen


def pruefe(bedingung, text):
    global geprueft
    geprueft += 1
    print(("  ok    " if bedingung else "  FEHLER ") + text, flush=True)
    if not bedingung:
        fehlschlaege.append(text)


SW_ZUSATZ = {"text": "", "haupt": ""}  # angehängt an sw.js bzw. js/haupt.js: stellt eine neu veröffentlichte Version nach


def _auf_bedingung_warten(seite, ausdruck, *, arg=None, timeout=None, polling=None):
    """Ersatz für Page.wait_for_function: Das wertet Text in der Seite aus, und genau das verbietet deren
    Content-Security-Policy (index.html). So laufen alle Reihen mit der Sperre, wie beim Nutzer."""
    ms = TIMEOUT if timeout is None else timeout
    bis = time.monotonic() + ms / 1000
    while True:
        try:
            if seite.evaluate(f"async (arg) => {{ let w = ({ausdruck}); if (typeof w === 'function') w = w(arg); return !!(await w); }}", arg):
                return
        except PlaywrightError as e:  # Seite lädt gerade neu
            if "context was destroyed" not in str(e) and "navigat" not in str(e):
                raise
        if time.monotonic() > bis:
            raise PlaywrightTimeout(f"Page.wait_for_function: Timeout {ms}ms exceeded.")
        seite.wait_for_timeout(15)


Page.wait_for_function = _auf_bedingung_warten


def server_starten():
    class Leise(http.server.SimpleHTTPRequestHandler):
        extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                          ".webmanifest": "application/manifest+json", ".woff2": "font/woff2", ".js": "text/javascript"}

        # Wie GitHub Pages: Der Browser darf jede Datei 10 Minuten zwischenspeichern (Nutzer 22.12.2026: neue Version
        # kam trotz Neuladen nicht an, weil der Offline-Teil die alte haupt.js aus diesem Zwischenspeicher übernahm)
        def end_headers(self):
            self.send_header("Cache-Control", "max-age=600")
            super().end_headers()

        def do_GET(self):
            pfad = self.path.split("?")[0]
            if pfad in ("/narren-navi/sw.js", "/anderes-projekt/sw.js"):  # Offline-Teile unter anderen Adressen (Reihe „Umzug“)
                self.send_response(200)
                self.send_header("Content-Type", "text/javascript")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if (pfad == "/sw.js" and SW_ZUSATZ["text"]) or (pfad == "/js/haupt.js" and SW_ZUSATZ["haupt"]):
                datei, zusatz = ("sw.js", SW_ZUSATZ["text"]) if pfad == "/sw.js" else ("js/haupt.js", SW_ZUSATZ["haupt"])
                inhalt = open(os.path.join(WEB, datei), "rb").read() + zusatz.encode()
                self.send_response(200)
                self.send_header("Content-Type", "text/javascript")
                self.send_header("Content-Length", str(len(inhalt)))
                self.end_headers()
                self.wfile.write(inhalt)
                return
            super().do_GET()

        def log_message(self, *args):
            pass

    handler = functools.partial(Leise, directory=WEB)
    # Standard ist 5: Seite und Offline-Teil laden zusammen über 20 Dateien, am Mac gingen dabei Verbindungen verloren
    http.server.ThreadingHTTPServer.request_queue_size = 128
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_address[1]}"


# ---------- Testdaten (erfunden) ----------

FOTO = "data:image/png;base64," + base64.b64encode(bytes.fromhex(
    "89504e470d0a1a0a0000000d4948445200000001000000010806000000"
    "1f15c4890000000d49444154789c63f8cfc0f01f0005000201a5c0e3c50000000049454e44ae426082")).decode()


def beispiel_tanz(nur_ansehen=False):
    # Bewusst im alten Format (Lieder mit BPM, Übergang in Zählzeiten): Jede Reihe prüft so die Umrechnung mit.
    # 8 Zählzeiten bei 120 BPM = 4 s, 4 Zählzeiten = 2 s.
    def platz(x, y, r=0):
        return {"x": x, "y": y, "r": r, "notiz": "", "wege": []}
    tanz = {
        "format": "wostehich", "version": 1, "id": "tanz-beispiel", "name": "Beispieltanz",
        "buehne": {"breite": 10, "tiefe": 8},
        "personen": [
            {"id": "p1", "name": "Erika Muster", "kuerzel": "EM", "farbe": "#ff5fa2", "foto": FOTO},
            {"id": "p2", "name": "Fritz Probe", "kuerzel": "FP", "farbe": "#2ec4e6", "foto": None},
            {"id": "p3", "name": "Gina Test", "kuerzel": "GT", "farbe": "#f5c400", "foto": None},
        ],
        "lieder": [{"id": "l1", "name": "Lied 1", "zeit": 1.0, "bpm": 120}, {"id": "l2", "name": "Lied 2", "zeit": 17.0, "bpm": 120}],
        "aufstellungen": [
            {"id": "a1", "name": "Anfang", "zeit": 1.0, "uebergang": 8, "notiz": "", "figuren": [], "medien": [],
             "plaetze": {"p1": platz(2, 2), "p2": platz(5, 2), "p3": platz(-0.6, 0.5, 90)}},
            {"id": "a2", "name": "", "zeit": 9.0, "uebergang": 8, "notiz": "", "figuren": [], "medien": [],
             "plaetze": {"p1": {**platz(7, 2), "notiz": "Drehung rechts"}, "p2": platz(5, 5), "p3": platz(5, 2)}},
            {"id": "a3", "name": "Refrain", "zeit": 17.0, "uebergang": 4, "notiz": "", "figuren": [], "medien": [],
             "plaetze": {"p1": platz(5, 4), "p2": platz(5, 4.2), "p3": platz(10.6, 0.5, 270)}},
        ],
        "musik": {"name": "klicks.wav", "typ": "audio/wav", "dauer": 30},
        "nurAnsehen": nur_ansehen, "erstelltAm": 0, "geaendertAm": 0, "gesichertAm": 0,
    }
    inhalt = {"format": "wostehich", "version": 1, "tanz": tanz,
              "musik": {"name": "klicks.wav", "typ": "audio/wav", "daten": base64.b64encode(wav_bytes(30)).decode()}}
    # Bewusst alte Endung: alte Tanzdateien müssen weiter geöffnet werden
    pfad = os.path.join(TMP, "Beispieltanz.wostehich.json" if not nur_ansehen else "Beispieltanz (zum Üben).wostehich.json")
    with open(pfad, "w", encoding="utf-8") as f:
        json.dump(inhalt, f)
    return pfad


def seite_oeffnen(browser, basis, fehler, **optionen):
    kontext = browser.new_context(accept_downloads=True, **optionen)
    seite = kontext.new_page()
    seite.set_default_timeout(TIMEOUT)
    seite.on("pageerror", lambda e: fehler.append(f"Seitenfehler: {e}"))
    seite.on("console", lambda m: fehler.append(f"Konsole: {m.text}") if m.type == "error" else None)
    seite.goto(basis + "/")
    seite.wait_for_function("window.tanzapp && (window.tanzapp.bereit || window.tanzapp.fehler)")
    return kontext, seite


def importieren(seite, pfad, fokus="", vorbereiten=False):
    """Tanzdatei öffnen. Ein Tanz mit Aufstellungen öffnet in der Tanzansicht (Fokus „Alle“, keine Frage).
    fokus=Name: danach diese Person wählen; vorbereiten=True: danach über das Menü ins Vorbereiten."""
    seite.set_input_files("#tanz-oeffnen", pfad)
    seite.wait_for_function("(window.tanzapp.z.tanz && !document.getElementById('tanz').hidden)"
                            " || (window.tanzapp.probe.z.tanz && !window.tanzapp.probe.z.laedt && !document.getElementById('probe').hidden)", timeout=20000)
    if fokus:
        fokus_waehlen(seite, fokus)
    if vorbereiten and seite.locator("#probe").is_visible():
        zum_vorbereiten(seite)


def fokus_waehlen(seite, name="Alle"):
    """Oben rechts den Fokus umstellen: eine Person (Name) oder „Alle“."""
    seite.locator("#pr-fokus").click()
    seite.locator(".pr-wen", has_text=name).first.click()
    seite.wait_for_selector("#pr-blatt", state="hidden")


def pause_waehlen(seite, wert):
    """Knopf „Wiederholen“: „aus“ oder die Pause in Sekunden wählen."""
    seite.locator("#pr-wiederholen").click()
    seite.locator(f"[data-pr=wiederholen-wahl][data-s='{wert}']").click()
    seite.wait_for_selector("#pr-blatt", state="hidden")


def reiter(seite, art):
    """Umschalter der Tanzansicht: teile | auf | vid."""
    seite.locator(f"#pr-reiter [data-reiter={art}]").click()
    seite.wait_for_function(f"document.getElementById('probe').dataset.reiter === '{art}'")


def hinzufuegen(seite, aktion, dateien):
    """„+“ (am großen Bildschirm „Hinzufügen“), dann den Weg wählen: video-einsetzen | video-suchen | foto-neu | foto-aufnehmen."""
    seite.locator(".pr-plus:visible").click()
    with seite.expect_file_chooser() as wahl:
        seite.locator(f"#pr-blatt [data-pr={aktion}]").click()
    wahl.value.set_files(dateien)


def stelle(seite, t):
    """Musik an eine Stelle setzen (ohne neuen Startpunkt). Erst den vorigen Sprung ankommen lassen: Die App holte die Musik sonst dorthin zurück."""
    seite.wait_for_function(f"!{PR}.z.offen || (!{PR}.z.laedt && {PR}.soll() === null)")
    seite.evaluate(f"document.getElementById('pr-audio').currentTime = {t}")


def zum_vorbereiten(seite):
    """Aus der Tanzansicht über das Menü ins Vorbereiten."""
    seite.locator("[data-pr=menue]").click()
    seite.locator("[data-pr=vorbereiten]").click()
    seite.wait_for_function("window.tanzapp.z.tanz && !document.getElementById('tanz').hidden && window.tanzapp.z.modus === 'bearbeiten'")


def zw(seite, ausdruck):
    """Wert aus dem Zustand (window.tanzapp.z)."""
    return seite.evaluate(f"(() => {{ const z = window.tanzapp.z; return {ausdruck}; }})()")


def warte(seite, ausdruck):
    seite.wait_for_function(f"(() => {{ const z = window.tanzapp.z; return {ausdruck}; }})()")


def foto(seite, name):
    os.makedirs(AUSGABE, exist_ok=True)
    seite.screenshot(path=os.path.join(AUSGABE, name + ".png"))


def dialog_knopf(seite, text):
    seite.locator("#dialog .dialog-knoepfe button", has_text=text).click()


# ---------- Reihen ----------

def symbole(browser, basis):
    print("Reihe: Symbole und Dateien")
    erwartet = {"/icon.svg": "image/svg+xml", "/favicon.ico": "icon", "/apple-touch-icon.png": "image/png"}
    for pfad, typ in erwartet.items():
        with urllib.request.urlopen(basis + pfad) as antwort:
            daten = antwort.read()
            pruefe(antwort.status == 200 and typ in antwort.headers.get("Content-Type", ""),
                   f"{pfad} wird an der Wurzel ausgeliefert ({antwort.headers.get('Content-Type')})")
            if pfad.endswith(".png"):
                breite, hoehe, _, farbtyp = struct.unpack(">IIBB", daten[16:26])
                pruefe((breite, hoehe) == (180, 180), "Touch-Symbol ist 180 × 180")
                pruefe(farbtyp == 2, "Touch-Symbol hat keinen Alphakanal")
            if pfad.endswith(".ico"):
                pruefe(daten[:4] == b"\x00\x00\x01\x00", "favicon.ico ist eine gültige ICO-Datei")
    # Offline-Liste: jede ausgelieferte Datei steht in sw.js und umgekehrt
    sw = open(os.path.join(WEB, "sw.js"), encoding="utf-8").read()
    liste = set(re.findall(r'^\s+"([^"]+)",?$', sw, re.M)) - {"./"}
    vorhanden = set()
    for wurzel, _, dateien in os.walk(WEB):
        for d in dateien:
            rel = os.path.relpath(os.path.join(wurzel, d), WEB).replace(os.sep, "/")
            if rel != "sw.js" and not rel.endswith(".txt") and not d.startswith("."):
                vorhanden.add(rel)
    pruefe(liste == vorhanden, "sw.js listet genau die Dateien der App"
           + ("" if liste == vorhanden else f": fehlt {sorted(vorhanden - liste)}, zu viel {sorted(liste - vorhanden)}"))
    manifest = json.load(open(os.path.join(WEB, "manifest.webmanifest"), encoding="utf-8"))
    pruefe(manifest["name"] == manifest["short_name"] == "Tanz mit mir", "Manifest: Name „Tanz mit mir“")
    pruefe(manifest["display"] == "standalone" and any(i["sizes"] == "512x512" for i in manifest["icons"]), "Manifest: eigenständige App mit 512er-Symbol")


def startseite(browser, basis):
    print("Reihe: Startseite")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    for rel, href in (("icon", "icon.svg"), ("alternate icon", "favicon.ico"), ("apple-touch-icon", "apple-touch-icon.png")):
        pruefe(seite.locator(f'head link[rel="{rel}"][href="{href}"]').count() == 1, f"<head> verweist auf {href}")
    pruefe(seite.get_by_text("Noch kein Tanz da.").is_visible(), "leere Liste lädt zum Anlegen ein")
    pruefe(seite.locator("#ios-hinweis").is_hidden(), "Home-Bildschirm-Hinweis nur auf dem iPhone")
    seite.get_by_role("button", name="Neuer Tanz").click()
    seite.wait_for_selector("#dialog[open] input[name=name]")  # öffnet nach dem Laden der Vorlagen
    pruefe(seite.locator("#dialog").is_visible(), "„Neuer Tanz“ fragt nach dem Namen")
    dialog_knopf(seite, "Abbrechen")
    pruefe(seite.locator("#dialog").is_hidden() and seite.locator("#start").is_visible(), "Abbrechen trotz leerem Pflichtfeld schließt den Dialog")
    seite.set_input_files("#tanz-oeffnen", {"name": "kaputt.json", "mimeType": "application/json", "buffer": b"{nicht json"})
    seite.wait_for_selector("#dialog[open]")
    pruefe("Datei nicht geöffnet" in seite.locator("#dialog h2").inner_text(), "kaputte Datei: verständliche Meldung")
    dialog_knopf(seite, "OK")
    pruefe(not fehler, "keine Seitenfehler (Startseite)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()


def testbild(breite=1200, hoehe=800):
    """Erfundenes Probenfoto als PNG: Boden, Wand und drei farbige „Personen“ (Rechtecke)."""
    import zlib
    personen = [(0.2, (255, 95, 162)), (0.5, (46, 196, 230)), (0.8, (245, 196, 0))]
    zeilen = []
    for y in range(hoehe):
        zeile = bytearray(b"\x00")
        for x in range(breite):
            farbe = (70, 74, 82) if y < hoehe * 0.45 else (150, 120, 90)
            for u, f in personen:
                if abs(x - u * breite) < breite * 0.03 and hoehe * 0.3 < y < hoehe * 0.65:
                    farbe = f
            zeile += bytes(farbe)
        zeilen.append(bytes(zeile))
    def stueck(art, daten):
        return struct.pack(">I", len(daten)) + art + daten + struct.pack(">I", zlib.crc32(art + daten) & 0xFFFFFFFF)
    png = b"\x89PNG\r\n\x1a\n" + stueck(b"IHDR", struct.pack(">IIBBBBB", breite, hoehe, 8, 2, 0, 0, 0))
    png += stueck(b"IDAT", zlib.compress(b"".join(zeilen), 6)) + stueck(b"IEND", b"")
    pfad = os.path.join(TMP, "probe-foto.png")
    open(pfad, "wb").write(png)
    return pfad


def foto_ruhig(seite):
    """Warten, bis das Foto nach einem Wechsel (z. B. Leiste unten ein/aus) neu eingepasst ist und ruhig liegt."""
    seite.evaluate("""() => new Promise((fertig) => {
      const el = document.getElementById('foto-rahmen'); let alt = '', gleich = 0;
      const schau = () => { const r = el.getBoundingClientRect(), jetzt = [r.left, r.top, r.width, r.height].join();
        gleich = jetzt === alt ? gleich + 1 : 0; alt = jetzt; if (gleich >= 2) fertig(); else requestAnimationFrame(schau); };
      requestAnimationFrame(schau); })""")


def foto_tippen(seite, u, v):
    r = rechteck(seite, "#foto-rahmen")
    seite.mouse.click(r["l"] + u * r["b"], r["o"] + v * r["h"])


# WebKit kennt in Playwright nur touchscreen.tap: Ziehen dort mit nachgebauten Zeiger- und Touch-Ereignissen. Sie erreichen
# den Code der App, prüfen aber nicht, ob der Browser selbst eingreift (Rollen, Zoomen); das zeigt nur ein echtes Gerät.
FINGER_NACHGEBAUT = """(folge) => { let ziel = null, vorher = []; const bild = () => new Promise((r) => requestAnimationFrame(r));
  const zeiger = (art, p, i) => ziel.dispatchEvent(new PointerEvent(art, { bubbles: true, cancelable: true, composed: true, pointerId: 100 + p.id, pointerType: 'touch', isPrimary: i === 0, clientX: p.x, clientY: p.y, buttons: art === 'pointerup' ? 0 : 1 }));
  // „new Touch“ gibt es hier nicht: ein einfaches Ereignis mit denselben Feldern
  const touch = (art, liste, geaendert) => { const e = new Event(art, { bubbles: true, cancelable: true, composed: true }), t = (p) => ({ identifier: p.id, target: ziel, clientX: p.x, clientY: p.y, pageX: p.x + scrollX, pageY: p.y + scrollY });
    for (const [n, l] of [['touches', liste], ['targetTouches', liste], ['changedTouches', geaendert]]) Object.defineProperty(e, n, { value: l.map(t) });
    ziel.dispatchEvent(e); };
  return (async () => { for (const punkte of folge) { const p = punkte.map((q, i) => ({ id: i + 1, ...q }));
      if (!vorher.length) { ziel = document.elementFromPoint(p[0].x, p[0].y); p.forEach((q, i) => zeiger('pointerdown', q, i)); touch('touchstart', p, p); }
      else if (p.length) { p.forEach((q, i) => zeiger('pointermove', q, i)); touch('touchmove', p, p); }
      else { vorher.forEach((q, i) => zeiger('pointerup', q, i)); touch('touchend', [], vorher); }
      vorher = p; await bild(); } })(); }"""


def finger(seite, folge):
    """Finger auf dem Bildschirm: folge = je Schritt die Punkte aller Finger; danach loslassen."""
    if WEBKIT:
        seite.evaluate(FINGER_NACHGEBAUT, [*folge, []])
        return
    cdp = seite.context.new_cdp_session(seite)
    for i, punkte in enumerate(folge):
        cdp.send("Input.dispatchTouchEvent", {"type": "touchMove" if i else "touchStart", "touchPoints": punkte})
    cdp.send("Input.dispatchTouchEvent", {"type": "touchEnd", "touchPoints": []})
    cdp.detach()


def zwei_finger(seite, cx, cy, d0, d1, schritte=8):
    """Zwei Finger waagerecht um (cx, cy) von Abstand d0 auf d1 auseinander- bzw. zusammenziehen (echte Touch-Ereignisse)."""
    punkte = lambda d: [{"x": cx - d / 2, "y": cy, "id": 1}, {"x": cx + d / 2, "y": cy, "id": 2}]
    finger(seite, [punkte(d0 + (d1 - d0) * i / schritte) for i in range(schritte + 1)])


def foto_ziehen(seite, u, v, fu, fv):
    r = rechteck(seite, "#foto-rahmen")
    seite.mouse.move(r["l"] + u * r["b"], r["o"] + v * r["h"])
    seite.mouse.down()
    seite.mouse.move(r["l"] + fu * r["b"], r["o"] + fv * r["h"], steps=6)
    seite.mouse.up()


def fotos(browser, basis):
    print("Reihe: Fotos der Aufstellungen")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    importieren(seite, beispiel_tanz(), fokus="Erika", vorbereiten=True)
    seite.locator(".ablauf-knopf", has_text="Anfang").click()
    warte(seite, "z.bearbeitet === 'a1'")
    pruefe(seite.get_by_text("Foto aus der Probe").is_visible(), "Aufstellung bietet „Foto hinzufügen“ an")
    seite.set_input_files("[data-aufstellung-foto]", testbild())
    seite.wait_for_selector("#foto-ansicht:not([hidden])")
    warte(seite, "!!z.tanz.aufstellungen.find(a => a.id === 'a1').foto")
    seite.wait_for_function("document.getElementById('foto-bild').naturalWidth > 0 && document.getElementById('foto-rahmen').clientWidth > 100")
    groesse = seite.evaluate("(() => { const i = document.getElementById('foto-bild'); return [i.naturalWidth, i.naturalHeight]; })()")
    pruefe(groesse == [1200, 800], f"Foto gespeichert, Seitenverhältnis bleibt ({groesse})")
    pruefe("Wer steht wo" in seite.locator("#foto-titel").inner_text() and "Erika Muster" in seite.locator("#foto-anleitung").inner_text()
           and "Kopf antippen" in seite.locator("#foto-anleitung").inner_text() and seite.locator("#foto-marken .ecke").count() == 0,
           "neues Foto: gleich die Köpfe antippen, beginnend mit Erika, keine Ecken (F25/F29)")
    plaetze_vorher = zw(seite, "JSON.stringify(z.tanz.aufstellungen.find(a => a.id === 'a1').plaetze)")
    # Kopf antippen genügt (Personen im Testbild: Kopf oben bei 0,3, Füße bei 0,65): springt jeweils zur nächsten
    for u in (0.2, 0.5, 0.8):
        foto_tippen(seite, u, 0.32)
    warte(seite, "Object.keys(z.tanz.aufstellungen.find(a => a.id === 'a1').foto.marken).length === 3")
    marken = zw(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').foto.marken")
    pruefe(abs(marken["p1"]["u"] - 0.2) < 0.01 and abs(marken["p2"]["u"] - 0.5) < 0.01 and abs(marken["p3"]["u"] - 0.8) < 0.01
           and all("fu" not in m for m in marken.values()), "drei Köpfe angetippt: Erika, Fritz, Gina nacheinander, ohne Füße")
    pruefe(zw(seite, "JSON.stringify(z.tanz.aufstellungen.find(a => a.id === 'a1').plaetze)") == plaetze_vorher
           and "Alle 3 markiert" in seite.locator("#foto-anleitung").inner_text(), "nur Köpfe: der Plan bleibt, wie er ist; Anleitung „Alle 3 markiert“")
    foto(seite, "foto-koepfe")
    # Freiwillig: Plan aus dem Foto (Ecken antippen, dann Kopf-Fuß-Linien)
    seite.get_by_role("button", name="Plan aus dem Foto").click()
    pruefe("Plan aus dem Foto" in seite.locator("#foto-titel").inner_text() and "vorne links" in seite.locator("#foto-anleitung").inner_text(),
           "„Plan aus dem Foto“: Ecken der Tanzfläche, beginnend vorne links")
    seite.get_by_role("button", name="Abbrechen").click()
    pruefe("Wer steht wo" in seite.locator("#foto-titel").inner_text() and seite.get_by_role("button", name="Plan aus dem Foto").is_visible(),
           "„Abbrechen“ führt zurück zu den Köpfen")
    seite.get_by_role("button", name="Plan aus dem Foto").click()
    foto_ruhig(seite)
    # Boden im Testbild: braun ab 45 % Höhe; Trapez wie von vorne fotografiert
    for u, v in ((0.1, 0.95), (0.9, 0.95), (0.75, 0.5)):
        foto_tippen(seite, u, v)
    pruefe(seite.locator("#foto-marken .ecke").count() == 3 and "hinten links" in seite.locator("#foto-anleitung").inner_text(),
           "Ecken werden nummeriert, Anleitung nennt die nächste")
    foto(seite, "foto-ecken")
    foto_tippen(seite, 0.25, 0.5)
    warte(seite, "!!z.tanz.aufstellungen.find(a => a.id === 'a1').foto.boden")
    pruefe(seite.locator("#foto-linien line.raster").count() == 16 and "Erika Muster" in seite.locator("#foto-anleitung").inner_text()
           and "bis zu den Füßen" in seite.locator("#foto-anleitung").inner_text(),
           "nach 4 Ecken: Raster über dem Foto, weiter mit Erika (Füße fehlen noch)")
    foto_ruhig(seite)  # die andere Anleitung ändert die Höhe der Leiste, das Foto wird neu eingepasst
    for u in (0.2, 0.5, 0.8):
        foto_ziehen(seite, u, 0.32, u, 0.64)
    warte(seite, "Object.values(z.tanz.aufstellungen.find(a => a.id === 'a1').foto.marken).every(m => m.fu != null)")
    marken = zw(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').foto.marken")
    pruefe(abs(marken["p1"]["u"] - 0.2) < 0.01 and abs(marken["p2"]["fv"] - 0.64) < 0.01 and abs(marken["p3"]["v"] - 0.32) < 0.01,
           "drei Kopf-Fuß-Linien markieren nacheinander Erika, Fritz, Gina")
    pl = zw(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').plaetze")
    pruefe(pl["p1"]["x"] < pl["p2"]["x"] < pl["p3"]["x"] and abs(pl["p2"]["x"] - 5) < 0.05 and abs(pl["p1"]["y"] - pl["p3"]["y"]) < 0.05
           and abs((pl["p1"]["x"] + pl["p3"]["x"]) / 2 - 5) < 0.05 and 0 < pl["p2"]["y"] < 8,
           f"Füße ergeben die Plätze auf dem Plan ({ {k: (v['x'], v['y']) for k, v in pl.items()} }, {marken})")
    pruefe(seite.locator("#foto-linien line.bein").count() == 3 and seite.locator("#foto-marken .fusspunkt").count() == 3, "Linie vom Kopf zu den Füßen sichtbar")
    # Markierung erscheint genau an der Tippstelle
    foto_ruhig(seite)  # sonst passt sich das Foto zwischen den beiden Messungen neu ein
    r = rechteck(seite, "#foto-rahmen")
    m = rechteck(seite, "#foto-marken [data-marke=p2]")
    pruefe(abs((m["l"] + m["r"]) / 2 - (r["l"] + 0.5 * r["b"])) < 2 and abs((m["o"] + m["u"]) / 2 - (r["o"] + 0.32 * r["h"])) < 2,
           "Markierung sitzt genau an der Tippstelle")
    # Fritz verschieben, rückgängig, entfernen
    seite.locator("#foto-chips [data-id=p2]").click()
    foto_ziehen(seite, 0.55, 0.32, 0.55, 0.8)
    warte(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').foto.marken.p2.fv > 0.75")
    pruefe(zw(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').plaetze.p2.y") < pl["p2"]["y"] - 0.5, "Füße weiter vorne: Platz rückt nach vorne")
    seite.keyboard.press("Control+z")
    warte(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').foto.marken.p2.fv < 0.7")
    pruefe(zw(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').plaetze.p2.x") == pl["p2"]["x"], "Strg+Z nimmt Linie und Platz zurück")
    seite.locator("#foto-chips [data-id=p2]").click()
    seite.get_by_role("button", name="Markierung entfernen").click()
    warte(seite, "!z.tanz.aufstellungen.find(a => a.id === 'a1').foto.marken.p2")
    pruefe("2 von 3" in seite.locator("#foto-anleitung").inner_text(), "Markierung entfernen")
    foto_tippen(seite, 0.5, 0.32)
    warte(seite, "!!z.tanz.aufstellungen.find(a => a.id === 'a1').foto.marken.p2")
    pruefe(zw(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').foto.marken.p2.fu") is None and "bis zu den Füßen" in seite.locator("#foto-anleitung").inner_text(),
           "nur angetippt: Kopf gespeichert, Anleitung bittet um die Füße (alle anderen sind fertig)")
    pruefe([seite.locator(f"#foto-chips [data-id={i}]").inner_text().split()[0] for i in ("p1", "p2", "p3")] == ["Erika", "Fritz", "Gina"],
           "Auswahl unten mit Vornamen statt Kürzeln")
    pruefe("url(" in seite.locator("#foto-marken [data-marke=p1]").evaluate("e => getComputedStyle(e).backgroundImage")
           and seite.locator("#foto-marken [data-marke=p1]").inner_text().strip() == ""
           and seite.locator("#foto-marken [data-marke=p2]").inner_text().strip() == "FP",
           "Kreis im Foto: Erika mit Porträt, Fritz ohne Porträt mit Kürzel")
    p1_vorher = zw(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').foto.marken.p1")
    foto_tippen(seite, p1_vorher["u"], p1_vorher["v"])
    warte(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').foto.marken.p2.u < 0.3")
    pruefe(zw(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').foto.marken.p1") == p1_vorher and zw(seite, "z.fotoEdit.person") == "p2",
           "Tippen genau auf Erikas Kreis setzt Fritz (wer dran ist), Erika bleibt")
    # Strg + Mausrad vergrößert, „Ganzes Foto“ stellt zurück
    breit = rechteck(seite, "#foto-rahmen")["b"]
    r = rechteck(seite, "#foto-rahmen")
    seite.mouse.move(r["l"] + 0.5 * r["b"], r["o"] + 0.5 * r["h"])
    seite.keyboard.down("Control")
    seite.mouse.wheel(0, -100)
    seite.keyboard.up("Control")
    seite.wait_for_function(f"document.getElementById('foto-rahmen').getBoundingClientRect().width > {breit} * 1.5")
    pruefe(seite.get_by_role("button", name="Ganzes Foto").is_visible(), "Strg + Mausrad vergrößert das Foto, „Ganzes Foto“ erscheint")
    seite.get_by_role("button", name="Ganzes Foto").click()
    pruefe(abs(rechteck(seite, "#foto-rahmen")["b"] - breit) < 1 and seite.get_by_role("button", name="Ganzes Foto").is_hidden(), "„Ganzes Foto“ stellt zurück")
    foto_ziehen(seite, 0.5, 0.32, 0.5, 0.64)
    warte(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').foto.marken.p2.fv > 0.6")
    foto(seite, "foto-markieren")
    # Ecken neu: Plätze werden neu berechnet (hier gespiegelt: rechts und links vertauscht)
    seite.get_by_role("button", name="Ecken neu antippen").click()
    foto_ruhig(seite)
    for u, v in ((0.9, 0.95), (0.1, 0.95), (0.25, 0.5), (0.75, 0.5)):
        foto_tippen(seite, u, v)
    warte(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').plaetze.p1.x > 5")
    pruefe(True, "Ecken neu antippen berechnet die Plätze neu")
    seite.keyboard.press("Control+z")
    warte(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').plaetze.p1.x < 5")
    seite.get_by_role("button", name="Fertig").click()
    seite.wait_for_selector("#foto-ansicht", state="hidden")
    pruefe("3 von 3 Personen markiert" in seite.locator(".foto-abschnitt").inner_text() and "mit Foto" in seite.locator(".ablauf").inner_text(),
           "Aufstellung zeigt Vorschau, „3 von 3“ und im Ablauf „mit Foto“")
    pruefe(seite.locator(".foto-vorschau [data-marke=p1].mit-foto").count() == 1 and seite.locator(".foto-vorschau [data-marke=p3]").inner_text().strip() == "GT",
           "Vorschau: Porträt bzw. Kürzel in den Kreisen")
    foto(seite, "foto-vorschau")

    # Üben (eigene Ansicht): Foto mit Kreisen, der eigene hervorgehoben; ohne Foto der Plan
    seite.get_by_role("button", name="Ansehen", exact=True).click()
    seite.wait_for_function(f"{PR}.z.tanz && !document.getElementById('probe').hidden")
    pruefe(seite.locator("#pr-blatt").is_hidden() and pz(seite, "z.fokus") == "p1", "„Ansehen“ im Vorbereiten: Fokus auf Erika ist gemerkt, keine Frage")
    stelle(seite, 2)
    seite.wait_for_function("document.querySelectorAll('#pr-foto .pr-kreis').length === 3")
    pruefe(seite.locator("#pr-lage-name").inner_text() == "Anfang" and seite.locator("#pr-foto .pr-kreis.ich[data-id=p1]").count() == 1,
           "Fokus Erika: Foto der aktuellen Aufstellung mit drei Kreisen, ihrer hervorgehoben")
    stelle(seite, 12)
    seite.wait_for_selector("#pr-plan", state="visible")
    pruefe(seite.locator("#pr-foto").is_hidden(), "Aufstellung ohne Foto: der Plan")
    stelle(seite, 2)
    seite.wait_for_selector("#pr-foto", state="visible")
    foto(seite, "foto-ueben")
    zum_vorbereiten(seite)

    # Weitergeben: Fotos der Aufstellungen sind voreingestellt dabei
    seite.get_by_role("button", name="Datei", exact=True).click()
    dialog_knopf(seite, "Zum Üben weitergeben")
    pruefe(seite.locator("#dialog input[name=aufstellungsFotos]").is_checked() and not seite.locator("#dialog input[name=fotos]").is_checked(),
           "Weitergeben: Aufstellungsfotos an, Porträtfotos aus")
    with seite.expect_download() as d:
        dialog_knopf(seite, "Weitergeben")
    pfad = os.path.join(TMP, "mit-fotos.tanz-mit-mir.json")
    d.value.save_as(pfad)
    inhalt = json.load(open(pfad, encoding="utf-8"))
    a1 = next(a for a in inhalt["tanz"]["aufstellungen"] if a["id"] == "a1")
    pruefe(a1["foto"]["bild"].startswith("data:image/jpeg") and len(a1["foto"]["marken"]) == 3, "Datei enthält Foto und Markierungen")
    seite.evaluate("window.tanzapp.jetztSpeichern()")
    seite.reload()
    seite.wait_for_function("window.tanzapp && window.tanzapp.bereit")
    warte(seite, "z.tanz && !!z.tanz.aufstellungen.find(a => a.id === 'a1').foto")
    pruefe(True, "nach dem Neuladen: Foto da, im Vorbereiten")
    pruefe(not fehler, "keine Seitenfehler (Fotos)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()

    # Handy: Datei „zum Üben“ öffnen, Foto ansehen
    fehler2 = []
    kontext, seite = seite_oeffnen(browser, basis, fehler2, viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    importieren(seite, pfad)
    stelle(seite, 2)
    seite.wait_for_function("document.querySelectorAll('#pr-foto .pr-kreis').length === 3")
    seite.wait_for_function("document.getElementById('pr-foto').clientWidth > 300")
    pruefe(True, "Handy: das Foto mit den Kreisen ist von selbst groß")
    foto(seite, "foto-handy")
    pruefe(not fehler2, "keine Seitenfehler (Fotos, Handy)" + ("" if not fehler2 else ": " + "; ".join(fehler2[:3])))
    kontext.close()

    # Handy, eigener Tanz: Foto in der Halle über das Menü ☰ (F16), Köpfe antippen, zurück in die Probe
    fehler3 = []
    kontext, seite = seite_oeffnen(browser, basis, fehler3, viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True, device_scale_factor=2)
    importieren(seite, beispiel_tanz())
    zur_liste(seite)
    seite.get_by_role("button", name="Beispieltanz öffnen").tap()
    pwarte(seite, "z.tanz && !z.laedt && document.getElementById('pr-audio').readyState >= 1")
    stelle(seite, 10)
    pwarte(seite, "document.getElementById('pr-lage-name').innerText === 'Aufstellung 2'")
    seite.locator("[data-pr=auf-aendern]").tap()
    knopf = seite.locator("[data-pr=foto-aufnehmen]")
    pruefe(knopf.inner_text() == "Foto hinzufügen" and seite.locator("#pr-blatt h2").inner_text().startswith("Aufstellung 2"), f"„Ändern“ am Bild: die Aufstellung, die gerade zu sehen ist ({knopf.inner_text()!r})")
    with seite.expect_file_chooser() as wahl:
        knopf.tap()
    wahl.value.set_files(testbild())
    seite.wait_for_selector("#foto-ansicht:not([hidden])")
    seite.wait_for_function("document.getElementById('foto-bild').naturalWidth > 0 && document.getElementById('foto-rahmen').clientWidth > 100")
    foto_ruhig(seite)
    pruefe(seite.locator("#tanz").is_hidden() and "Aufstellung 2: Wer steht wo" in seite.locator("#foto-titel").inner_text()
           and abs(rechteck(seite, "#foto-rahmen")["l"] - (390 - rechteck(seite, "#foto-rahmen")["r"])) < 1.5 and rechteck(seite, "#foto-rahmen")["r"] <= 390,
           "Markier-Seite liegt über der Tanzansicht, Foto passt mittig aufs Handy")
    pruefe(seite.locator("#ecken-neu").is_hidden() and seite.locator("#foto-loeschen").is_visible(),
           "Handy: kein „Plan aus dem Foto“, dafür „Foto löschen“")
    foto(seite, "foto-handy-markieren")
    # Zwei Finger: abseits der Mitte vergrößern (fünffach, höher als der Platz), dabei wird nichts gesetzt
    r = rechteck(seite, "#foto-rahmen")
    kopf_vorher = rechteck(seite, ".foto-kopf")["h"]
    cx, cy = r["l"] + 0.3 * r["b"], r["o"] + 0.3 * r["h"]
    zwei_finger(seite, cx, cy, 60, 300)
    seite.wait_for_function(f"document.getElementById('foto-rahmen').getBoundingClientRect().width > {r['b']} * 4")
    pruefe(seite.get_by_role("button", name="Ganzes Foto").is_visible() and zw(seite, "Object.keys(z.tanz.aufstellungen.find(a => a.id === 'a2').foto.marken).length") == 0,
           "zwei Finger auseinander: Foto vergrößert, kein Kopf gesetzt")
    seite.evaluate("new Promise((f) => requestAnimationFrame(() => requestAnimationFrame(f)))")
    z2 = rechteck(seite, "#foto-rahmen")
    pu, pv = (cx - z2["l"]) / z2["b"], (cy - z2["o"]) / z2["h"]
    pruefe(abs(pu - 0.3) < 0.006 and abs(pv - 0.3) < 0.006 and abs(rechteck(seite, ".foto-kopf")["h"] - kopf_vorher) < 0.5,
           f"nach dem Vergrößern liegt dieselbe Bildstelle zwischen den Fingern, Kopfzeile unverändert ({pu:.3f}, {pv:.3f})")
    seite.touchscreen.tap(z2["l"] + 0.35 * z2["b"], z2["o"] + 0.32 * z2["h"])
    warte(seite, "!!z.tanz.aufstellungen.find(a => a.id === 'a2').foto.marken.p1")
    m1 = zw(seite, "z.tanz.aufstellungen.find(a => a.id === 'a2').foto.marken.p1")
    k = rechteck(seite, "#foto-marken [data-marke=p1]")
    pruefe(abs(m1["u"] - 0.35) < 0.005 and abs(m1["v"] - 0.32) < 0.005 and 30 <= k["b"] <= 38,
           f"vergrößert: Erika genau an der Tippstelle, Kreis bleibt normal groß ({k['b']:.0f} px)")
    foto(seite, "foto-handy-zoom")
    seite.get_by_role("button", name="Ganzes Foto").tap()
    pruefe(abs(rechteck(seite, "#foto-rahmen")["b"] - r["b"]) < 1, "„Ganzes Foto“: wieder alles zu sehen")
    for u in (0.5, 0.8):
        r = rechteck(seite, "#foto-rahmen")
        seite.touchscreen.tap(r["l"] + u * r["b"], r["o"] + 0.32 * r["h"])
    seite.wait_for_function("document.getElementById('foto-anleitung').innerText.startsWith('Alle 3 markiert')")
    seite.get_by_role("button", name="Fertig").tap()
    pwarte(seite, "z.tanz && !document.getElementById('probe').hidden && !!z.tanz.aufstellungen.find(a => a.id === 'a2').foto")
    pruefe(seite.locator("#foto-ansicht").is_hidden() and pz(seite, "Object.keys(z.tanz.aufstellungen.find(a => a.id === 'a2').foto.marken).length") == 3,
           "„Fertig“: zurück in der Tanzansicht, Foto mit drei Köpfen gespeichert")
    pwarte(seite, "Math.abs(document.getElementById('pr-audio').currentTime - 10) < 0.3 && document.getElementById('pr-lage-name').innerText === 'Aufstellung 2'")
    pruefe(True, "nach „Fertig“: wieder an derselben Stelle (Aufstellung 2, 0:10)")
    stelle(seite, 10)
    seite.wait_for_function("document.querySelectorAll('#pr-foto .pr-kreis').length === 3")
    pruefe(True, "sie zeigt das neue Foto mit den Kreisen")
    seite.reload()
    seite.wait_for_function(f"window.tanzapp && window.tanzapp.bereit && {PR}.z.tanz")
    pruefe(pz(seite, "!!z.tanz.aufstellungen.find(a => a.id === 'a2').foto"), "nach Neuladen: Foto bleibt")

    def aendern_bei_aufstellung_2():
        pwarte(seite, "document.getElementById('pr-audio').readyState >= 1")
        stelle(seite, 10)
        pwarte(seite, "document.getElementById('pr-lage-name').innerText === 'Aufstellung 2'")
        seite.locator("[data-pr=auf-aendern]").tap()

    # Foto löschen auf der Markier-Seite
    aendern_bei_aufstellung_2()
    seite.locator("[data-pr=foto-markieren]").tap()
    seite.wait_for_selector("#foto-ansicht:not([hidden])")
    seite.get_by_role("button", name="Foto löschen").tap()
    dialog_knopf(seite, "Abbrechen")
    pruefe(seite.locator("#foto-ansicht").is_visible() and zw(seite, "!!z.tanz.aufstellungen.find(a => a.id === 'a2').foto"), "Foto löschen, Abbrechen: Foto bleibt")
    seite.get_by_role("button", name="Foto löschen").tap()
    dialog_knopf(seite, "Löschen")
    pwarte(seite, "z.tanz && !document.getElementById('probe').hidden && !z.tanz.aufstellungen.find(a => a.id === 'a2').foto")
    pruefe(seite.locator("#foto-ansicht").is_hidden(), "Markier-Seite: „Foto löschen“ löscht nach Rückfrage, zurück in der Tanzansicht")
    # Neues Foto, dann über „Ändern“ löschen
    aendern_bei_aufstellung_2()
    pruefe(seite.locator("[data-pr=foto-loeschen]").count() == 0, "ohne Foto kein „Foto löschen“")
    with seite.expect_file_chooser() as wahl:
        seite.locator("[data-pr=foto-aufnehmen]").tap()
    wahl.value.set_files(testbild())
    seite.wait_for_selector("#foto-ansicht:not([hidden])")
    seite.get_by_role("button", name="Fertig").tap()
    pwarte(seite, "z.tanz && !document.getElementById('probe').hidden && !!z.tanz.aufstellungen.find(a => a.id === 'a2').foto")
    aendern_bei_aufstellung_2()
    seite.locator("[data-pr=foto-loeschen]").tap()
    pruefe("Foto löschen?" in seite.locator("#pr-blatt").inner_text() and pz(seite, "!!z.tanz.aufstellungen.find(a => a.id === 'a2').foto"),
           "„Ändern“: „Nur das Foto löschen“ fragt erst nach")
    seite.locator("[data-pr=foto-loeschen-ja]").tap()
    pwarte(seite, "!z.tanz.aufstellungen.find(a => a.id === 'a2').foto")
    seite.wait_for_function("document.querySelectorAll('#pr-foto .pr-kreis').length === 0")
    seite.evaluate(f"{PR}.gespeichert()")
    seite.reload()
    seite.wait_for_function(f"window.tanzapp && window.tanzapp.bereit && {PR}.z.tanz")
    pruefe(pz(seite, "!z.tanz.aufstellungen.find(a => a.id === 'a2').foto"), "„Ändern“: Foto gelöscht, auch nach dem Neuladen")
    pruefe(not fehler3, "keine Seitenfehler (Foto löschen am Handy)" + ("" if not fehler3 else ": " + "; ".join(fehler3[:3])))
    kontext.close()

    # Handy quer, große Gruppe (16): Seite bleibt so breit wie der Schirm, Namensleiste wischbar, Gewählte sichtbar
    fehler3 = []
    kontext, seite = seite_oeffnen(browser, basis, fehler3, viewport={"width": 844, "height": 390}, is_mobile=True, has_touch=True, device_scale_factor=2)
    gruppe = json.load(open(beispiel_tanz(), encoding="utf-8"))
    farben = ["#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#46f0f0", "#f032e6", "#bcf60c", "#fabebe", "#008080", "#e6beff", "#9a6324", "#aaffc3"]
    for i in range(4, 17):
        gruppe["tanz"]["personen"].append({"id": f"p{i}", "name": f"Testperson{i} Gruppe", "kuerzel": f"T{i}", "farbe": farben[i - 4], "foto": None})
    gruppe_pfad = os.path.join(TMP, "gruppe16.tanz-mit-mir.json")
    json.dump(gruppe, open(gruppe_pfad, "w", encoding="utf-8"))
    importieren(seite, gruppe_pfad)
    zur_liste(seite)
    seite.get_by_role("button", name="Beispieltanz öffnen").tap()
    pwarte(seite, "z.tanz && !z.laedt && document.getElementById('pr-audio').readyState >= 1")
    stelle(seite, 10)
    pwarte(seite, "document.getElementById('pr-lage-name').innerText === 'Aufstellung 2'")
    seite.locator("[data-pr=auf-aendern]").tap()
    with seite.expect_file_chooser() as wahl:
        seite.locator("[data-pr=foto-aufnehmen]").tap()
    wahl.value.set_files(testbild())
    seite.wait_for_selector("#foto-ansicht:not([hidden])")
    foto_ruhig(seite)
    breite = seite.evaluate("Math.max(document.documentElement.scrollWidth, document.getElementById('foto-ansicht').scrollWidth)")
    fertig_r, loeschen_r = rechteck(seite, ".foto-kopf .knopf.primaer"), rechteck(seite, "#foto-loeschen")
    pruefe(breite <= 844 and fertig_r["r"] <= 844 and loeschen_r["r"] <= 844 and loeschen_r["h"] >= 40,
           f"quer, 16 Personen: Seite {breite} px breit, „Fertig“ und „Foto löschen“ erreichbar")
    pruefe(seite.evaluate("(() => { const l = document.getElementById('foto-chips'); return l.scrollWidth > l.clientWidth; })()"),
           "quer, 16 Personen: Namensleiste ist wischbar")
    for i in range(9):
        r = rechteck(seite, "#foto-rahmen")
        seite.touchscreen.tap(r["l"] + (0.05 + 0.1 * i) * r["b"], r["o"] + 0.3 * r["h"])
    warte(seite, "z.fotoEdit.person === 'p10'")
    c, l = rechteck(seite, "#foto-chips [aria-pressed=true]"), rechteck(seite, "#foto-chips")
    pruefe(c["l"] >= l["l"] - 1 and c["r"] <= l["r"] + 1, "quer: der Name, der dran ist (10.), rollt in der Leiste mit ins Bild")
    foto(seite, "foto-handy-quer-gruppe")
    pruefe(not fehler3, "keine Seitenfehler (Foto am Handy)" + ("" if not fehler3 else ": " + "; ".join(fehler3[:3])))
    kontext.close()


def zur_liste(seite):
    if seite.locator("#probe").is_visible():
        seite.locator("[data-pr=zurueck]").click()
    else:
        seite.locator("[data-aktion=zur-liste]").click()
    warte(seite, "z.listeFertig && !document.getElementById('start').hidden")


def namen_eingeben(seite, name, knopf="Speichern"):
    seite.wait_for_selector("#dialog[open] input[name=name]")
    seite.locator("#dialog input[name=name]").fill(name)
    dialog_knopf(seite, knopf)
    seite.wait_for_selector("#dialog:not([open])", state="attached")


def vorlagen(browser, basis):
    print("Reihe: Vorlagen und Startseite mit Bereichen")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    pruefe(seite.locator(".app-name").inner_text() == "Tanz mit mir" and seite.title() == "Tanz mit mir"
           and seite.locator(".unterzeile").inner_text() == "Showtänze üben: Wer steht wann wo?", "Name „Tanz mit mir“ mit Unterzeile")
    leiste = "document.querySelector('meta[name=theme-color]').content"
    kopf = seite.evaluate("(() => { const k = document.querySelector('.start-kopf'), l = document.querySelector('.start-logo'); return [getComputedStyle(k).backgroundColor, Math.abs(k.getBoundingClientRect().bottom - l.getBoundingClientRect().bottom)]; })()")
    pruefe(kopf[0] == "rgb(200, 32, 43)" and kopf[1] < 1 and seite.evaluate(leiste) == "#c8202b", f"Kopf in Vereinsrot, die Tänzer stehen auf der Unterkante, Browserleiste rot ({kopf})")
    groesse = seite.evaluate("parseFloat(getComputedStyle(document.querySelector('.app-name')).fontSize)")
    pruefe(groesse >= 40, f"Name auf der Startseite groß ({groesse:.0f} px; nicht vom Stil der Foto-Marken überschrieben)")
    seite.wait_for_function("document.querySelector('.start-logo').complete")
    logo = seite.evaluate("(() => { const i = document.querySelector('.start-logo'); return [i.naturalWidth, i.getBoundingClientRect().width]; })()")
    pruefe(logo[0] > 0 and logo[1] >= 70, f"Logo neben dem Namen geladen und groß ({logo})")
    importieren(seite, beispiel_tanz(), vorbereiten=True)
    warte(seite, "z.modus === 'bearbeiten'")
    seite.wait_for_function("document.querySelector('.kopf-logo').complete")
    pruefe(seite.evaluate("document.querySelector('.kopf-logo').naturalWidth") > 0 and seite.locator(".kopf .kopf-logo").is_visible(),
           "kleines Logo im Kopf des Vorbereitens")
    pruefe(seite.evaluate(leiste) == "#22262c", "im Tanz ist die Browserleiste dunkel")
    # Saal über „Datei“ → „Als Vorlage speichern …“, Gruppe über den Knopf unter „Personen“
    seite.get_by_role("button", name="Datei", exact=True).click()
    dialog_knopf(seite, "Als Vorlage speichern …")
    seite.locator("#dialog[open]").get_by_role("button", name="Neuen Tanz daraus anlegen").wait_for()
    pruefe(seite.locator("#dialog .dialog-knoepfe button").all_inner_texts() == ["Abbrechen", "Saal", "Gruppe", "Neuen Tanz daraus anlegen"],
           "„Datei“ → „Als Vorlage speichern …“ bietet Saal, Gruppe und „Neuen Tanz daraus anlegen“")
    dialog_knopf(seite, "Saal")
    namen_eingeben(seite, "Bürgerhaus")
    seite.get_by_role("tab", name="Personen").click()
    seite.get_by_role("button", name="Als Gruppe speichern").click()
    namen_eingeben(seite, "Garde")
    warte(seite, "z.vorlagen.length === 2")
    seite.get_by_role("tab", name="Saal").click()
    pruefe(seite.get_by_role("button", name="Bürgerhaus").is_visible(), "eigener Saal steht im Tanz unter „Saal“ zur Wahl")
    zur_liste(seite)
    vl = seite.locator("#vorlagen")
    saal_info = vl.locator(".vorlage-zeile", has_text="Bürgerhaus").locator(".v-info").inner_text()
    pruefe(saal_info.startswith("10 × 8 m"), f"Startseite zeigt den Saal mit Maßen ({saal_info!r})")
    pruefe(vl.get_by_text("Garde").is_visible() and vl.get_by_text("3 Personen").is_visible(), "Startseite zeigt die Gruppe")
    karte = seite.locator(".tanz-karte", has_text="Beispieltanz")
    pruefe(karte.get_by_role("button", name="Beispieltanz vorbereiten").is_visible()
           and karte.get_by_role("button", name="Beispieltanz öffnen").is_visible(), "Tanzkarte mit Knöpfen Vorbereiten und Öffnen")
    karte.locator(".tanz-titel").click()
    karte.locator(".tanz-info").click()
    seite.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    pruefe(seite.locator("#start").is_visible() and seite.locator("#probe").is_hidden() and seite.locator("#tanz").is_hidden(),
           "Tippen auf die Kachel selbst öffnet nichts, nur die Knöpfe")
    foto(seite, "startseite-vorlagen")

    # Neuer Tanz mit Saal und Teil der Gruppe
    seite.get_by_role("button", name="Neuer Tanz").click()
    seite.locator("#dialog input[name=name]").fill("Neuer Showtanz")
    seite.locator("#dialog select[name=saal]").select_option(label="Bürgerhaus")
    seite.locator("#dialog select[name=gruppe]").select_option(label="Garde (3)")
    seite.locator("#dialog input[name=mit][value='Gina Test']").uncheck()
    foto(seite, "neuer-tanz-dialog")
    dialog_knopf(seite, "Anlegen")
    warte(seite, "z.tanz && z.tanz.name === 'Neuer Showtanz' && z.modus === 'bearbeiten'")
    pruefe(zw(seite, "z.tanz.buehne.breite === 10 && z.tanz.buehne.tiefe === 8"), "neuer Tanz hat die Maße des Saals")
    pruefe(zw(seite, "z.tanz.personen.map(p => p.name).join()") == "Erika Muster,Fritz Probe", "nur die gewählten Personen der Gruppe")
    pruefe(zw(seite, "z.tanz.personen[0].kuerzel === 'EM' && z.tanz.personen[0].farbe === '#ff5fa2' && !!z.tanz.personen[0].foto"),
           "Kürzel, Farbe und Foto aus der Gruppe übernommen")
    # Später weitere Personen aus der Gruppe dazu
    seite.get_by_role("tab", name="Personen").click()
    seite.get_by_role("button", name="Aus Gruppe hinzufügen").click()
    seite.wait_for_selector("#dialog[open]")
    pruefe(seite.locator("#dialog input[name=mit][value='Erika Muster']").is_disabled(), "wer schon dabei ist, ist nicht wählbar")
    dialog_knopf(seite, "Hinzufügen")
    warte(seite, "z.tanz.personen.length === 3")
    pruefe(zw(seite, "z.tanz.personen[2].name") == "Gina Test", "fehlende Person aus der Gruppe nachgeholt")
    zur_liste(seite)

    # Ganzer Tanz als Vorlage
    seite.get_by_role("button", name="Neuer Tanz").click()
    seite.locator("#dialog input[name=name]").fill("Showtanz 2027")
    seite.locator("#dialog select[name=kopie]").select_option(label="Beispieltanz")
    pruefe(seite.locator("#dialog select[name=saal]").is_disabled(), "mit Tanz als Vorlage sind Saal und Gruppe nicht wählbar")
    dialog_knopf(seite, "Anlegen")
    warte(seite, "z.tanz && z.tanz.name === 'Showtanz 2027' && !!z.musikBlob")
    pruefe(zw(seite, "z.tanz.id !== 'tanz-beispiel' && z.tanz.aufstellungen.length === 3 && z.tanz.personen.length === 3"),
           "Kopie mit eigener Kennung, Aufstellungen, Personen und Musik")
    zur_liste(seite)
    pruefe(seite.locator(".tanz-karte").count() == 3, "drei Tänze in der Liste")

    # Start im gewählten Bereich
    seite.locator(".tanz-karte", has_text="Beispieltanz").get_by_role("button", name="Beispieltanz öffnen").click()
    pwarte(seite, "z.tanz && z.tanz.name === 'Beispieltanz'")
    pruefe(seite.locator("#probe").is_visible() and seite.locator("#tanz").is_hidden(), "Knopf „Öffnen“ öffnet die Tanzansicht")
    zur_liste(seite)
    seite.locator(".tanz-karte", has_text="Beispieltanz").get_by_role("button", name="Beispieltanz vorbereiten").click()
    warte(seite, "z.tanz && z.tanz.name === 'Beispieltanz' && z.modus === 'bearbeiten'")
    pruefe(True, "Knopf „Vorbereiten“ öffnet zum Bearbeiten")
    zur_liste(seite)

    # Gruppe auf der Startseite anlegen
    vl.get_by_role("button", name="Neue Gruppe").click()
    seite.locator("#dialog input[name=gruppenname]").fill("Tanzmariechen")
    seite.locator("#gruppe-plus").click()
    seite.locator("#gruppe-zeilen li:last-child [data-g=name]").fill("Hanna Beispiel")
    pruefe(seite.locator("#gruppe-zeilen li:last-child [data-g=kuerzel]").input_value() == "HB", "Kürzel wird aus dem Namen vorgeschlagen")
    seite.locator("#gruppe-plus").click()  # leere Zeile wird beim Speichern verworfen
    foto(seite, "gruppe-bearbeiten")
    dialog_knopf(seite, "Speichern")
    warte(seite, "z.vorlagen.length === 3")
    pruefe(zw(seite, "z.vorlagen.find(v => v.name === 'Tanzmariechen').personen.length") == 1, "neue Gruppe mit einer Person gespeichert")

    # Vorlagen sichern und auf einem anderen Gerät laden
    with seite.expect_download() as d:
        vl.get_by_role("button", name="Vorlagen als Datei sichern").click()
        dialog_knopf(seite, "Mit Fotos")
    pfad = os.path.join(AUSGABE, "vorlagen-test.tanz-mit-mir-vorlagen.json")
    d.value.save_as(pfad)
    inhalt = json.load(open(pfad, encoding="utf-8"))
    pruefe(d.value.suggested_filename.endswith(".tanz-mit-mir-vorlagen.json") and len(inhalt["vorlagen"]) == 3,
           "Vorlagen-Datei mit drei Vorlagen")
    with seite.expect_download() as d:
        vl.get_by_role("button", name="Vorlagen als Datei sichern").click()
        dialog_knopf(seite, "Ohne Fotos")
    ohne = json.load(open(d.value.path(), encoding="utf-8"))
    pruefe("data:image" in json.dumps(inhalt) and "data:image" not in json.dumps(ohne), "Vorlagen sichern: Porträtfotos nur auf Wunsch")
    pruefe(not fehler, "keine Seitenfehler (Vorlagen)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()

    # Zweites Gerät mit großem Bildschirm (iPad); Handy: Reihe handy_vorlagen
    fehler2 = []
    kontext, seite = seite_oeffnen(browser, basis, fehler2, viewport={"width": 820, "height": 1180}, is_mobile=True, has_touch=True)
    seite.set_input_files("#vorlagen-laden", pfad)
    warte(seite, "z.vorlagen.length === 3")
    pruefe(seite.locator("#vorlagen").get_by_text("Tanzmariechen").is_visible(), "anderes Gerät: Vorlagen geladen und angezeigt")
    pruefe(zw(seite, "!!z.vorlagen.find(v => v.name === 'Garde').personen[0].foto"), "Fotos der Gruppe kommen mit")
    seite.set_input_files("#vorlagen-laden", pfad)
    seite.wait_for_function("document.getElementById('meldung').textContent.includes('3 ersetzt')")
    pruefe(zw(seite, "z.vorlagen.length") == 3, "erneutes Laden ersetzt gleichnamige statt zu verdoppeln")
    importieren(seite, beispiel_tanz(nur_ansehen=True))
    zur_liste(seite)
    karte = seite.locator(".tanz-karte", has_text="Beispieltanz")
    pruefe(karte.get_by_role("button", name="Beispieltanz vorbereiten").count() == 0
           and karte.get_by_role("button", name="Beispieltanz öffnen").is_visible(), "Tanz „zum Üben“: kein Vorbereiten")
    pruefe(seite.locator("#neuer-tanz").is_visible() and seite.locator("#vorlagen").is_visible(), "iPad: „Neuer Tanz“ und Vorlagen da")
    foto(seite, "startseite-ipad")
    pruefe(not fehler2, "keine Seitenfehler (Vorlagen, iPad)" + ("" if not fehler2 else ": " + "; ".join(fehler2[:3])))
    kontext.close()

    # Handy: kein Vorbereiten (F16/F23), auch quer; „Neuer Tanz“ und Vorlagen seit 22.12.2026 auch dort
    fehler3 = []
    kontext, seite = seite_oeffnen(browser, basis, fehler3, viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)
    importieren(seite, beispiel_tanz())
    pruefe(seite.locator("#probe").is_visible(), "Handy: ein bearbeitbarer Tanz öffnet in der Tanzansicht")
    seite.locator("[data-pr=menue]").tap()
    pruefe(seite.locator("[data-pr=vorbereiten]").count() == 0 and seite.locator("#pr-auf-ecke").is_visible(),
           "Handy: im Menü kein „Vorbereiten“, aber „Ändern“ am Bild")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()
    zur_liste(seite)
    karte = seite.locator(".tanz-karte", has_text="Beispieltanz")
    pruefe(karte.get_by_role("button", name="Beispieltanz vorbereiten").is_hidden() and karte.get_by_role("button", name="Beispieltanz öffnen").is_visible()
           and seite.locator("#neuer-tanz").is_visible() and seite.locator("#vorlagen").is_visible(), "Handy: Startseite mit „Neuer Tanz“, „Öffnen“ und Vorlagen, ohne Vorbereiten")
    foto(seite, "startseite-handy")
    seite.set_viewport_size({"width": 844, "height": 390})
    pruefe(karte.get_by_role("button", name="Beispieltanz vorbereiten").is_hidden() and seite.locator("#neuer-tanz").is_visible(), "Handy quer: ebenso")
    seite.goto(basis + "#tanz=tanz-beispiel&modus=bearbeiten")
    seite.reload()
    seite.wait_for_function(f"window.tanzapp && window.tanzapp.bereit && {PR}.z.tanz")
    pruefe(seite.locator("#probe").is_visible() and seite.locator("#tanz").is_hidden(), "Handy: Adresse zum Vorbereiten öffnet die Tanzansicht")
    for alt in ("probe", "ueben"):
        seite.goto(basis + f"#tanz=tanz-beispiel&modus={alt}")
        seite.reload()
        seite.wait_for_function(f"window.tanzapp && window.tanzapp.bereit && {PR}.z.tanz")
        pruefe(seite.locator("#probe").is_visible(), f"alte Adresse mit modus={alt} öffnet die Tanzansicht")
    pruefe(not fehler3, "keine Seitenfehler (Startseite, Handy)" + ("" if not fehler3 else ": " + "; ".join(fehler3[:3])))
    kontext.close()


def bearbeiten(browser, basis):
    print("Reihe: Bearbeiten")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    seite.get_by_role("button", name="Neuer Tanz").click()
    seite.locator("#dialog input[name=name]").fill("Testtanz")
    dialog_knopf(seite, "Anlegen")
    warte(seite, "z.tanz && z.modus === 'bearbeiten'")
    seite.wait_for_function("document.getElementById('buehne-hinweis').innerText.startsWith('Leg unter „Personen“')")  # erscheint mit dem ersten Bild
    pruefe(True, "leerer Tanz: Hinweis auf Personen")

    seite.get_by_role("tab", name="Personen").click()
    seite.get_by_role("button", name="Person hinzufügen").click()
    seite.locator("#dialog input[name=name]").fill("Anna Test")
    seite.locator("#dialog textarea[name=mehr]").fill("Ben Test\nCleo Test")
    dialog_knopf(seite, "Hinzufügen")
    warte(seite, "z.tanz.personen.length === 3")
    pruefe(seite.locator(".person-zeile").count() == 3, "drei Personen in einem Schritt angelegt")
    # Vorbereiten speichert sofort (früher 250 ms später): Wie lange, bis die Änderung im Speicher des Browsers steht?
    ms = seite.evaluate("""(async () => {
      const t0 = performance.now(), id = window.tanzapp.z.tanz.id;
      const db = await new Promise((r) => { const q = indexedDB.open('wostehich'); q.onsuccess = () => r(q.result); });
      const lies = () => new Promise((r) => { const q = db.transaction('taenze').objectStore('taenze').get(id); q.onsuccess = () => r(q.result); });
      while (performance.now() - t0 < 2000) {
        const t = await lies();
        if (t && t.personen.length === 3) { db.close(); return performance.now() - t0; }
        await new Promise((r) => setTimeout(r, 5));
      }
      db.close(); return 9999; })()""")
    pruefe(ms < 150, f"Vorbereiten: Änderung steht sofort im Speicher ({ms:.0f} ms)")
    ids = zw(seite, "z.tanz.personen.map(p => p.id)")
    pruefe(zw(seite, "Object.values(z.stellung).every(s => (s.x < 0 || s.x > z.tanz.buehne.breite) && (s.y < 0 || s.y > z.tanz.buehne.tiefe))"),
           "neuer Tanz (Vorlage Saal): Personen warten in den Ecken")

    seite.get_by_role("tab", name="Musik").click()
    wav = os.path.join(TMP, "klicks.wav")
    with open(wav, "wb") as f:
        f.write(wav_bytes(30))
    seite.locator("[data-aktion=lieder]").click()
    seite.set_input_files("#li-datei", wav)
    seite.locator("#li-uebernehmen:enabled").click()
    warte(seite, "z.tanz && z.tanz.musik && z.spitzen && !document.getElementById('lieder').open")
    pruefe(abs(zw(seite, "z.tanz.musik.dauer") - 30) < 0.1, "Musik geladen, Dauer 30 s erkannt, Wellenform berechnet")
    seite.evaluate("window.tanzapp.setzeZeit(1.0)")
    seite.locator("#buehne").focus()
    seite.keyboard.press("a")
    seite.evaluate("window.tanzapp.setzeZeit(9.0)")
    seite.keyboard.press("e")
    warte(seite, "(z.tanz.sequenzen || []).length === 1")
    seite.locator("#teile-spalte [data-feld=teil-name]").fill("Lied 1")
    seite.locator("#teile-spalte [data-feld=teil-name]").press("Enter")
    warte(seite, "z.tanz.sequenzen[0].name === 'Lied 1'")
    pruefe(zw(seite, "Object.keys(z.tanz.sequenzen[0]).sort()") == ["bis", "id", "name", "von"] and seite.locator("[data-aktion=mittippen]").count() == 0,
           "Teil per Tasten A/E (1–9 s): nur Name, Anfang, Ende; kein Mittippen")
    seite.evaluate("window.tanzapp.setzeZeit(1.0)")

    seite.get_by_role("tab", name="Ablauf").click()
    seite.get_by_role("button", name="Neue Aufstellung an der Abspielstelle").click()
    warte(seite, "z.tanz.aufstellungen.length === 1 && z.bearbeitet")
    ziele = [(3, 3), (5, 3), (7, 3)]
    for pid, (x, y) in zip(ids, ziele):
        von = seite.evaluate(f"window.tanzapp.personPx('{pid}')")
        nach = seite.evaluate(f"window.tanzapp.meterZuPx({x}, {y})")
        seite.mouse.move(von["x"], von["y"])
        seite.mouse.down()
        seite.mouse.move((von["x"] + nach["x"]) / 2, (von["y"] + nach["y"]) / 2, steps=4)
        seite.mouse.move(nach["x"], nach["y"], steps=4)
        seite.mouse.up()
    plaetze = zw(seite, "Object.fromEntries(Object.entries(z.tanz.aufstellungen[0].plaetze).map(([k, p]) => [k, [p.x, p.y]]))")
    pruefe([plaetze[i] for i in ids] == [list(z_) for z_ in ziele], f"Personen auf die Bühne gezogen, am Raster eingerastet {plaetze}")
    pruefe("3 auf der Bühne" in seite.locator(".ablauf").inner_text(), "Ablauf zeigt 3 auf der Bühne")

    seite.evaluate("window.tanzapp.setzeZeit(9.1)")
    seite.get_by_role("button", name="Neue Aufstellung an der Abspielstelle").click()
    warte(seite, "z.tanz.aufstellungen.length === 2")
    pruefe(zw(seite, "z.tanz.aufstellungen[1].zeit") == 9.1, "neue Aufstellung liegt auf der Zehntelsekunde (9,1 s)")
    pruefe("0:09" in seite.locator(".ablauf").inner_text() and "Zählzeit" not in seite.locator(".tafel").inner_text(), "Stelle in Sekunden, keine Zählzeiten")
    seite.get_by_role("button", name="0,1 Sekunden früher", exact=True).click()
    warte(seite, "z.tanz.aufstellungen[1].zeit === 9")
    pruefe(True, "„−0,1 s“ schiebt die Aufstellung auf 9,0 s")
    # Anna und Cleo tauschen: Weg führt durch Ben
    for pid, (x, y) in ((ids[0], (7, 3)), (ids[2], (3, 3))):
        von = seite.evaluate(f"window.tanzapp.personPx('{pid}')")
        nach = seite.evaluate(f"window.tanzapp.meterZuPx({x}, {y})")
        seite.mouse.move(von["x"], von["y"])
        seite.mouse.down()
        seite.mouse.move(nach["x"], nach["y"] - 40, steps=5)
        seite.mouse.move(nach["x"], nach["y"], steps=3)
        seite.mouse.up()
    warte(seite, f"z.tanz.aufstellungen[1].plaetze['{ids[2]}'].x === 3")
    # Erst wenn das neue Bild gezeichnet ist, stimmen die Bildschirm-Positionen (sonst klickt der Test ins alte Bild)
    warte(seite, f"z.stellung['{ids[0]}'].x === 7 && z.stellung['{ids[2]}'].x === 3")
    pruefe(seite.locator(".warnungen").count() == 0 and "Warnung" not in seite.locator(".ablauf").inner_text(),
           "Platztausch ohne Warnungen (entfallen 21.12.2026)")
    foto(seite, "bearbeiten")

    # Anna und Ben zusammen auswählen
    a = seite.evaluate(f"window.tanzapp.personPx('{ids[0]}')")
    b = seite.evaluate(f"window.tanzapp.personPx('{ids[1]}')")
    seite.mouse.click(a["x"], a["y"])
    seite.keyboard.down("Shift")
    seite.mouse.click(b["x"], b["y"])
    seite.keyboard.up("Shift")
    warte(seite, "z.auswahl.size === 2")
    pruefe(seite.get_by_role("button", name="Als Figur markieren").count() == 0, "Umschalt-Klick wählt zwei aus, keine Figuren mehr")
    seite.locator("#buehne").focus()
    seite.keyboard.press("Control+z")
    warte(seite, f"z.tanz.aufstellungen[1].plaetze['{ids[2]}'].x !== 3")
    pruefe(True, "Strg+Z macht den letzten Zug rückgängig")
    seite.keyboard.press("Control+Shift+z")
    warte(seite, f"z.tanz.aufstellungen[1].plaetze['{ids[2]}'].x === 3")
    pruefe(True, "Strg+Umschalt+Z stellt ihn wieder her")
    warte(seite, f"z.stellung['{ids[2]}'].x === 3")  # neues Bild gezeichnet: sonst steht Cleo dort noch auf Annas Platz

    seite.mouse.click(a["x"], a["y"])
    warte(seite, "z.auswahl.size === 1")
    pruefe(seite.locator(".richtungen").count() == 0 and "Blick" not in seite.locator(".tafel").inner_text(), "keine Blickrichtung mehr (F8)")
    foto(seite, "auswahl-person")
    pruefe(seite.get_by_role("button", name="Zwischenpunkt").count() == 0, "keine Zwischenpunkte mehr (Wege sind gerade)")
    seite.locator("[data-feld=platz-notiz]").fill("8 Takte Kick")
    seite.locator("[data-feld=platz-notiz]").blur()
    warte(seite, f"z.tanz.aufstellungen[1].plaetze['{ids[0]}'].notiz === '8 Takte Kick'")
    pruefe(True, "Notiz je Person gespeichert")
    pruefe(seite.locator("[data-feld=uebergang]").input_value() == "4", "neue Aufstellung: Übergang voreingestellt 4 s")
    seite.locator("[data-feld=uebergang]").fill("2,5")
    seite.locator("[data-feld=uebergang]").press("Enter")
    warte(seite, "z.tanz.aufstellungen[1].uebergangSek === 2.5")
    pruefe(True, "Übergang auf 2,5 Sekunden geändert")
    seite.locator("[data-feld=uebergang]").fill("40")
    seite.locator("[data-feld=uebergang]").press("Enter")
    seite.wait_for_function("document.getElementById('meldung').textContent.includes('0 bis 30')")
    pruefe(seite.locator("[data-feld=uebergang]").input_value() == "2,5" and zw(seite, "z.tanz.aufstellungen[1].uebergangSek") == 2.5,
           "ungültiger Übergang (40): Hinweis, Feld zeigt wieder 2,5")
    pruefe(seite.locator("#sicher-hinweis").is_visible(), "Hinweis „nicht gesichert“ sichtbar")

    # Marke auf der Zeitleiste verschieben: rastet auf Zehntelsekunden ein
    von = seite.evaluate("(() => { const p = window.tanzapp.zeitZuPx(9.0); const r = document.getElementById('zeitleiste').getBoundingClientRect(); return {x: p.x + 3, y: r.bottom - 8}; })()")
    nach = seite.evaluate("window.tanzapp.zeitZuPx(10.1).x")
    seite.mouse.move(von["x"], von["y"])
    seite.mouse.down()
    seite.mouse.move(nach, von["y"], steps=6)
    seite.mouse.up()
    warte(seite, "z.tanz.aufstellungen.some(a => Math.abs(a.zeit - 10.1) < 0.15 && Math.abs(a.zeit * 10 - Math.round(a.zeit * 10)) < 1e-6)")
    pruefe(True, "Aufstellung auf der Zeitleiste verschoben, eingerastet auf Zehntelsekunden (um 10,1 s)")

    seite.evaluate("window.tanzapp.jetztSpeichern()")
    seite.reload()
    seite.wait_for_function("window.tanzapp && window.tanzapp.bereit")
    warte(seite, "z.tanz && z.tanz.aufstellungen.length === 2")
    pruefe(zw(seite, f"z.tanz.aufstellungen.some(a => a.plaetze['{ids[0]}'].notiz === '8 Takte Kick')") and zw(seite, "!!z.musikBlob"),
           "nach dem Neuladen ist alles da (Aufstellungen, Notiz, Musik)")
    pruefe(not fehler, "keine Seitenfehler (Bearbeiten)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()


def teile(browser, basis):
    """Teile und Vorbereiten am Monitor (Nutzer 22.12.2026): Lieder werden Teile, Teile-Spalte links, Anfang/Ende per
    Knopf und Taste, Ziehen und Ränder in der Zeitleiste, „Neue Aufstellung“ bleibt oben, Reiter „Videos“."""
    print("Reihe: Teile im Vorbereiten (Monitor)")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1600, "height": 900})
    importieren(seite, beispiel_tanz(), vorbereiten=True)
    warte(seite, "z.zl")
    # Aufbau am Monitor: Teile links, Bühne Mitte, Tafel rechts, Zeitleiste über die ganze Breite
    sp, bu, ta, zl = (rechteck(seite, x) for x in (".teile-spalte", ".buehne-bereich", ".tafel", "#zeitleiste"))
    pruefe(sp["r"] <= bu["l"] + 1 and bu["r"] <= ta["l"] + 1 and zl["b"] > 1500 and zl["h"] >= 120,
           f"Monitor: Teile links, Bühne Mitte, Tafel rechts, Zeitleiste breit und hoch ({zl['b']:.0f} × {zl['h']:.0f} px)")
    # Lieder sind Teile geworden
    namen = seite.locator(".ts-teil .ts-band").all_inner_texts()
    pruefe(namen == ["Ganzer Tanz", "Lied 1", "Lied 2"] and zw(seite, "z.tanz.lieder.length") == 0,
           f"Lieder des alten Tanzes sind Teile (Lied bis zum nächsten Lied): {namen}")
    pruefe(zw(seite, "z.tanz.sequenzen.map(s => [s.von, s.bis]).join('|')") == "1,17|17,30", "Lied 1: 0:01–0:17, Lied 2: 0:17–0:30")
    seite.locator(".reiter [data-reiter=musik]").click()
    pruefe(seite.locator("#tafel-inhalt").get_by_text("Lieder", exact=True).count() == 0 and seite.locator("#video-neu").count() == 0,
           "Reiter „Musik“: keine Lieder, keine Videos mehr")
    seite.locator(".reiter [data-reiter=videos]").click()
    pruefe(seite.locator("#video-neu").count() == 1, "Videos haben einen eigenen Reiter")
    seite.locator(".reiter [data-reiter=aufstellungen]").click()

    # Teil-Anfang, dann in die Zeitleiste klicken, Teil-Ende
    ende = seite.get_by_role("button", name="Teil-Ende")
    pruefe(ende.is_disabled(), "„Teil-Ende“ erst nach dem Anfang anwählbar")
    seite.evaluate("window.tanzapp.setzeZeit(3)")
    seite.get_by_role("button", name="Teil-Anfang").click()
    warte(seite, "z.teilAnfang === 3")
    pruefe(ende.is_enabled() and "0:03,0" in seite.locator(".ts-status").inner_text(), "Anfang bei 0:03 gesetzt, Hinweis zeigt ihn")
    zl = rechteck(seite, "#zeitleiste")
    x = seite.evaluate("window.tanzapp.zeitZuPx(6.5).x")
    seite.mouse.click(x, zl["u"] - 30)
    warte(seite, "Math.abs(z.zeit - 6.5) < 0.1 && z.teilAnfang === 3")
    pruefe(True, "Klick in die Zeitleiste spult, der Anfang bleibt")
    ende.click()
    warte(seite, "z.tanz.sequenzen.length === 3")
    neu = zw(seite, "z.tanz.sequenzen[2]")
    pruefe(neu["von"] == 3 and abs(neu["bis"] - 6.5) <= 0.1 and zw(seite, "z.teilId") == neu["id"] and zw(seite, "z.teilAnfang") is None,
           f"„Teil-Ende“ legt den Teil an und wählt ihn ({neu['name']} {neu['von']}–{neu['bis']})")
    feld = seite.locator("#teile-spalte [data-feld=teil-name]")
    pruefe(feld.evaluate("e => e === document.activeElement"), "Namensfeld des neuen Teils hat den Fokus")
    feld.fill("Hebung")
    feld.press("Enter")
    warte(seite, f"z.tanz.sequenzen.find(s => s.id === '{neu['id']}').name === 'Hebung'")
    pruefe(seite.locator(".ts-teil .ts-band").all_inner_texts()[1:3] == ["Lied 1", "Hebung"], "umbenannt in „Hebung“, Liste nach Anfang sortiert")

    # Tasten: A und E, Esc bricht ab, gleicher Bereich „gibt es schon“
    seite.evaluate("window.tanzapp.setzeZeit(3)")
    seite.keyboard.press("a")
    warte(seite, "z.teilAnfang === 3")
    seite.keyboard.press("Escape")
    warte(seite, "z.teilAnfang === null")
    pruefe(True, "Taste A setzt den Anfang, Esc bricht ab")
    seite.keyboard.press("a")
    seite.evaluate(f"window.tanzapp.setzeZeit({neu['bis']})")
    seite.keyboard.press("e")
    seite.wait_for_function("document.getElementById('meldung').textContent.includes('gibt es schon')")
    pruefe(zw(seite, "z.tanz.sequenzen.length") == 3, "A/E über denselben Bereich: „gibt es schon“, kein zweiter Teil")

    # In der Spur der Teile ziehen: neuer Teil; Rand ziehen: Ende verschieben
    seite.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    zl = rechteck(seite, "#zeitleiste")
    y2 = zl["o"] + 20 + 10  # zweite Bahn (die erste ist mit Lied 1 und Lied 2 voll)
    x0, x1 = (seite.evaluate(f"window.tanzapp.zeitZuPx({t}).x") for t in (20, 25))
    seite.mouse.move(x0, y2); seite.mouse.down(); seite.mouse.move((x0 + x1) / 2, y2, steps=4); seite.mouse.move(x1, y2, steps=4); seite.mouse.up()
    warte(seite, "z.tanz.sequenzen.length === 4")
    gezogen = zw(seite, "z.tanz.sequenzen[3]")
    pruefe(abs(gezogen["von"] - 20) <= 0.15 and abs(gezogen["bis"] - 25) <= 0.15 and zw(seite, "z.teilId") == gezogen["id"],
           f"Ziehen in der Spur legt einen Teil an ({gezogen['von']}–{gezogen['bis']})")
    feld = seite.locator("#teile-spalte [data-feld=teil-name]")
    feld.fill("Schluss")
    feld.press("Enter")
    seite.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    xr, x27 = (seite.evaluate(f"window.tanzapp.zeitZuPx({t}).x") for t in (gezogen["bis"], 27))
    seite.mouse.move(xr, y2)
    pruefe(seite.evaluate("document.getElementById('zeitleiste').style.cursor") == "ew-resize", "am Rand zeigt die Maus ↔")
    seite.mouse.down(); seite.mouse.move(x27, y2, steps=6); seite.mouse.up()
    warte(seite, f"Math.abs(z.tanz.sequenzen.find(s => s.id === '{gezogen['id']}').bis - 27) <= 0.15")
    pruefe(abs(zw(seite, "z.bereich.bis") - 27) <= 0.15, "Rand ziehen verschiebt das Ende, der Bereich zieht mit")
    seite.keyboard.press("Control+z")
    warte(seite, f"Math.abs(z.tanz.sequenzen.find(s => s.id === '{gezogen['id']}').bis - {gezogen['bis']}) < 0.01")
    pruefe(True, "Strg+Z nimmt das Ziehen des Rands zurück")

    # Klick auf ein Band wählt den Teil, Klick in der Liste ebenso
    x = seite.evaluate("window.tanzapp.zeitZuPx(10).x")
    seite.mouse.click(x, zl["o"] + 10)
    warte(seite, "z.teilId === 'lied-l1' && z.bereich.von === 1 && z.bereich.bis === 17 && z.schleife")
    pruefe(abs(zw(seite, "z.zeit") - 1) < 0.05, "Klick aufs Band wählt „Lied 1“ als Bereich, Abspielstelle am Anfang")
    seite.locator(".ts-wahl", has_text="Schluss").click()
    warte(seite, f"z.teilId === '{gezogen['id']}' && Math.abs(z.zeit - {gezogen['von']}) < 0.05")
    pruefe("Schluss" in seite.locator("#schleife-text").inner_text(), "Klick in der Liste springt hin, der Bereich zeigt den Namen")
    zeile = seite.locator(".ts-teil.gewaehlt")
    zeile.locator("[data-aktion=teil-fein][data-teil=bis][data-d='0.1']").click()
    warte(seite, f"Math.abs(z.tanz.sequenzen.find(s => s.id === '{gezogen['id']}').bis - {gezogen['bis'] + 0.1}) < 0.01")
    seite.evaluate("window.tanzapp.setzeZeit(19.04)")
    seite.locator(".ts-teil.gewaehlt [data-aktion=teil-hier][data-teil=von]").click()
    warte(seite, f"z.tanz.sequenzen.find(s => s.id === '{gezogen['id']}').von === 19 && z.bereich.von === 19")
    pruefe(True, "Ende +0,1 s, Anfang „hier“ (auf 0,1 s); der Bereich folgt")

    # Teil ab dieser Aufstellung (Aufstellung 2 bei 9 s, Übergang 4 s, nächste bei 17 s)
    seite.locator(".ablauf-knopf", has_text="Aufstellung 2").click()
    pruefe(zw(seite, "z.teilId") is None, "Aufstellung wählen: kein Teil mehr gewählt")
    seite.get_by_role("button", name="Teil ab dieser Aufstellung").click()
    warte(seite, "z.tanz.sequenzen.length === 5")
    ab = zw(seite, "z.tanz.sequenzen[4]")
    pruefe([ab["name"], ab["von"], ab["bis"]] == ["Aufstellung 2", 5, 17] and zw(seite, "z.teilId") == ab["id"],
           f"„Teil ab dieser Aufstellung“: vom Laufen hinein bis zur nächsten, links gewählt ({ab})")

    # Abspielen und Löschen mit Rückfrage
    seite.locator(".ts-teil", has_text="Hebung").get_by_role("button", name="Hebung abspielen").click()
    warte(seite, "z.spielt && z.zeit > 2.9 && z.bereich.von === 3")
    pruefe(True, "▶ in der Liste wählt den Teil und spielt ab")
    seite.get_by_role("button", name="Anhalten", exact=True).click()
    seite.locator(".ts-teil.gewaehlt").get_by_role("button", name="Teil löschen").click()
    dialog_knopf(seite, "Abbrechen")
    pruefe(zw(seite, "z.tanz.sequenzen.length") == 5, "Löschen, Abbrechen: Teil bleibt")
    seite.locator(".ts-teil.gewaehlt").get_by_role("button", name="Teil löschen").click()
    dialog_knopf(seite, "Löschen")
    warte(seite, "z.tanz.sequenzen.length === 4 && !z.tanz.sequenzen.some(s => s.name === 'Hebung') && z.teilId === null")
    pruefe(True, "Löschen nach Rückfrage")

    # „Neue Aufstellung“ mit Taste N, bleibt beim Blättern oben stehen
    for t in (21, 23, 25, 27, 29):
        seite.evaluate(f"window.tanzapp.setzeZeit({t})")
        seite.locator("#buehne").focus()
        seite.keyboard.press("n")
        warte(seite, f"z.tanz.aufstellungen.some(a => Math.abs(a.zeit - {t}) < 0.01)")
    pruefe(zw(seite, "z.tanz.aufstellungen.length") == 8, "Taste N legt eine Aufstellung an der Abspielstelle an")
    seite.evaluate("document.getElementById('tafel-inhalt').scrollTop = 99999")
    seite.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    tafel = rechteck(seite, "#tafel-inhalt")
    knopf = rechteck(seite, "[data-aktion=aufstellung-neu]")
    pruefe(seite.evaluate("document.getElementById('tafel-inhalt').scrollTop") > 50 and tafel["o"] - 1 <= knopf["o"] <= tafel["o"] + 30,
           "nach unten geblättert: „Neue Aufstellung an der Abspielstelle“ steht weiter oben")
    seite.evaluate("document.getElementById('tafel-inhalt').scrollTop = 0")
    seite.locator(".ts-wahl", has_text="Lied 2").click()
    foto(seite, "teile-vorbereiten")
    # „Datei“ → „Als Vorlage speichern …“ → „Neuen Tanz daraus anlegen“: „Neuer Tanz“ mit diesem Tanz als Vorlage
    seite.get_by_role("button", name="Datei", exact=True).click()
    dialog_knopf(seite, "Als Vorlage speichern …")
    dialog_knopf(seite, "Neuen Tanz daraus anlegen")
    seite.wait_for_selector("#dialog[open] select[name=kopie]")
    gewaehlt = seite.evaluate("[document.querySelector('#dialog select[name=kopie]').value, document.querySelector('#dialog select[name=saal]').disabled]")
    pruefe(gewaehlt == [zw(seite, "z.tanz.id"), True], "„Neuen Tanz daraus anlegen“ öffnet „Neuer Tanz“ mit diesem Tanz als Vorlage")
    dialog_knopf(seite, "Abbrechen")
    seite.wait_for_selector("#dialog:not([open])", state="attached")

    # bleibt gespeichert und steht in der Tanzansicht
    seite.evaluate("window.tanzapp.jetztSpeichern()")
    seite.reload()
    seite.wait_for_function("window.tanzapp && window.tanzapp.bereit")
    warte(seite, "z.tanz && (z.tanz.sequenzen || []).length === 4 && z.tanz.lieder.length === 0")
    pruefe([b.strip() for b in seite.locator("#modus button").all_inner_texts()] == ["Ansehen", "Vorbereiten"], "Kopf des Vorbereitens: Ansehen | Vorbereiten")
    foto(seite, "teile-kopf")
    seite.get_by_role("button", name="Ansehen", exact=True).click()
    seite.wait_for_function(f"{PR}.z.tanz && !document.getElementById('probe').hidden")
    kacheln = seite.locator(".pr-kachel .pr-band").all_inner_texts()
    pruefe(kacheln == ["Ganzer Tanz", "Lied 1", "Aufstellung 2", "Lied 2", "Schluss"],
           f"nach dem Neuladen da; in der Tanzansicht nach Anfang sortiert ({kacheln})")
    pruefe(not fehler, "keine Seitenfehler (Teile)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()


def abspielen(browser, basis):
    """Spieler des Vorbereitens (Tempo, Ansicht, Größe, Schleife, Vollbild)."""
    print("Reihe: Abspielen beim Vorbereiten")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    importieren(seite, beispiel_tanz(), vorbereiten=True)
    seite.get_by_role("button", name="Ab Refrain abspielen").click()
    warte(seite, "z.spielt && z.zeit > 17.3")
    pruefe(seite.locator("#zaehler").count() == 0, "keine Zählleiste mehr (Tempo und Zählzeiten entfallen)")
    seite.get_by_role("button", name="Anhalten", exact=True).click()
    warte(seite, "!z.spielt")

    seite.get_by_role("button", name="Ab Aufstellung 2 abspielen").click()
    warte(seite, "z.spielt && z.zeit > 5.2")
    pruefe(zw(seite, "z.zeit") < 9 and zw(seite, "z.stellung.p1.laeuft"), "ab Aufstellung 2: startet vor dem Übergang, Personen laufen")
    pruefe(seite.locator("#ort").inner_text().startswith("laufen zu"), "Anzeige „laufen zu …“")
    seite.get_by_role("button", name="Anhalten", exact=True).click()

    seite.locator(".ablauf-knopf", has_text="Aufstellung 2").click()
    warte(seite, "z.zeit === 9")

    seite.select_option("#tempo", "0.5")
    pruefe(seite.evaluate("document.getElementById('audio').playbackRate") == 0.5, "Tempo 50 %")
    seite.select_option("#tempo", "1")

    # personPx liest das zuletzt gezeichnete Bild: erst den Sprung zu Aufstellung 2 zeichnen lassen
    seite.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    links = seite.evaluate("window.tanzapp.personPx('p1').x")
    seite.select_option("#ansicht", "hinten")
    seite.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    rechts = seite.evaluate("window.tanzapp.personPx('p1').x")
    mitte = seite.evaluate("(() => { const r = document.getElementById('buehne').getBoundingClientRect(); return r.left + r.width / 2; })()")
    pruefe((links - mitte) * (rechts - mitte) < 0, "Ansicht „von hinten“ dreht die Fläche")
    foto(seite, "von-hinten")
    seite.select_option("#ansicht", "vorne")

    # Personengröße
    vorher = seite.evaluate("window.tanzapp.z.ab && window.tanzapp.radius()")
    seite.select_option("#groesse", "gross")
    seite.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")
    pruefe(seite.evaluate("window.tanzapp.radius()") > vorher and seite.evaluate("localStorage.getItem('groesse')") == "gross",
           "Personengröße „groß“ zeichnet größer und bleibt gespeichert")

    # Teil-Anfang / Teil-Ende
    seite.evaluate("window.tanzapp.setzeZeit(20.23)")
    seite.get_by_role("button", name="Teil-Anfang").click()
    seite.evaluate("window.tanzapp.setzeZeit(23.31)")
    seite.get_by_role("button", name="Teil-Ende").click()
    warte(seite, "z.teilId && z.bereich")
    pruefe(zw(seite, "[z.bereich.von, z.bereich.bis]") == [20.2, 23.3], "„Teil-Anfang“ und „Teil-Ende“ auf Zehntelsekunden (20,2 bis 23,3 s)")
    pruefe("0:20,2 bis 0:23,3" in seite.locator("#schleife-text").inner_text(), "Bereich des Teils wird angezeigt")

    # Vollbild
    hoehe = seite.evaluate("document.getElementById('buehne').clientHeight")
    seite.get_by_role("button", name="Vollbild", exact=True).click()
    seite.wait_for_function(f"document.getElementById('buehne').clientHeight > {hoehe + 50}")
    pruefe(seite.locator(".kopf").is_hidden() and seite.locator(".tafel").is_hidden(), "Vollbild: nur Fläche und Abspielen")
    foto(seite, "vollbild")
    # Tippen auf eine freie Stelle blendet die Leiste aus und wieder ein
    ecke = seite.evaluate("(() => { const r = document.getElementById('buehne').getBoundingClientRect(); return [r.left + 8, r.top + 8]; })()")
    seite.mouse.click(*ecke)
    seite.wait_for_selector(".steuerung", state="hidden")
    seite.mouse.click(*ecke)
    seite.wait_for_selector(".steuerung", state="visible")
    pruefe(True, "Vollbild: Tippen blendet die Leiste aus und wieder ein")
    seite.get_by_role("button", name="Vollbild beenden").click()
    seite.wait_for_selector(".kopf", state="visible")
    pruefe(True, "Vollbild lässt sich beenden")

    # Schleife: kurzer Bereich
    seite.evaluate("window.tanzapp.z.bereich = {von: 2, bis: 3}; window.tanzapp.z.schleife = false; window.tanzapp.setzeZeit(2)")
    seite.locator("#schleife").click()
    seite.evaluate("window.__ende = false; window.__beob = setInterval(() => { if (window.tanzapp.z.zeit > 2.8) window.__ende = true; }, 20)")
    seite.get_by_role("button", name="Abspielen", exact=True).click()
    seite.wait_for_function("window.__ende && window.tanzapp.z.zeit < 2.6 && window.tanzapp.z.spielt")
    pruefe(True, "Wiederholen springt zum Anfang zurück")
    seite.get_by_role("button", name="Anhalten", exact=True).click()
    foto(seite, "abspielen")
    pruefe(not fehler, "keine Seitenfehler (Abspielen)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()


def datei(browser, basis):
    print("Reihe: Datei")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    importieren(seite, beispiel_tanz(), vorbereiten=True)
    seite.locator(".ablauf-knopf", has_text="Refrain").click()
    warte(seite, "z.bearbeitet")
    pruefe(seite.locator(".warnungen").count() == 0, "zwei auf einem Platz: keine Warnung (entfallen)")
    seite.get_by_role("button", name="Aufstellung löschen").click()
    dialog_knopf(seite, "Abbrechen")
    seite.locator("#buehne").focus()
    seite.keyboard.press("ArrowLeft")
    warte(seite, "z.zeit === 9")
    pruefe(True, "Pfeiltaste springt zur vorigen Aufstellung")

    # Alter Tanz (ohne Saal-Angaben): Bühne mit Wartebereichen links und rechts; Vorlage „Saal“ übernehmen
    pruefe(zw(seite, "z.tanz.buehne.warten.join()") == "links,rechts", "alter Tanz: Wartebereiche links und rechts")
    seite.get_by_role("tab", name="Saal").click()
    seite.get_by_role("button", name=re.compile("^Saal:")).click()
    warte(seite, "z.tanz.buehne.seiten.links === 'publikum' && z.tanz.buehne.seiten.hinten === 'elferrat'")
    pruefe(zw(seite, "z.tanz.buehne.warten.join()") == "hinten-links,hinten-rechts,vorne-links,vorne-rechts",
           "Vorlage Saal: Wartebereiche in den vier Ecken")
    p3 = zw(seite, "z.tanz.aufstellungen.find(a => a.id === 'a1').plaetze.p3")
    pruefe((p3["x"] < 0 or p3["x"] > 10) and (p3["y"] < 0 or p3["y"] > 8), "Vorlage Saal: Wartende rücken in eine Ecke")
    seite.locator("[data-feld=warten][value='vorne-rechts']").uncheck()
    warte(seite, "!z.tanz.buehne.warten.includes('vorne-rechts')")
    seite.locator("[data-feld=warten][value='hinten']").check()
    warte(seite, "z.tanz.buehne.warten.includes('hinten')")
    pruefe(True, "Wartebereiche lassen sich ab- und dazuwählen")
    seite.locator("[data-feld=seite][data-seite=rechts]").select_option("wand")
    warte(seite, "z.tanz.buehne.seiten.rechts === 'wand'")
    pruefe(True, "Seite rechts auf „Wand“ gestellt")
    foto(seite, "saal")

    seite.get_by_role("button", name="Datei", exact=True).click()
    with seite.expect_download() as d:
        dialog_knopf(seite, "Als Datei sichern")
    pfad = d.value.path()
    inhalt = json.load(open(pfad, encoding="utf-8"))
    pruefe(d.value.suggested_filename == "Beispieltanz.tanz-mit-mir.json", f"Dateiname der Sicherung ({d.value.suggested_filename})")
    pruefe(inhalt["format"] == "wostehich" and inhalt["musik"] and len(inhalt["tanz"]["aufstellungen"]) == 3, "Sicherung enthält Tanz und Musik")
    pruefe(inhalt["tanz"]["personen"][0]["foto"] is not None and not inhalt["tanz"]["nurAnsehen"], "Sicherung: mit Fotos, bearbeitbar")
    pruefe(inhalt["tanz"]["buehne"]["seiten"]["rechts"] == "wand", "Saal-Angaben stehen in der Sicherung")
    warte(seite, "z.tanz.gesichertAm > 0")
    pruefe(seite.locator("#sicher-hinweis").is_hidden(), "nach dem Sichern kein Hinweis mehr")

    seite.get_by_role("button", name="Datei", exact=True).click()
    dialog_knopf(seite, "Zum Üben weitergeben")
    pruefe(not seite.locator("#dialog input[name=fotos]").is_checked(), "„Fotos mitgeben“ ist aus")
    with seite.expect_download() as d:
        dialog_knopf(seite, "Weitergeben")
    ueben_pfad = os.path.join(TMP, "weitergegeben.wostehich.json")
    d.value.save_as(ueben_pfad)
    inhalt = json.load(open(ueben_pfad, encoding="utf-8"))
    pruefe(inhalt["tanz"]["nurAnsehen"] and all(p["foto"] is None for p in inhalt["tanz"]["personen"]),
           "zum Üben: nur ansehen, ohne Fotos")
    pruefe("(zum Üben)" in d.value.suggested_filename, "Dateiname sagt „zum Üben“")
    kontext.close()

    # Empfänger: neues Gerät
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    importieren(seite, ueben_pfad)
    seite.locator("[data-pr=menue]").click()
    pruefe(seite.locator("#probe").is_visible() and seite.locator("[data-pr=vorbereiten]").count() == 0,
           "Empfänger: öffnet in der Tanzansicht, kein Weg ins Vorbereiten")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").click()
    zur_liste(seite)
    pruefe(seite.locator(".tanz-karte", has_text="Beispieltanz").get_by_role("button", name="Beispieltanz vorbereiten").count() == 0,
           "Empfänger: auch auf der Startseite kein Vorbereiten, also kein Weitergeben")
    seite.set_input_files("#tanz-oeffnen", ueben_pfad)
    seite.wait_for_selector("#dialog[open]")
    pruefe("gibt es schon" in seite.locator("#dialog h2").inner_text(), "gleicher Tanz nochmal: Rückfrage")
    dialog_knopf(seite, "Als Kopie")
    pwarte(seite, "z.tanz && z.tanz.name.endsWith('(Kopie)')")
    pruefe(pz(seite, "z.fokus") is None and seite.locator("#pr-blatt").is_hidden(), "Kopie (neue Id) beginnt mit „Alle“, ohne Frage")
    zur_liste(seite)
    seite.wait_for_function("document.querySelectorAll('.tanz-eintrag').length === 2")
    pruefe(True, "Kopie steht zusätzlich in der Liste")
    pruefe(not fehler, "keine Seitenfehler (Datei)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()


PIXEL = """([id, seite = -1]) => { const c = document.getElementById('buehne'); const p = window.tanzapp.personPx(id);
  const r = c.getBoundingClientRect(), d = devicePixelRatio, rad = window.tanzapp.radius();
  return [...c.getContext('2d').getImageData(Math.round((p.x - r.left + seite * rad * 0.6) * d), Math.round((p.y - r.top) * d), 1, 1).data]; }"""


def zweifarb_foto():
    """Porträtfoto zum Prüfen: links schwarz, rechts weiß (PNG 20 × 20)."""
    import zlib
    zeile = b"\x00" + b"\x00\x00\x00" * 10 + b"\xff\xff\xff" * 10
    def stueck(art, daten):
        return struct.pack(">I", len(daten)) + art + daten + struct.pack(">I", zlib.crc32(art + daten) & 0xFFFFFFFF)
    png = b"\x89PNG\r\n\x1a\n" + stueck(b"IHDR", struct.pack(">IIBBBBB", 20, 20, 8, 2, 0, 0, 0))
    png += stueck(b"IDAT", zlib.compress(zeile * 20)) + stueck(b"IEND", b"")
    return "data:image/png;base64," + base64.b64encode(png).decode()


PR = "window.tanzapp.probe"
PLAN_PIXEL = """([id, seite]) => { const p = window.tanzapp.probe.planPx(id), c = document.getElementById('pr-plan');
  const r = c.getBoundingClientRect(), d = devicePixelRatio;
  return [...c.getContext('2d').getImageData(Math.round((p.x - r.left + seite * p.r * 0.6) * d), Math.round((p.y - r.top) * d), 1, 1).data]; }"""


def pz(seite, ausdruck):
    """Wert aus dem Zustand der Probe (window.tanzapp.probe)."""
    return seite.evaluate(f"(() => {{ const P = {PR}, z = P.z; return {ausdruck}; }})()")


def pwarte(seite, ausdruck, timeout=TIMEOUT):
    seite.wait_for_function(f"(() => {{ const P = {PR}, z = P.z; return {ausdruck}; }})()", timeout=timeout)


def sichtbar_frei(seite, sel):
    """Element ganz im Bild und nicht verdeckt (z. B. der Spieler, während darüber ein Fenster offen ist)."""
    return seite.evaluate("""(sel) => { const el = document.querySelector(sel), r = el.getBoundingClientRect();
      const oben = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return r.top >= 0 && r.bottom <= innerHeight + 1 && !!oben && (oben === el || el.contains(oben)); }""", sel)


def ruhig(seite):
    seite.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))")


def ziehen(seite, sel, dx, von=0.5, loslassen=True):
    """Am Pult ziehen: im Element bei von (Anteil der Breite) ansetzen und dx Bildpunkte weit ziehen."""
    r = rechteck(seite, sel)
    x, y = r["l"] + von * r["b"], r["o"] + r["h"] / 2
    seite.mouse.move(x, y)
    seite.mouse.down()
    if dx:
        seite.mouse.move(x + dx, y, steps=6)
    if loslassen:
        seite.mouse.up()


def musik_t(seite):
    return seite.evaluate("document.getElementById('pr-audio').currentTime")


def probe(browser, basis):
    print("Reihe: Tanzansicht (Fokus „Alle“)")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 844},
                                   has_touch=True, is_mobile=True, device_scale_factor=2)
    # Tanz „zum Üben“ mit Musik aus zufälligen Tönen (für die Tonsuche), Porträt für Fritz, Foto für Aufstellung 2
    pfad = beispiel_tanz(nur_ansehen=True)
    inhalt = json.load(open(pfad, encoding="utf-8"))
    inhalt["musik"]["daten"] = base64.b64encode(musik_zufall(40)).decode()
    inhalt["tanz"]["musik"]["dauer"] = 40
    inhalt["tanz"]["personen"][1]["foto"] = zweifarb_foto()
    bild = "data:image/png;base64," + base64.b64encode(open(testbild(300, 200), "rb").read()).decode()
    inhalt["tanz"]["aufstellungen"][1]["foto"] = {"bild": bild, "marken": {"p1": {"u": 0.2, "v": 0.3}, "p2": {"u": 0.5, "v": 0.3}, "p3": {"u": 0.8, "v": 0.3}}}
    pfad = os.path.join(TMP, "probe.narren-navi.json")
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    importieren(seite, pfad)
    pruefe(seite.locator("#pr-blatt").is_hidden() and seite.locator("#pr-fokus").inner_text().strip() == "Alle",
           "Tanz „zum Üben“ öffnet ohne Frage, Fokus „Alle“")
    zur_liste(seite)
    knoepfe = [b.strip() for b in seite.locator(".tanz-karte button").all_inner_texts()]
    pruefe(knoepfe == ["Öffnen"], f"Startseite: ein Knopf „Öffnen“ je Tanz ({knoepfe})")
    seite.get_by_role("button", name="Beispieltanz öffnen").tap()
    seite.wait_for_selector("#probe", state="visible")
    pwarte(seite, "z.tanz && !z.laedt && document.getElementById('pr-audio').readyState >= 1")
    pruefe(seite.locator("#tanz").is_hidden() and seite.locator("#start").is_hidden() and "modus=ansicht" in seite.evaluate("location.hash"),
           "„Öffnen“ zeigt die Tanzansicht")
    namen = [seite.locator(q).all_inner_texts() for q in (".pr-kachel .pr-band", ".pr-pad b")]
    pruefe(namen == [["Ganzer Tanz", "Lied 1", "Lied 2"]] * 2, f"Teile als Liste und als Tasten: Ganzer Tanz und die Teile ({namen})")
    r = rechteck(seite, ".pr-bild.auf")
    pruefe(r["b"] > 350 and r["h"] > 280 and seite.locator(".pr-bild.vid").is_hidden() and seite.locator("#pr-teile").is_hidden(),
           f"zuerst die Aufstellung, groß über die ganze Breite ({r['b']:.0f} × {r['h']:.0f})")
    reiter(seite, "vid")
    pruefe(sichtbar_frei(seite, ".pr-spielen") and seite.locator("#pr-video-text").inner_text() == "Noch kein Video"
           and seite.locator("#pr-video-leer [data-pr=hinzu]").is_visible(), "Reiter „Video“ ohne Video: „Video hinzufügen“ gleich da, Pult sichtbar")
    r = rechteck(seite, "#probe")
    pruefe(r["o"] == 0 and abs(r["u"] - 844) < 1 and "probe-offen" in seite.evaluate("document.documentElement.className")
           and seite.evaluate("getComputedStyle(document.body).backgroundColor") == "rgb(34, 38, 44)",
           "Ansicht füllt das ganze Fenster, Seitenhintergrund dunkel (iPhone-Web-App: kein heller Streifen)")
    # Web-App vom Home-Bildschirm (hier nicht nachstellbar): Regel vorhanden, Kopf beginnt unter der Unschärfe von iOS
    regel = seite.evaluate("""(() => { for (const b of document.styleSheets) { let r; try { r = b.cssRules; } catch (e) { continue; }
      for (const m of r) if (m.media && m.conditionText.includes('standalone') && m.conditionText.includes('portrait'))
        for (const x of m.cssRules) if (x.selectorText === '.pr-kopf') return x.style.paddingTop; } return ''; })()""")
    pruefe(bool(re.match(r"calc\(\s*(1(\.\d+)?|[2-9](\.\d+)?)rem \+ env\(safe-area-inset-top\)\)", regel)),
           f"Web-App hochkant: Kopf mit mehr Luft unter der Statusleiste ({regel})")

    # Einstellungen (je Gerät): Vorlauf 0 → 2 s; ein Knopf für Wiederholen und Pause
    knopf = seite.locator("#pr-wiederholen")
    pruefe(seite.locator("#pr-pause").count() == 0 and knopf.inner_text() == "Wiederholen nach 5 s", "ein Knopf „Wiederholen“ mit der Pause darin, kein eigener Knopf „Pause“")
    knopf.tap()
    wahl = seite.locator("[data-pr=wiederholen-wahl]")
    pruefe(wahl.all_inner_texts() == ["Aus", "keine", "3 s", "5 s", "10 s"] and seite.locator("[data-pr=wiederholen-wahl][aria-pressed=true]").all_inner_texts() == ["5 s"],
           "Antippen fragt nach der Pause, der jetzige Stand ist markiert")
    foto(seite, "wiederholen-wahl")
    wahl.first.tap()
    seite.wait_for_selector("#pr-blatt", state="hidden")
    pruefe(knopf.inner_text() == "Wiederholen aus" and knopf.get_attribute("aria-pressed") == "false" and pz(seite, "z.wiederholen") is False, "„Aus“ schaltet ab und schließt, der Knopf sagt „aus“")
    foto(seite, "wiederholen-aus")
    knopf.tap()
    pruefe(seite.locator("[data-pr=wiederholen-wahl][aria-pressed=true]").all_inner_texts() == ["Aus"], "aus: nur „Aus“ ist markiert, keine Pause")
    seite.locator("[data-pr=blatt-zu]").tap()
    pause_waehlen(seite, 0)
    pruefe(knopf.inner_text() == "Wiederholen sofort" and pz(seite, "z.wiederholen") is True, "Pause wählen schaltet das Wiederholen wieder ein")
    seite.locator("#pr-vorlauf").tap()
    pruefe(pz(seite, "[z.vorlauf, z.pause]") == [2, 0] and json.loads(seite.evaluate("localStorage.getItem('probe')"))["vorlauf"] == 2,
           "Vorlauf (voreingestellt 0) und Pause umschalten, je Gerät gemerkt")

    # Teil startet immer von vorn (mit Vorlauf); am Anfang der Musik: Stille mit Countdown
    seite.locator(".pr-pad", has_text="Lied 2").tap()
    pwarte(seite, "z.phase === 'spielt' && z.seqId === 'lied-l2'")
    pruefe(abs(musik_t(seite) - 15) < 0.5, "Taste „Lied 2“ (ab 0:17) spielt mit 2 s Vorlauf ab 0:15")
    seite.locator(".pr-pad", has_text="Ganzer Tanz").tap()
    seite.wait_for_selector("#pr-countdown", state="visible")
    pruefe(pz(seite, "[z.phase, z.seqId]") == ["stille", "ganz"], "„Ganzer Tanz“ beim Spielen: von vorn, Vorlauf als Stille mit Countdown")
    pwarte(seite, "z.phase === 'spielt' && document.getElementById('pr-audio').currentTime > 0.2", 6000)
    pruefe(seite.locator("#pr-countdown").is_hidden(), "nach dem Countdown spielt die Musik ab 0:00")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'stopp'")

    # Neuer Teil: Fenster über dem Pult, das Pult bleibt sichtbar
    reiter(seite, "teile")
    seite.locator(".pr-neu").tap()
    pruefe(seite.locator("#pr-ueber").is_visible() and sichtbar_frei(seite, ".pr-spielen") and sichtbar_frei(seite, "#pr-lauf") and sichtbar_frei(seite, "[data-pr=anfang-hier]")
           and seite.locator(".pr-bild.auf").is_visible(), "Neuer Teil: Fenster über dem Pult, dazu die Aufstellung statt der Teileliste")
    stelle(seite, 3)
    seite.get_by_role("button", name="Anfang hier").tap()
    stelle(seite, 5)
    seite.get_by_role("button", name="Ende hier").tap()
    seite.locator("#pr-ueber input").fill("Hebung")
    foto(seite, "ansicht-neuer-teil")
    seite.get_by_role("button", name="Speichern").tap()
    pruefe(pz(seite, "[P.seq().name, P.seq().von, P.seq().bis, z.start]") == ["Hebung", 3, 5, 3] and seite.locator(".pr-pad", has_text="Hebung").count() == 1,
           "Teil „Hebung“ 0:03–0:05 angelegt, auch als Taste; Startpunkt an seinem Anfang")
    seite.locator("[data-pr=fein][data-teil=bis][data-d='1']").tap()
    seite.get_by_role("button", name="Fertig").tap()
    pruefe(pz(seite, "P.seq().bis") == 6 and seite.locator("#pr-ueber").is_hidden() and seite.locator("#pr-teile").is_visible(), "Ende +1 s, „Fertig“ schließt das Fenster, zurück bei den Teilen")
    foto(seite, "ansicht-teile")
    # Wiederholen mit Pause 0: nach dem Ende wieder ab Startpunkt minus Vorlauf
    seite.locator(".pr-kachel", has_text="Hebung").tap()
    pwarte(seite, "z.phase === 'spielt' && document.getElementById('pr-audio').currentTime > 5.5", 8000)
    pwarte(seite, "z.phase === 'spielt' && document.getElementById('pr-audio').currentTime < 2", 8000)
    pruefe(True, "Wiederholen: nach 0:06 wieder ab 0:01 (3 s minus 2 s Vorlauf)")
    seite.locator(".pr-spielen").tap()

    # Wer fehlt: im Fenster des Fokus; grau im Plan (Porträt in Graustufen) und auf dem Foto
    reiter(seite, "auf")
    seite.locator("#pr-fokus").tap()
    pruefe(seite.locator(".pr-wen").first.inner_text() == "Alle" and seite.locator(".pr-wen[aria-pressed=true]").all_inner_texts() == ["Alle"]
           and seite.locator(".pr-wer li").count() == 3, "Fokus-Fenster: „Alle“ zuerst und gewählt, darunter die drei Personen")
    seite.locator("[data-art=fehlt]").tap()
    seite.locator(".pr-wer .pr-wen", has_text="Fritz Probe").tap()
    pruefe("fehlt" in seite.locator(".pr-wer .pr-wen", has_text="Fritz Probe").inner_text() and pz(seite, "z.fokus") is None and seite.locator("#pr-blatt").is_visible(),
           "„Fehlt heute“, dann den Namen antippen: „fehlt“, der Fokus bleibt")
    foto(seite, "ansicht-fokus-fenster")
    seite.get_by_role("button", name="Fertig").tap()
    pruefe(seite.locator("#pr-fokus").inner_text().split() == ["Alle", "1", "fehlt"] and seite.evaluate("sessionStorage.getItem('fehlen:tanz-beispiel')") == '["p2"]',
           "oben steht „Alle, 1 fehlt“, nur für diese Probe gemerkt")
    stelle(seite, 1.5)
    pwarte(seite, "!document.getElementById('pr-plan').hidden && document.getElementById('pr-plan').clientHeight > 250 && !!P.planPx('p2') && !P.planKompakt()")
    ruhig(seite)
    links, rechts, gt = (seite.evaluate(PLAN_PIXEL, a) for a in (["p2", -1], ["p2", 1], ["p3", 0]))
    grau = lambda f: max(f[:3]) - min(f[:3]) < 30
    pruefe(grau(links) and grau(rechts) and rechts[0] - links[0] > 80, f"Plan: Fritz grau, Porträt in Graustufen ({links[:3]} / {rechts[:3]})")
    pruefe(abs(gt[0] - 245) + abs(gt[1] - 196) + abs(gt[2]) < 60, f"Anwesende in ihrer Farbe ({gt[:3]})")
    p = pz(seite, "P.planPx('p1')")
    seite.touchscreen.tap(p["x"], p["y"])
    pruefe(seite.locator("#pr-name-gross-name").inner_text() == "Erika Muster", "Kreis im Plan antippen zeigt den Namen groß")
    foto(seite, "ansicht-plan")
    stelle(seite, 10)
    seite.wait_for_selector("#pr-foto .pr-kreis", state="visible")
    pruefe(seite.locator("#pr-plan").is_hidden() and seite.locator("#pr-foto .pr-kreis.fehlt").count() == 1
           and seite.locator("#pr-lage-name").inner_text() == "Aufstellung 2" and seite.locator("#pr-foto .ich").count() == 0, "Aufstellung mit Foto: Foto mit Kreisen, Fritz grau")
    seite.wait_for_selector("#pr-name-gross", state="hidden")
    seite.locator("#pr-foto .pr-kreis[data-id=p2]").tap()
    pruefe(seite.locator("#pr-name-gross-name").inner_text() == "Fritz Probe" and seite.locator("#pr-name-gross-fehlt").is_visible(), "Kreis im Foto antippen: Name groß, „fehlt heute“")
    foto(seite, "ansicht-foto")

    # Videos: eine Aufnahme mit Ton (wird über den Ton gefunden) und ein Video ohne Ton (bleibt, wo die Musik steht)
    seite.locator(".pr-pad", has_text="Ganzer Tanz").tap()
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'stopp' && z.seqId === 'ganz'")
    stelle(seite, 2)
    clip = os.path.join(TMP, "probe-aufnahme.mp4")  # in Wahrheit WAV: Tondateien lehnt die App als Video ab, die Endung zählt
    open(clip, "wb").write(aufnahme(12.0, 20))
    hinzufuegen(seite, "video-suchen", [clip, testvideo(browser)])
    pwarte(seite, "z.tanz.videos.length === 2 && z.fenster === 'videos'")
    pruefe("Sucht die Stelle" in seite.locator("#pr-ueber").inner_text() and seite.locator(".pr-film-zeile").count() == 2 and seite.locator(".pr-bild.vid").is_visible(), "Videos hinzugefügt: „Sucht die Stelle über den Ton …“, darüber das Video")
    pwarte(seite, "[...z.ton.values()].every((t) => t !== 'sucht')", 30000)
    ton = pz(seite, "z.tanz.videos.map((v) => [v.name, z.ton.get(v.id), v.start])")
    pruefe(ton[0][1] == "sicher" and abs(ton[0][2] - 12.0) < 0.05, f"Aufnahme über den Ton gefunden: beginnt bei 0:12 ({ton[0]})")
    pruefe(ton[1][1] == "fehler" and ton[1][2] == 2 and "von Hand zuordnen" in seite.locator("#pr-ueber").inner_text(),
           f"Video ohne Ton: bleibt bei 0:02, Hinweis „von Hand zuordnen“ ({ton[1]})")
    pruefe(sichtbar_frei(seite, ".pr-spielen") and seite.locator("#pr-meldung").is_hidden(), "Pult bleibt sichtbar, „wird übernommen“ ist weg")
    foto(seite, "ansicht-videos")
    seite.locator(".pr-film-zeile", has=seite.locator(".pr-ton.fehler")).tap()
    pruefe(seite.locator("#pr-ueber [data-feld=film-name]").count() == 1 and pz(seite, "z.filmId === z.tanz.videos[1].id"), "Video in der Liste antippen: nur dieses wird bearbeitet")
    seite.locator("[data-pr=video-schub][data-d='0.1']").tap()
    pruefe(pz(seite, "[z.ton.get(z.tanz.videos[1].id), z.tanz.videos[1].start]") == ["hand", 2.1], "Verschieben (+0,1): „Von Hand gesetzt“")
    seite.get_by_role("button", name="Fertig").tap()
    # neuestes Video an der Stelle, groß, synchron und stumm
    stelle(seite, 15)
    pwarte(seite, "z.videoId === z.tanz.videos[1].id && document.getElementById('pr-video').readyState >= 1")
    # Zwei Videos an derselben Stelle: das neueste, unter dem Bild umschaltbar
    reiter(seite, "vid")
    wahl = seite.locator("#pr-video-wahl button")
    pruefe(wahl.all_inner_texts() == [os.path.splitext(os.path.basename(testvideo(browser)))[0], "probe-aufnahme"] and wahl.first.get_attribute("aria-pressed") == "true",
           "an 0:15 zwei Videos: das neueste läuft, beide unter dem Bild wählbar")
    foto(seite, "ansicht-zwei-videos")
    wahl.nth(1).tap()
    pwarte(seite, "z.videoId === z.tanz.videos[0].id && document.getElementById('pr-video').readyState >= 1")
    pruefe(wahl.nth(1).get_attribute("aria-pressed") == "true" and pz(seite, "z.phase") == "stopp", "das andere angetippt: es ist zu sehen")
    stelle(seite, 5)
    pwarte(seite, "z.videoId === z.tanz.videos[1].id")
    seite.wait_for_selector("#pr-video-wahl", state="hidden")
    stelle(seite, 15)
    pwarte(seite, "z.videoId === z.tanz.videos[0].id")
    pruefe(True, "nur eins an 0:05: keine Auswahl; zurück an 0:15 gilt die Wahl weiter")
    # Kein Video an dieser Stelle: die vorhandenen mit ihrer Stelle, antippen springt hin
    stelle(seite, 1)
    seite.wait_for_selector("#pr-video-leer", state="visible")
    pruefe(seite.locator("#pr-video-orte button").count() == 2 and "kein Video" in seite.locator("#pr-video-text").inner_text(), "an 0:01 kein Video: Liste der vorhandenen")
    foto(seite, "ansicht-video-orte")
    seite.locator("#pr-video-orte button", has_text="probe-aufnahme").tap()
    pwarte(seite, "z.videoId === z.tanz.videos[0].id && Math.abs(z.start - 12) < 0.1")
    pruefe(abs(musik_t(seite) - 12) < 0.1, "angetippt: springt an den Anfang des Videos (0:12)")
    stelle(seite, 25)
    pwarte(seite, "z.videoId === z.tanz.videos[0].id")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'spielt' && P.position() > 26")
    r = seite.evaluate("(() => { const a = document.getElementById('pr-audio'), v = document.getElementById('pr-video'), P = window.tanzapp.probe, x = P.z.tanz.videos[0]; return [P.position() - x.start - v.currentTime, a.paused, v.muted, v.paused, v.classList.contains('gespiegelt')]; })()")
    pruefe(abs(r[0]) < 0.2 and r[1:] == [True, False, False, False], f"Reiter „Video“: Es läuft mit eigenem Ton, die Musik schweigt, nicht gespiegelt ({r})")
    seite.locator(".pr-spielen").tap()
    pruefe(seite.evaluate("document.scrollingElement.scrollWidth <= innerWidth"), "kein seitliches Scrollen")

    # Neuladen direkt nach einer Änderung (App weggewischt): Teile, Videos, Anwesenheit und Reiter bleiben
    reiter(seite, "teile")
    seite.locator(".pr-neu").tap()
    stelle(seite, 20)
    seite.get_by_role("button", name="Anfang hier").tap()
    stelle(seite, 24)
    seite.get_by_role("button", name="Ende hier").tap()
    seite.get_by_role("button", name="Speichern").tap()
    ms = seite.evaluate(f"(async () => {{ const t0 = performance.now(); await {PR}.gespeichert(); return performance.now() - t0; }})()")
    pruefe(ms < 200, f"Änderung wird sofort gespeichert, ohne Wartezeit ({ms:.0f} ms)")
    seite.reload()
    seite.wait_for_function(f"window.tanzapp && window.tanzapp.bereit && {PR}.z.tanz")
    stand = pz(seite, "[z.tanz.sequenzen.map((s) => s.name), z.tanz.videos.length, [...z.fehlen], P.verfuegbar().size, z.reiter, z.vorlauf]")
    pruefe(stand == [["Lied 1", "Lied 2", "Hebung", "Teil 4"], 2, ["p2"], 2, "auf", 2],
           f"sofort neu geladen: neuer Teil, beide Videos, „Fritz fehlt“, Vorlauf bleiben; wieder zuerst die Aufstellung ({stand})")

    # Neue Fassung „ersetzen“: eigene Teile und hier hinzugefügte Videos bleiben
    zur_liste(seite)
    warte(seite, "z.listeFertig && !document.getElementById('start').hidden")
    seite.set_input_files("#tanz-oeffnen", pfad)
    dialog_knopf(seite, "Ersetzen")
    seite.wait_for_function(f"{PR}.z.tanz && !document.getElementById('probe').hidden")
    pruefe(pz(seite, "[z.tanz.sequenzen.map((s) => s.name), z.tanz.videos.length]") == [["Lied 1", "Lied 2", "Hebung", "Teil 4"], 2],
           "„Ersetzen“: eigene Teile und Videos bleiben")
    # Teil löschen fragt erst nach (wie beim Foto)
    reiter(seite, "teile")
    seite.locator(".pr-kachel-ort", has_text="Teil 4").locator("[data-pr=aendern]").tap()
    seite.locator("#pr-ueber [data-pr=loeschen]").tap()
    pruefe(seite.locator("#pr-blatt").is_visible() and "Teil löschen?" in seite.locator("#pr-blatt").inner_text()
           and pz(seite, "z.tanz.sequenzen.length") == 4, "Teil löschen: Rückfrage, noch nichts gelöscht")
    seite.locator("#pr-blatt .pr-menue [data-pr=blatt-zu]").tap()
    pruefe(seite.locator("#pr-blatt").is_hidden() and seite.locator("#pr-ueber").is_visible() and pz(seite, "z.tanz.sequenzen.length") == 4,
           "Abbrechen: Teil bleibt, „Teil ändern“ noch offen")
    seite.locator("#pr-ueber [data-pr=loeschen]").tap()
    seite.locator("[data-pr=loeschen-ja]").tap()
    pwarte(seite, "z.tanz.sequenzen.length === 3")
    seite.evaluate(f"{PR}.gespeichert()")
    pruefe(seite.locator("#pr-ueber").is_hidden() and seite.locator("[data-seq]", has_text="Teil 4").count() == 0,
           "„Löschen“ bestätigt: Teil weg (Liste und Taste), Fenster zu")
    seite.reload()
    seite.wait_for_function(f"window.tanzapp && window.tanzapp.bereit && {PR}.z.tanz")
    pruefe(pz(seite, "z.tanz.sequenzen.map((s) => s.name)") == ["Lied 1", "Lied 2", "Hebung"], "gelöschter Teil bleibt nach dem Neuladen weg")
    zur_liste(seite)
    pruefe("probe-offen" not in seite.evaluate("document.documentElement.className"), "zurück in der Übersicht: Seitenhintergrund wieder normal")
    pruefe(not fehler, "keine Seitenfehler (Tanzansicht)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))

    # Nächste Probe (neuer Tab = neue Sitzung): wieder alle da
    seite2 = kontext.new_page()
    seite2.goto(basis + "/")
    seite2.wait_for_function("window.tanzapp && window.tanzapp.bereit && window.tanzapp.z.listeFertig")
    seite2.get_by_role("button", name="Beispieltanz öffnen").tap()
    seite2.wait_for_selector("#probe", state="visible")
    pruefe(seite2.locator("#pr-fokus").inner_text().strip() == "Alle", "nächste Probe beginnt wieder mit allen")
    kontext.close()


# Spielt dreimal „Nochmal“ und misst je Bild die angezeigte Stelle. Wie am Handy: Der Ton kommt erst nach `still` ms, und
# audio.currentTime springt in Stufen.
RUHIG_LAUFEN = """async (still) => {
  const P = window.tanzapp.probe, a = document.getElementById('pr-audio');
  if (still) { // wie am iPhone: Der Ton kommt erst nach `still` ms, die Zeit springt in Stufen
    const g = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime'); let ab = 0, t0 = 0;
    a.play = function () { ab = performance.now(); t0 = g.get.call(a); return HTMLMediaElement.prototype.play.call(a); };
    Object.defineProperty(a, 'currentTime', { configurable: true, set(v) { g.set.call(a, v); }, get() {
      const t = g.get.call(a); if (a.paused) return t; return Math.max(t0, t0 + Math.floor((t - t0 - still / 1000) / 0.05) * 0.05); } });
  }
  const aus = [];
  for (let k = 0; k < 3; k++) {
    document.querySelector('.pr-nochmal').click();
    const w = []; const s = performance.now();
    while (performance.now() - s < 2500) { const u = await new Promise(requestAnimationFrame); w.push([u - s, P.position(), a.currentTime]); }
    let zurueck = 0, max = 0, sprung = 0;
    for (let i = 1; i < w.length; i++) { const d = w[i][1] - w[i-1][1], dt = (w[i][0] - w[i-1][0]) / 1000; if (d < -0.0005 && i > 3) zurueck++, max = Math.max(max, -d); if (i > 3) sprung = Math.max(sprung, d - dt); }
    aus.push({ bilder: w.length, zurueck, maxZurueckMs: Math.round(max * 1000), sprungVorMs: Math.round(sprung * 1000), endeAbw: Math.round((w.at(-1)[1] - w.at(-1)[2]) * 1000) });
  }
  return aus;
}"""


def lz(seite, ausdruck):
    """Wert aus dem Schnittplatz (js/lieder.js)."""
    return seite.evaluate(f"(() => {{ const L = window.tanzapp.lieder, z = L.z; return {ausdruck}; }})()")


def lied_datei(name, sekunden, saat):
    pfad = os.path.join(TMP, name)
    with open(pfad, "wb") as f:
        f.write(musik_zufall(sekunden, saat))
    return pfad


def ton_vergleich(seite, stellen):
    """Vergleicht die Musik des offenen Tanzes mit den Liedern: [(Stelle, Datei-Name im Fenster, Stelle im Lied)] → größter Unterschied."""
    return seite.evaluate("""async (stellen) => {
      const lesen = async (b) => (await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await b.arrayBuffer())).getChannelData(0);
      const mix = await lesen(window.tanzapp.probe.z.musikBlob), aus = [];
      for (const [t, name, s] of stellen) {
        const x = await lesen(window.lieder_test[name]); let m = 0, laut = 0;
        for (let i = 0; i < 4410; i++) { const a = mix[Math.round(t * 44100) + i] || 0, b = x[Math.round(s * 44100) + i] || 0; m = Math.max(m, Math.abs(a - b)); laut = Math.max(laut, Math.abs(b)); }
        aus.push(laut > 0.01 ? m : 9);
      }
      return Math.max(...aus); }""", stellen)


def lieder(browser, basis):
    """Musik aus mehreren Liedern, auch am Handy (Nutzer 22.12.2026)."""
    print("Reihe: Lieder und fertiger Schnitt")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True, device_scale_factor=2)
    pfad = beispiel_tanz()
    inhalt = json.load(open(pfad, encoding="utf-8"))
    inhalt["musik"] = None
    inhalt["tanz"]["musik"] = None
    inhalt["tanz"]["sequenzen"] = inhalt["tanz"]["lieder"] = []
    for a in inhalt["tanz"]["aufstellungen"]:
        a["name"] = ""
    inhalt["tanz"]["aufstellungen"] = inhalt["tanz"]["aufstellungen"][:3]
    for a, t in zip(inhalt["tanz"]["aufstellungen"], (0, 12, 34)):
        a["zeit"] = t
    pfad = os.path.join(TMP, "ohne-musik.tanz-mit-mir.json")
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    importieren(seite, pfad)
    if seite.locator("#probe").is_hidden():
        seite.evaluate("location.reload()")
    seite.locator("#probe").wait_for()

    # Ohne Musik führt Abspielen zum Hinzufügen
    pruefe(seite.locator("#lieder").is_hidden(), "das Fenster „Musik“ ist zu, solange man es nicht öffnet")
    seite.locator("[data-pr=spielen]").tap()
    seite.locator("#li-leer").wait_for()
    pruefe(seite.locator("#li-uebernehmen").is_disabled() and seite.locator("#li-schnitt").is_hidden(), "Handy, Tanz ohne Musik: Abspielen öffnet „Musik“")
    foto(seite, "lieder-leer")
    a, b, c = lied_datei("Einmarsch.wav", 30, 11), lied_datei("Hit.wav", 40, 12), lied_datei("Finale.wav", 25, 13)
    seite.set_input_files("#li-datei", [a, b])
    seite.wait_for_function("window.tanzapp.lieder.z.stuecke.length === 2 && !window.tanzapp.lieder.z.wartet")
    seite.evaluate("window.lieder_test = Object.fromEntries([...window.tanzapp.lieder.z.neu.values()].map((f) => [f.name, f]))")
    pruefe("1:10" in seite.locator("#li-summe").inner_text() and seite.locator(".li-lied").count() == 2 and seite.locator("#li-streifen button").count() == 2, "zwei Lieder auf einmal hinzugefügt, zusammen 1:10")
    pruefe(seite.locator(".offen .li-titel b").inner_text() == "Hit", "das zuletzt hinzugefügte ist aufgeklappt")
    pruefe(seite.evaluate("document.documentElement.scrollWidth <= innerWidth && document.getElementById('lieder').scrollWidth <= innerWidth"), "nichts ragt seitlich hinaus")

    # Kürzen: Rand ziehen, fein nachstellen
    r = rechteck(seite, ".offen canvas")
    y = r["o"] + r["h"] / 2
    x = lambda t: r["l"] + 12 + t / 40 * (r["b"] - 24)
    seite.mouse.move(x(0) + 3, y)
    seite.mouse.down()
    seite.mouse.move(x(10) + 3, y, steps=5)
    seite.mouse.up()
    von = lz(seite, "z.stuecke[1].von")
    pruefe(abs(von - 10) < 0.3, f"Anfang mit dem Finger auf 10 s gezogen ({von})")
    foto(seite, "lieder-offen")
    n = round((10 - von) * 10)
    for _ in range(abs(n)):
        seite.locator(f".offen [data-li=ruecken][data-rand=von][data-d='{0.1 if n > 0 else -0.1}']").tap()
    seite.locator(".offen [data-li=ruecken][data-rand=bis][data-d='-1']").tap()
    von, bis = lz(seite, "[z.stuecke[1].von, z.stuecke[1].bis]")
    pruefe(abs(von - 10) < 0.06 and abs(bis - 39) < 0.01, f"fein nachgestellt: {von} bis {bis}")
    # Anhören: Anfang, dann hält es von selbst an
    seite.locator(".offen [data-li=rand-hoeren][data-rand=bis]").tap()
    seite.wait_for_function("window.tanzapp.lieder.z.hoert && document.getElementById('li-audio').currentTime > 35.2")
    seite.wait_for_function("!window.tanzapp.lieder.z.hoert && document.getElementById('li-audio').paused")
    pruefe(abs(lz(seite, "L.stelle()") - 39) < 0.2, "„Hören“ am Ende spielt die letzten Sekunden und hält am Schnitt")
    seite.locator("#li-name").fill("Hit gekürzt")
    lz(seite, "z.stuecke[1].von = 10")
    seite.locator("#li-uebernehmen").tap()
    seite.wait_for_function(f"!document.getElementById('lieder').open && {PR}.z.tanz && {PR}.z.tanz.stuecke.length === 2 && {PR}.z.musikBlob")
    stand = pz(seite, "[z.tanz.musik.dauer, z.tanz.aufstellungen.map((a) => a.zeit), z.tanz.sequenzen.map((s) => [s.name, s.von, s.bis])]")
    pruefe(abs(stand[0] - 59) < 0.01 and stand[1] == [0, 12, 34], f"übernommen: 59 s Musik, die Aufstellungen bleiben ({stand[1]})")
    pruefe(stand[2] == [["Einmarsch", 0, 30], ["Hit gekürzt", 30, 59]], f"jedes Lied ist auch ein Teil {stand[2]}")
    d = ton_vergleich(seite, [[5, "Einmarsch.wav", 5], [29.5, "Einmarsch.wav", 29.5], [30.5, "Hit.wav", 10.5], [58, "Hit.wav", 38]])
    pruefe(d < 0.01, f"die Musik klingt an jeder Stelle wie das richtige Lied (Unterschied {d:.4f})")
    seite.locator("[data-pr=spielen]").tap()
    pwarte(seite, "z.phase === 'spielt' && document.getElementById('pr-audio').currentTime > 0.3")
    seite.locator("[data-pr=spielen]").tap()
    pruefe(True, "und spielt")

    # Neues Lied nach vorn: Aufstellungen und Teile wandern mit
    seite.locator("[data-pr=menue]").tap()
    seite.locator("[data-pr=lieder]").tap()
    seite.set_input_files("#li-datei", c)
    seite.wait_for_function("window.tanzapp.lieder.z.stuecke.length === 3 && !window.tanzapp.lieder.z.wartet")
    for _ in range(2):
        seite.locator(".offen [data-li=hoch]").tap()
    seite.locator(".offen [data-li=oeffnen]").tap()
    foto(seite, "lieder-drei")
    seite.locator("#li-uebernehmen").tap()
    seite.wait_for_function(f"!document.getElementById('lieder').open && {PR}.z.tanz && {PR}.z.tanz.stuecke.length === 3")
    stand = pz(seite, "[z.tanz.musik.dauer, z.tanz.aufstellungen.map((a) => a.zeit), M_(z)]".replace("M_(z)", "z.tanz.sequenzen.map((s) => [s.name, s.von]).sort((a, b) => a[1] - b[1])"))
    pruefe(abs(stand[0] - 84) < 0.01 and stand[1] == [25, 37, 59] and stand[2] == [["Finale", 0], ["Einmarsch", 25], ["Hit gekürzt", 55]], f"„Finale“ nach vorn sortiert: alles rückt mit ({stand[1:]})")

    # Als Datei sichern und auf einem anderen Gerät öffnen: Lieder bleiben einzeln, die Musik ist dieselbe
    datei = os.path.join(TMP, "lieder.tanz-mit-mir.json")
    text = seite.evaluate("""async () => { const P = window.tanzapp.probe; const D = await import(new URL('js/datei.js', location.href)); return (await D.tanzZuDatei(P.z.tanz, P.z.musikBlob, { fotos: true })).text(); }""")
    open(datei, "w", encoding="utf-8").write(text)
    j = json.loads(text)
    pruefe(j["musik"] is None and len(j["stuecke"]) == 3 and j["version"] == 2, "Tanzdatei: die drei Lieder statt der großen zusammengesetzten Musik")
    k2, s2 = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    importieren(s2, datei)
    if s2.locator("#probe").is_hidden():
        s2.locator("#tanz").wait_for()
    s2.wait_for_function(f"({PR}.z.tanz || window.tanzapp.z.tanz)")
    gleich = s2.evaluate("""async () => { const w = window.tanzapp, z = w.probe.z.tanz ? w.probe.z : w.z; return [z.musikBlob.size, z.tanz.stuecke.length, z.tanz.musik.dauer]; }""")
    pruefe(gleich == [seite.evaluate(f"{PR}.z.musikBlob.size"), 3, stand[0]], f"anderes Gerät: Musik wieder zusammengesetzt {gleich}")
    # „Zum Üben“: kein Weg zum Schnittplatz, Musik trotzdem da
    j["tanz"]["nurAnsehen"] = True
    j["tanz"]["id"] = "nur-ueben"
    json.dump(j, open(datei, "w", encoding="utf-8"))
    s2.evaluate("location.hash = ''")
    s2.reload()
    s2.wait_for_function("window.tanzapp && window.tanzapp.bereit")
    importieren(s2, datei)
    s2.wait_for_function(f"{PR}.z.tanz && {PR}.z.tanz.id === 'nur-ueben' && {PR}.z.musikBlob")
    s2.locator("[data-pr=menue]").click()
    pruefe(s2.locator("[data-pr=lieder]").count() == 0 and abs(pz(s2, "z.tanz.musik.dauer") - 84) < 0.01, "zum Üben: Musik da, Lieder nicht änderbar")
    k2.close()

    # Lied entfernen: fragt nach dem, was darin lag
    seite.locator("[data-pr=menue]").tap()
    seite.locator("[data-pr=lieder]").tap()
    seite.locator(".li-lied").nth(1).locator("[data-li=oeffnen]").tap()
    seite.locator("[data-li=entfernen]").tap()
    seite.locator("#li-uebernehmen").tap()
    text = seite.locator("#li-frage-inhalt").inner_text()
    pruefe("Aufstellung 1, Aufstellung 2" in text and "Aufstellung 3" not in text, "Lied mit zwei Aufstellungen entfernt: fragt, was damit passieren soll")
    foto(seite, "lieder-frage")
    seite.locator("[data-li=antwort]", has_text="Zurück").tap()
    pruefe(pz(seite, "z.tanz.stuecke.length") == 3 and seite.locator("#li-frage").is_hidden(), "„Zurück“ ändert nichts")
    seite.locator("#li-uebernehmen").tap()
    seite.locator("[data-li=antwort]", has_text="Löschen").tap()
    seite.wait_for_function(f"!document.getElementById('lieder').open && {PR}.z.tanz && {PR}.z.tanz.stuecke.length === 2")
    pruefe(pz(seite, "z.tanz.aufstellungen.map((a) => a.zeit)") == [29], "die dritte Aufstellung ist mitgewandert (4 s ins Lied „Hit“)")
    schluessel = """new Promise((r) => { const q = indexedDB.open('wostehich'); q.onsuccess = () => { const a = q.result.transaction('musik').objectStore('musik').getAllKeys(); a.onsuccess = () => { q.result.close(); r(a.result.filter((k) => k.startsWith('stueck-')).length); }; }; })"""
    seite.wait_for_function(f"{schluessel}.then((n) => n === 2)")
    pruefe(True, "das entfernte Lied belegt keinen Platz mehr")

    # Quer und auf dem kleinen Handy bleibt Platz für die Lieder, nichts ragt hinaus
    for b_, h_, min_ in ((844, 390, 340), (667, 375, 320), (320, 568, 280), (1024, 768, 480)):
        seite.set_viewport_size({"width": b_, "height": h_})
        seite.locator("[data-pr=menue]").tap()
        seite.locator("[data-pr=lieder]").tap()
        seite.locator(".li-lied [data-li=oeffnen]").first.tap()
        hoehe = seite.evaluate("""(() => { const d = document.getElementById('lieder'), l = document.getElementById('li-liste');
          const raus = [...d.querySelectorAll('button, input[type=text]')].filter((e) => e.offsetParent && (e.scrollWidth > e.clientWidth + 1 && !e.closest('.li-streifen, .li-name') || e.getBoundingClientRect().right > innerWidth + 0.5));
          return raus.length ? raus.map((e) => `${e.textContent || e.className} ${e.clientWidth}/${e.scrollWidth} bis ${Math.round(e.getBoundingClientRect().right)}`).join('|') : l.clientHeight; })()""")
        pruefe(isinstance(hoehe, int) and hoehe >= min_, f"{b_}×{h_}: {hoehe} px für die Lieder, alle Knöpfe ganz zu lesen")
        seite.locator("[data-li=abbrechen]").tap()
    seite.set_viewport_size({"width": 390, "height": 844})

    # Abbrechen fragt nach
    seite.locator("[data-pr=menue]").tap()
    seite.locator("[data-pr=lieder]").tap()
    seite.locator("[data-li=runter]").first.tap()
    seite.locator("[data-li=abbrechen]").tap()
    seite.locator("[data-li=antwort]", has_text="Verwerfen").tap()
    seite.wait_for_function("!document.getElementById('lieder').open")
    pruefe(pz(seite, "z.tanz.stuecke.map((s) => s.name)") == ["Finale", "Hit gekürzt"], "Abbrechen: nach Rückfrage bleibt alles, wie es war")

    # Fertiger Schnitt: beide Lieder in anderer Reihenfolge, davor 3 s Ansage
    neu = os.path.join(TMP, "Fertig.wav")
    werte = zufall_toene(3, 99) + zufall_toene(40, 12)[10 * 22050:39 * 22050] + zufall_toene(25, 13)
    with open(neu, "wb") as f:
        f.write(_wav([w * 0.7 for w in werte], 22050))
    seite.locator("[data-pr=menue]").tap()
    seite.locator("[data-pr=lieder]").tap()
    seite.set_input_files("#li-schnitt-datei", neu)
    seite.locator("#li-sichern").wait_for(timeout=40000)
    foto(seite, "lieder-schnitt")
    seite.locator("[data-li=antwort]").last.tap()
    seite.wait_for_function(f"!document.getElementById('lieder').open && {PR}.z.tanz && {PR}.z.tanz.musik.name === 'Fertig.wav'")
    stand = pz(seite, "[z.tanz.stuecke.length, z.tanz.aufstellungen.map((a) => a.zeit), z.tanz.sequenzen.map((s) => [s.name, s.von, s.bis])]")
    teile_ = {n: (v, b) for n, v, b in stand[2]}
    pruefe(stand[0] == 0 and abs(stand[1][0] - 7) < 0.1, f"fertiger Schnitt: Aufstellung von 0:29 nach 0:07 gewandert ({stand[1]})")
    pruefe(abs(teile_["Hit gekürzt"][0] - 3) < 1 and abs(teile_["Finale"][0] - 32) < 1 and abs(teile_["Finale"][1] - 57) < 1, f"und die Teile auch {teile_}")
    taenze = seite.evaluate("""new Promise((r) => { const q = indexedDB.open('wostehich'); q.onsuccess = () => { const a = q.result.transaction('taenze').objectStore('taenze').getAll(); a.onsuccess = () => { q.result.close(); r(a.result.map((t) => [t.name, (t.stuecke || []).length])); }; }; })""")
    pruefe(sorted(taenze) == [["Beispieltanz", 0], ["Beispieltanz (vor dem Schnitt)", 2]], f"der bisherige Stand ist als eigener Tanz da, mit seinen Liedern {taenze}")
    pruefe(seite.evaluate(f"{schluessel}") == 2, "dessen Lieder sind nicht mitgelöscht")
    # Eine ganz andere Musik: sagt es, statt falsch zuzuordnen
    seite.locator("[data-pr=menue]").tap()
    seite.locator("[data-pr=lieder]").tap()
    seite.set_input_files("#li-schnitt-datei", lied_datei("Fremd.wav", 45, 77))
    seite.locator("#li-sichern").wait_for(timeout=40000)
    pruefe("Kaum etwas wiedergefunden" in seite.locator("#li-frage-inhalt").inner_text(), "fremde Musik: „Kaum etwas wiedergefunden“")
    seite.locator("[data-li=antwort]", has_text="Abbrechen").tap()
    seite.locator("[data-li=abbrechen]").tap()
    pruefe(pz(seite, "z.tanz.musik.name") == "Fertig.wav", "abgebrochen: Musik unverändert")
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


def rueckgaengig_weit(browser, basis):
    """Rückgängig im Vorbereiten auch nach „Ansehen“ und nach Änderungen an der Musik (Prüfung 23.12.2026, Befund 6)."""
    print("Reihe: Rückgängig über Ansehen und Musik hinweg")
    fehler, wahl = [], []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    seite.on("filechooser", lambda w: w.set_files(wahl.pop()))
    SCHLUESSEL = "(async () => { const S = await import('./js/speicher.js'); const d = await new Promise((ok) => { const r = indexedDB.open('wostehich'); r.onsuccess = () => ok(r.result); }); const k = await new Promise((ok) => { const r = d.transaction('musik').objectStore('musik').getAllKeys(); r.onsuccess = () => ok(r.result.map(String)); }); d.close(); return [k, await S.videoIds()]; })()"
    LAGE = "[z.tanz.aufstellungen.map((a) => a.zeit), z.tanz.sequenzen.map((t) => [t.name, t.von, t.bis]), (z.tanz.stuecke || []).length]"
    ton = lambda: seite.evaluate("""(async () => { const b = window.tanzapp.z.musikBlob, d = new Uint8Array(await b.arrayBuffer()); let h = 0; for (let i = 0; i < d.length; i += 97) h = (h * 31 + d[i]) >>> 0;
        const S = await import('./js/speicher.js'), g = await S.musikLaden(window.tanzapp.z.tanz.id); return [d.length, h, g.size]; })()""")
    knopf = lambda: seite.locator("#rueckgaengig")

    def umbenennen(name):
        seite.locator("[data-aktion=zur-liste]").wait_for()
        seite.evaluate("document.activeElement && document.activeElement.blur()")
        seite.get_by_role("button", name="Datei", exact=True).click()
        dialog_knopf(seite, "Umbenennen")
        namen_eingeben(seite, name)
        warte(seite, f"z.tanz.name === '{name}'")

    def ansehen():
        seite.locator("#modus [data-modus=ansicht], #modus [data-aktion=ansehen]").first.click()
        pwarte(seite, "z.offen && !z.laedt")

    importieren(seite, beispiel_tanz(), vorbereiten=True)
    pruefe(knopf().is_disabled(), "frisch geöffnet: nichts rückgängig zu machen")
    umbenennen("Eins")
    ansehen()
    zum_vorbereiten(seite)
    pruefe(zw(seite, "z.undo.length") == 1 and knopf().is_enabled(), "nur angesehen: „Rückgängig“ kennt die Änderung noch, kein Schritt zu viel")
    knopf().click()
    warte(seite, "z.tanz.name === 'Beispieltanz'")
    ansehen()
    zum_vorbereiten(seite)
    seite.locator("#wiederholen").click()
    warte(seite, "z.tanz.name === 'Eins'")
    pruefe(True, "Rückgängig vor und Wiederholen nach „Ansehen“ gehen")

    # In „Ansehen“ ein Video hinzufügen und wieder entfernen: je ein Schritt, die Datei kommt mit zurück
    seite.get_by_role("tab", name="Videos").click()
    seite.set_input_files("#video-neu", testvideo(browser, dauer=5))
    warte(seite, "z.videoAbgleich && z.tanz.videos.length === 1")
    seite.locator("[data-aktion=video-abgleich-ende]").click()
    seite.wait_for_function(f"{SCHLUESSEL}.then((x) => x[1].length === 1)")
    ansehen()
    seite.locator("[data-pr=menue]").click()
    seite.locator("[data-pr=videos]").click()
    seite.locator("[data-pr=video-entfernen]").click()
    seite.locator("[data-pr=video-entfernen-ja]").click()
    pwarte(seite, "z.tanz.videos.length === 0")
    zum_vorbereiten(seite)
    warte(seite, "z.tanz.videos.length === 0")
    knopf().click()
    warte(seite, "z.tanz.videos.length === 1")
    pruefe("Änderungen aus „Ansehen“" in seite.locator("#meldung").inner_text(), "Meldung nennt „Änderungen aus Ansehen“")
    pruefe(len(seite.evaluate(SCHLUESSEL)[1]) == 1, "in „Ansehen“ entferntes Video ist samt Datei wieder da")

    # Musik: erst austauschen (eine Datei), dann ein zweites Lied dahinter
    a_lage, a_ton = zw(seite, LAGE), ton()

    def musik_auf():
        seite.get_by_role("tab", name="Musik").click()
        seite.locator("[data-aktion=lieder]").first.click()
        seite.locator("#li-summe").wait_for()

    def uebernehmen(bedingung):
        seite.locator("#li-uebernehmen").click()
        seite.wait_for_function(f"!document.getElementById('lieder').open && document.getElementById('lade').hidden && (({{ tanz, musikBlob }}) => musikBlob && {bedingung})(window.tanzapp.z)")

    musik_auf()
    wahl.append(lied_datei("Weit A.wav", 45, 31))
    seite.locator(".offen [data-li=tauschen]").click()
    seite.wait_for_function("(() => { const L = window.tanzapp.lieder.z; return !L.wartet && L.stuecke.some((s) => s.name === 'Weit A'); })()")
    uebernehmen("Math.abs(tanz.musik.dauer - 45) < 0.1")
    b_lage, b_ton = zw(seite, LAGE), ton()
    musik_auf()
    wahl.append(lied_datei("Weit B.wav", 12, 32))
    seite.locator("[data-li=hinzu]").click()
    seite.wait_for_function("window.tanzapp.lieder.z.stuecke.length === 2 && !window.tanzapp.lieder.z.wartet")
    uebernehmen("tanz.stuecke.length === 2")
    c_lage, c_ton = zw(seite, LAGE), ton()
    pruefe(len({a_ton[1], b_ton[1], c_ton[1]}) == 3, "drei verschiedene Fassungen der Musik")
    umbenennen("Zwei")
    foto(seite, "rueckgaengig-weit")

    def schritt(k, bedingung):
        k.click()
        seite.wait_for_function(f"document.getElementById('lade').hidden && (({{ tanz, holtMusik }}) => !holtMusik && {bedingung})(window.tanzapp.z)")

    schritt(knopf(), "tanz.name === 'Eins'")
    schritt(knopf(), "Math.abs(tanz.musik.dauer - 45) < 0.1")
    pruefe("Änderung an der Musik" in seite.locator("#meldung").inner_text(), "Meldung nennt „Änderung an der Musik“")
    pruefe(zw(seite, LAGE) == b_lage and ton() == b_ton, "zweites Lied zurückgenommen: Musik, Aufstellungen und Teile wie vorher")
    schritt(knopf(), "Math.abs(tanz.musik.dauer - 45) > 1")
    pruefe(zw(seite, LAGE) == a_lage and ton() == a_ton, "Austausch zurückgenommen: die erste Musik ist wieder da")
    seite.locator("#spielen").click()
    warte(seite, "z.spielt && z.zeit > 0.3")
    seite.locator("#spielen").click()
    pruefe(True, "zurückgeholte Musik spielt")
    wieder = seite.locator("#wiederholen")
    schritt(wieder, "Math.abs(tanz.musik.dauer - 45) < 0.1")
    schritt(wieder, "tanz.stuecke.length === 2")
    pruefe(zw(seite, LAGE) == c_lage and ton() == c_ton, "Wiederholen: beide Musikänderungen sind wieder drin")
    pruefe(seite.evaluate("(async () => { const S = await import('./js/speicher.js'); for (const s of window.tanzapp.z.tanz.stuecke) if (!(await S.musikLaden(s.datei))) return false; return true; })()"), "die einzelnen Lieder sind noch da")
    schritt(knopf(), "Math.abs(tanz.musik.dauer - 45) < 0.1")

    # Neu laden zeigt den zurückgenommenen Stand; danach bleibt nichts Aufgehobenes liegen
    seite.locator("[data-aktion=zur-liste]").click()
    warte(seite, "z.listeFertig")
    seite.wait_for_function(f"{SCHLUESSEL}.then((x) => !x[0].some((k) => k.startsWith('alt-') || k.startsWith('stueck-')))")
    pruefe(len(seite.evaluate(SCHLUESSEL)[1]) == 1, "Tanz verlassen: aufgehobene Musik ist weg, das zurückgeholte Video bleibt")
    seite.reload()
    seite.wait_for_function("window.tanzapp && window.tanzapp.bereit")
    seite.get_by_role("button", name="Eins öffnen").click()
    pwarte(seite, "z.offen && !z.laedt")
    zum_vorbereiten(seite)
    pruefe(zw(seite, LAGE) == b_lage and ton() == b_ton and knopf().is_disabled(), "nach dem Neuladen: zurückgenommener Stand, Verlauf leer")

    # Musik ganz entfernen und zurückholen
    musik_auf()
    seite.locator(".offen [data-li=entfernen]").click()
    seite.wait_for_function("window.tanzapp.lieder.z.stuecke.length === 0")
    seite.locator("#li-uebernehmen").click()
    seite.locator("[data-li=antwort]", has_text="Entfernen").click()
    seite.wait_for_function("!document.getElementById('lieder').open && document.getElementById('lade').hidden && !window.tanzapp.z.musikBlob")
    schritt(knopf(), "tanz.musik")
    pruefe(zw(seite, LAGE) == b_lage and ton() == b_ton, "ganz entfernte Musik kommt zurück")
    schritt(seite.locator("#wiederholen"), "!tanz.musik")
    pruefe(zw(seite, "!z.musikBlob"), "Wiederholen: wieder ohne Musik")
    schritt(knopf(), "tanz.musik")
    pruefe(ton() == b_ton, "und noch einmal zurück")

    # Zurückgenommener Stand mit zwei Liedern, dann wieder andere Musik: Die einzelnen Lieder bleiben auch dann erhalten
    musik_auf()
    wahl.append(lied_datei("Weit C.wav", 9, 33))
    seite.locator("[data-li=hinzu]").click()
    seite.wait_for_function("window.tanzapp.lieder.z.stuecke.length === 2 && !window.tanzapp.lieder.z.wartet")
    uebernehmen("tanz.stuecke.length === 2")
    zwei = ton()
    seite.locator("[data-aktion=zur-liste]").click()  # neuer Verlauf: Kein Schritt kennt die Lieder außer dem jetzigen
    warte(seite, "z.listeFertig")
    seite.get_by_role("button", name="Eins öffnen").click()
    pwarte(seite, "z.offen && !z.laedt")
    zum_vorbereiten(seite)

    def alles_weg():
        musik_auf()
        for rest in (1, 0):
            if not seite.locator("[data-li=entfernen]").count():
                seite.locator(".li-lied [data-li=oeffnen]").first.click()
            seite.locator("[data-li=entfernen]").first.click()
            seite.wait_for_function(f"window.tanzapp.lieder.z.stuecke.length === {rest}")
        seite.locator("#li-uebernehmen").click()
        seite.locator("[data-li=antwort]", has_text="Entfernen").click()
        seite.wait_for_function("!document.getElementById('lieder').open && document.getElementById('lade').hidden && !window.tanzapp.z.musikBlob")

    for _ in range(2):
        alles_weg()
        schritt(knopf(), "tanz.musik")
    seite.wait_for_function("(async () => { const S = await import('./js/speicher.js'); await S.musikAufraeumen(); return true; })()")
    pruefe(ton() == zwei and zw(seite, "z.tanz.stuecke.length") == 2, "zweimal geändert und zurückgenommen: beide Lieder sind einzeln noch da")
    pruefe(not fehler, f"keine Seitenfehler {fehler[:3]}")
    kontext.close()


def lied_austauschen(browser, basis):
    """Lied austauschen (Nutzer 23.12.2026): Aufstellungen, Teile und Videos behalten ihre Zeiten."""
    print("Reihe: Lied austauschen")
    fehler, wahl = [], []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True, device_scale_factor=2)
    seite.on("filechooser", lambda w: w.set_files(wahl.pop()))
    importieren(seite, beispiel_tanz())
    pwarte(seite, "z.tanz && z.musikBlob")
    LAGE = "[z.tanz.aufstellungen.map((a) => a.zeit), z.tanz.sequenzen.map((s) => [s.name, s.von, s.bis]), (z.tanz.videos || []).map((v) => v.start)]"

    def auf():
        seite.locator("[data-pr=menue]").tap()
        seite.locator("[data-pr=lieder]").tap()
        seite.locator("#li-summe").wait_for()

    def tauschen(datei):
        wahl.append(datei)
        name = os.path.splitext(os.path.basename(datei))[0]
        seite.locator(".offen [data-li=tauschen]").tap()
        seite.wait_for_function("(n) => { const L = window.tanzapp.lieder.z; return !L.wartet && L.stuecke.some((s) => s.name === n); }", arg=name)

    def uebernommen(bedingung):
        seite.wait_for_function(f"!document.getElementById('lieder').open && {PR}.z.tanz && {PR}.z.musikBlob && (({{ tanz }}) => {bedingung})({PR}.z)")

    # Eine einzige Musik, längere Datei: nichts verschiebt sich
    vorher = pz(seite, LAGE)
    pruefe(len(vorher[0]) >= 2 and max(vorher[0]) > 0 and len(vorher[1]) >= 1, f"Ausgangslage: Aufstellungen bei {vorher[0]}, Teile {vorher[1]}")
    auf()
    tauschen(lied_datei("Tausch A.wav", 45, 21))
    klein = seite.locator(".offen .li-titel small").inner_text()
    pruefe(klein == "0:45, vorher 0:30", f"unter dem Namen steht die neue und die bisherige Länge ({klein})")
    foto(seite, "lied-austauschen")
    for b_, h_ in ((320, 568), (844, 390), (1280, 800), (390, 844)):
        seite.set_viewport_size({"width": b_, "height": h_})
        raus = seite.evaluate("""[...document.querySelectorAll('#lieder button')].filter((e) => e.offsetParent && !e.closest('.li-streifen, .li-name') && (e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > innerWidth + 0.5)).map((e) => e.textContent)""")
        pruefe(raus == [], f"{b_}×{h_}: alle Knöpfe ganz zu lesen {raus}")
        if b_ in (320, 1280):
            foto(seite, f"lied-austauschen-{b_}")
    seite.locator("#li-uebernehmen").tap()
    uebernommen("Math.abs(tanz.musik.dauer - 45) < 0.1")
    nachher = pz(seite, LAGE)
    pruefe(nachher[0] == vorher[0] and nachher[2] == vorher[2], f"längeres Lied: Aufstellungen und Videos bei denselben Sekunden ({nachher[0]}, {nachher[2]})")
    pruefe(all(t in nachher[1] for t in vorher[1] if t[2] < 29.9) and len(nachher[1]) == len(vorher[1]), f"kein Teil fällt weg {nachher[1]}")

    # Zweites Lied dahinter, dann das erste gegen ein kürzeres: das zweite rückt vor, Verlorenes wird vorher genannt
    auf()
    zweites, lang = lied_datei("Zweites.wav", 20, 22), lied_datei("Tausch C.wav", 33, 24)  # nur einmal schreiben: Die App hat sie offen
    wahl.append(zweites)
    seite.locator("[data-li=hinzu]").tap()
    seite.wait_for_function("window.tanzapp.lieder.z.stuecke.length === 2 && !window.tanzapp.lieder.z.wartet")
    seite.locator("#li-uebernehmen").tap()
    uebernommen("tanz.stuecke.length === 2")
    spaet = pz(seite, "Math.max(...z.tanz.aufstellungen.map((a) => a.zeit))")
    kurz = max(2, int(spaet) - 1)
    auf()
    seite.locator(".li-lied [data-li=oeffnen]").first.tap()
    tauschen(lied_datei("Tausch B.wav", kurz, 23))
    seite.locator("#li-uebernehmen").tap()
    seite.locator("[data-li=antwort]", has_text="Behalten").wait_for()
    pruefe("Aufstellung" in seite.locator("#li-frage-inhalt").inner_text(), f"kürzeres Lied ({kurz} s): fragt, was mit der Aufstellung bei {spaet} s passiert")
    seite.locator("[data-li=antwort]", has_text="Zurück").tap()
    # Doch lieber ein ausreichend langes: keine Frage mehr
    tauschen(lang)
    seite.locator("#li-uebernehmen").tap()
    uebernommen("Math.abs(tanz.musik.dauer - 53) < 0.1")
    stand = pz(seite, LAGE)
    pruefe(stand[0] == vorher[0], f"zweiter Versuch mit langem Lied: ohne Nachfrage, alle Zeiten wieder da ({stand[0]})")
    pruefe(["Zweites", 33, 53] in stand[1], "das zweite Lied beginnt jetzt bei 0:33, sein Teil auch")
    pruefe(pz(seite, "z.tanz.stuecke.every((s) => !('tausch' in s) && !('aus' in s))"), "im Tanz bleiben keine Hilfsangaben zurück")
    seite.evaluate("""(l) => { window.lieder_test = Object.fromEntries(l.map(([n, b]) => [n, new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))])])); }""",
                   [[os.path.basename(x), base64.b64encode(open(x, "rb").read()).decode()] for x in (lang, zweites)])
    d = ton_vergleich(seite, [[5, "Tausch C.wav", 5], [32, "Tausch C.wav", 32], [40, "Zweites.wav", 7]])
    pruefe(d < 0.01, f"zu hören ist das neue Lied, danach das zweite (Unterschied {d:.4f})")

    # Keine Musikdatei: sagt es und lässt alles, wie es war
    auf()
    seite.locator(".li-lied [data-li=oeffnen]").first.tap()
    kaputt = os.path.join(TMP, "kaputt.mp3")
    open(kaputt, "wb").write(b"keine Musik")
    wahl.append(kaputt)
    seite.locator(".offen [data-li=tauschen]").tap()
    seite.locator("#li-frage-inhalt", has_text="Nicht gelesen").wait_for()
    seite.locator("[data-li=antwort]").tap()
    pruefe(seite.locator("#li-uebernehmen").is_disabled() and lz(seite, "z.stuecke[0].name") == "Tausch C", "unlesbare Datei: Meldung, das Lied bleibt")
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


def pult(browser, basis):
    """Wie am DJ-Pult (Nutzer 22.12.2026): schnell zur Stelle, von dort spielen, jederzeit wieder dorthin."""
    print("Reihe: Pult (Laufband, Startpunkt, Layout)")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 844}, device_scale_factor=2)
    importieren(seite, beispiel_tanz())
    pwarte(seite, "document.getElementById('pr-audio').readyState >= 1 && !z.laedt")
    # Versuch Version 58: Zeitmarken statt Wellenform; mit z. B. 5 s Abstand verschiebt sich das Muster um 5 / 14 * 390 px
    pruefe(pz(seite, "[z.spitzen, z.welleWartet]") == [None, False], "Tanzansicht berechnet keine Wellenform")
    gemalt = seite.evaluate("""async () => { const P = await import('./js/pult.js'), texte = [], c = document.createElement('canvas'), echt = CanvasRenderingContext2D.prototype.fillText;
      c.style.cssText = 'position:fixed;left:0;top:0;width:390px;height:120px'; document.body.append(c);
      CanvasRenderingContext2D.prototype.fillText = function (t, ...r) { texte.push(t); return echt.call(this, t, ...r); };
      const d = { tanz: { ...window.tanzapp.probe.z.tanz, aufstellungen: [] }, t: 62, start: 0, dauer: 200, spitzen: null, wartet: false, marken: true, teile: [], teilId: null, videos: [] };
      try { P.laufbandMalen(c, d); texte.push('|'); P.ueberblickMalen(c, d); } finally { CanvasRenderingContext2D.prototype.fillText = echt; c.remove(); }
      return texte.join(' '); }""")
    pruefe(gemalt == "0:50 0:55 1:00 1:05 | 0:00 0:30 1:00 1:30 2:00 2:30 3:00", f"stattdessen Zeitmarken mit Uhrzeit ({gemalt})")

    # Laufband ziehen: folgt dem Finger, Anzeige läuft mit, Loslassen setzt den Startpunkt
    ziehen(seite, "#pr-lauf", -150, loslassen=False)
    pwarte(seite, "z.zieh > 5 && document.getElementById('pr-jetzt').innerText === '0:05'")
    pruefe(musik_t(seite) == 0 and seite.locator("#pr-lage-name").inner_text() == "Aufstellung 2",
           "Laufband 150 px nach links: 5,4 s weiter, Zeit und Aufstellung laufen unter dem Finger mit")
    seite.mouse.up()
    pwarte(seite, "z.zieh === null && document.getElementById('pr-start').innerText === 'ab 0:05'")
    pruefe(abs(musik_t(seite) - 5.38) < 0.1 and abs(pz(seite, "z.start") - musik_t(seite)) < 0.02 and pz(seite, "z.phase") == "stopp"
           and seite.locator("#pr-start").inner_text() == "ab 0:05", f"Loslassen: Musik steht dort, „Nochmal ab 0:05“ ({musik_t(seite):.2f})")
    # Nochmal: spielt ab dort, auch mitten im Lauf
    seite.locator(".pr-nochmal").click()
    pwarte(seite, "z.phase === 'spielt' && document.getElementById('pr-audio').currentTime > 6.2")
    seite.locator(".pr-nochmal").click()
    pruefe(5.2 < musik_t(seite) < 5.9 and pz(seite, "z.phase") == "spielt", f"„Nochmal“ im Lauf: zurück zum Startpunkt, spielt weiter ({musik_t(seite):.2f})")
    # Ruhige Kurve nach jedem Start, auch wenn der Ton verspätet kommt (Nutzer 22.12.2026: „ruckelt“)
    for r in seite.evaluate(RUHIG_LAUFEN, 350):
        pruefe(r["bilder"] > 30 and r["zurueck"] == 0 and r["sprungVorMs"] <= 30 and abs(r["endeAbw"]) <= 80, f"Start mit verspätetem Ton: Kurve läuft ruhig an ({r})")
    seite.evaluate("(() => { const a = document.getElementById('pr-audio'); delete a.play; delete a.currentTime; })()")
    seite.locator(".pr-nochmal").click()
    # −5 / +5, während die Musik läuft: spielt dort weiter, „Nochmal“ gilt ab der neuen Stelle
    pwarte(seite, "document.getElementById('pr-audio').currentTime > 7")
    t0 = musik_t(seite)
    seite.locator("[data-pr=schritt][data-d='5']").click()
    pwarte(seite, "z.phase === 'spielt' && z.start > 11")
    neu = pz(seite, "z.start")
    pruefe(t0 + 4.9 < neu < t0 + 5.6 and seite.locator(".pr-start-hier").count() == 0, f"„+5“ im Lauf: von {t0:.1f} zu {neu:.1f}, Musik läuft weiter")
    pwarte(seite, f"document.getElementById('pr-audio').currentTime > {neu + 0.6}")
    seite.locator(".pr-nochmal").click()
    pruefe(abs(musik_t(seite) - neu) < 0.5, "„Nochmal“ springt an diese Stelle zurück")
    seite.locator("[data-pr=schritt][data-d='-5']").click()
    pwarte(seite, f"Math.abs(z.start - {neu - 5}) < 0.6 && z.phase === 'spielt'")
    pruefe(True, "„−5“: fünf Sekunden zurück")
    # Ziehen im Lauf: spielt an der neuen Stelle weiter und rastet auf die Aufstellung bei 0:09 ein
    seite.locator(".pr-spielen").click()
    pwarte(seite, "z.phase === 'stopp'")
    stelle(seite, 7)
    seite.locator(".pr-spielen").click()
    pwarte(seite, "z.phase === 'spielt'")
    t0 = musik_t(seite)
    ziehen(seite, "#pr-lauf", -round((9.15 - t0) * 390 / 14), loslassen=False)
    pruefe(pz(seite, "z.phase") == "stopp", "beim Ziehen steht die Musik")
    seite.mouse.up()
    pwarte(seite, "z.phase === 'spielt'")
    pruefe(pz(seite, "z.start") == 9, f"losgelassen nahe 0:09: rastet auf der Aufstellung ein und spielt weiter ({pz(seite, 'z.start')})")
    # Pause und Abspielen: weiter an derselben Stelle, der Startpunkt bleibt
    pwarte(seite, "document.getElementById('pr-audio').currentTime > 9.5")
    seite.locator(".pr-spielen").click()
    halt = musik_t(seite)
    seite.locator(".pr-spielen").click()
    pwarte(seite, "z.phase === 'spielt'")
    pruefe(halt - 0.1 < musik_t(seite) < halt + 0.6 and pz(seite, "z.start") == 9, "Anhalten und Abspielen: weiter wo man war, Startpunkt bleibt 0:09")
    seite.locator(".pr-spielen").click()
    # Überblick: springt unter den Finger
    ziehen(seite, "#pr-ueberblick", 0, von=0.75)
    pwarte(seite, "z.zieh === null && Math.abs(z.start - 22.5) < 0.2")
    pruefe(abs(musik_t(seite) - 22.5) < 0.2, "Überblick bei drei Vierteln antippen: 0:22")
    # Tippen im Laufband springt an die Stelle
    ziehen(seite, "#pr-lauf", 0, von=0.75)
    pwarte(seite, "Math.abs(z.start - 25.8) < 0.2")
    pruefe(True, "Laufband rechts antippen: 3,3 s weiter")

    # Teil und Startpunkt: Im Teil gewählt bleibt der Teil, draußen gilt der ganze Tanz
    seite.locator(".pr-pad", has_text="Lied 2").click()
    pwarte(seite, "z.phase === 'spielt'")
    pruefe(pz(seite, "[z.seqId, z.start]") == ["lied-l2", 17], "Taste „Lied 2“: spielt, Startpunkt 0:17")
    seite.locator(".pr-pad[aria-current=true]", has_text="Lied 2").wait_for()
    seite.locator(".pr-spielen").click()
    ziehen(seite, "#pr-ueberblick", 0, von=0.8)
    pwarte(seite, "Math.abs(z.start - 24) < 0.2")
    pruefe(pz(seite, "z.seqId") == "lied-l2", "Stelle im selben Teil: Teil bleibt gewählt")
    pause_waehlen(seite, 0)
    stelle(seite, 29.3)
    seite.locator(".pr-spielen").click()
    pwarte(seite, "z.phase === 'spielt' && document.getElementById('pr-audio').currentTime < 26", 8000)
    pruefe(musik_t(seite) > 23.7, f"Wiederholen führt zum Startpunkt zurück, nicht zum Anfang des Teils ({musik_t(seite):.1f})")
    seite.locator(".pr-spielen").click()
    ziehen(seite, "#pr-ueberblick", 0, von=0.2)
    pwarte(seite, "Math.abs(z.start - 6) < 0.2")
    pruefe(pz(seite, "z.seqId") == "ganz", "Stelle außerhalb des Teils: wieder der ganze Tanz")

    # Tasten
    seite.keyboard.press("ArrowRight")
    pwarte(seite, "Math.abs(z.start - 11) < 0.2")
    seite.keyboard.press("ArrowLeft")
    pwarte(seite, "Math.abs(z.start - 6) < 0.2")
    seite.evaluate("document.activeElement.blur()")
    seite.keyboard.press("Enter")
    pwarte(seite, "z.phase === 'spielt'")
    seite.keyboard.press("Space")
    pwarte(seite, "z.phase === 'stopp'")
    pruefe(True, "Tasten: Pfeile ± 5 s, Eingabe „Nochmal“, Leertaste hält an")
    # Starten und sofort anhalten: der Browser bricht das Abspielen ab, das ist kein Fehler
    for _ in range(5):
        seite.evaluate("""(async () => { const k = (q) => document.querySelector(q).click(), warte = () => new Promise((r) => setTimeout(r, 0));
          k('.pr-nochmal'); await warte(); k('.pr-spielen'); await warte(); })()""")
    ruhig(seite)
    pruefe(pz(seite, "z.phase") == "stopp" and "nicht abspielen" not in seite.evaluate("document.getElementById('pr-meldung').textContent"), "schnell starten und anhalten: steht, keine Fehlermeldung")
    pruefe(seite.locator("#pr-lauf").get_attribute("aria-valuetext").startswith("0:0"), "Laufband sagt Bildschirmlesern die Stelle an")
    foto(seite, "pult-handy")

    # Aufbau in allen Größen: nichts überlappt, nichts ragt hinaus
    fall = """(() => { const k = ['.pr-kopf', '.pr-leiste', '.pr-lage', '.pr-bilder', '.pr-ueber', '#pr-ueberblick', '#pr-lauf', '#pr-pads', '.pr-knoepfe', '.pr-regler'].map((q) => [q, document.querySelector(q)])
        .filter((x) => x[1].getClientRects().length).map(([q, e]) => [q, e.getBoundingClientRect()]), aus = [];
      for (const [q, r] of k) if (r.left < -1 || r.right > innerWidth + 1 || r.top < -1 || r.bottom > innerHeight + 1) aus.push(q + ' ragt hinaus');
      for (let i = 0; i < k.length; i++) for (let j = i + 1; j < k.length; j++) { const a = k[i][1], b = k[j][1];
        if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 2 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 2) aus.push(k[i][0] + ' über ' + k[j][0]); }
      return aus; })()"""
    for name, w, h in (("Handy", 390, 844), ("kleines Handy", 375, 600), ("Handy quer", 844, 390), ("kleines Handy quer", 667, 330), ("iPad hochkant", 820, 1180), ("iPad quer", 1180, 820), ("Monitor", 1440, 900)):
        seite.set_viewport_size({"width": w, "height": h})
        ruhig(seite)
        normal, b = seite.evaluate(fall), rechteck(seite, ".pr-bild.auf")
        seite.evaluate("window.tanzapp.probe.z && document.querySelector('.pr-neu').click()")
        ruhig(seite)
        offen = seite.evaluate(fall)
        frei = sichtbar_frei(seite, ".pr-spielen") and sichtbar_frei(seite, "[data-pr=anfang-hier]")
        seite.locator("[data-pr=fenster-zu]").click()
        pruefe(not normal and not offen and frei and min(b["b"], b["h"]) > 130, f"{name} ({w} × {h}): alles im Bild, auch mit offenem Fenster; Aufstellung {b['b']:.0f} × {b['h']:.0f} {normal + offen or ''}")
    pruefe(all(seite.locator(q).is_visible() for q in ("#pr-teile", ".pr-bild.auf")) and seite.locator(".pr-bild.vid").is_hidden() and seite.locator("#pr-reiter").is_hidden(),
           "Monitor: Teile und Aufstellung nebeneinander, kein Umschalter")
    foto(seite, "pult-monitor")
    pruefe(not fehler, "keine Seitenfehler (Pult)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()


def hinzu(browser, basis):
    """„+“: an der aktuellen Stelle hinzufügen (Nutzer 22.12.2026: Video an der aktuellen Stelle, Foto als neue Aufstellung)."""
    print("Reihe: Hinzufügen an der aktuellen Stelle")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True, device_scale_factor=2)
    importieren(seite, beispiel_tanz())
    pwarte(seite, "document.getElementById('pr-audio').readyState >= 1")
    pruefe(seite.locator("#pr-reiter button").all_inner_texts() == ["Video", "Aufstellung", "Teile"], "Umschalter: erst Video, dann Aufstellung, dann Teile")
    pruefe(rechteck(seite, "#pr-plus")["b"] >= 44 and sichtbar_frei(seite, "#pr-plus"), "„+“ neben dem Umschalter, gut zu treffen")
    # Video genau hier: bleibt an der Stelle, ohne Tonsuche, und ist sofort zu sehen
    stelle(seite, 6)
    seite.locator("#pr-plus").tap()
    pruefe(seite.locator("#pr-blatt h2").first.inner_text().startswith("Hinzufügen bei 0:06") and seite.locator("#pr-blatt .pr-kacheln button").count() == 7,
           "Fenster nennt die Stelle: zwei Wege für Videos, zwei für Fotos, Kopie, neuer Teil, Lied")
    foto(seite, "hinzu-blatt")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()
    hinzufuegen(seite, "video-einsetzen", testvideo(browser))
    pwarte(seite, "z.tanz.videos.length === 1 && !!z.videoId && document.getElementById('pr-video').readyState >= 1")
    pruefe(pz(seite, "[z.tanz.videos[0].start, z.ton.get(z.tanz.videos[0].id), z.start]") == [6, "hand", 6] and seite.locator("#pr-video").is_visible()
           and "Beginnt bei 0:06,0" in seite.locator("#pr-ueber").inner_text(), "„Video genau hier“: beginnt bei 0:06, sofort zu sehen, „Nochmal“ spielt von dort")
    foto(seite, "hinzu-video")
    # Zweites an derselben Stelle, obwohl dort schon eins liegt
    seite.get_by_role("button", name="Fertig").tap()
    reiter(seite, "vid")
    stelle(seite, 8)
    hinzufuegen(seite, "video-einsetzen", testvideo(browser))
    pwarte(seite, "z.tanz.videos.length === 2 && z.videoId === z.tanz.videos[1].id")
    seite.get_by_role("button", name="Fertig").tap()
    pruefe(pz(seite, "z.tanz.videos[1].start") == 8 and seite.locator("#pr-video-wahl button").count() == 2, "zweites Video an einer Stelle, an der schon eins liegt")
    # Läuft die Musik, gilt die Stelle beim Öffnen des Fensters
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'spielt'")
    seite.locator("#pr-plus").tap()
    bei = pz(seite, "z.hinzuBei")
    pwarte(seite, f"P.position() > {bei + 0.8}")
    seite.locator("#pr-blatt [data-pr=teil-ab-hier]").tap()
    pruefe(abs(pz(seite, "z.neu.von") - bei) < 0.001 and seite.locator("[data-pr=ende-hier]").is_visible(), f"im Lauf: Teil beginnt an der Stelle, an der „+“ getippt wurde ({bei}), „Ende hier“ fehlt noch")
    seite.locator(".pr-spielen").tap()
    seite.locator("[data-pr=fenster-zu]").tap()

    # Foto als neue Aufstellung (Beispieltanz: Aufstellungen bei 0:01, 0:09 und 0:17)
    vorher = pz(seite, "z.tanz.aufstellungen.length")
    stelle(seite, 13)
    kaputt = os.path.join(TMP, "kaputt.jpg")
    open(kaputt, "wb").write(b"kein Bild")
    hinzufuegen(seite, "foto-neu", kaputt)
    seite.wait_for_function("document.getElementById('pr-meldung').innerText.includes('Bild lässt sich nicht lesen')")
    pruefe(pz(seite, "z.tanz.aufstellungen.length") == vorher and seite.locator("#foto-ansicht").is_hidden(), "unlesbares Bild: Meldung, keine leere Aufstellung")
    hinzufuegen(seite, "foto-neu", testbild())
    seite.wait_for_selector("#foto-ansicht:not([hidden])")
    foto_ruhig(seite)
    r = rechteck(seite, "#foto-rahmen")
    seite.touchscreen.tap(r["l"] + 0.35 * r["b"], r["o"] + 0.32 * r["h"])
    warte(seite, "z.fotoEdit.person === 'p2'")
    seite.get_by_role("button", name="Fertig").tap()
    pwarte(seite, f"z.tanz && !document.getElementById('probe').hidden && z.tanz.aufstellungen.length === {vorher + 1}")
    seite.wait_for_selector("#pr-foto .pr-kreis", state="visible")
    neue = pz(seite, "(() => { const a = z.tanz.aufstellungen.find((x) => x.zeit === 13); return [a.name, !!a.foto, Object.keys(a.foto.marken), Object.keys(a.plaetze).length]; })()")
    pruefe(neue == ["", True, ["p1"], 3] and seite.locator("#pr-lage-name").inner_text() == "Aufstellung 3" and pz(seite, "z.reiter") == "auf",
           f"neue Aufstellung bei 0:13 mit Foto und Köpfen, gleich unter „Aufstellung“ zu sehen ({neue})")
    foto(seite, "hinzu-aufstellung")
    stelle(seite, 6)
    pwarte(seite, "document.getElementById('pr-lage-name').innerText !== 'Aufstellung 3'")
    pruefe(seite.locator("#pr-foto").is_hidden(), "an einer anderen Stelle ist das Foto nicht zu sehen")
    # Genau am Anfang einer Aufstellung: keine zweite an derselben Stelle
    stelle(seite, 13)
    pwarte(seite, "document.getElementById('pr-lage-name').innerText === 'Aufstellung 3'")
    seite.locator("#pr-plus").tap()
    pruefe(seite.locator("[data-pr=foto-neu]").count() == 0 and "beginnt schon Aufstellung 3" in seite.locator("#pr-blatt").inner_text(), "am Anfang einer Aufstellung: nur neues Foto für sie, mit Hinweis")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()
    # Umbenennen und löschen
    seite.locator("[data-pr=auf-aendern]").tap()
    foto(seite, "aendern-aufstellung")
    seite.locator("[data-pr=auf-umbenennen]").tap()
    seite.locator("#pr-blatt [name=name]").fill("Pyramide")
    seite.locator("#pr-blatt [type=submit]").tap()
    pwarte(seite, "document.getElementById('pr-lage-name').innerText === 'Pyramide'")
    seite.evaluate(f"{PR}.gespeichert()")
    seite.reload()
    seite.wait_for_function(f"window.tanzapp && window.tanzapp.bereit && {PR}.z.tanz")
    pruefe(pz(seite, "z.tanz.aufstellungen.find((x) => x.zeit === 13).name") == "Pyramide" and pz(seite, "z.tanz.videos.length") == 2, "Aufstellung umbenannt; Name, Foto und Videos bleiben nach dem Neuladen")
    pwarte(seite, "document.getElementById('pr-audio').readyState >= 1")
    stelle(seite, 13)
    pwarte(seite, "document.getElementById('pr-lage-name').innerText === 'Pyramide'")
    seite.locator("[data-pr=auf-aendern]").tap()
    seite.locator("[data-pr=auf-loeschen]").tap()
    pruefe("Aufstellung löschen?" in seite.locator("#pr-blatt").inner_text() and pz(seite, "z.tanz.aufstellungen.length") == vorher + 1, "Aufstellung löschen fragt erst nach")
    seite.locator("[data-pr=auf-loeschen-ja]").tap()
    pwarte(seite, f"z.tanz.aufstellungen.length === {vorher} && document.getElementById('pr-lage-name').innerText !== 'Pyramide'")
    seite.wait_for_selector("#pr-foto", state="hidden")
    pruefe(True, "gelöscht: wieder die vorherige Aufstellung")
    # Video am Bild ändern: umbenennen, entfernen mit Rückfrage
    stelle(seite, 10)
    reiter(seite, "vid")
    pwarte(seite, "z.videoId === z.tanz.videos[1].id && !document.getElementById('pr-video-ecke').hidden")
    seite.locator("[data-pr=video-aendern]").tap()
    foto(seite, "aendern-video")
    # Nur dieses Video, ohne weiteres Fenster; das Bild bleibt darüber zu sehen (Nutzer 23.12.2026)
    pruefe(seite.locator("#pr-ueber [data-feld=film-name]").count() == 1 and pz(seite, "z.filmId === z.tanz.videos[1].id") and seite.locator("#pr-blatt").is_hidden()
           and all(sichtbar_frei(seite, f"#pr-ueber [data-pr={k}]") for k in ("video-spielen", "video-ton", "video-hier", "video-entfernen", "fenster-zu")) and rechteck(seite, "#pr-video")["h"] >= 200,
           "„Ändern“ am Video: nur dieses, alles auf einen Blick, Bild bleibt groß")
    seite.locator("#pr-ueber [data-feld=film-name]").fill("Probe Dienstag")
    seite.locator("#pr-ueber [data-pr=fenster-zu]").tap()
    seite.locator("#pr-video-wahl button", has_text="Probe Dienstag").wait_for()
    foto(seite, "video-ecke")
    seite.locator("[data-pr=video-aendern]").tap()
    seite.locator("#pr-ueber [data-pr=video-entfernen]").tap()
    pruefe("Video entfernen?" in seite.locator("#pr-blatt").inner_text() and pz(seite, "z.tanz.videos.length") == 2, "Video am Handy: umbenannt; „Video entfernen“ fragt erst nach")
    seite.locator("[data-pr=video-entfernen-ja]").tap()
    pwarte(seite, "z.tanz.videos.length === 1 && z.videoId === z.tanz.videos[0].id && P.verfuegbar().size === 1")
    seite.evaluate(f"{PR}.gespeichert()")
    seite.reload()
    seite.wait_for_function(f"window.tanzapp && window.tanzapp.bereit && {PR}.z.tanz")
    pruefe(pz(seite, "[z.tanz.videos.length, P.verfuegbar().size, z.tanz.aufstellungen.length]") == [1, 1, vorher], "entfernt: das andere Video läuft weiter, auch nach dem Neuladen ist beides weg")
    pruefe(not fehler, "keine Seitenfehler (Hinzufügen)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()

    # Tanz „zum Üben“ am großen Bildschirm: Knopf im Kopf, Videos ja, Fotos nein
    fehler2 = []
    kontext, seite = seite_oeffnen(browser, basis, fehler2, viewport={"width": 1440, "height": 900})
    importieren(seite, beispiel_tanz(nur_ansehen=True))
    pruefe(seite.locator("#pr-plus").is_hidden(), "großer Bildschirm: „Hinzufügen“ steht im Kopf")
    seite.locator(".pr-plus.breit").click()
    pruefe(seite.locator("[data-pr=video-einsetzen]").is_visible() and seite.locator("[data-pr=foto-neu], [data-pr=foto-aufnehmen]").count() == 0, "Tanz „zum Üben“: Videos und Teile, keine Aufstellungen")
    x = [rechteck(seite, q)["l"] for q in (".pr-bild.auf", "#pr-teile")]
    pruefe(x == sorted(x) and seite.locator(".pr-bild.vid").is_hidden() and seite.locator("#pr-film-dazu").is_hidden() and seite.locator("#pr-auf-ecke").is_hidden(), "Monitor: links Aufstellung, rechts Teile, ohne Video auch kein „Video ansehen“; Aufstellung hier nicht änderbar")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").click()
    foto(seite, "hinzu-monitor")
    pruefe(not fehler2, "keine Seitenfehler (Hinzufügen, Monitor)" + ("" if not fehler2 else ": " + "; ".join(fehler2[:3])))
    kontext.close()


def fokus(browser, basis):
    print("Reihe: Tanzansicht (Fokus auf eine Person)")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 844},
                                   has_touch=True, is_mobile=True, device_scale_factor=2)
    # Tanz „zum Üben“ mit Foto für Aufstellung 2 (alle drei markiert); Erika hat dort die Notiz „Drehung rechts“
    inhalt = json.load(open(beispiel_tanz(nur_ansehen=True), encoding="utf-8"))
    bild = "data:image/png;base64," + base64.b64encode(open(testbild(300, 200), "rb").read()).decode()
    inhalt["tanz"]["aufstellungen"][1]["foto"] = {"bild": bild, "marken": {"p1": {"u": 0.2, "v": 0.3}, "p2": {"u": 0.5, "v": 0.3}, "p3": {"u": 0.8, "v": 0.3}}}
    pfad = os.path.join(TMP, "fokus.tanz-mit-mir.json")
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    importieren(seite, pfad)
    pruefe(seite.evaluate("localStorage.getItem('ich:tanz-beispiel')") is None and seite.locator("#pr-mein").is_hidden(), "beginnt mit „Alle“: keine Notiz, nichts gemerkt")
    fokus_waehlen(seite, "Erika Muster")
    pruefe(seite.evaluate("localStorage.getItem('ich:tanz-beispiel')") == "p1" and seite.locator("#pr-fokus").inner_text().strip() == "Erika"
           and seite.locator("#pr-fokus").get_attribute("aria-label") == "Zu sehen: Erika Muster. Ändern", "Erika gewählt und gemerkt: oben ihr Kreis und Vorname")
    pruefe(seite.locator("#meldung").is_hidden(), "keine Meldung der Startseite über der Tanzansicht")

    # Aufstellung 1 hat kein Foto: Plan, der eigene Kreis mit weißem Ring, außen rot
    stelle(seite, 1.5)
    pwarte(seite, "document.getElementById('pr-plan').clientHeight > 250 && !!P.planPx('p1')")
    ruhig(seite)
    ring, aussen = seite.evaluate("""[0, 3].map((mehr) => { const p = window.tanzapp.probe.planPx('p1'), c = document.getElementById('pr-plan');
      const r = c.getBoundingClientRect(), d = devicePixelRatio, x = p.x - r.left + p.r * 1.15 + 3.5 + mehr;
      return [...c.getContext('2d').getImageData(Math.round(x * d), Math.round((p.y - r.top) * d), 1, 1).data]; })""")
    pruefe(min(ring[:3]) > 225 and abs(aussen[0] - 200) + abs(aussen[1] - 32) + abs(aussen[2] - 43) < 60, f"Plan: ihr Kreis hat einen weißen Ring und außen einen roten ({ring[:3]}, {aussen[:3]})")
    # Plan von hinten (Menü, je Gerät)
    links = seite.evaluate(f"{PR}.planPx('p1').x")
    seite.locator("[data-pr=menue]").tap()
    seite.locator("[data-pr=von-hinten]").tap()
    pruefe(seite.locator("[data-pr=von-hinten]").get_attribute("aria-pressed") == "true", "Menü: „Plan von hinten“ an")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()
    ruhig(seite)
    rechts = seite.evaluate(f"{PR}.planPx('p1').x")
    mitte = seite.evaluate("(() => { const r = document.getElementById('pr-plan').getBoundingClientRect(); return r.left + r.width / 2; })()")
    pruefe((links - mitte) * (rechts - mitte) < 0 and json.loads(seite.evaluate("localStorage.getItem('probe')"))["vonHinten"] is True,
           "„von hinten“ dreht den Plan und bleibt gemerkt")
    seite.locator("[data-pr=menue]").tap()
    seite.locator("[data-pr=von-hinten]").tap()
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()

    # Aufstellung 2 mit Foto: eigener Kreis groß mit Ring, die anderen treten zurück; die eigene Notiz
    stelle(seite, 10)
    seite.wait_for_selector("#pr-foto .pr-kreis.ich", state="visible")
    pruefe(seite.locator("#pr-foto.mit-ich .pr-kreis.ich[data-id=p1]").count() == 1, "Foto: ihr Kreis ist hervorgehoben")
    pruefe(seite.locator("#pr-mein").inner_text() == "Drehung rechts", "ihre Notiz zur Aufstellung steht bei der Lage")
    groesse = seite.evaluate("[...document.querySelectorAll('#pr-foto .pr-kreis')].map(k => [k.dataset.id, k.getBoundingClientRect().width])")
    eigen = dict(groesse)["p1"]
    pruefe(all(eigen > b for i, b in groesse if i != "p1"), f"Foto: ihr Kreis ist größer ({groesse})")
    foto(seite, "fokus-foto")

    # Fokus wechseln: bisherige Wahl markiert; Gina wartet in Aufstellung 1
    seite.locator("#pr-fokus").tap()
    pruefe(seite.locator(".pr-wen[aria-pressed=true] .name").all_inner_texts() == ["Erika Muster"], "beim Wechseln ist die bisherige Wahl markiert")
    seite.locator(".pr-wen", has_text="Gina Test").tap()
    stelle(seite, 1.5)
    seite.wait_for_function("document.getElementById('pr-mein').innerText === 'Du wartest'")
    pruefe(True, "Gina in Aufstellung 1: „Du wartest“")
    # Wer fehlt, ist in jedem Fokus grau
    seite.locator("#pr-fokus").tap()
    seite.locator("[data-art=fehlt]").tap()
    seite.locator(".pr-wer .pr-wen", has_text="Fritz Probe").tap()
    seite.keyboard.press("Escape")
    seite.wait_for_selector("#pr-blatt", state="hidden")
    stelle(seite, 10)
    seite.wait_for_selector("#pr-foto .pr-kreis.fehlt[data-id=p2]")
    pruefe(pz(seite, "z.fokus") == "p3" and seite.locator("#pr-fokus").inner_text().split()[-3:] == ["Gina", "1", "fehlt"], "Fokus Gina: Fritz fehlt und ist grau; Esc schließt, ohne die Wahl zu ändern")
    seite.locator("#pr-fokus").tap()
    seite.locator("[data-art=fehlt]").tap()
    seite.get_by_role("button", name="Alle sind da").tap()
    pruefe(pz(seite, "z.fehlen.size") == 0 and seite.locator("[data-pr=alle-da]").count() == 0, "„Alle sind da“ setzt zurück")
    seite.locator("[data-art=wen]").tap()
    seite.locator(".pr-wen").first.tap()
    seite.wait_for_selector("#pr-mein", state="hidden")
    pruefe(pz(seite, "z.fokus") is None and seite.evaluate("localStorage.getItem('ich:tanz-beispiel')") == "-"
           and seite.locator("#pr-fokus").inner_text().strip() == "Alle", "zurück zu „Alle“: niemand hervorgehoben, keine Notiz")

    # Neuladen: Der Fokus bleibt
    fokus_waehlen(seite, "Erika")
    seite.reload()
    seite.wait_for_function(f"window.tanzapp && window.tanzapp.bereit && {PR}.z.tanz")
    pruefe(pz(seite, "z.fokus") == "p1" and seite.locator("#pr-blatt").is_hidden(), "nach Neuladen: Fokus Erika bleibt, keine Frage")
    # Handy quer: Pult, Fokus und Notiz sichtbar, Bild links über mehr als die halbe Breite
    pwarte(seite, "document.getElementById('pr-audio').readyState >= 1")
    stelle(seite, 10)
    seite.wait_for_function("document.getElementById('pr-mein').innerText === 'Drehung rechts'")
    seite.set_viewport_size({"width": 844, "height": 390})
    ruhig(seite)
    b, lauf = rechteck(seite, ".pr-bild.auf"), rechteck(seite, "#pr-lauf")
    pruefe(seite.evaluate("document.scrollingElement.scrollWidth <= innerWidth") and sichtbar_frei(seite, ".pr-spielen")
           and sichtbar_frei(seite, "#pr-fokus") and seite.locator("#pr-mein").is_visible(), "Handy quer: Pult, Fokus und Notiz sichtbar")
    pruefe(b["b"] > 0.5 * 844 and b["h"] > 280 and lauf["l"] >= b["r"], f"Handy quer: Bild groß links ({b['b']:.0f} × {b['h']:.0f}), Pult rechts daneben")
    foto(seite, "fokus-quer")
    pruefe(not fehler, "keine Seitenfehler (Fokus)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()

    # Laptop: „Ansehen“ im Kopf des Vorbereitens öffnet die Tanzansicht; das Menü führt zurück
    fehler2 = []
    kontext, seite = seite_oeffnen(browser, basis, fehler2, viewport={"width": 1280, "height": 800})
    importieren(seite, beispiel_tanz(), fokus="Fritz")
    zum_vorbereiten(seite)
    pruefe(seite.locator("#probe").is_hidden() and "modus=bearbeiten" in seite.evaluate("location.hash"), "Menü „Vorbereiten“ öffnet das Vorbereiten")
    seite.get_by_role("button", name="Ansehen", exact=True).click()
    seite.wait_for_function(f"{PR}.z.tanz && !document.getElementById('probe').hidden")
    pruefe(seite.locator("#tanz").is_hidden() and seite.locator("#pr-blatt").is_hidden() and pz(seite, "z.fokus") == "p2", "„Ansehen“ im Vorbereiten: Tanzansicht, Fokus Fritz bleibt")
    foto(seite, "fokus-laptop")
    pruefe(not fehler2, "keine Seitenfehler (Fokus, Laptop)" + ("" if not fehler2 else ": " + "; ".join(fehler2[:3])))
    kontext.close()


def rechteck(seite, sel):
    return seite.evaluate(f"(() => {{ const r = document.querySelector({json.dumps(sel)}).getBoundingClientRect(); return {{l: r.left, r: r.right, o: r.top, u: r.bottom, b: r.width, h: r.height}}; }})()")


def video_reihe(browser, basis):
    print("Reihe: Video")
    fehler = []
    film = testvideo(browser)
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    importieren(seite, beispiel_tanz(), vorbereiten=True)
    pruefe(seite.locator("#video-knopf").is_hidden(), "ohne Video kein Video-Knopf")
    seite.get_by_role("tab", name="Videos").click()
    seite.set_input_files("#video-neu", film)
    warte(seite, "z.tanz.videos.length === 1 && !!z.videoUrl && z.videoAbgleich")
    seite.wait_for_function("document.getElementById('video').readyState >= 1")
    pruefe(seite.locator("#video-rahmen").is_visible() and seite.locator("#video-abgleich").is_visible(),
           "Video hinzugefügt: erscheint neben der Fläche, Abgleich startet")
    pruefe(abs(zw(seite, "z.tanz.videos[0].dauer") - 20) < 0.5, "Videodauer gemerkt")
    v, b = rechteck(seite, "#video-rahmen"), rechteck(seite, "#buehne")
    pruefe(v["r"] <= b["l"] + 1 and v["b"] > 200 and b["b"] > 200, f"Laptop: Video und Fläche nebeneinander ({v['b']:.0f} / {b['b']:.0f} px)")

    # Abgleich: Video bei 2 s gehört zu Musik bei 5 s
    seite.evaluate("window.tanzapp.setzeZeit(5)")
    seite.evaluate("new Promise(r => { const v = document.getElementById('video'); v.addEventListener('seeked', r, {once: true}); v.currentTime = 2; })")
    seite.get_by_role("button", name="Stellen gehören zusammen").click()
    warte(seite, "!z.videoAbgleich && Math.abs(z.tanz.videos[0].start - 3) < 0.01")
    pruefe(not seite.evaluate("document.getElementById('video').controls"), "Abgleich: Video beginnt bei Musik 0:03")

    # Angehalten: Video folgt dem Spulen
    seite.evaluate("window.tanzapp.setzeZeit(10)")
    seite.wait_for_function("Math.abs(document.getElementById('video').currentTime - 7) < 0.05")
    pruefe(True, "Spulen: Video steht an der passenden Stelle (Musik 10 s = Video 7 s)")
    seite.evaluate("window.tanzapp.setzeZeit(1.5)")
    seite.wait_for_selector("#video-hinweis", state="visible")
    pruefe("beginnt bei 0:03" in seite.locator("#video-hinweis").inner_text(), "vor dem Videoanfang: Hinweis")

    # Abspielen: Video läuft mit
    seite.evaluate("window.tanzapp.setzeZeit(8)")
    seite.get_by_role("button", name="Abspielen", exact=True).click()
    warte(seite, "z.spielt && z.zeit > 9.2")
    lauf = seite.evaluate("(() => { const v = document.getElementById('video'); return {paused: v.paused, diff: Math.abs(v.currentTime - (window.tanzapp.z.zeit - 3))}; })()")
    pruefe(not lauf["paused"] and lauf["diff"] < 0.35, f"Abspielen: Video läuft mit (Abstand {lauf['diff']:.2f} s)")
    seite.get_by_role("button", name="Anhalten").click()
    seite.wait_for_function("document.getElementById('video').paused")
    pruefe(True, "Anhalten hält auch das Video an")
    seite.select_option("#tempo", "0.5")
    seite.get_by_role("button", name="Abspielen", exact=True).click()
    seite.wait_for_function("!document.getElementById('video').paused && document.getElementById('video').playbackRate === 0.5")
    pruefe(True, "langsamer üben: Video läuft mit 50 %")
    seite.get_by_role("button", name="Anhalten").click()
    seite.select_option("#tempo", "1")

    # Spiegeln
    pruefe(seite.evaluate("!document.getElementById('video').classList.contains('gespiegelt')"), "Video ist von sich aus nicht gespiegelt")
    seite.get_by_role("button", name="Video spiegeln").click()
    pruefe(seite.evaluate("document.getElementById('video').classList.contains('gespiegelt') && localStorage.getItem('videoSpiegelnAn') === '1'"),
           "Spiegeln einschalten (bleibt gespeichert)")
    seite.get_by_role("button", name="Video spiegeln").click()
    warte(seite, "!z.videoSpiegeln")
    foto(seite, "video")

    # zweites Video, Auswahl, Umbenennen
    seite.set_input_files("#video-neu", film)
    warte(seite, "z.tanz.videos.length === 2 && z.videoAbgleich")
    seite.get_by_role("button", name="Abbrechen").click()
    warte(seite, "!z.videoAbgleich")
    zweites = zw(seite, "z.tanz.videos[1].id")
    seite.locator(f"[data-feld=video-name][data-id='{zweites}']").fill("Auftritt")
    seite.locator(f"[data-feld=video-name][data-id='{zweites}']").dispatch_event("change")
    warte(seite, "z.tanz.videos[1].name === 'Auftritt'")
    pruefe(seite.locator("#video-wahl-feld").is_visible(), "bei zwei Videos: Auswahl in den Übehilfen")
    erstes = zw(seite, "z.tanz.videos[0].id")
    seite.select_option("#video-wahl", erstes)
    warte(seite, f"z.videoId === '{erstes}' && z.videoUrlId === '{erstes}'")
    pruefe(True, "anderes Video gewählt")
    seite.get_by_role("button", name="Video ausblenden").click()
    seite.wait_for_selector("#video-rahmen", state="hidden")
    seite.get_by_role("button", name="Video zeigen").click()
    seite.wait_for_selector("#video-rahmen", state="visible")
    pruefe(zw(seite, "z.videoId") == erstes, "Video-Knopf blendet aus und zeigt wieder dasselbe Video")

    # Weitergeben: Abgleich in der Datei, Video nicht
    seite.get_by_role("button", name="Datei", exact=True).click()
    seite.locator("#dialog[open]").wait_for()
    dtext = seite.locator("#dialog").inner_text()
    pruefe("2 Videos" in dtext and "Beide Videos mitnehmen" in dtext, "Datei-Dialog sagt, was in die Datei kommt, und nimmt die Videos auf Wunsch mit")
    dialog_knopf(seite, "Zum Üben weitergeben")
    seite.locator("#dialog [name=videos]").uncheck()
    with seite.expect_download() as d:
        dialog_knopf(seite, "Weitergeben")
    pfad = os.path.join(TMP, "mit-video.wostehich.json")
    d.value.save_as(pfad)
    inhalt = json.load(open(pfad, encoding="utf-8"))
    vids = inhalt["tanz"]["videos"]
    pruefe(len(vids) == 2 and abs(vids[0]["start"] - 3) < 0.01 and vids[1]["name"] == "Auftritt", "Tanzdatei enthält Videos mit Abgleich")
    pruefe(os.path.getsize(pfad) < os.path.getsize(film) + 2_000_000 and "GkXfo" not in open(pfad, encoding="utf-8").read(),
           "Tanzdatei enthält die Videodatei nicht")

    # Video entfernen
    seite.get_by_role("tab", name="Videos").click()
    seite.locator(f"[data-aktion=video-loeschen][data-id='{zweites}']").click()
    dialog_knopf(seite, "Entfernen")
    warte(seite, "z.tanz.videos.length === 1")
    seite.locator("[data-aktion=zur-liste]").click()  # seit Version 54 erst beim Verlassen, damit „Rückgängig“ die Datei noch hat
    seite.wait_for_function(f"(async () => (await import('./js/speicher.js')).videoIds())().then((x) => x.length === 1 && x[0] === '{erstes}')")
    pruefe(True, "entferntes Video ist nach dem Verlassen vom Gerät gelöscht, das andere bleibt")
    pruefe(not fehler, "keine Seitenfehler (Video, Laptop)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()

    # Empfänger am Handy: lädt die Datei, dann das Video selbst
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 844},
                                   has_touch=True, is_mobile=True, device_scale_factor=2)
    importieren(seite, pfad, fokus="Erika")
    reiter(seite, "vid")
    pruefe(seite.locator("#pr-video-text").inner_text() == "Noch kein Video" and seite.locator("#pr-video-leer [data-pr=hinzu]").is_visible(),
           "Empfänger: Video noch nicht auf diesem Gerät, Knopf „Video hinzufügen“ gleich da")
    seite.locator("[data-pr=menue]").tap()
    seite.locator("[data-pr=videos]").tap()
    pruefe(seite.locator(".pr-ton.fehlt").count() == 2, "Videos: beide „auf diesem Gerät nicht geladen“")
    seite.locator(f"[data-pr=film][data-id='{erstes}']").tap()
    with seite.expect_file_chooser() as wahl:
        seite.locator("[data-pr=video-datei]").tap()
    wahl.value.set_files(film)
    pwarte(seite, "P.verfuegbar().size === 1")
    seite.get_by_role("button", name="Fertig").tap()
    stelle(seite, 10)
    pwarte(seite, "!!z.videoId && document.getElementById('pr-video').readyState >= 1")
    seite.wait_for_function("Math.abs(document.getElementById('pr-video').currentTime - 7) < 0.1")
    pruefe(True, "Empfänger: Video geladen, Stelle aus der Datei passt")
    pruefe(seite.evaluate("!document.getElementById('pr-video').classList.contains('gespiegelt')"), "Fokus auf eine Person: Video nicht gespiegelt")
    pruefe(rechteck(seite, "#pr-video")["b"] > 350, "Video füllt die Breite")
    foto(seite, "ansicht-video")
    seite.locator("[data-pr=menue]").tap()
    seite.locator("[data-pr=spiegeln]").tap()
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()
    seite.wait_for_function("document.getElementById('pr-video').classList.contains('gespiegelt')")
    pruefe(seite.evaluate("localStorage.getItem('videoSpiegelnAn')") == "1", "Spiegeln im Menü einschalten (je Gerät gemerkt)")
    pruefe(seite.evaluate("document.scrollingElement.scrollWidth <= innerWidth"), "Handy mit Video: kein seitliches Scrollen")
    seite.reload()
    seite.wait_for_function(f"window.tanzapp && window.tanzapp.bereit && {PR}.z.tanz")
    reiter(seite, "vid")
    stelle(seite, 10)
    pwarte(seite, "!!z.videoId && !!z.videoUrl")
    pruefe(seite.evaluate("document.getElementById('pr-video').classList.contains('gespiegelt')"),
           "nach Neuladen: Video bleibt auf dem Gerät, Spiegeln bleibt eingeschaltet")
    seite.locator("[data-pr=menue]").tap()
    seite.locator("[data-pr=spiegeln]").tap()
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()

    # Fokus „Alle“: dasselbe Video an seiner Stelle in der Musik (0:03–0:23), nicht gespiegelt
    pwarte(seite, "document.getElementById('pr-video').readyState >= 1")
    fokus_waehlen(seite)
    seite.wait_for_function("!document.getElementById('pr-video').classList.contains('gespiegelt') && Math.abs(document.getElementById('pr-video').currentTime - 7) < 0.1")
    pruefe(seite.locator("#pr-video").is_visible(), "Fokus „Alle“: dasselbe Video, nicht gespiegelt")
    # Anderer Reiter: Das Video ruht, beim Zurückschalten übernimmt es an der Stelle der Musik
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'spielt' && !document.getElementById('pr-video').paused")
    reiter(seite, "auf")
    seite.wait_for_function("document.getElementById('pr-video').paused")
    pruefe(pz(seite, "z.phase") == "spielt", "Reiter „Aufstellung“: Musik läuft weiter, das verdeckte Video ruht")
    reiter(seite, "vid")
    t = pz(seite, "P.position()")
    pwarte(seite, f"z.quelle === 'video' && !document.getElementById('pr-video').paused && !document.getElementById('pr-video').seeking && document.getElementById('pr-audio').paused && P.position() > {t} + 0.2 && P.position() < {t} + 3 && Math.abs(P.position() - 3 - document.getElementById('pr-video').currentTime) < 0.2")
    pruefe(True, "zurück bei „Video“: läuft an derselben Stelle weiter, mit eigenem Ton")
    seite.locator(".pr-spielen").tap()
    pruefe(not fehler, "keine Seitenfehler (Video, Handy)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()


# Safari lehnt manche Dateien im Speicher ab und nennt dabei oft keinen Grund (tx.error = null). Nachgestellt:
# Die Anfrage wird angenommen und die Transaktion danach abgebrochen.
SAFARI_LEHNT_DATEIEN_AB = """(() => {
  const orig = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (wert, schluessel) {
    if (this.name === 'videos' && (wert instanceof Blob || window.__allesAblehnen)) {
      const r = orig.call(this, 'abgelehnt', schluessel);
      this.transaction.abort();
      return r;
    }
    return orig.call(this, wert, schluessel);
  };
})();"""


def video_speicher(browser, basis):
    print("Reihe: Video speichern (Safari-Verhalten)")
    film = testvideo(browser)
    for alles in (False, True):
        fehler = []
        kontext = browser.new_context(viewport={"width": 1280, "height": 800})
        kontext.add_init_script(SAFARI_LEHNT_DATEIEN_AB + ("window.__allesAblehnen = true;" if alles else ""))
        seite = kontext.new_page()
        seite.set_default_timeout(TIMEOUT)
        seite.on("pageerror", lambda e: fehler.append(f"Seitenfehler: {e}"))
        seite.goto(basis + "/")
        seite.wait_for_function("window.tanzapp && window.tanzapp.bereit")
        importieren(seite, beispiel_tanz(), vorbereiten=True)
        seite.get_by_role("tab", name="Videos").click()
        seite.set_input_files("#video-neu", film)
        if not alles:
            warte(seite, "z.tanz.videos.length === 1 && !!z.videoUrl")
            pruefe(zw(seite, "z.videoVorhanden.has(z.tanz.videos[0].id)") and seite.locator("#dialog").is_hidden(),
                   "Datei abgelehnt: als Datenblock gespeichert, ohne Fehlermeldung")
            seite.reload()
            seite.wait_for_function("window.tanzapp && window.tanzapp.bereit && window.tanzapp.z.tanz")
            warte(seite, "!!z.videoUrl && !z.videoFehlt")
            seite.wait_for_function("document.getElementById('video').readyState >= 1")
            pruefe(True, "… und nach dem Neuladen wieder da und abspielbar")
        else:
            seite.wait_for_selector("#dialog[open]")
            text = seite.locator("#dialog").inner_text()
            foto(seite, "video-nicht-gespeichert")
            pruefe("nicht dauerhaft gespeichert" in text and "Grund laut Browser" in text and "null" not in text and "MB" in text,
                   f"alles abgelehnt: verständliche Meldung mit Grund und Größe ({' '.join(text.split())[:120]!r})")
            dialog_knopf(seite, "OK")
            warte(seite, "z.tanz.videos.length === 1 && !!z.videoUrl && z.videoAbgleich")
            pruefe(seite.locator("#video-rahmen").is_visible(), "… Video wird trotzdem gezeigt, Abgleich startet")
            seite.get_by_role("button", name="Abbrechen").click()
            pruefe("nur bis zum Schließen" in seite.locator(".video-liste").inner_text(), "… Liste sagt „nur bis zum Schließen der App“")
        pruefe(not fehler, "keine Seitenfehler (Video speichern)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
        kontext.close()


def haenger(browser, basis):
    print("Reihe: Öffnen hängt nicht (Safari-Verhalten)")
    fehler = []
    kontext = browser.new_context(viewport={"width": 1280, "height": 800})
    # Wellenform-Berechnung antwortet nie (weder Ergebnis noch Fehler)
    kontext.add_init_script("""(() => {
      const nie = () => new Promise(() => {});
      for (const K of [window.AudioContext, window.webkitAudioContext, window.OfflineAudioContext]) if (K) K.prototype.decodeAudioData = nie;
      // Seit Version 58 wartet das Öffnen nicht mehr auf die Wellenform, seit 59 spielt es die Musik nicht mehr stumm an: Hier
      // antwortet der Speicher beim Holen der Musik nie
      const lesen = Blob.prototype.arrayBuffer;
      Blob.prototype.arrayBuffer = function () { return window.tanzapp?.probe.z.laedt ? nie() : lesen.call(this); };
    })();""")
    seite = kontext.new_page()
    seite.set_default_timeout(TIMEOUT)
    seite.on("pageerror", lambda e: fehler.append(f"Seitenfehler: {e}"))
    seite.goto(basis + "/")
    seite.wait_for_function("window.tanzapp && window.tanzapp.bereit")
    seite.set_input_files("#tanz-oeffnen", beispiel_tanz())
    pwarte(seite, "z.laedt && z.tanz")
    pruefe(seite.locator("#pr-lade-trotzdem").is_hidden(), "Laden dauert: erst einmal warten")
    seite.locator("#pr-lade-trotzdem").click()
    pwarte(seite, "z.tanz && !z.laedt")
    zum_vorbereiten(seite)
    pruefe(seite.locator("#start").is_hidden() and zw(seite, "!!z.musikBlob"), "Tanz öffnet, obwohl die Wellenform nie fertig wird")
    seite.get_by_role("button", name="Zur Übersicht").click()
    seite.wait_for_selector("#start", state="visible")
    seite.get_by_role("button", name="Beispieltanz vorbereiten").click()
    seite.wait_for_selector("#tanz", state="visible")
    pruefe(True, "… auch aus der Liste auf der Startseite")
    seite.get_by_role("button", name="Ansehen", exact=True).click()
    seite.locator("#pr-lade-trotzdem").click()
    pwarte(seite, "z.tanz && !z.laedt && document.getElementById('pr-audio').readyState >= 1")
    seite.locator(".pr-spielen").click()
    pwarte(seite, "document.getElementById('pr-audio').currentTime > 0.3")
    pruefe(pz(seite, "[z.phase, z.spitzen]") == ["spielt", None], "„Trotzdem öffnen“ gibt die Tanzansicht frei und sie spielt, auch wenn das Laden nie fertig wird")
    pruefe(not fehler, "keine Seitenfehler (Öffnen)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()


def blockade(browser, basis):
    print("Reihe: Speicher von altem Tab blockiert")
    fehler = []
    kontext = browser.new_context(viewport={"width": 1280, "height": 800})
    alt = kontext.new_page()
    alt.set_default_timeout(TIMEOUT)
    # „Alter Tab“: hält die Datenbank in Version 2 offen und gibt sie nicht frei (wie ein von Safari stillgelegter Tab)
    alt.goto(basis + "/icon.svg")
    alt.evaluate("""new Promise((ok, nein) => { const a = indexedDB.open('wostehich', 2);
      a.onupgradeneeded = () => { a.result.createObjectStore('taenze', { keyPath: 'id' }); a.result.createObjectStore('musik'); a.result.createObjectStore('videos'); };
      a.onsuccess = () => { window.altDb = a.result; ok(); }; a.onerror = () => nein(a.error); })""")
    alt.evaluate("""new Promise((ok) => { const tx = window.altDb.transaction('taenze', 'readwrite');
      tx.objectStore('taenze').put({ format: 'wostehich', version: 1, id: 'alt-1', name: 'Alter Tanz', buehne: { breite: 10, tiefe: 8 },
        personen: [], lieder: [], aufstellungen: [], videos: [], erstelltAm: 1, geaendertAm: 1, gesichertAm: 1 }); tx.oncomplete = ok; })""")
    seite = kontext.new_page()
    seite.set_default_timeout(TIMEOUT)
    seite.on("pageerror", lambda e: fehler.append(f"Seitenfehler: {e}"))
    seite.goto(basis + "/")
    seite.wait_for_selector("#dialog[open]")
    pruefe("noch woanders offen" in seite.locator("#dialog h2").inner_text()
           and "narren-navi" in seite.locator("#dialog").inner_text(), "Hinweis: anderen Tab schließen (statt still zu warten)")
    foto(seite, "blockade")
    alt.close()  # Nutzer schließt den alten Tab
    seite.wait_for_function("window.tanzapp.bereit")
    seite.wait_for_selector("#dialog:not([open])", state="attached")
    warte(seite, "z.listeFertig")
    pruefe(seite.locator(".tanz-karte", has_text="Alter Tanz").is_visible(), "danach geht es von selbst weiter, alter Tanz ist da")
    pruefe(not fehler, "keine Seitenfehler (Blockade)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()


def offline(browser, basis):
    print("Reihe: Offline")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1024, "height": 700})
    seite.evaluate("navigator.serviceWorker.ready.then(() => true)")
    seite.reload()
    seite.wait_for_function("window.tanzapp && window.tanzapp.bereit")
    pruefe(seite.evaluate("!!navigator.serviceWorker.controller"), "Offline-Teil (Service Worker) ist aktiv")
    importieren(seite, beispiel_tanz(), vorbereiten=True)
    kontext.set_offline(True)
    seite.reload()
    seite.wait_for_function("window.tanzapp && window.tanzapp.bereit")
    warte(seite, "z.tanz && z.tanz.name === 'Beispieltanz' && !!z.musikBlob")
    pruefe(True, "ohne Netz: App und Tanz samt Musik laden")
    pruefe(seite.evaluate("document.fonts.check('700 20px \"Barlow Condensed\"')"), "Schrift kommt aus dem Zwischenspeicher")
    kontext.set_offline(False)
    # Prototypen unter …/prototyp/ liefert der Offline-Teil nicht aus (sonst käme dort die App)
    antwort = seite.evaluate("fetch('prototyp/probe/', { mode: 'same-origin' }).then((r) => r.status)")
    seite2 = kontext.new_page()
    aufruf = seite2.goto(basis + "/prototyp/probe/")
    pruefe(antwort == 404 and aufruf.status == 404 and seite2.locator("#start").count() == 0,
           f"…/prototyp/ geht am Offline-Teil vorbei ins Netz, nicht in die App (Status {antwort}, {aufruf.status})")
    seite2.close()
    fehler[:] = [f for f in fehler if "404" not in f]  # die 404 war hier gewollt
    # Andere Projekte unter mferchof.github.io teilen sich die Zwischenspeicher: nur eigene, alte löschen
    seite.evaluate("Promise.all(['fremde-app-1', 'tanz-mit-mir-0.9', 'narren-navi-1', 'wostehich-8'].map((n) => caches.open(n)))")
    # Neue Version veröffentlicht: Die App läuft erst mit dem alten Stand weiter und sagt Bescheid, sobald der neue da ist
    pruefe(seite.locator("#neue-version").is_hidden(), "ohne neue Version kein Hinweis")
    SW_ZUSATZ["text"] = "\n// neue Version (Test)\n"
    SW_ZUSATZ["haupt"] = "\nwindow.neueVersionGeladen = true;\n"
    try:
        seite.evaluate("navigator.serviceWorker.getRegistration().then((r) => r.update())")
        seite.wait_for_selector("#neue-version", state="visible")
        pruefe(True, "neue Version im Hintergrund geladen: Hinweis mit „Neu laden“")
        seite.get_by_role("button", name="Neu laden").click()
        seite.wait_for_function("window.tanzapp && window.tanzapp.bereit && window.tanzapp.z.tanz")
        pruefe(seite.locator("#neue-version").is_hidden(), "„Neu laden“ lädt die App neu, der Tanz bleibt offen")
        pruefe(seite.evaluate("window.neueVersionGeladen === true"),
               "nach „Neu laden“ läuft wirklich das neue Programm, nicht das alte aus dem Zwischenspeicher des Browsers")
        namen = seite.evaluate("caches.keys()")
        pruefe("fremde-app-1" in namen and len(namen) == 2,
               f"neue Version löscht nur eigene alte Zwischenspeicher, nicht die anderer Projekte ({', '.join(sorted(namen))})")
        # Auf der Startseite wechselt sie von selbst (Nutzer 23.12.2026 arbeitete unbemerkt mit dem alten Stand)
        zur_liste(seite) if seite.locator("#probe").is_visible() else seite.get_by_role("button", name="Zur Übersicht").click()
        warte(seite, "z.listeFertig")
        SW_ZUSATZ["text"] = "\n// noch neuere Version (Test)\n"
        SW_ZUSATZ["haupt"] = "\nwindow.nochNeuer = true;\n"
        seite.evaluate("void navigator.serviceWorker.getRegistration().then((r) => r.update())")
        seite.wait_for_function("window.nochNeuer === true && window.tanzapp.bereit")
        pruefe(seite.locator("#neue-version").is_hidden() and seite.locator("#start").is_visible(), "auf der Startseite: neue Version übernimmt ohne Nachfrage")
    finally:
        SW_ZUSATZ["text"] = ""
        SW_ZUSATZ["haupt"] = ""
    pruefe(not fehler, "keine Seitenfehler (Offline)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()


def umzug(browser, basis):
    """Version 1.0 liegt unter einer neuen Adresse: Die Offline-Kopie der alten verschwindet, andere Projekte bleiben unberührt."""
    print("Reihe: Umzug von der alten Adresse")
    fehler = []
    kontext = browser.new_context(viewport={"width": 1024, "height": 700})
    alt = kontext.new_page()
    alt.goto(basis + "/icon.svg")
    alt.evaluate("""Promise.all([...['narren-navi', 'anderes-projekt'].map((n) => navigator.serviceWorker.register('/' + n + '/sw.js')),
      ...['narren-navi-65', 'wostehich-8', 'fremde-app-1'].map((n) => caches.open(n))]).then(() => true)""")
    seite = kontext.new_page()
    seite.set_default_timeout(TIMEOUT)
    seite.on("pageerror", lambda e: fehler.append(f"Seitenfehler: {e}"))
    seite.goto(basis + "/")
    seite.wait_for_function("window.tanzapp && window.tanzapp.bereit")
    seite.evaluate("navigator.serviceWorker.ready.then(() => true)")
    pfade = "navigator.serviceWorker.getRegistrations().then((l) => l.map((r) => new URL(r.scope).pathname).sort().join(' '))"
    seite.wait_for_function(f"(async () => (await {pfade}) === '/ /anderes-projekt/')()")
    pruefe(True, "Offline-Teil der alten Adresse abgemeldet, der eines anderen Projekts bleibt")
    seite.wait_for_function("caches.keys().then((n) => !n.some((x) => /^(narren-navi|wostehich)-/.test(x)))")
    namen = sorted(seite.evaluate("caches.keys()"))
    pruefe(len(namen) == 2 and namen[0] == "fremde-app-1" and namen[1].startswith("tanz-mit-mir-"), f"alte Zwischenspeicher weg, fremde bleiben ({', '.join(namen)})")
    pruefe(seite.locator("#app-version").inner_text() == "Version " + namen[1].rsplit("-", 1)[1], f"Startseite nennt die Version ({seite.locator('#app-version').inner_text()})")
    pruefe(not fehler, "keine Seitenfehler (Umzug)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()


def kopie(browser, basis):
    """Aufstellung kopieren (Nutzer 23.12.2026): an die Stelle gehen, „Kopie“, Aufstellung antippen; Handy und Vorbereiten."""
    print("Reihe: Aufstellung kopieren")
    fehler = []
    INHALT = "z.tanz.aufstellungen.slice().sort((a, b) => a.zeit - b.zeit).map((a) => [a.zeit, a.name, JSON.stringify(a.plaetze), a.notiz, !!a.foto])"
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True, device_scale_factor=2)
    importieren(seite, beispiel_tanz())
    pwarte(seite, "document.getElementById('pr-audio').readyState >= 1")
    # Eine mit Foto, damit die Auswahl Foto und Plan zeigt
    stelle(seite, 13)
    hinzufuegen(seite, "foto-neu", testbild())
    seite.wait_for_selector("#foto-ansicht:not([hidden])")
    foto_ruhig(seite)
    seite.get_by_role("button", name="Fertig").tap()
    pwarte(seite, "z.tanz && !z.laedt && !document.getElementById('probe').hidden && z.tanz.aufstellungen.length === 4")
    vorher = pz(seite, INHALT)
    stelle(seite, 22)
    seite.locator("#pr-plus").tap()
    pruefe(seite.evaluate("(() => { const b = document.getElementById('pr-blatt-inhalt'); return b.scrollHeight <= b.clientHeight + 1; })()"), "kleines Handy: „+“ passt mit „Kopie“ ohne Scrollen")
    foto(seite, "kopie-plus")
    seite.locator("[data-pr=auf-kopieren]").tap()
    wahl = seite.locator(".auf-wahl button")
    pruefe(wahl.count() == 4 and seite.locator(".auf-wahl img").count() == 1 and seite.locator(".auf-wahl svg").count() == 3
           and seite.locator(".auf-wahl svg").first.locator("circle").count() > 0, "Auswahl: vier Aufstellungen, eine mit Foto, drei mit kleinem Plan")
    pruefe(seite.evaluate("[...document.querySelectorAll('.auf-wahl button')].every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.height >= 44; })"), "Auswahl passt in die Breite")
    foto(seite, "kopie-wahl")
    wahl.nth(2).tap()
    pwarte(seite, "z.tanz.aufstellungen.length === 5 && document.getElementById('pr-lage-name').innerText === 'Aufstellung 5'")
    nach = pz(seite, INHALT)
    pruefe(nach[:4] == vorher and nach[4] == [22, *vorher[2][1:]] and seite.locator("#pr-foto").is_visible(), "Kopie bei 0:22 samt Foto, die anderen unverändert, gleich zu sehen")
    seite.locator("#pr-plus").tap()
    pruefe(seite.locator("[data-pr=auf-kopieren]").count() == 0, "genau am Anfang einer Aufstellung: keine zweite darüber")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()
    seite.evaluate(f"{PR}.gespeichert()")
    seite.reload()
    seite.wait_for_function(f"window.tanzapp && window.tanzapp.bereit && {PR}.z.tanz")
    pruefe(pz(seite, INHALT) == nach, "nach dem Neuladen noch da")
    kontext.close()

    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    importieren(seite, beispiel_tanz(), vorbereiten=True)
    vorher = zw(seite, INHALT)
    knopf = seite.locator("[data-aktion=aufstellung-kopieren]")
    seite.evaluate(f"window.tanzapp.setzeZeit({vorher[0][0]})")
    knopf.click()
    warte(seite, "document.getElementById('meldung').innerText.includes('schon eine Aufstellung')")
    pruefe(seite.locator("#dialog[open]").count() == 0, "Vorbereiten: wo schon eine steht, ein Hinweis statt der Auswahl")
    seite.evaluate("window.tanzapp.setzeZeit(22)")
    foto(seite, "kopie-vorbereiten")
    knopf.click()
    foto(seite, "kopie-dialog")
    dialog_knopf(seite, "Abbrechen")
    seite.wait_for_selector("#dialog", state="hidden")
    pruefe(zw(seite, INHALT) == vorher, "Abbrechen ändert nichts")
    knopf.click()
    seite.locator("[data-kopie]").first.click()
    warte(seite, "z.tanz.aufstellungen.length === 4")
    nach = zw(seite, INHALT)
    pruefe(nach[:3] == vorher and nach[3] == [22, *vorher[0][1:]], "Kopie der ersten bei 0:22")
    seite.locator("#rueckgaengig").click()
    warte(seite, "z.tanz.aufstellungen.length === 3")
    pruefe(zw(seite, INHALT) == vorher, "„Rückgängig“ nimmt sie zurück")
    pruefe(not fehler, f"keine Seitenfehler {fehler[:3]}")
    kontext.close()


def handy_neu(browser, basis):
    """Neuen Tanz ganz am Smartphone anlegen (Nutzer 22.12.2026): Name, Personen, Musik, Foto als Aufstellung."""
    print("Reihe: Neuer Tanz am Handy")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True, device_scale_factor=2)
    foto(seite, "neu-start")
    seite.locator("#neuer-tanz").tap()
    seite.wait_for_selector("#dialog[open] input[name=name]")
    pruefe(seite.evaluate("[...document.querySelectorAll('#dialog input, #dialog select, #dialog textarea')].every((e) => parseFloat(getComputedStyle(e).fontSize) >= 16) && document.documentElement.scrollWidth <= innerWidth"),
           "Fenster passt aufs Handy, Felder groß genug (sonst zoomt das iPhone)")
    seite.locator("#dialog [name=name]").fill("Handytanz")
    seite.locator("#dialog [name=namen]").fill("Anna Test\n\n  Ben Test ")
    foto(seite, "neu-dialog")
    dialog_knopf(seite, "Anlegen")
    pwarte(seite, "z.tanz && z.tanz.name === 'Handytanz'")
    leer = seite.locator("#pr-auf-leer")
    leer.wait_for()
    pruefe(pz(seite, "z.tanz.personen.map((p) => p.name)") == ["Anna Test", "Ben Test"] and leer.locator("button").all_inner_texts() == ["Musik hinzufügen", "Foto als Aufstellung"],
           "angelegt mit zwei Personen, der leere Tanz nennt die nächsten Schritte")
    foto(seite, "neu-leer")
    # Personen: hinzufügen, umbenennen, entfernen
    seite.locator("[data-pr=menue]").tap()
    seite.locator("#pr-blatt [data-pr=personen]").tap()
    seite.locator("#pr-blatt [name=namen]").fill("Cleo Test\nDora Test")
    seite.locator("#pr-blatt [type=submit]").tap()
    seite.locator("#pr-blatt .pr-wer li").nth(3).wait_for()
    foto(seite, "neu-personen")
    seite.locator("#pr-blatt [data-pr=person-umbenennen]").nth(2).tap()
    seite.locator("#pr-blatt [name=name]").fill("Clara Muster")
    seite.locator("#pr-blatt [type=submit]").tap()
    seite.locator("#pr-blatt .pr-wen", has_text="Clara Muster").wait_for()
    seite.locator("#pr-blatt [data-pr=person-entfernen]").nth(3).tap()
    pruefe(pz(seite, "z.tanz.personen.length") == 4, "Entfernen fragt erst nach")
    seite.locator("[data-pr=person-entfernen-ja]").tap()
    pruefe(pz(seite, "z.tanz.personen.map((p) => [p.name, p.kuerzel])") == [["Anna Test", "AT"], ["Ben Test", "BT"], ["Clara Muster", "CM"]], "Person umbenannt (Kürzel zieht mit) und eine entfernt")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()
    # Musik
    leer.locator("button", has_text="Musik").tap()
    seite.set_input_files("#li-datei", lied_datei("Neu.wav", 20, 21))
    seite.locator("#li-uebernehmen:enabled").tap()
    seite.wait_for_function(f"!document.getElementById('lieder').open && {PR}.z.tanz && {PR}.z.musikBlob")
    # Foto als erste Aufstellung, Köpfe antippen
    reiter(seite, "auf")
    with seite.expect_file_chooser() as wahl:
        leer.locator("button", has_text="Foto").tap()
    wahl.value.set_files(testbild())
    seite.locator("#foto-ansicht").wait_for()
    seite.wait_for_function("document.getElementById('foto-bild').complete && document.getElementById('foto-rahmen').clientWidth > 100")
    pruefe(seite.locator("#foto-chips button").count() == 3, "Foto: alle drei Personen zum Antippen da")
    r = rechteck(seite, "#foto-rahmen")
    seite.touchscreen.tap(r["l"] + r["b"] * 0.2, r["o"] + r["h"] * 0.4)
    seite.locator("[data-aktion=foto-fertig]").tap()
    pwarte(seite, "z.tanz && z.tanz.aufstellungen.length === 1 && z.tanz.aufstellungen[0].foto && Object.keys(z.tanz.aufstellungen[0].foto.marken).length === 1")
    seite.locator("#pr-foto .pr-kreis").first.wait_for()
    foto(seite, "neu-fertig")
    seite.evaluate(f"{PR}.gespeichert()")
    seite.reload()
    seite.wait_for_function(f"window.tanzapp && window.tanzapp.bereit && {PR}.z.tanz && {PR}.z.musikBlob")
    pruefe(pz(seite, "[z.tanz.name, z.tanz.personen.length, z.tanz.aufstellungen.length]") == ["Handytanz", 3, 1], "nach dem Neuladen ist alles noch da")
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


def handy_vorlagen(browser, basis):
    """Vorlagen am Smartphone (Nutzer 22.12.2026): Saal und Gruppe anlegen, aus einem Tanz speichern, im neuen Tanz benutzen."""
    print("Reihe: Vorlagen am Handy")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True, device_scale_factor=2)
    vl = seite.locator("#vorlagen")
    pruefe(vl.get_by_role("button", name="Neuer Saal").is_hidden(), "Handy: Vorlagen sind zugeklappt")
    vl.locator("summary").tap()
    vl.get_by_role("button", name="Neuer Saal").tap()
    seite.locator("#dialog [name=saalname]").fill("Bürgerhaus")
    seite.locator("#dialog [name=breite]").fill("12")
    seite.locator("#dialog [name=tiefe]").fill("6.5")
    seite.locator("#dialog [name=seite-links]").select_option("wand")
    pruefe(seite.evaluate("[...document.querySelectorAll('#dialog input, #dialog select')].every((e) => parseFloat(getComputedStyle(e).fontSize) >= 16) && document.documentElement.scrollWidth <= innerWidth"),
           "„Neuer Saal“ passt aufs Handy, Felder groß genug")
    foto(seite, "vorlagen-handy-saal")
    dialog_knopf(seite, "Speichern")
    warte(seite, "z.vorlagen.length === 1")
    pruefe(vl.locator(".v-info").inner_text().startswith("12 × 6,5 m"), "Saal steht mit seinen Maßen unter „Vorlagen“")
    vl.get_by_role("button", name="Bearbeiten").tap()
    seite.locator("#dialog [name=tiefe]").fill("7")
    dialog_knopf(seite, "Speichern")
    seite.wait_for_function("document.querySelector('#vorlagen .v-info').textContent.startsWith('12 × 7 m')")
    pruefe(zw(seite, "z.vorlagen.length") == 1 and zw(seite, "z.vorlagen[0].buehne.seiten.links") == "wand", "Saal bearbeitet, nicht verdoppelt")
    vl.get_by_role("button", name="Neue Gruppe").tap()
    seite.locator("#dialog [name=gruppenname]").fill("Garde")
    for i, n in enumerate(("Anna Test", "Ben Test", "Cleo Test")):
        seite.locator("#gruppe-plus").tap()
        seite.locator("#gruppe-zeilen li:last-child [data-g=name]").fill(n)
    pruefe(seite.evaluate("[...document.querySelectorAll('#gruppe-zeilen li')].every((l) => l.scrollWidth <= l.clientWidth && l.getBoundingClientRect().right <= innerWidth)"), "Gruppe bearbeiten passt aufs Handy")
    foto(seite, "vorlagen-handy-gruppe")
    dialog_knopf(seite, "Speichern")
    warte(seite, "z.vorlagen.length === 2")
    vl.scroll_into_view_if_needed()
    pruefe(seite.evaluate("document.documentElement.scrollWidth <= innerWidth"), "Vorlagen: kein seitliches Scrollen")
    foto(seite, "vorlagen-handy")
    # Neuer Tanz mit Saal und einem Teil der Gruppe
    seite.locator("#neuer-tanz").tap()
    seite.locator("#dialog [name=name]").fill("Vorlagentanz")
    seite.locator("#dialog [name=saal]").select_option(label="Bürgerhaus")
    seite.locator("#dialog [name=gruppe]").select_option(label="Garde (3)")
    seite.locator("#dialog [name=mit][value='Cleo Test']").uncheck()
    dialog_knopf(seite, "Anlegen")
    pwarte(seite, "z.tanz && z.tanz.name === 'Vorlagentanz'")
    pruefe(pz(seite, "[z.tanz.buehne.breite, z.tanz.buehne.tiefe, z.tanz.personen.length]") == [12, 7, 2], "neuer Tanz mit Saal und zwei Personen aus der Gruppe")
    # Später den Rest der Gruppe dazu
    seite.locator("[data-pr=menue]").tap()
    seite.locator("#pr-blatt [data-pr=personen]").tap()
    seite.locator("#pr-blatt [data-pr=aus-gruppe]").tap()
    dialog_knopf(seite, "Hinzufügen")
    pwarte(seite, "z.tanz.personen.length === 3")
    pruefe(seite.locator("#pr-blatt .pr-wer li").count() == 3, "„Aus Gruppe hinzufügen“ holt die fehlende Person nach")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()
    # Aus dem Tanz speichern
    for art, name in (("Saal", "Halle"), ("Gruppe", "Alle drei")):
        seite.locator("[data-pr=menue]").tap()
        seite.locator("#pr-blatt [data-pr=vorlage-speichern]").tap()
        if art == "Saal": foto(seite, "vorlagen-handy-speichern")
        dialog_knopf(seite, art)
        seite.wait_for_selector("#dialog[open] input[name=name]")
        namen_eingeben(seite, name)
    warte(seite, "z.vorlagen.length === 4")
    seite.locator("[data-pr=menue]").tap()
    seite.locator("#pr-blatt [data-pr=vorlage-speichern]").tap()
    dialog_knopf(seite, "Neuen Tanz daraus anlegen")
    seite.wait_for_selector("#dialog[open] [name=kopie]")
    seite.locator("#dialog [name=name]").fill("Kopie")
    dialog_knopf(seite, "Anlegen")
    pwarte(seite, "z.tanz && z.tanz.name === 'Kopie'")
    pruefe(pz(seite, "z.tanz.personen.length") == 3 and seite.locator("#tanz").is_hidden(), "Saal und Gruppe aus dem Tanz gespeichert, neuer Tanz daraus angelegt")
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


# Wie Safari am iPhone: MOV wird abgelehnt, die herausgeholte Tonspur (M4A) gelesen. AAC kann das Test-Chromium nicht,
# deshalb kommt für die M4A-Datei eine bekannte Aufnahme zurück; H.264 auch nicht, zu sehen ist deshalb ein anderes Bild.
WIE_SAFARI = """([wav, bild]) => {
  const adresse = URL.createObjectURL, ersatz = new Blob([Uint8Array.from(atob(bild), (c) => c.charCodeAt(0))]);
  URL.createObjectURL = (b) => adresse.call(URL, /quicktime|\\.mov/.test(b.type + (b.name || "")) ? ersatz : b);
  const echt = OfflineAudioContext.prototype.decodeAudioData, bytes = Uint8Array.from(atob(wav), (c) => c.charCodeAt(0));
  window.__gelesen = [];
  OfflineAudioContext.prototype.decodeAudioData = function (daten, ok, nein) {
    const art = String.fromCharCode(...new Uint8Array(daten.slice(4, 12)));
    if (art.startsWith("ftyp")) window.__gelesen.push(art);
    if (art.startsWith("ftypqt")) { const e = new DOMException("Decoding failed", "EncodingError"); nein && nein(e); return Promise.reject(e); }
    return echt.call(this, art === "ftypM4A " ? bytes.slice().buffer : daten, ok, nein);
  };
}"""


def handy_film(browser, basis):
    """Nutzer 22.12.2026: Ton eines iPhone-Videos ließ sich nicht lesen, Musik beim Zuordnen nicht abspielen."""
    print("Reihe: Video vom iPhone am Handy")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True, device_scale_factor=2)
    pfad = os.path.join(TMP, "film-tanz.wostehich.json")
    inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
    inhalt["musik"]["daten"] = base64.b64encode(musik_zufall(40)).decode()
    inhalt["tanz"]["musik"]["dauer"] = 40
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    importieren(seite, pfad)
    film = os.path.join(os.path.dirname(os.path.abspath(__file__)), "daten", "iphone-art.mov")
    seite.evaluate(WIE_SAFARI, [base64.b64encode(aufnahme(12.0, 14)).decode(), base64.b64encode(open(testvideo(browser), "rb").read()).decode()])
    hinzufuegen(seite, "video-suchen", film)
    pwarte(seite, "z.tanz.videos.length === 1 && z.ton.get(z.tanz.videos[0].id) !== 'sucht'", 30000)
    r = pz(seite, "[z.ton.get(z.tanz.videos[0].id), z.tanz.videos[0].start]")
    pruefe(r[0] == "sicher" and abs(r[1] - 12) < 0.05 and seite.evaluate("window.__gelesen") == ["ftypM4A "], f"MOV vom iPhone: Tonspur herausgeholt und Stelle gefunden ({r})")
    pwarte(seite, "z.videoId === z.tanz.videos[0].id")
    pruefe(seite.locator("#pr-video").is_visible(), "das gefundene Video ist gleich zu sehen")
    # Abspielen direkt am Video
    knopf = seite.locator("#pr-ueber [data-pr=video-spielen]")
    knopf.scroll_into_view_if_needed()
    pruefe(sichtbar_frei(seite, "#pr-ueber [data-pr=video-spielen]") and sichtbar_frei(seite, ".pr-spielen"), "„Abspielen“ am Video und am Pult sichtbar")
    foto(seite, "film-handy")
    knopf.tap()
    pwarte(seite, "z.phase === 'spielt' && document.getElementById('pr-audio').currentTime > 12.4 && !document.getElementById('pr-audio').muted")
    pruefe(True, "„Abspielen“ startet die Musik am Anfang des Videos")
    seite.locator("[data-pr=video-schub][data-d='0.1']").tap()
    pruefe(pz(seite, "z.phase") == "spielt" and pz(seite, "z.fenster") == "videos", "Verschieben, während die Musik läuft")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'stopp'")
    # Der Browser bricht den Start ab: einmal neu laden, dann spielt es an derselben Stelle
    seite.evaluate("""() => { const a = document.getElementById('pr-audio'), echt = a.play.bind(a); let n = 0; window.__starts = () => n;
      a.play = () => (n++ < 1 ? Promise.reject(new DOMException('abgebrochen', 'AbortError')) : echt()); }""")
    knopf.tap()
    pwarte(seite, "z.phase === 'spielt' && document.getElementById('pr-audio').currentTime > 12.4")
    pruefe(seite.evaluate("__starts()") == 2 and seite.locator("#pr-meldung").is_hidden(), "Start abgebrochen: Musik wird neu geladen und spielt")
    seite.locator(".pr-spielen").tap()
    seite.evaluate("() => { document.getElementById('pr-audio').play = () => Promise.reject(new DOMException('geht nicht', 'NotSupportedError')); }")
    knopf.tap()
    seite.locator("#pr-meldung", has_text="NotSupportedError").wait_for()
    pruefe(pz(seite, "z.phase") == "stopp", "geht es gar nicht, steht der Grund da")
    seite.evaluate("delete document.getElementById('pr-audio').play")
    # Ton nicht lesbar: der Grund steht dabei
    seite.evaluate("() => { OfflineAudioContext.prototype.decodeAudioData = () => Promise.reject(new DOMException('x', 'EncodingError')); }")
    seite.locator("[data-pr=video-ton]").tap()
    seite.locator("#pr-ueber .pr-ton.fehler").wait_for()
    t = seite.locator("#pr-ueber").inner_text()
    pruefe("Bitte von Hand zuordnen. (EncodingError, " in t and "1 MB)" in t, f"Ton nicht lesbar: Hinweis mit Grund, Art und Größe ({t[90:330]!r})")
    # Tanz ohne Musik: sagt, was fehlt
    seite.evaluate(f"{PR}.z.musikBlob = null")
    seite.locator("[data-pr=video-ton]").tap()
    seite.locator("#pr-ueber", has_text="noch keine Musik").wait_for()
    pruefe(True, "ohne Musik: „Dieser Tanz hat noch keine Musik“ statt „Ton ließ sich nicht lesen“")
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


# Wie das iPhone: Sprünge werden übergangen, solange das Element seit dem Laden noch nicht gespielt hat
SPRUNG_TAUB = """(id) => { const v = document.getElementById(id), d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
  let lief = false; v.addEventListener('playing', () => { lief = true; }); v.addEventListener('emptied', () => { lief = false; });
  Object.defineProperty(v, 'currentTime', { configurable: true, get() { return d.get.call(v); }, set(x) { if (lief) d.set.call(v, x); } }); }"""
# Der Browser bricht jeden Start der Musik n-mal ab, bevor er gelingt
START_ABBRUCH = """(n) => { const a = document.getElementById('pr-audio'), echt = HTMLMediaElement.prototype.play; let i = 0;
  a.play = function () { return i++ % (n + 1) < n ? Promise.reject(new DOMException('x', 'AbortError')) : echt.call(a); }; }"""


def sprung(browser, basis):
    """Nutzer 22.12.2026: im Überblick an eine Stelle mit Video gesprungen, die Musik fing ganz von vorne an."""
    print("Reihe: Springen an Stellen mit Video")
    pfad = os.path.join(TMP, "sprung-tanz.wostehich.json")
    inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
    inhalt["musik"]["daten"] = base64.b64encode(musik_zufall(40)).decode()
    inhalt["tanz"]["musik"]["dauer"] = 40
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    clip = os.path.join(TMP, "sprung-aufnahme.mp4")
    open(clip, "wb").write(aufnahme(5.0, 27))
    for ton in ("musik", "video"):
        for name, taub, abbrueche in (("ohne Störung", [], 0), ("Start einmal abgebrochen", ["pr-audio"], 1), ("Musik neu geladen, Sprung übergangen", ["pr-audio", "pr-video"], 2)):
            fehler = []
            kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
            importieren(seite, pfad)
            stelle(seite, 5)
            hinzufuegen(seite, "video-einsetzen", clip)
            pwarte(seite, "z.tanz.videos.length === 1 && z.videoId && document.getElementById('pr-video').readyState >= 1")
            seite.locator("#pr-ueber [data-pr=fenster-zu]").tap()
            if ton == "video": reiter(seite, "vid")
            for el in taub: seite.evaluate(SPRUNG_TAUB, el)
            seite.locator(".pr-spielen").tap()
            pwarte(seite, "z.phase === 'spielt' && P.position() > 0.2")
            if abbrueche: seite.evaluate(START_ABBRUCH, abbrueche)
            r, orte = rechteck(seite, "#pr-ueberblick"), []
            for ziel in (20, 8, 36, 15):
                seite.touchscreen.tap(r["l"] + r["b"] * ziel / 40, r["o"] + r["h"] / 2)
                # wirklich zu hören: die Stelle der Quelle selbst, nicht nur die Anzeige
                quelle = "video" if ton == "video" and ziel != 36 else "musik"
                hoert = "(z.quelle === 'video' ? z.tanz.videos[0].start + document.getElementById('pr-video').currentTime : document.getElementById('pr-audio').currentTime)"
                pwarte(seite, f"z.phase === 'spielt' && z.quelle === '{quelle}' && {hoert} > {ziel} + 0.15 && {hoert} < {ziel} + 3 && Math.abs(P.position() - {hoert}) < 0.4")
                orte.append(round(pz(seite, "P.position()"), 1))
            pruefe(not fehler, f"Ton {ton}, {name}: spielt ab 0:20, 0:08, 0:36, 0:15 ({orte})")
            kontext.close()


def video_ton(browser, basis):
    """Nutzer 22.12.2026: auf den Ton des Videos umschalten, wenn Bild und Musik nicht ganz zusammenpassen; zum Üben weitergeben am Handy."""
    print("Reihe: Ton aus dem Video, Weitergeben am Handy")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True, device_scale_factor=2)
    pfad = os.path.join(TMP, "ton-tanz.wostehich.json")
    inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
    inhalt["musik"]["daten"] = base64.b64encode(musik_zufall(40)).decode()
    inhalt["tanz"]["musik"]["dauer"] = 40
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    importieren(seite, pfad)
    clip = os.path.join(TMP, "ton-aufnahme.mp4")
    open(clip, "wb").write(aufnahme(10.0, 8))
    stelle(seite, 10)
    hinzufuegen(seite, "video-einsetzen", clip)
    pwarte(seite, "z.tanz.videos.length === 1 && z.videoId && document.getElementById('pr-video').readyState >= 1")
    seite.locator("#pr-ueber [data-pr=video-spielen]").tap()
    pwarte(seite, "P.position() > 10.3 && z.quelle === 'musik' && !document.getElementById('pr-audio').paused && document.getElementById('pr-video').muted")
    pruefe(True, "beim Zuordnen spielt die Musik, das Video läuft stumm mit")
    seite.locator(".pr-spielen").tap()
    seite.locator("#pr-ueber [data-pr=fenster-zu]").tap()
    reiter(seite, "vid")
    # Welche Quelle ist zu hören? [Musik spielt hörbar, Video spielt hörbar, Stelle laut Anzeige, Stelle laut Video]
    HOERT = """(() => { const a = document.getElementById('pr-audio'), v = document.getElementById('pr-video'), P = window.tanzapp.probe, x = P.z.tanz.videos[0];
      return [!a.paused && !a.muted, !v.paused && !v.muted, P.position(), x.start + v.currentTime]; })()"""
    nur_video = "!document.getElementById('pr-video').paused && !document.getElementById('pr-video').muted && document.getElementById('pr-audio').paused && z.quelle === 'video'"
    nur_musik = "!document.getElementById('pr-audio').paused && !document.getElementById('pr-audio').muted && document.getElementById('pr-video').muted && z.quelle === 'musik'"
    stelle(seite, 11)
    foto(seite, "ton-video")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'spielt' && P.position() > 11.4 && " + nur_video)
    h = seite.evaluate(HOERT)
    pruefe(not h[0] and h[1] and abs(h[2] - h[3]) < 0.2, f"Reiter „Video“: nur das Video ist zu hören, die Anzeige folgt ihm ({h})")
    reiter(seite, "auf")
    pwarte(seite, "z.phase === 'spielt' && P.position() > 12 && " + nur_musik)
    pruefe(abs(seite.evaluate(HOERT)[2] - musik_t(seite)) < 0.2 and musik_t(seite) < 14, "zur „Aufstellung“: an derselben Stelle weiter mit der Musik")
    reiter(seite, "vid")
    pwarte(seite, "P.position() > 13.2 && " + nur_video)
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'stopp' && document.getElementById('pr-video').paused && document.getElementById('pr-video').muted")
    t = musik_t(seite)
    pruefe(13 < t < 15, f"angehalten: alles still, Stelle gemerkt ({t:.2f})")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, f"P.position() > {t} + 0.3 && " + nur_video)
    pruefe(True, "weiter: gleich wieder mit dem Ton des Videos")
    seite.locator("[data-pr=schritt][data-d='-5']").tap()
    pwarte(seite, "z.phase === 'spielt' && P.position() < 10 && " + nur_musik)
    pruefe(True, "5 s zurück vor das Video: dort spielt die Musik")
    pwarte(seite, "P.position() > 10.3 && " + nur_video)
    pruefe(True, "am Anfang des Videos übernimmt sein Ton von selbst")
    reiter(seite, "auf")
    pwarte(seite, "z.phase === 'spielt' && " + nur_musik)
    pruefe(True, "anderer Reiter, Video nicht zu sehen: die Musik spielt weiter")
    reiter(seite, "vid")
    pwarte(seite, nur_video)
    stelle(seite, 17)
    seite.wait_for_function("window.tanzapp.probe.z.phase === 'stopp' || window.tanzapp.probe.z.quelle === 'video'")
    if pz(seite, "z.phase") == "stopp": seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'spielt' && P.position() > 18.3 && " + nur_musik)
    pruefe(True, "nach dem Ende des Videos spielt die Musik weiter")
    # Wiederholen eines Teils: am Ende Pause, dann wieder von vorn mit Videoton
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'stopp'")
    seite.evaluate(f"(() => {{ const P = {PR}; P.z.tanz.sequenzen.push({{ id: 'kurz', art: 'eigen', name: 'Kurz', von: 11, bis: 12.5 }}); P.z.pause = 0; P.z.wiederholen = true; P.z.vorlauf = 0; P.z.seqId = 'kurz'; P.z.start = 11; }})()")
    seite.locator(".pr-nochmal").tap()
    pwarte(seite, "P.position() > 12.1 && " + nur_video)
    pwarte(seite, "P.position() < 11.8 && P.position() > 11.1 && " + nur_video)
    pruefe(True, "Wiederholen geht auch mit dem Ton des Videos")
    # Der Browser verlangt noch ein Tippen; dann spielt es
    seite.locator(".pr-spielen").tap()
    seite.evaluate("() => { document.getElementById('pr-video').play = () => Promise.reject(new DOMException('x', 'NotAllowedError')); }")
    seite.locator(".pr-nochmal").tap()
    seite.locator("#pr-meldung", has_text="noch einmal auf Abspielen tippen").wait_for()
    pruefe(pz(seite, "[z.phase, z.reiter]") == ["stopp", "vid"], "Browser verlangt ein Tippen: Hinweis, das Video bleibt")
    seite.evaluate("() => { delete document.getElementById('pr-video').play; }")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, nur_video)
    seite.locator(".pr-spielen").tap()
    # Das Video geht gar nicht: einmal neu laden, dann Aufstellung und Musik, mit Hinweis
    seite.evaluate("() => { document.getElementById('pr-video').play = () => Promise.reject(new DOMException('x', 'NotSupportedError')); }")
    seite.locator(".pr-nochmal").tap()
    seite.locator("#pr-meldung", has_text="Weiter mit Aufstellung und Musik").wait_for()
    pwarte(seite, "z.phase === 'spielt' && !document.getElementById('pr-audio').paused && !document.getElementById('pr-audio').muted")
    pruefe(pz(seite, "z.reiter") == "auf" and seite.locator(".pr-bild.auf").is_visible(), "lässt sich das Video nicht abspielen: Aufstellung und Musik, mit Hinweis")
    seite.evaluate("() => { delete document.getElementById('pr-video').play; }")
    seite.locator(".pr-spielen").tap()
    reiter(seite, "vid")
    # Aufnahme ohne Ton: steht dabei (Tonspur im künstlichen Film unkenntlich gemacht)
    pruefe(seite.locator("#pr-ohneton").is_hidden(), "Video mit Ton: kein Hinweis")
    mov = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "daten", "iphone-art.mov"), "rb").read().replace(b"soun", b"text")
    seite.evaluate(f"(b) => {{ const z = {PR}.z, id = z.tanz.videos[0].id; window.__echt = [id, z.dateien.get(id), z.nurHier.get(id)]; z.nurHier.delete(id); z.dateien.set(id, new Blob([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))])); }}", base64.b64encode(mov).decode())
    stelle(seite, 11)
    seite.locator("#pr-ohneton").wait_for()
    pruefe(sichtbar_frei(seite, "#pr-video-ecke"), "Aufnahme ohne Tonspur: „Video ohne Ton“ steht im Bild")
    foto(seite, "ton-ohne")
    seite.evaluate(f"() => {{ const z = {PR}.z; z.dateien.set(__echt[0], __echt[1]); if (__echt[2]) z.nurHier.set(__echt[0], __echt[2]); }}")

    # Zwei Videos an derselben Stelle: beim Wechsel spielt der Ton des gewählten, an derselben Stelle in der Musik
    clip2 = os.path.join(TMP, "ton-zweite.mp4")
    open(clip2, "wb").write(aufnahme(9.0, 12))
    stelle(seite, 9)
    hinzufuegen(seite, "video-einsetzen", clip2)
    pwarte(seite, "z.tanz.videos.length === 2")
    seite.locator("#pr-ueber [data-pr=fenster-zu]").tap()
    stelle(seite, 11)
    pwarte(seite, "z.videoId === z.tanz.videos[1].id && document.getElementById('pr-video').readyState >= 1")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.tonId === z.tanz.videos[1].id && P.position() > 11.5 && " + nur_video)
    vorher = pz(seite, "P.position()")
    seite.locator("#pr-video-wahl button", has_text="ton-aufnahme").tap()
    pwarte(seite, "z.tonId === z.tanz.videos[0].id && " + nur_video)
    h = seite.evaluate(HOERT)
    pruefe(vorher <= h[2] < vorher + 3 and abs(h[2] - h[3]) < 0.2, f"anderes Video gewählt: dessen Ton spielt, gleiche Stelle ({vorher:.2f} -> {h[2]:.2f})")
    seite.locator(".pr-spielen").tap()

    # Zum Üben weitergeben am Handy
    seite.locator(".pr-menue-knopf").tap()
    seite.locator("#pr-blatt [data-pr=tanz-sichern]").tap()
    seite.locator("#pr-blatt [data-pr=weitergeben]").tap()
    haken = seite.locator("#pr-blatt [data-feld=fotos]")
    pruefe(not haken.is_checked(), "Weitergeben am Handy: Porträtfotos sind aus")
    seite.locator("#pr-blatt [data-feld=videos]").uncheck()
    foto(seite, "weitergeben-handy")
    with seite.expect_download() as dl:
        seite.locator("[data-pr=weitergeben-ja]").tap()
    ziel = os.path.join(TMP, "handy-ueben.tanz-mit-mir.json")
    dl.value.save_as(ziel)
    j = json.load(open(ziel, encoding="utf-8"))
    pruefe("(zum Üben)" in dl.value.suggested_filename and j["tanz"]["nurAnsehen"] and all(p["foto"] is None for p in j["tanz"]["personen"]) and j["musik"],
           "Datei zum Üben: nur ansehen, ohne Porträts, mit Musik")
    pruefe(pz(seite, "z.tanz.nurAnsehen") is False or not pz(seite, "z.tanz.nurAnsehen"), "der eigene Tanz bleibt bearbeitbar")
    seite.locator(".pr-menue-knopf").tap()
    seite.locator("#pr-blatt [data-pr=tanz-sichern]").tap()
    seite.locator("#pr-blatt [data-pr=weitergeben]").tap()
    haken.check()
    seite.locator("#pr-blatt [data-feld=videos]").uncheck()
    with seite.expect_download() as dl:
        seite.locator("[data-pr=weitergeben-ja]").tap()
    dl.value.save_as(ziel)
    pruefe(json.load(open(ziel, encoding="utf-8"))["tanz"]["personen"][0]["foto"] is not None, "Haken gesetzt: Porträts sind dabei")
    seite.set_viewport_size({"width": 844, "height": 390})
    stelle(seite, 11)
    pwarte(seite, "z.videoId && document.getElementById('pr-video').readyState >= 1")
    pruefe(sichtbar_frei(seite, "#pr-video-ecke"), "quer: „Ändern“ am Video frei")
    foto(seite, "ton-quer")
    # Großer Bildschirm: erst Aufstellung mit Musik, das Video auf Tippen daneben
    seite.set_viewport_size({"width": 1280, "height": 800})
    reiter_js = seite.locator("#pr-film-dazu")
    reiter_js.tap()
    ruhig(seite)
    breit = rechteck(seite, ".pr-bild.auf")["b"]
    pruefe(reiter_js.inner_text() == "Video ansehen" and seite.locator(".pr-bild.vid").is_hidden() and seite.locator("#pr-teile").is_visible(), "Monitor: Aufstellung und Teile, dazu „Video ansehen“")
    foto(seite, "ton-monitor-ohne")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "P.position() > 11.3 && " + nur_musik)
    reiter_js.tap()
    pwarte(seite, "P.position() > 11.8 && P.position() < 15 && " + nur_video)
    pruefe(reiter_js.inner_text() == "Video schließen" and all(seite.locator(q).is_visible() for q in (".pr-bild.vid", ".pr-bild.auf", "#pr-teile")) and rechteck(seite, ".pr-bild.auf")["b"] < breit, "Monitor: Video steht daneben und läuft mit eigenem Ton")
    foto(seite, "ton-monitor-mit")
    reiter_js.tap()
    pwarte(seite, nur_musik)
    pruefe(seite.locator(".pr-bild.vid").is_hidden(), "Monitor: „Video schließen“, die Musik spielt weiter")
    seite.locator(".pr-spielen").tap()
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


# Hält den Speicher ms lang besetzt: Jeder andere Zugriff wartet so lange (wie ein iPhone, das große Dateien liest)
SPEICHER_BESETZT = """(ms) => new Promise((ok) => { const r = indexedDB.open('wostehich'); r.onsuccess = () => { const ende = performance.now() + ms, st = r.result.transaction(['taenze', 'musik', 'videos'], 'readwrite').objectStore('taenze');
  const weiter = () => { if (performance.now() < ende) st.get('x').onsuccess = weiter; else setTimeout(() => r.result.close(), 0); }; weiter(); ok(); }; })"""


# Wie das iPhone: Ton nur nach frischem Tippen (oder wenn das Element schon einmal so gestartet ist), Sprünge vor dem
# ersten Abspielen seit dem Laden werden übergangen; zählt außerdem, wie oft ein Video geladen wird
WIE_IPHONE = """(() => { const P = HTMLMediaElement.prototype, echt = P.play, d = Object.getOwnPropertyDescriptor(P, 'currentTime'), frei = new WeakSet(), lief = new WeakSet();
 let tipp = -1e9; const aktiv = () => performance.now() - tipp < 1000; addEventListener('touchend', () => { tipp = performance.now(); }, true); window.__geladen = 0; window.__gesperrt = [];
 P.play = function () { if (aktiv()) frei.add(this); if (!frei.has(this)) { window.__gesperrt.push(this.tagName); return Promise.reject(new DOMException('x', 'NotAllowedError')); } return echt.call(this); };
 const laden = P.load; P.load = function () { if (aktiv()) frei.add(this); return laden.call(this); };
 document.addEventListener('playing', (e) => lief.add(e.target), true); document.addEventListener('emptied', (e) => lief.delete(e.target), true);
 document.addEventListener('loadstart', (e) => { if (e.target.tagName === 'VIDEO') window.__geladen++; }, true);
 Object.defineProperty(P, 'currentTime', { configurable: true, get() { return d.get.call(this); }, set(x) { if (lief.has(this)) d.set.call(this, x); } }); })();"""


# Nachbau des iPhones (Annahme, passend zu den Beobachtungen des Nutzers vom 23.12.2026: fünf kurze Videos machen Probleme, ein
# langes nicht): Nur drei Medien bleiben bereit. Wer länger nicht gespielt hat, wird „kalt“: Sprünge werden übergangen, play()
# wirkt erst nach Sekunden.
KALT = """(() => { const PLAETZE = 3, WARM = { AUDIO: 7000, VIDEO: 1500 }, P = HTMLMediaElement.prototype;
  const d = (n) => Object.getOwnPropertyDescriptor(P, n), ct = d("currentTime"), rs = d("readyState"), ps = d("paused"), play = P.play, pause = P.pause;
  const folge = [], kalt = new Map(); window.__kalt = () => [...kalt.keys()].map((e) => e.id || e.tagName);
  const benutzt = (e) => { const el = e.target; if (!(el instanceof HTMLMediaElement) || kalt.has(el)) return; const i = folge.indexOf(el); if (i >= 0) folge.splice(i, 1); folge.push(el);
    for (const x of folge.slice(0, -PLAETZE)) if (ps.get.call(x) && x.isConnected && x.hasAttribute("src")) { kalt.set(x, { uhr: 0, offen: [] }); folge.splice(folge.indexOf(x), 1); } };
  for (const a of ["playing", "pause"]) document.addEventListener(a, benutzt, true);
  const warm = (el) => { const k = kalt.get(el); kalt.delete(el); if (k.offen.length) play.call(el).then(() => k.offen.forEach((o) => o[0]()), (f) => k.offen.forEach((o) => o[1](f))); };
  P.play = function () { const k = kalt.get(this); if (!k) return play.call(this); if (!k.uhr) k.uhr = setTimeout(warm, WARM[this.tagName], this); return new Promise((ja, nein) => k.offen.push([ja, nein])); };
  P.pause = function () { const k = kalt.get(this); if (!k) return pause.call(this); const o = k.offen.splice(0); if (o.length) { o.forEach((x) => x[1](new DOMException("angehalten", "AbortError"))); setTimeout(() => this.dispatchEvent(new Event("pause"))); } };
  Object.defineProperty(P, "paused", { configurable: true, get() { const k = kalt.get(this); return k ? !k.offen.length : ps.get.call(this); } });
  Object.defineProperty(P, "readyState", { configurable: true, get() { return kalt.has(this) ? Math.min(1, rs.get.call(this)) : rs.get.call(this); } });
  Object.defineProperty(P, "currentTime", { configurable: true, get() { return ct.get.call(this); }, set(x) { if (!kalt.has(this)) ct.set.call(this, x); } });
})();"""


def kalte_musik(browser, basis):
    """Nutzer 23.12.2026: „ich öffne sie, klicke auf Play. Musik läuft nach ein paar Sekunden los … Wenn ich in der gesamtkurve
    irgendwo hinspringe passiert gar nichts, teilkurve springt wieder zum Anfang.“"""
    print("Reihe: Musik nach dem Laden mehrerer Videos")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
    pfad, clip = os.path.join(TMP, "kalt-tanz.wostehich.json"), os.path.join(TMP, "kalt-aufnahme.mp4")
    inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
    inhalt["musik"]["daten"] = base64.b64encode(musik_zufall(60)).decode()
    inhalt["tanz"]["musik"]["dauer"] = 60
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    importieren(seite, pfad)
    open(clip, "wb").write(aufnahme(5.0, 6))
    seite.set_input_files("#tanz-oeffnen", [])
    seite.evaluate("""async (daten) => { const S = await import('./js/speicher.js'), t = window.tanzapp.probe.z.tanz, b = await (await fetch('data:audio/wav;base64,' + daten)).blob();
      for (let i = 0; i < 5; i++) { await S.videoSpeichern('k' + i, b); t.videos.push({ id: 'k' + i, name: 'Clip ' + (i + 1), dauer: 6, start: 10 + i * 9, tempo: 1 }); } await S.tanzSpeichern(t); }""", base64.b64encode(open(clip, "rb").read()).decode())
    kontext.add_init_script(KALT)
    # Wie am iPhone des Nutzers (Version 58): Stumm angespielt kommt die Musik nicht voran
    kontext.add_init_script("""(() => { const P = HTMLMediaElement.prototype, play = P.play; window.__stumm = 0;
      P.play = function () { if (this.id === 'pr-audio' && this.muted) { window.__stumm++; return Promise.resolve(); } return play.call(this); }; })();""")
    zur_liste(seite)
    seite.reload()
    seite.wait_for_function("window.tanzapp && window.tanzapp.bereit")
    seite.get_by_role("button", name="Beispieltanz öffnen").tap()
    pwarte(seite, "z.tanz && !z.laedt", timeout=40000)
    pruefe(seite.evaluate("__stumm") == 0 and not pz(seite, "z.musikFehlt") and seite.locator("#pr-meldung").is_hidden(), "beim Öffnen wird die Musik nicht stumm angespielt, keine Meldung „noch nicht bereit“")
    pruefe("pr-audio" not in seite.evaluate("__kalt()"), f"nach dem Laden von fünf Videos ist die Musik bereit (kalt: {seite.evaluate('__kalt()')})")
    # Mit Vorlauf 2 s ab 0:00 (Bild des Nutzers vom 23.12.2026): sofort der Countdown, danach die Musik genau einmal
    seite.evaluate("() => { window.tanzapp.probe.z.vorlauf = 2; }")
    seite.evaluate("""() => { const a = document.getElementById('pr-audio'); window.__laeuft = 0; window.__geleert = 0; window.__t0 = performance.now();
      a.addEventListener('playing', () => { window.__laeuft++; }); a.addEventListener('emptied', () => { window.__geleert++; }); }""")
    seite.locator(".pr-spielen").tap()
    seite.locator("#pr-countdown").wait_for()  # erscheint mit dem nächsten Bild
    ms = round(seite.evaluate("performance.now() - __t0"))
    pruefe(ms < 600 and seite.locator("#pr-countdown").is_visible(), f"Vorlauf 2 s ab 0:00: Der Countdown kommt sofort ({ms} ms)")
    pwarte(seite, "z.phase === 'spielt' && P.position() > 0.1")
    ms = round(seite.evaluate("performance.now() - __t0"))
    seite.wait_for_timeout(5500)  # echter Zeitgeber: Nach 5 s ohne Bewegung lädt die App neu
    zahl = seite.evaluate("[__laeuft, __geleert, __stumm]")
    pruefe(1900 < ms < 3200 and zahl == [1, 0, 0] and pz(seite, "P.position()") > 5, f"danach startet die Musik genau einmal, ohne Neuladen und ohne stummes Anspielen ({ms} ms, {zahl})")
    seite.locator(".pr-spielen").tap()
    seite.evaluate("() => { window.tanzapp.probe.z.vorlauf = 0; window.__t0 = performance.now(); }")
    ab = pz(seite, "P.position()")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, f"z.phase === 'spielt' && P.position() > {ab} + 0.1")
    ms = round(seite.evaluate("performance.now() - __t0"))
    pruefe(ms < 1000, f"erster Tipp auf Abspielen: Musik läuft sofort ({ms} ms)")
    # Messwerte im Menü: Öffnen und erster Start stehen da, ohne Namen
    seite.wait_for_timeout(600)
    seite.locator(".pr-menue-knopf").tap()
    seite.locator("#pr-blatt [data-pr=messwerte]").tap()
    werte = seite.locator("#pr-blatt .pr-mess").inner_text()
    pruefe(all(w in werte for w in ("Video 1 von 5", "Video 5 von 5", "Musik", "Erstes Abspielen", "Browser meldet: läuft", "Stelle bewegt sich")) and "neu" not in werte and "Clip" not in werte, f"Messwerte zeigen Öffnen und ersten Start ({' | '.join(werte.split(chr(10)))[:600]})")
    passt = seite.evaluate("() => { const b = document.getElementById('pr-blatt'); return b.scrollWidth <= b.clientWidth + 1; }")
    pruefe(passt, "Messwerte passen in die Breite")
    foto(seite, "messwerte")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()
    if pz(seite, "z.phase") == "stopp":
        seite.locator(".pr-spielen").tap()
        pwarte(seite, "z.phase === 'spielt'")
    r = rechteck(seite, "#pr-ueberblick")
    for ziel in (40, 5, 52):
        seite.touchscreen.tap(r["l"] + r["b"] * ziel / 60, r["o"] + r["h"] / 2)
        seite.wait_for_timeout(700)
        ist = pz(seite, "P.position()")
        pruefe(ziel - 0.5 < ist < ziel + 3 and not seite.evaluate("document.getElementById('pr-audio').paused"), f"Sprung in der Gesamtkurve auf 0:{ziel:02d} spielt dort ({ist:.1f})")
        seite.wait_for_timeout(1500)
    # Wird die Musik trotzdem einmal kalt: Ziel bleibt stehen, die App sagt, dass sie lädt, und spielt dann dort
    seite.locator(".pr-spielen").tap()
    seite.evaluate("""() => { const a = document.getElementById('pr-audio'), d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime'), echt = a.play; let bis = Infinity; // kalt ab jetzt, 8 s ab dem ersten Sprung
      const kalt = () => performance.now() < bis; window.__springt = 0; a.pause(); d.set.call(a, 0);
      Object.defineProperty(a, 'currentTime', { configurable: true, get() { return kalt() ? 0 : d.get.call(this); }, set(x) { if (bis === Infinity) bis = performance.now() + 8000; if (kalt()) window.__springt++; else d.set.call(this, x); } });
      a.play = function () { return kalt() ? new Promise((r) => setTimeout(r, Math.min(8000, bis - performance.now()))).then(() => echt.call(a)) : echt.call(a); }; }""")
    seite.touchscreen.tap(r["l"] + r["b"] * 30 / 60, r["o"] + r["h"] / 2)
    seite.locator(".pr-spielen").tap()
    seite.locator("#pr-wartet").wait_for()
    foto(seite, "kalt-wartet")
    stellen, texte = [], set()
    for _ in range(14):
        stellen.append(round(pz(seite, "P.position()"), 1)); texte.add(seite.locator("#pr-wartet").inner_text() if seite.locator("#pr-wartet").is_visible() else "")
        seite.wait_for_timeout(500)
    pruefe(min(stellen) > 29, f"Musik 8 s lang nicht bereit: Das Ziel 0:30 bleibt stehen, nichts springt zum Anfang ({min(stellen)}–{max(stellen)})")
    pruefe(any("0:30" in t for t in texte), f"dabei steht da, dass geladen wird und wo es weitergeht ({sorted(texte)})")
    if pz(seite, "z.phase") == "stopp":
        seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'spielt' && !document.getElementById('pr-audio').paused && document.getElementById('pr-audio').currentTime > 30.2 && document.getElementById('pr-audio').currentTime < 45")
    seite.wait_for_timeout(400)
    pruefe(seite.locator("#pr-wartet").is_hidden(), "danach spielt sie ab 0:30, die Anzeige verschwindet")
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


def rueckkehr(browser, basis):
    """Zurück aus dem Hintergrund, und Videos, die Safari als ganze ZIP abgelegt hat."""
    print("Reihe: Zurück aus dem Hintergrund, Videos aus der ZIP")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
    importieren(seite, beispiel_tanz())
    film = testvideo(browser)
    stelle(seite, 5)
    hinzufuegen(seite, "video-einsetzen", film)
    pwarte(seite, "z.tanz.videos.length === 1 && P.filme().length === 1")
    seite.locator("#pr-ueber [data-pr=fenster-zu]").tap()
    stelle(seite, 9)
    seite.evaluate("""() => { let weg = false; Object.defineProperty(document, 'hidden', { configurable: true, get: () => weg }); window.__laedt = 0;
      new MutationObserver(() => { if (!document.getElementById('pr-lade').hidden) window.__laedt++; }).observe(document.getElementById('pr-lade'), { attributes: true, attributeFilter: ['hidden'] });
      window.__weg = (min) => { const echt = Date.now; weg = true; document.dispatchEvent(new Event('visibilitychange')); weg = false; Date.now = () => echt() + min * 60000; document.dispatchEvent(new Event('visibilitychange')); Date.now = echt; }; }""")
    seite.evaluate("__weg(1)")
    seite.wait_for_timeout(600)
    pruefe(seite.evaluate("__laedt") == 0 and not pz(seite, "z.laedt"), "kurz weg, nichts verloren: keine Anzeige")
    seite.evaluate("__weg(20)")
    seite.wait_for_function("__laedt === 1")
    pwarte(seite, "!z.laedt")
    pruefe(abs(pz(seite, "P.position()") - 9) < 0.3 and len(pz(seite, "P.filme()")) == 1, "lange weg: „Wird geladen“, danach dieselbe Stelle und das Video bereit")
    seite.evaluate("() => { document.getElementById('pr-audio').src = 'data:audio/wav;base64,AAAA'; }")
    seite.wait_for_function("__laedt === 2")
    pwarte(seite, "!z.laedt")
    pruefe(abs(pz(seite, "P.position()") - 9) < 0.3, "Musik vom Gerät geleert: lädt neu, dieselbe Stelle")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'spielt' && P.position() > 9.3")
    seite.evaluate("__weg(20)")
    seite.wait_for_timeout(600)
    pruefe(seite.evaluate("__laedt") == 2 and pz(seite, "z.phase") == "spielt", "Musik läuft: Zurückkommen stört nicht")
    seite.locator(".pr-spielen").tap()
    # Safari legte bis Version 49 zu jedem Video die ganze ZIP ab: wird erkannt und repariert
    erg = seite.evaluate("""async () => { const S = await import('./js/speicher.js'), D = await import('./js/datei.js'), t = window.tanzapp.probe.z.tanz, id = t.videos[0].id, gut = await S.videoLaden(id);
      const summe = async (b) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))].join(); const soll = await summe(gut);
      const zip = await D.tanzZuDatei(t, null, { videos: new Map([[id, gut]]) }); await S.videoSpeichern(id, new File([await zip.arrayBuffer()], 'x.webm'));
      const roh = () => new Promise((ok) => { const r = indexedDB.open('wostehich'); r.onsuccess = () => { r.result.transaction('videos').objectStore('videos').get(id).onsuccess = (e) => { r.result.close(); ok(e.target.result); }; }; });
      const gross = (w) => w.size ?? w.daten.byteLength; const vorher = gross(await roh()), da = await S.videoLaden(id), nachher = gross(await roh());
      const klein = await S.eigenstaendig(zip.slice(10, 5000)); return [vorher > gut.size, await summe(da) === soll, nachher === gut.size, await summe(klein) === await summe(zip.slice(10, 5000))]; }""")
    pruefe(erg == [True] * 4, f"Video liegt als ganze ZIP im Speicher: wird herausgeholt und richtig abgelegt ({erg})")
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


def voll_geladen(browser, basis):
    """Nutzer 23.12.2026: „Lade beim Öffnen des Tanzes wirklich alles!“ Alle Videos laufen vorab an; danach lädt kein Sprung mehr nach."""
    print("Reihe: Wirklich alles geladen")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
    pfad = os.path.join(TMP, "voll-tanz.wostehich.json")
    inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
    inhalt["musik"]["daten"] = base64.b64encode(musik_zufall(40)).decode()
    inhalt["tanz"]["musik"]["dauer"] = 40
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    importieren(seite, pfad)
    clip = os.path.join(TMP, "voll-aufnahme.mp4")
    open(clip, "wb").write(aufnahme(5.0, 8))
    for t in (2, 12, 22, 31):
        stelle(seite, t)
        hinzufuegen(seite, "video-einsetzen", clip)
        pwarte(seite, f"z.tanz.videos.some((v) => v.start === {t}) && z.videoId === z.tanz.videos.at(-1).id")
        seite.locator("#pr-ueber [data-pr=fenster-zu]").tap()
    reiter(seite, "vid")
    seite.evaluate(f"{PR}.gespeichert()")
    kontext.add_init_script(WIE_IPHONE)
    seite.reload()
    # Ohne Tippen darf das iPhone nichts abspielen: ein Knopf, wenn alles da ist
    los = seite.locator("#pr-lade-los")
    los.wait_for()
    pruefe("Bereit" in seite.locator("#pr-lade").inner_text() and pz(seite, "z.laedt") and seite.evaluate("document.querySelector('.pr-spieler').inert"), "nach dem Neuladen: alles geholt, „Los geht’s“ gibt frei")
    foto(seite, "voll-bereit")
    los.tap()
    pwarte(seite, "!z.laedt")
    pruefe(len(pz(seite, "P.filme()")) == 2 and seite.evaluate("__geladen") >= 4 and pz(seite, "z.unladbar.size") == 0 and not pz(seite, "z.musikFehlt"), f"alle vier Videos sind einmal angelaufen, zwei bleiben bereit, die Musik ist da ({seite.evaluate('__geladen')} Ladevorgänge)")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'spielt' && P.position() > 0.15")
    r, zeiten = rechteck(seite, "#pr-ueberblick"), []
    seite.evaluate("() => { window.__blenden = 0; const l = document.getElementById('pr-lade'); new MutationObserver(() => { if (!l.hidden) window.__blenden++; }).observe(l, { attributes: true, attributeFilter: ['hidden'] }); }")
    seite.touchscreen.tap(r["l"] + r["b"] * 3 / 40, r["o"] + r["h"] / 2)
    reiter(seite, "vid")
    for runde in (1, 2):
        for ziel in (24, 4, 33, 14):
            seite.evaluate("() => { window.__t0 = performance.now(); }")
            seite.touchscreen.tap(r["l"] + r["b"] * ziel / 40, r["o"] + r["h"] / 2)
            start = {24: 22, 4: 2, 33: 31, 14: 12}[ziel]
            pwarte(seite, f"z.phase === 'spielt' && z.quelle === 'video' && z.tanz.videos.find((v) => v.id === z.videoId)?.start === {start} && !document.getElementById('pr-video').paused && !document.getElementById('pr-video').seeking"
                   f" && Math.abs({start} + document.getElementById('pr-video').currentTime - P.position()) < 0.4 && P.position() >= {ziel} - 0.05 && P.position() < {ziel} + 1.5")
            zeiten.append(round(seite.evaluate("performance.now() - __t0")))
            seite.wait_for_timeout(1100)
    pruefe(max(zeiten) < 1500, f"acht Sprünge zwischen allen Videos ({zeiten} ms)")
    pruefe(seite.evaluate("__blenden") == 0, "beim Springen erscheint nie wieder „Wird geladen“ über allem")
    pruefe(seite.locator("#pr-film video.vorn").count() == 1 and seite.evaluate("[...document.querySelectorAll('#pr-film video')].filter((v) => !v.paused).length") == 1, "nur das sichtbare Video läuft")
    seite.locator(".pr-spielen").tap()
    # Entfernen und Schließen räumen auf
    seite.locator("#pr-video-ecke").tap()
    seite.locator("#pr-ueber [data-pr=video-entfernen]").tap()
    seite.locator("[data-pr=video-entfernen-ja]").tap()
    pwarte(seite, "z.tanz.videos.length === 3 && P.filme().length >= 1")
    zur_liste(seite)
    pruefe(seite.evaluate("document.querySelectorAll('#pr-film video').length") == 1, "Tanz geschlossen: Videos sind wieder freigegeben")
    # Aus der Liste geöffnet: Das Tippen auf „Öffnen“ genügt oft; sonst kommt der Knopf
    seite.get_by_role("button", name="Beispieltanz öffnen").tap()
    seite.wait_for_function(f"{PR}.z.tanz && (!{PR}.z.laedt || !document.getElementById('pr-lade-los').hidden)")
    if los.is_visible(): los.tap()
    pwarte(seite, "z.tanz && !z.laedt && P.filme().length === 2")
    pruefe(True, "aus der Liste geöffnet: wieder alles geladen")
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


# WebKit meldet beim ersten Abspielen nach einem Sprung „seeked“ und spielt manchmal trotzdem ab 0:00 (gemessen 23.12.2026)
BILD_FAENGT_VORN_AN = """() => { const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime'); window.__verfehlt = 0; window.__scharf = false;
  document.addEventListener('playing', (e) => { const v = e.target; if (window.__scharf && v.id === 'pr-video' && v.currentTime > 0.6) { window.__scharf = false; window.__verfehlt++; d.set.call(v, 0); } }, true); }"""


def bild_verfehlt(browser, basis):
    """Übergeht der Browser den Sprung des Bildes, steht es gleich wieder richtig, nicht erst nach über einer Sekunde."""
    print("Reihe: Bild nach übergangenem Sprung")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
    pfad = os.path.join(TMP, "verfehlt-tanz.wostehich.json")
    inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
    inhalt["musik"]["daten"] = base64.b64encode(musik_zufall(40)).decode()
    inhalt["tanz"]["musik"]["dauer"] = 40
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    importieren(seite, pfad)
    clip = os.path.join(TMP, "verfehlt-aufnahme.mp4")
    open(clip, "wb").write(aufnahme(5.0, 8))
    for t in (2, 12, 22, 31):
        stelle(seite, t)
        hinzufuegen(seite, "video-einsetzen", clip)
        pwarte(seite, f"z.tanz.videos.some((v) => v.start === {t}) && z.videoId === z.tanz.videos.at(-1).id && document.getElementById('pr-video').readyState >= 1")
        seite.locator("#pr-ueber [data-pr=fenster-zu]").tap()
    reiter(seite, "vid")
    seite.evaluate(BILD_FAENGT_VORN_AN)
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'spielt' && P.position() > 0.15")
    r, zeiten = rechteck(seite, "#pr-ueberblick"), []
    for ziel, start in ((25, 22), (5, 2), (34, 31), (15, 12)):
        # vom Übergehen des Sprungs bis das Bild wieder neben der Musik läuft
        seite.evaluate(f"""() => {{ const n = window.__verfehlt, P = {PR}, v = () => document.getElementById('pr-video'); window.__weg = null; window.__scharf = true; let ab = 0;
          const s = () => {{ if (!ab && window.__verfehlt > n) ab = performance.now(); if (ab && !v().seeking && !v().paused && Math.abs({start} + v().currentTime - P.position()) < 0.5) {{ window.__weg = Math.round(performance.now() - ab); return; }} requestAnimationFrame(s); }}; requestAnimationFrame(s); }}""")
        seite.touchscreen.tap(r["l"] + r["b"] * ziel / 40, r["o"] + r["h"] / 2)
        seite.wait_for_function("window.__weg !== null")
        zeiten.append(seite.evaluate("window.__weg"))
    pruefe(seite.evaluate("window.__verfehlt") == 4 and max(zeiten) < 700, f"Bild fängt viermal vorn an und steht gleich wieder richtig ({zeiten} ms)")
    # Beim Zuordnen läuft das Bild neben der Musik: Hängt es zurück (langsames Gerät), wird nicht dauernd gesprungen
    seite.locator("#pr-video-ecke").tap()
    seite.locator("#pr-ueber [data-pr=video-spielen]").tap()
    pwarte(seite, "z.phase === 'spielt' && z.quelle === 'musik' && !document.getElementById('pr-audio').paused && !document.getElementById('pr-video').paused")
    seite.evaluate("""() => { window.__spruenge = 0; const v = document.getElementById('pr-video'), d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
      Object.defineProperty(v, 'currentTime', { configurable: true, get() { return d.get.call(v) - 1.6; }, set(x) { window.__spruenge++; d.set.call(v, x); } }); }""")
    seite.wait_for_timeout(2000)
    n = seite.evaluate("window.__spruenge")
    pruefe(1 <= n <= 5, f"hängt das Bild dauerhaft 1,6 s zurück, bleibt die Zahl der Sprünge begrenzt ({n} in 2 s)")
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


# Der Browser scheitert an einer guten Datei (Fehler 4): je Element beim n-ten Laden, danach geht es. Welche, steht in __kaputt
LADEFEHLER = """(() => { const P = HTMLMediaElement.prototype, d = Object.getOwnPropertyDescriptor(P, 'src'), laden = P.load, stand = new WeakMap(); let nr = 0; window.__kaputt = [];
  const schlecht = URL.createObjectURL(new Blob(['kein Medium'], { type: 'video/mp4' })), an = () => sessionStorage.getItem('ladefehler') === '1';
  const setze = (el) => { const x = stand.get(el); d.set.call(el, x.rest > 0 ? schlecht : x.url); if (x.rest > 0) { x.rest--; window.__kaputt.push(el.tagName); } };
  Object.defineProperty(P, 'src', { configurable: true, get() { return d.get.call(this); }, set(url) { if (!an() || !String(url).startsWith('blob:')) { stand.delete(this); d.set.call(this, url); return; }
    stand.set(this, { url, rest: [2, 1, 0][nr++ % 3] }); setze(this); } });
  P.load = function () { const x = stand.get(this); if (x && this.error) setze(this); return laden.call(this); }; })();"""


def ladefehler(browser, basis):
    """Ein Ladefehler beim Öffnen: Die App lädt noch einmal, danach sind Musik und alle Videos da (WebKit, 23.12.2026)."""
    print("Reihe: Ladefehler beim Öffnen")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
    importieren(seite, beispiel_tanz())
    clip = os.path.join(TMP, "ladefehler-aufnahme.mp4")
    open(clip, "wb").write(aufnahme(5.0, 8))
    for t in (1, 10, 20):
        stelle(seite, t)
        hinzufuegen(seite, "video-einsetzen", clip)
        pwarte(seite, f"z.tanz.videos.some((v) => v.start === {t}) && z.videoId === z.tanz.videos.at(-1).id && document.getElementById('pr-video').readyState >= 1")
        seite.locator("#pr-ueber [data-pr=fenster-zu]").tap()
    reiter(seite, "vid")
    zur_liste(seite)
    kontext.add_init_script(LADEFEHLER)
    seite.evaluate("sessionStorage.setItem('ladefehler', '1')")
    seite.reload()
    seite.wait_for_function("window.tanzapp && window.tanzapp.z.listeFertig")
    start = time.time()
    seite.get_by_role("button", name="Beispieltanz öffnen").tap()
    seite.wait_for_function(f"{PR}.z.tanz && (!{PR}.z.laedt || !document.getElementById('pr-lade-los').hidden)", timeout=90000)
    if seite.locator("#pr-lade-los").is_visible(): seite.locator("#pr-lade-los").tap()
    pwarte(seite, "z.tanz && !z.laedt", 90000)
    dauer, kaputt = time.time() - start, seite.evaluate("window.__kaputt")
    pruefe(len(kaputt) >= 3 and pz(seite, "P.filme().length") == 2 and pz(seite, "z.unladbar.size") == 0 and dauer < 10, f"{len(kaputt)} Ladefehler: danach sind alle drei Videos einmal angelaufen, zwei bereit ({dauer:.1f} s)")
    reiter(seite, "vid")
    seite.locator(".pr-spielen").tap()
    r, orte = rechteck(seite, "#pr-ueberblick"), []
    for ziel in (12, 3, 22):
        seite.touchscreen.tap(r["l"] + r["b"] * ziel / 30, r["o"] + r["h"] / 2)
        try:
            pwarte(seite, f"z.phase === 'spielt' && P.position() > {ziel} && document.getElementById('pr-video').readyState >= 2 && !document.getElementById('pr-video').paused", 5000)
            orte.append(ziel)
        except Exception: pass
    pruefe(orte == [12, 3, 22], f"jedes Video läuft an seiner Stelle ({orte})")
    # Beim Ansehen: Ein Video, das später ausfällt, kommt von selbst wieder
    seite.evaluate("() => { const v = document.getElementById('pr-video'), gut = v.currentSrc; v.setAttribute('src', URL.createObjectURL(new Blob(['x'], { type: 'video/mp4' }))); v.addEventListener('error', () => v.setAttribute('src', gut), { once: true }); }")
    pwarte(seite, "document.getElementById('pr-video').readyState >= 2 && !document.getElementById('pr-video').error")
    pruefe(True, "fällt ein Video beim Ansehen aus, wird es neu geladen")
    pruefe(not [f for f in fehler if "Konsole" not in f], f"keine Seitenfehler {fehler}")
    kontext.close()


def rueckmeldung(browser, basis):
    """Nutzer 23.12.2026: „Gesichert wird trotzdem als nicht gesichert angezeigt“, „Beim Öffnen steht nicht wird geladen“."""
    print("Reihe: Rückmeldung beim Laden und Sichern")
    fehler, handy = [], {"viewport": {"width": 390, "height": 664}, "has_touch": True, "is_mobile": True}
    oben = "(() => { const e = document.elementFromPoint(195, 400); return !!(e && e.closest('#lade, #pr-lade')); })()"
    # Start der App: Anzeige steht schon, bevor das Programm da ist
    kontext = browser.new_context(**handy, service_workers="block")
    seite = kontext.new_page()
    seite.set_default_timeout(TIMEOUT)
    seite.on("pageerror", lambda e: fehler.append(f"Seitenfehler: {e}"))
    halt = []
    seite.route("**/js/haupt.js", lambda r: halt.append(r))
    seite.goto(basis + "/", wait_until="commit")
    seite.wait_for_function("document.getElementById('lade') && document.styleSheets.length >= 3")
    pruefe(seite.evaluate(oben) and "Wird geladen" in seite.locator("#lade").inner_text(), "App-Start: „Wird geladen“ vom ersten Bild an")
    foto(seite, "rueck-start")
    while not halt: seite.wait_for_timeout(20)
    halt[0].continue_()
    seite.unroute("**/js/haupt.js")
    seite.wait_for_function("window.tanzapp && window.tanzapp.bereit && document.getElementById('lade').hidden")
    pruefe(seite.locator("#app-version").inner_text().startswith("Version "), "danach bedienbar; die Version steht auf der Startseite")
    importieren(seite, beispiel_tanz())
    # Öffnen bei langsamem Speicher: sofort nach dem Tippen
    zur_liste(seite)
    seite.evaluate(SPEICHER_BESETZT, 1200)
    seite.get_by_role("button", name="Beispieltanz öffnen").tap()
    seite.wait_for_timeout(150)
    pruefe(seite.evaluate(oben), "„Öffnen“ getippt: „Wird geladen“ steht sofort da")
    lueckenlos = True
    while pz(seite, "z.laedt || !document.getElementById('lade').hidden"):
        lueckenlos = lueckenlos and (seite.evaluate(oben) or not pz(seite, "z.laedt || !document.getElementById('lade').hidden"))
        seite.wait_for_timeout(30)
    pruefe(lueckenlos and seite.locator("#probe").is_visible(), "bleibt stehen, bis der Tanz bedienbar ist")
    # Verbindung zum Speicher weg (iPhone nach längerer Pause): Speichern verbindet neu
    seite.evaluate("""() => { const echt = IDBDatabase.prototype.transaction; let n = 0;
      IDBDatabase.prototype.transaction = function (...a) { if (n++ < 1) throw new DOMException('Connection to Indexed Database server lost.', 'UnknownError'); return echt.apply(this, a); }; }""")
    seite.locator(".pr-menue-knopf").tap()
    seite.locator("[data-pr=tanz-umbenennen]").tap()
    seite.locator("#pr-blatt [name=name]").fill("Neuer Name")
    seite.locator("#pr-blatt [type=submit]").tap()
    seite.evaluate(f"{PR}.gespeichert()")
    pruefe("Umbenannt" in seite.locator("#pr-meldung").inner_text(), "Verbindung zum Speicher verloren: wird neu verbunden und gespeichert")

    # Teilen wie am iPhone: art = Antwort des Geräts
    teilen = """(art) => { navigator.canShare = () => true; window.__geteilt = 0;
      navigator.share = (d) => { window.__geteilt++; window.__daten = [Object.keys(d), d.files.length]; window.__aktiv = navigator.userActivation.isActive; return art === 'nie' ? new Promise(() => {}) : art === 'ja' ? new Promise((r) => setTimeout(r, 300)) : Promise.reject(new DOMException('x', 'AbortError')); }; }"""
    def sichern(art):
        seite.evaluate(teilen, art)
        seite.locator(".pr-menue-knopf").tap()
        seite.locator("#pr-blatt [data-pr=tanz-sichern]").tap()
        seite.locator(".pr-los:enabled").tap()
        seite.wait_for_function("window.__geteilt === 1")
    offen = lambda: pz(seite, "z.tanz.geaendertAm > (z.tanz.gesichertAm || 0)")
    pruefe(offen(), "nach dem Umbenennen: nicht gesichert")
    sichern("abbruch")
    seite.locator("[data-pr=gesichert-ja]").wait_for()
    seite.wait_for_timeout(100)
    pruefe(seite.evaluate("__daten") == [["files"], 1], "geteilt wird nur die eine Datei, kein Titel oder Text (den sichert das iPhone sonst als Textdatei dazu)")
    pruefe(offen() and seite.locator("[data-pr=gesichert-ja]").is_visible(), "iPhone meldet „abgebrochen“: Die App fragt, ob es geklappt hat")
    foto(seite, "rueck-frage")
    seite.locator("[data-pr=gesichert-ja]").tap()
    seite.evaluate(f"{PR}.gespeichert()")
    pruefe(not offen() and seite.locator("#pr-blatt").is_hidden(), "„Ja, gesichert“: gilt als gesichert")
    zur_liste(seite)
    pruefe("nicht gesichert" not in seite.locator(".tanz-stand").inner_text(), "… auch auf der Startseite")
    seite.get_by_role("button", name="Neuer Name öffnen").tap()
    pwarte(seite, "z.tanz && !z.laedt")
    def aendern():
        seite.evaluate(f"(() => {{ const z = {PR}.z; z.tanz.geaendertAm = Date.now() + 5; }})()")
        reiter(seite, "teile")
        seite.locator(".pr-aendern").first.tap()
        seite.locator("[data-pr=fein][data-teil=bis][data-d='-1']").tap()
        seite.locator("[data-pr=aendern-fertig]").tap()
        seite.evaluate(f"{PR}.gespeichert()")
    aendern()
    pruefe(offen(), "geändert: wieder nicht gesichert")
    sichern("ja")
    pwarte(seite, "z.tanz.geaendertAm <= z.tanz.gesichertAm && document.getElementById('pr-blatt').hidden")
    pruefe(True, "iPhone bestätigt: gesichert, ohne Nachfrage")
    # Gar keine Antwort, die App wird dabei beendet: Beim nächsten Öffnen fragt sie nach
    aendern()
    sichern("nie")
    seite.locator("[data-pr=gesichert-ja]").wait_for()
    seite.reload()
    seite.locator("[data-pr=gesichert-ja]").tap()
    seite.evaluate(f"{PR}.gespeichert()")
    pruefe(not offen(), "keine Antwort und App neu gestartet: fragt beim Öffnen nach, „Ja“ gilt")
    aendern()
    sichern("nie")
    seite.locator("[data-pr=gesichert-nein]").tap()
    pruefe(offen() and seite.locator(".pr-los").is_visible() and seite.evaluate("localStorage.getItem('sichern:tanz-beispiel')") is None, "„Nein, noch einmal“: zurück zum Sichern, gilt nicht als gesichert")
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


def alles_dabei(browser, basis):
    """Nutzer 23.12.2026: alles samt Videos sichern und weitergeben; erst laden, dann bedienen; am Smartphone ohne Scrollen."""
    print("Reihe: Alles in einer Datei, Laden, Smartphone-Größe")
    import zipfile
    fehler, handy = [], {"viewport": {"width": 390, "height": 664}, "has_touch": True, "is_mobile": True}
    kontext, seite = seite_oeffnen(browser, basis, fehler, **handy)
    importieren(seite, beispiel_tanz())
    film = testvideo(browser)
    for t in (3, 9):
        stelle(seite, t)
        hinzufuegen(seite, "video-einsetzen", film)
        pwarte(seite, f"z.tanz.videos.some((v) => v.start === {t}) && document.getElementById('pr-video').readyState >= 1")
        seite.locator("#pr-ueber [data-pr=fenster-zu]").tap()
    # Menü, „+“ und Fenster ohne Scrollen
    passt = "(() => { const e = document.getElementById('pr-blatt-inhalt'); return e.scrollHeight <= e.clientHeight + 1 && [...e.querySelectorAll('button')].every((b) => b.offsetHeight >= 40); })()"
    seite.locator(".pr-menue-knopf").tap()
    pruefe(seite.evaluate(passt), "Menü passt ganz auf ein kleines iPhone (390 × 664)")
    foto(seite, "alles-menue")
    # Wegwischen am Kopf des Blatts
    seite.wait_for_timeout(250)
    r = rechteck(seite, "#pr-blatt-inhalt")
    finger(seite, [[{"x": 100, "y": r["o"] + 20 + d}] for d in (0, 40, 90, 140)])
    seite.wait_for_selector("#pr-blatt", state="hidden")
    pruefe(True, "Blatt lässt sich nach unten wegwischen")
    seite.locator("#pr-plus").tap()
    pruefe(seite.evaluate(passt), "„+“ passt ganz auf den Bildschirm")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()
    # Sichern mit Videos
    seite.locator(".pr-menue-knopf").tap()
    seite.locator("#pr-blatt [data-pr=tanz-sichern]").tap()
    seite.locator(".pr-los:enabled").wait_for()
    pruefe(seite.evaluate(passt) and seite.locator("[data-feld=videos]").is_checked() and "2 Videos" in seite.locator("#pr-inhalt").inner_text()
           and "MB" in seite.locator(".pr-los").inner_text(), "Sichern: Videos sind dabei, die Größe steht am Knopf")
    foto(seite, "alles-sichern")
    with seite.expect_download() as dl:
        seite.locator("[data-pr=tanz-sichern-ja]").tap()
    paket = os.path.join(TMP, "alles.tanz-mit-mir.zip")
    dl.value.save_as(paket)
    z = zipfile.ZipFile(paket)
    pruefe(dl.value.suggested_filename == "Beispieltanz.tanz-mit-mir.zip" and z.testzip() is None and len(z.namelist()) == 3
           and all(z.read(n) == open(film, "rb").read() for n in z.namelist()[1:]), f"ZIP mit Tanz und beiden Videos, unverändert ({z.namelist()})")
    pwarte(seite, "z.tanz.gesichertAm > 0 && document.getElementById('pr-blatt').hidden")
    # Zum Üben, ohne Videos ist es wieder die kleine Datei
    seite.locator(".pr-menue-knopf").tap()
    seite.locator("#pr-blatt [data-pr=tanz-sichern]").tap()
    seite.locator("#pr-blatt [data-pr=weitergeben]").tap()
    seite.locator(".pr-los:enabled").wait_for()
    pruefe(seite.evaluate(passt), "„Für die Gruppe“ passt ganz auf den Bildschirm")
    foto(seite, "alles-weitergeben")
    with seite.expect_download() as dl:
        seite.locator("[data-pr=weitergeben-ja]").tap()
    ueben = os.path.join(TMP, "alles-ueben.tanz-mit-mir.zip")
    dl.value.save_as(ueben)
    inhalt = json.loads(zipfile.ZipFile(ueben).read("Tanz.tanz-mit-mir.json"))
    pruefe(inhalt["tanz"]["nurAnsehen"] is True and len(inhalt["videoDateien"]) == 2 and all(p["foto"] is None for p in inhalt["tanz"]["personen"]), "zum Üben: nur ansehen, mit Videos, ohne Porträts")
    # Die Datei für die Gruppe auf dem eigenen Gerät: Der eigene Tanz bleibt änder- und sicherbar (Nutzer 23.12.2026: „Sichern wird nicht mehr angezeigt“)
    zur_liste(seite)
    seite.set_input_files("#tanz-oeffnen", ueben)
    seite.locator("#dialog[open]", has_text="Das ist dein eigener Tanz").wait_for()
    pruefe(seite.locator("#dialog").get_by_role("button", name="Ersetzen").count() == 0, "eigene Datei für die Gruppe geöffnet: „Ersetzen“ gibt es nicht")
    dialog_knopf(seite, "Daneben ansehen")
    pwarte(seite, "z.tanz && !z.laedt && z.tanz.nurAnsehen && z.tanz.id !== 'tanz-beispiel' && z.tanz.name === 'Beispieltanz (zum Üben)' && P.verfuegbar().size === 2")
    zur_liste(seite)
    seite.get_by_role("button", name="Beispieltanz öffnen", exact=True).tap()
    pwarte(seite, "z.tanz && !z.laedt && z.tanz.id === 'tanz-beispiel' && !z.tanz.nurAnsehen")
    seite.locator(".pr-menue-knopf").tap()
    pruefe(seite.locator("#pr-blatt [data-pr=tanz-sichern]").is_visible(), "der eigene Tanz ist unverändert, „Sichern und weitergeben“ ist da")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").first.tap()
    # Schon passiert (bis Version 47): Mit der eigenen Sicherung und „Ersetzen“ ist der Tanz wieder der eigene
    seite.evaluate(f"(() => {{ {PR}.z.tanz.nurAnsehen = true; }})()")
    seite.locator(".pr-menue-knopf").tap()
    seite.locator("[data-pr=tanz-umbenennen]").tap()
    seite.locator("#pr-blatt [name=name]").fill("Nur Üben")
    seite.locator("#pr-blatt [type=submit]").tap()
    seite.evaluate(f"{PR}.gespeichert()")
    zur_liste(seite)
    seite.set_input_files("#tanz-oeffnen", paket)
    seite.locator("#dialog[open]").wait_for()
    dialog_knopf(seite, "Ersetzen")
    pwarte(seite, "z.tanz && !z.laedt && !z.tanz.nurAnsehen && z.tanz.name === 'Beispieltanz'")
    seite.locator(".pr-menue-knopf").tap()
    pruefe(seite.locator("#pr-blatt [data-pr=tanz-sichern]").is_visible() and pz(seite, "z.tanz.personen.some((p) => p.foto)"), "Weg zurück: eigene Sicherung mit „Ersetzen“ öffnen, Sichern und Porträts sind wieder da")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").first.tap()
    # Ohne Sicherung (Nutzer 23.12.2026: „Hast du keine solche Datei … So ist es“): im Menü wieder zum eigenen Tanz machen
    vorher = pz(seite, "[z.tanz.personen.length, z.tanz.aufstellungen.length, z.tanz.sequenzen.length, z.tanz.videos.length, !!z.musikBlob]")
    pruefe(seite.locator("[data-pr=eigen]").count() == 0, "eigener Tanz: der Menüpunkt „Wieder zum eigenen Tanz machen“ fehlt, er wird nicht gebraucht")
    seite.evaluate(f"""async () => {{ const S = await import('./js/speicher.js'), t = {PR}.z.tanz;
      await S.vorlageSpeichern({{ id: 'g-test', art: 'gruppe', name: 'Garde', personen: t.personen.map((p) => ({{ name: p.name, foto: p.foto }})) }});
      t.nurAnsehen = true; for (const p of t.personen) p.foto = null; await S.tanzSpeichern(t); }}""")
    zur_liste(seite)
    seite.get_by_role("button", name="Beispieltanz öffnen", exact=True).tap()
    pwarte(seite, "z.tanz && !z.laedt && z.tanz.nurAnsehen")
    seite.locator(".pr-menue-knopf").tap()
    pruefe(seite.locator("#pr-blatt [data-pr=tanz-sichern]").count() == 0 and seite.locator("[data-pr=eigen]").is_visible(), "Tanz „zum Üben“ ohne Sicherung: der Menüpunkt ist da")
    seite.locator("[data-pr=eigen]").tap()
    foto(seite, "eigen-frage")
    seite.locator("[data-pr=eigen-ja]").tap()
    pwarte(seite, "z.offen && z.tanz && !z.laedt && !z.tanz.nurAnsehen")
    foto(seite, "eigen-fertig")
    seite.reload()
    pwarte(seite, "z.offen && z.tanz && !z.laedt && !z.tanz.nurAnsehen")
    pruefe(pz(seite, "[z.tanz.personen.length, z.tanz.aufstellungen.length, z.tanz.sequenzen.length, z.tanz.videos.length, !!z.musikBlob]") == vorher and pz(seite, "z.tanz.id") == "tanz-beispiel",
           f"danach und nach Neuladen: eigener Tanz mit allem, was da war ({vorher})")
    pruefe(pz(seite, "z.tanz.personen.some((p) => p.foto)"), "Porträts aus der gespeicherten Gruppe sind wieder da")
    seite.locator(".pr-menue-knopf").tap()
    pruefe(seite.locator("#pr-blatt [data-pr=tanz-sichern] .pr-ungesichert").is_visible() and seite.locator("[data-pr=personen]").is_visible() and seite.locator("[data-pr=lieder]").is_visible(), "Sichern, Personen und Lieder sind wieder im Menü, mit „nicht gesichert“")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").first.tap()
    # Der Knopf bleibt auch bei wenig Platz im Bild
    for breite, hoehe in ((320, 500), (667, 320)):
        seite.set_viewport_size({"width": breite, "height": hoehe})
        seite.locator(".pr-menue-knopf").tap()
        seite.locator("#pr-blatt [data-pr=tanz-sichern]").tap()
        seite.locator("#pr-blatt [data-pr=weitergeben]").tap()
        seite.locator(".pr-los:enabled").wait_for()
        pruefe(sichtbar_frei(seite, ".pr-los"), f"„Weitergeben“ ist bei {breite} × {hoehe} zu sehen")
        seite.locator("#pr-blatt h2 [data-pr=blatt-zu]").tap()
    # Quer und am iPad: die Bearbeitung eines Videos passt in ihr Feld, nichts ragt heraus
    seite.wait_for_selector("#pr-blatt", state="hidden")
    reiter(seite, "vid")
    stelle(seite, 10)
    seite.locator("#pr-video-ecke").wait_for()
    for breite, hoehe in ((390, 664), (740, 340), (844, 390), (1180, 760)):
        seite.set_viewport_size({"width": breite, "height": hoehe})
        seite.locator("#pr-video-ecke").click()
        raus = seite.evaluate("""(() => { const u = document.getElementById('pr-ueber'), r = u.getBoundingClientRect();
          return [u.scrollHeight - u.clientHeight, [...u.querySelectorAll('button, input')].filter((b) => { const k = b.getBoundingClientRect(); return k.right > r.right + 0.5 || k.left < r.left || b.scrollWidth > b.clientWidth + 1 && b.tagName === 'BUTTON'; }).map((b) => b.innerText)]; })()""")
        pruefe(raus[0] <= 1 and raus[1] == [], f"Video ändern bei {breite} × {hoehe}: alles zu sehen, ohne Scrollen ({raus})")
        foto(seite, f"alles-film-{breite}")
        seite.locator("#pr-ueber [data-pr=fenster-zu]").click()
        seite.locator(".pr-menue-knopf").click()
        m = seite.evaluate("(() => { const e = document.getElementById('pr-blatt-inhalt'); return e.scrollHeight - e.clientHeight; })()")
        pruefe(m <= 1, f"Menü bei {breite} × {hoehe} ohne Scrollen ({m})")
        foto(seite, f"alles-menue-{breite}")
        seite.locator("#pr-blatt [data-pr=blatt-zu]").first.click()
    pruefe(not fehler, f"keine Seitenfehler (Sichern) {fehler}")
    kontext.close()

    # Anderes Gerät: Datei öffnen, alles ist da, auch nach dem Neuladen
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, **handy)
    importieren(seite, ueben)
    pruefe(pz(seite, "[z.tanz.videos.length, P.verfuegbar().size, z.tanz.nurAnsehen]") == [2, 2, True], "anderes Gerät: beide Videos sind mitgekommen")
    reiter(seite, "vid")
    stelle(seite, 10)
    pwarte(seite, "z.videoId === z.tanz.videos[1].id && Math.abs(document.getElementById('pr-video').currentTime - 1) < 0.1")
    pruefe(True, "Videos liegen an der richtigen Stelle")
    # Laden: Bedienung gesperrt, bis alles da ist; dann startet der erste Tipp sofort
    seite.reload()
    # erst, wenn die Ladeanzeige der Tanzansicht steht (davor deckt „Wird geladen“ der Startseite alles ab)
    seite.wait_for_function("window.tanzapp && window.tanzapp.probe.z.laedt && !document.getElementById('pr-lade').hidden")
    lade = seite.evaluate("[!document.getElementById('pr-lade').hidden, document.querySelector('.pr-spieler').inert, document.querySelector('.pr-zurueck').inert, document.querySelector('#pr-lade p').textContent]")
    pruefe(lade == [True, True, False, lade[3]], f"beim Laden: Bedienung gesperrt, zurück geht immer ({lade})")
    pwarte(seite, "!z.laedt")
    stand = seite.evaluate(f"[document.getElementById('pr-lade').hidden, document.querySelector('.pr-spieler').inert, {PR}.z.dateien.size, {PR}.z.spitzen === null, document.getElementById('pr-audio').paused, document.getElementById('pr-audio').muted, document.getElementById('pr-audio').currentTime]")
    pruefe(len(pz(seite, "P.filme()")) == 2, "beide Videos sind fertig geladen, nicht nur das erste")
    pruefe(stand == [True, False, 2, True, True, False, 0], f"danach: Videos da, ohne Wellenform (Versuch Version 58), Musik steht bei 0:00 ({stand})")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'spielt' && document.getElementById('pr-audio').currentTime > 0.3")
    pruefe(True, "der erste Tipp spielt")
    # Läuft mit eigenem Ton, ohne Sprünge
    reiter(seite, "vid")
    r = rechteck(seite, "#pr-ueberblick")
    seite.touchscreen.tap(r["l"] + r["b"] * 10 / pz(seite, "z.tanz.musik.dauer"), r["o"] + r["h"] / 2)
    pwarte(seite, "z.videoId && !document.getElementById('pr-video').paused && P.position() > 11")
    seite.evaluate("() => { window.__spruenge = 0; document.getElementById('pr-video').addEventListener('seeking', () => window.__spruenge++); }")
    pwarte(seite, "P.position() > 13.5")
    n, ab = seite.evaluate(f"[window.__spruenge, Math.abs({PR}.position() - {PR}.z.tanz.videos.find((v) => v.id === {PR}.z.videoId).start - document.getElementById('pr-video').currentTime)]")
    pruefe(n == 0 and ab < 0.15, f"Video läuft ohne nachzuspringen ({n} Sprünge, Abstand {ab:.2f} s)")
    seite.locator(".pr-spielen").tap()
    pruefe(not fehler, f"keine Seitenfehler (Empfänger) {fehler}")
    # Kein Platz für ein Video: der Tanz ist trotzdem da, die App sagt es
    seite.locator("[data-pr=zurueck]").tap()
    leer, seite2 = seite_oeffnen(browser, basis, fehler, **handy)
    seite2.evaluate("() => { const echt = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (w, k) { if (this.name === 'videos') throw new DOMException('voll', 'QuotaExceededError'); return echt.apply(this, k === undefined ? [w] : [w, k]); }; }")
    seite2.set_input_files("#tanz-oeffnen", paket)
    seite2.locator("#dialog[open]", has_text="Nicht alle Videos übernommen").wait_for()
    pruefe(pz(seite2, "[z.tanz.videos.length, P.verfuegbar().size, !!z.musikBlob]") == [2, 0, True], "kein Platz für die Videos: Tanz und Musik sind da, die App sagt, was fehlt")
    # Halbe Datei
    halb = os.path.join(TMP, "halb.tanz-mit-mir.zip")
    open(halb, "wb").write(open(paket, "rb").read()[:-5000])
    dialog_knopf(seite2, "OK")
    seite2.locator("[data-pr=zurueck]").tap()
    seite2.set_input_files("#tanz-oeffnen", halb)
    seite2.locator("#dialog[open]", has_text="unvollständig").wait_for()
    pruefe(True, "abgebrochene Übertragung: „Die Datei ist unvollständig“")
    leer.close()
    kontext.close()


def handy_tanz(browser, basis):
    """Tanz am Handy sichern und löschen (Nutzer 22.12.2026): im Menü ☰ der Tanzansicht unter „Tanz“. Sichern zeigt
    vorher, was in die Datei kommt und was nicht; danach ist „nicht gesichert“ weg. Löschen mit Rückfrage."""
    print("Reihe: Tanz sichern und löschen am Handy")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 844})
    importieren(seite, beispiel_tanz())
    pruefe(seite.locator("#probe").is_visible(), "Tanz geöffnet")
    menue = seite.locator("#pr-blatt")
    seite.locator(".pr-menue-knopf").click()
    pruefe(menue.get_by_role("button", name="Sichern und weitergeben").is_visible() and menue.locator(".pr-ungesichert").count() == 0,
           "frisch geöffnet: „Sichern und weitergeben“ im Menü, kein „nicht gesichert“")
    seite.locator("[data-pr=blatt-zu]").first.click()
    # Am Handy einen Teil anlegen: jetzt nicht gesichert
    reiter(seite, "teile")
    seite.locator(".pr-neu").click()
    stelle(seite, 3)
    seite.get_by_role("button", name="Anfang hier").click()
    stelle(seite, 5)
    seite.get_by_role("button", name="Ende hier").click()
    seite.locator("#pr-ueber input").fill("Hebung")
    seite.get_by_role("button", name="Speichern").click()
    pwarte(seite, "z.tanz.sequenzen.some(s => s.name === 'Hebung')")
    seite.evaluate(f"{PR}.gespeichert()")
    zur_liste(seite)
    pruefe("nicht gesichert" in seite.locator(".tanz-stand").inner_text(), "Teil am Handy angelegt: Startseite zeigt „nicht gesichert“")
    seite.get_by_role("button", name="Beispieltanz öffnen").click()
    seite.wait_for_selector("#probe", state="visible")
    seite.locator(".pr-menue-knopf").click()
    pruefe("nicht gesichert" in menue.locator(".pr-ungesichert").inner_text(), "Menü ☰: „nicht gesichert“ steht in der Zeile")
    menue.locator("[data-pr=tanz-sichern]").click()
    text = menue.inner_text()
    pruefe(all(x in text for x in ("Dabei:", "3 Personen", "Musik", "3 Aufstellungen", "3 Teile"))
           and "letzte Datei vom" in text, "Sichern zeigt vorher, was in die Datei kommt und was nicht, und den Stand")
    with seite.expect_download() as dl:
        menue.locator("[data-pr=tanz-sichern-ja]").click()
    pfad = os.path.join(TMP, "handy-sicherung.tanz-mit-mir")
    dl.value.save_as(pfad)
    inhalt = json.load(open(pfad, encoding="utf-8"))
    pruefe([s_["name"] for s_ in inhalt["tanz"]["sequenzen"]] == ["Lied 1", "Lied 2", "Hebung"] and inhalt["musik"] is not None,
           "Datei enthält den neuen Teil und die Musik")
    seite.wait_for_function("document.getElementById('pr-blatt').hidden")
    seite.evaluate(f"{PR}.gespeichert()")
    zur_liste(seite)
    pruefe("nicht gesichert" not in seite.locator(".tanz-stand").inner_text(), "nach dem Sichern: „nicht gesichert“ ist weg")
    # Umbenennen am Handy: Menü ☰ → „Umbenennen“
    seite.get_by_role("button", name="Beispieltanz öffnen").click()
    seite.wait_for_selector("#probe", state="visible")
    seite.locator(".pr-menue-knopf").click()
    menue.get_by_role("button", name="Umbenennen", exact=True).click()
    feld = menue.locator("input[name=name]")
    pruefe(feld.evaluate("e => e === document.activeElement && e.value === 'Beispieltanz'"), "Umbenennen: Feld mit dem alten Namen hat den Fokus")
    feld.fill("Garde 2027")
    feld.press("Enter")
    pwarte(seite, "z.tanz.name === 'Garde 2027'")
    pruefe(seite.locator("#pr-name").inner_text() == "Garde 2027" and seite.locator("#pr-blatt").is_hidden(), "neuer Name steht oben, Blatt zu")
    seite.evaluate(f"{PR}.gespeichert()")
    zur_liste(seite)
    pruefe(seite.locator(".tanz-titel").inner_text() == "Garde 2027" and "nicht gesichert" in seite.locator(".tanz-stand").inner_text(),
           "Startseite zeigt den neuen Namen; der Tanz ist wieder „nicht gesichert“")
    seite.get_by_role("button", name="Garde 2027 öffnen").click()
    seite.wait_for_selector("#probe", state="visible")
    seite.locator(".pr-menue-knopf").click()
    pruefe(menue.get_by_role("button", name="Tanz löschen").is_visible() and menue.locator("[data-pr=vorbereiten]").count() == 0,
           "Handy: Menü ☰ zeigt „Tanz löschen“ (kein Vorbereiten)")
    menue.get_by_role("button", name="Tanz löschen").click()
    pruefe("Tanz löschen?" in menue.inner_text() and "Garde 2027" in menue.inner_text(), "„Tanz löschen“ fragt erst nach")
    menue.locator(".pr-menue").get_by_role("button", name="Abbrechen").click()
    pruefe(seite.locator("#probe").is_visible() and menue.get_by_role("button", name="Tanz löschen").is_visible(),
           "Abbrechen: zurück im Menü, Tanz bleibt")
    menue.get_by_role("button", name="Tanz löschen").click()
    seite.locator("[data-pr=tanz-loeschen-ja]").click()
    warte(seite, "z.listeFertig && !document.getElementById('start').hidden")
    seite.wait_for_function("document.getElementById('meldung').textContent.includes('Tanz gelöscht')")
    pruefe(seite.locator("#probe").is_hidden() and seite.get_by_role("button", name="Garde 2027 öffnen").count() == 0,
           "Löschen: zurück auf der Startseite, Tanz ist weg")
    seite.reload()
    seite.wait_for_function("window.tanzapp && window.tanzapp.bereit && window.tanzapp.z.listeFertig")
    anzahl = seite.evaluate("""new Promise((ok, f) => { const r = indexedDB.open('wostehich'); r.onerror = f; r.onsuccess = () => {
        const db = r.result, n = {}; const tx = db.transaction(['taenze', 'musik'], 'readonly');
        tx.objectStore('taenze').count().onsuccess = (e) => { n.t = e.target.result; };
        tx.objectStore('musik').count().onsuccess = (e) => { n.m = e.target.result; };
        tx.oncomplete = () => { db.close(); ok([n.t, n.m]); }; }; })""")
    pruefe(anzahl == [0, 0] and seite.get_by_role("button", name="Garde 2027 öffnen").count() == 0,
           f"nach dem Neuladen: kein Tanz und keine Musik mehr gespeichert ({anzahl})")
    # Am großen Bildschirm steht „Tanz löschen“ unter „Vorbereiten“
    seite.set_viewport_size({"width": 1280, "height": 800})
    importieren(seite, beispiel_tanz())
    seite.locator(".pr-menue-knopf").click()
    pruefe(seite.locator("#pr-blatt .pr-menue button").evaluate_all("(l) => l.map((b) => b.dataset.pr)")
           == ["lieder", "videos", "personen", "tanz-sichern", "vorbereiten", "von-hinten", "spiegeln", "tanz-umbenennen", "vorlage-speichern", "tanz-loeschen", "messwerte"],
           "großer Bildschirm: Menü mit Vorbereiten, alles auf einer Ebene")
    # Umbenennen im Vorbereiten: „Datei“ → „Umbenennen“, Strg+Z nimmt es zurück
    seite.locator("[data-pr=vorbereiten]").click()
    seite.wait_for_function("window.tanzapp.z.modus === 'bearbeiten' && !document.getElementById('tanz').hidden")
    seite.get_by_role("button", name="Datei", exact=True).click()
    dialog_knopf(seite, "Umbenennen")
    namen_eingeben(seite, "Showtanz 2027")
    warte(seite, "z.tanz.name === 'Showtanz 2027'")
    pruefe(seite.locator("#tanzname").inner_text() == "Showtanz 2027" and "Showtanz 2027" in seite.title(),
           "Vorbereiten: „Datei“ → „Umbenennen“ ändert Kopf und Fenstertitel")
    seite.keyboard.press("Control+z")
    warte(seite, "z.tanz.name === 'Beispieltanz'")
    pruefe(seite.locator("#tanzname").inner_text() == "Beispieltanz", "Strg+Z nimmt das Umbenennen zurück")
    # Ein Tanz zum Üben lässt sich auch umbenennen, mit Hinweis
    zum_ueben = json.load(open(beispiel_tanz(), encoding="utf-8"))
    zum_ueben["tanz"]["nurAnsehen"] = True
    zum_ueben["tanz"]["id"] = "zum-ueben-test"
    pfad2 = os.path.join(TMP, "zum-ueben.tanz-mit-mir")
    with open(pfad2, "w", encoding="utf-8") as f:
        json.dump(zum_ueben, f)
    seite.locator("[data-aktion=zur-liste]").click()
    warte(seite, "z.listeFertig && !document.getElementById('start').hidden")
    importieren(seite, pfad2)
    seite.locator(".pr-menue-knopf").click()
    menue = seite.locator("#pr-blatt")
    menue.get_by_role("button", name="Umbenennen", exact=True).click()
    pruefe("gilt nur auf diesem Gerät" in menue.inner_text(), "Tanz zum Üben: Umbenennen mit Hinweis, dass der Name nur hier gilt")
    menue.locator("input[name=name]").fill("Garde (Training)")
    menue.get_by_role("button", name="Speichern").click()
    pwarte(seite, "z.tanz.name === 'Garde (Training)' && z.tanz.nurAnsehen")
    seite.evaluate(f"{PR}.gespeichert()")
    zur_liste(seite)
    pruefe(seite.get_by_role("button", name="Garde (Training) öffnen").count() == 1, "Tanz zum Üben umbenannt, bleibt zum Üben")
    pruefe(not fehler, "keine Seitenfehler (Tanz am Handy)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()


def hilfe(browser, basis):
    """Hilfe auf der Startseite (Nutzer 22.12.2026): Knopf „Hilfe“ springt hin, sechs Themen zum Aufklappen,
    beim Installieren ist das eigene Gerät hervorgehoben."""
    print("Reihe: Hilfe auf der Startseite")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    seite.wait_for_function("window.tanzapp.z.listeFertig")
    themen = [t.strip() for t in seite.locator("#hilfe summary").all_inner_texts()]
    pruefe(themen == ["Als App installieren", "Deine Daten und Sichern", "Für Tänzerinnen und Tänzer", "Für Trainer",
                      "Offline und neue Versionen", "Wenn etwas nicht klappt"], f"sechs Hilfethemen ({themen})")
    pruefe(seite.locator("#hilfe details[open]").count() == 0, "alle Themen zu Beginn zugeklappt")
    seite.get_by_role("button", name="Hilfe", exact=True).click()
    seite.wait_for_function("(() => { const r = document.getElementById('hilfe').getBoundingClientRect(); return r.top >= -2 && r.top < innerHeight / 2; })()")
    pruefe(True, "„Hilfe“ springt zum Hilfe-Bereich")
    seite.locator("#hilfe summary", has_text="Deine Daten und Sichern").click()
    pruefe(seite.locator("#hilfe details[data-thema=daten]").get_by_text("Videos").first.is_visible()
           and seite.locator("#hilfe details[open]").count() == 1, "Antippen klappt ein Thema auf")
    seite.locator("#hilfe summary", has_text="Deine Daten und Sichern").click()
    pruefe(seite.locator("#hilfe details[open]").count() == 0, "nochmal Antippen klappt es zu")
    deins = seite.evaluate("[...document.querySelectorAll('.hilfe-geraet.deins')].map(e => e.dataset.geraet)")
    pruefe(deins == (["mac"] if WEBKIT else ["pc"]) and seite.locator("#hilfe-schon-app").is_hidden(),
           f"eigener Rechner hervorgehoben: Chrome = „Windows oder Mac mit Chrome oder Edge“, Safari = Mac ({deins})")
    pruefe(not fehler, "keine Seitenfehler (Hilfe)" + ("" if not fehler else ": " + "; ".join(fehler[:3])))
    kontext.close()
    geraete = {
        "ios": ("iPhone", {"viewport": {"width": 390, "height": 844}, "has_touch": True, "is_mobile": True,
                "user_agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"}),
        "android": ("Android", {"viewport": {"width": 412, "height": 915}, "has_touch": True, "is_mobile": True,
                    "user_agent": "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"}),
        "mac": ("Mac mit Safari", {"viewport": {"width": 1440, "height": 900},
                "user_agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"}),
    }
    for art, (name, optionen) in geraete.items():
        f2 = []
        kontext, seite = seite_oeffnen(browser, basis, f2, **optionen)
        seite.wait_for_function("window.tanzapp.z.listeFertig")
        deins = seite.evaluate("[...document.querySelectorAll('.hilfe-geraet.deins')].map(e => e.dataset.geraet)")
        pruefe(deins == [art] and seite.get_by_role("button", name="Hilfe", exact=True).is_visible(),
               f"{name}: Hilfe-Knopf da, eigenes Gerät hervorgehoben ({deins})")
        if art == "ios":
            seite.locator("#hilfe summary", has_text="Als App installieren").click()
            foto(seite, "hilfe-iphone")
        pruefe(not f2, f"keine Seitenfehler (Hilfe, {name})" + ("" if not f2 else ": " + "; ".join(f2[:3])))
        kontext.close()


def fremde_datei(browser, basis):
    """Prüfung 23.12.2026: Eine präparierte Datei führt nichts aus, ruft nichts Fremdes auf, friert nichts ein und lässt andere Tänze heil."""
    print("Reihe: Präparierte Dateien")
    fehler, fremd = [], []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    seite.on("request", lambda r: fremd.append(r.url) if not r.url.startswith((basis, "data:", "blob:")) else None)
    boese = '10"><img src=x onerror="window.__x=1"><i title="'

    def datei_mit(name, aendern):
        inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
        aendern(inhalt)
        pfad = os.path.join(TMP, name + ".tanz-mit-mir.json")
        json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
        return pfad

    def eins(x):
        x["tanz"].update(id="tanz-boese", buehne={"breite": boese, "tiefe": boese, "seiten": {"links": boese}, "warten": [boese]})
        x["tanz"]["personen"][0]["foto"] = FOTO + "'),url('http://127.0.0.1:9/leck"
        x["tanz"]["aufstellungen"][0]["foto"] = {"bild": FOTO + "'),url('http://127.0.0.1:9/leck", "marken": {"p1": {"u": 0.5, "v": 0.5}}}
    importieren(seite, datei_mit("boese", eins), vorbereiten=True)
    seite.get_by_role("tab", name="Saal").click()
    seite.locator("[data-feld=breite]").wait_for()
    pruefe(seite.locator("[data-feld=breite]").input_value() == "10" and seite.evaluate("window.__x === undefined"), "Programm in der Bühnenbreite: wird nicht ausgeführt, es gilt 10 m")
    seite.get_by_role("tab", name="Personen").click()
    seite.wait_for_timeout(300)  # echte Wartezeit: So lange dürfte ein Aufruf brauchen
    pruefe(not fremd, f"Foto mit angehängter Adresse: kein Aufruf {fremd}")

    # Zweites Netz: Selbst eingeschleuster Text dürfte nichts ausführen und nichts verschicken
    sperre = seite.evaluate("""async () => { const g = []; addEventListener('securitypolicyviolation', (e) => g.push(e.effectiveDirective));
      const d = document.createElement('div'); d.innerHTML = '<img src="data:image/png;base64,x" onerror="window.__y=1">'; document.body.append(d);
      const f = await fetch('http://127.0.0.1:9/leck').then(() => 'offen', () => 'zu'); await new Promise((r) => setTimeout(r, 200)); d.remove(); return { g, f, y: window.__y }; }""")
    pruefe(sperre["f"] == "zu" and sperre["y"] is None and any(x.startswith("script-src") for x in sperre["g"]) and "connect-src" in sperre["g"], f"eingebettete Programme und fremde Adressen sind gesperrt ({sperre})")

    # Vorlagendatei
    zur_liste = "() => { history.replaceState(null, '', location.pathname); }"
    seite.evaluate(zur_liste); seite.reload(); warte(seite, "z.listeFertig")
    pfad = os.path.join(TMP, "boese.tanz-mit-mir-vorlagen.json")
    json.dump({"format": "narren-navi-vorlagen", "version": 1, "vorlagen": [{"id": "s", "art": "saal", "name": "Halle", "buehne": {"breite": boese, "tiefe": boese}}]}, open(pfad, "w", encoding="utf-8"))
    seite.set_input_files("#vorlagen-laden", pfad)
    seite.locator("[data-aktion=saal-bearbeiten][data-id=s]").click()
    pruefe(seite.locator("#dialog [name=breite]").input_value() == "10" and seite.evaluate("window.__x === undefined"), "Vorlagendatei: ebenso")
    dialog_knopf(seite, "Abbrechen")

    # Riesige Maße und Zeiten
    def riesig(x):
        x["tanz"].update(id="tanz-riesig", buehne={"breite": 1e9, "tiefe": 1e9})
        x["tanz"]["aufstellungen"][2]["zeit"] = 1e12
        x["musik"] = None; x["tanz"]["musik"] = None
    importieren(seite, datei_mit("riesig", riesig))
    pruefe(pz(seite, "[z.tanz.buehne.breite, z.tanz.buehne.tiefe]") == [40, 30], "riesige Bühne: auf 40 × 30 m begrenzt, die App bleibt bedienbar")

    # Musik eines anderen Tanzes
    groesse = "(async () => (await (await import('./js/speicher.js')).musikLaden('tanz-beispiel')).size)()"
    seite.evaluate(zur_liste); seite.reload(); warte(seite, "z.listeFertig")
    importieren(seite, beispiel_tanz())
    vorher = seite.evaluate(groesse)

    def dieb(x):
        x["version"] = x["tanz"]["version"] = 2
        x["tanz"]["id"] = "tanz-dieb"
        x["tanz"]["stuecke"] = [{"id": "s1", "datei": "tanz-beispiel", "name": "Kurz", "von": 0, "bis": 2, "dauer": 2}]
        x["stuecke"] = {"tanz-beispiel": {"typ": "audio/wav", "daten": base64.b64encode(musik_zufall(2)).decode()}}
        x["musik"] = None
    importieren(seite, datei_mit("dieb", dieb))
    pwarte(seite, "z.tanz.id === 'tanz-dieb' && !z.laedt")
    pruefe(seite.evaluate(groesse) == vorher, "Datei mit fremder Musik-Kennung: Die Musik des anderen Tanzes bleibt unverändert")
    pruefe(pz(seite, "z.tanz.stuecke[0].datei.startsWith('stueck-')") and seite.evaluate("(async () => !!(await (await import('./js/speicher.js')).musikLaden(window.tanzapp.probe.z.tanz.stuecke[0].datei)))()"), "das Lied selbst ist unter neuer Kennung da")
    pruefe(not fremd, f"insgesamt kein fremder Aufruf {fremd}")
    rest = [f for f in fehler if "Content Security Policy" not in f and "Content-Security-Policy" not in f and "127.0.0.1:9" not in f and "ERR_INVALID_URL" not in f and "Data URL decoding" not in f]
    pruefe(not rest, f"keine Seitenfehler {rest}")
    kontext.close()


def nichts_verlieren(browser, basis):
    """Prüfung 23.12.2026: zwei Fenster, „Ersetzen“ mit ungesicherten Änderungen, gleicher Name bei Vorlagen."""
    print("Reihe: Nichts geht still verloren")
    fehler = []
    kontext, eins = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    importieren(eins, beispiel_tanz(), vorbereiten=True)
    notizen = "(async () => (await (await import('./js/speicher.js')).alleTaenze()).map((t) => [t.name, t.aufstellungen.map((a) => a.notiz).join('|')]).sort((a, b) => a[0].length - b[0].length))()"
    aendern = """([i, text]) => { const a = document.querySelectorAll('.ablauf-knopf')[i]; a.click(); const f = document.querySelector('[data-feld=aufstellung-notiz]'); f.value = text; f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true })); }"""
    zwei = kontext.new_page()
    zwei.set_default_timeout(TIMEOUT)
    zwei.on("pageerror", lambda e: fehler.append(f"Seitenfehler: {e}"))
    zwei.goto(eins.url)
    zwei.wait_for_function("window.tanzapp?.z.tanz && !document.getElementById('tanz').hidden")
    eins.evaluate(aendern, [0, "aus Fenster eins"])
    eins.wait_for_function(f"{notizen}.then((x) => x[0][1].includes('aus Fenster eins'))")
    zwei.evaluate(aendern, [1, "aus Fenster zwei"])
    zwei.locator("#dialog h2", has_text="In einem anderen Fenster geändert").wait_for()
    foto(zwei, "anderes-fenster")
    pruefe("aus Fenster eins" in zwei.evaluate(notizen)[0][1], "zweites Fenster überschreibt die Änderung aus dem ersten nicht")
    dialog_knopf(zwei, "Als Kopie behalten")
    warte(zwei, "z.tanz.name.endsWith('(Kopie)') && !!z.musikBlob")
    stand = zwei.evaluate(notizen)
    pruefe(len(stand) == 2 and "aus Fenster eins" in stand[0][1] and "aus Fenster zwei" in stand[1][1], f"„Als Kopie behalten“: beide Stände sind da ({[s[1].strip('|') for s in stand]})")
    # Dasselbe Fenster speichert weiter ohne Nachfrage, auch mehrfach schnell hintereinander
    for i in range(5):
        eins.evaluate(aendern, [0, f"weiter {i}"])
    eins.wait_for_function(f"{notizen}.then((x) => x[0][1].includes('weiter 4'))")
    pruefe(not eins.evaluate("document.getElementById('dialog').open"), "im selben Fenster kommt keine Nachfrage")
    # „Anderen Stand laden“
    zwei.goto(eins.url.split("#")[0]); zwei.goto(eins.url); zwei.reload()
    zwei.wait_for_function("window.tanzapp?.z.tanz && !document.getElementById('tanz').hidden")
    zwei.evaluate(aendern, [2, "drittes"])
    zwei.wait_for_function(f"{notizen}.then((x) => x[0][1].includes('drittes'))")
    eins.evaluate(aendern, [1, "verworfen"])
    dialog_knopf(eins, "Anderen Stand laden")
    warte(eins, "z.tanz.aufstellungen.some((a) => a.notiz === 'drittes') && !z.tanz.aufstellungen.some((a) => a.notiz === 'verworfen')")
    pruefe(True, "„Anderen Stand laden“ holt den Stand aus dem anderen Fenster")
    # Im anderen Fenster gelöscht
    zwei.evaluate("(async () => (await import('./js/speicher.js')).tanzLoeschen('tanz-beispiel'))()")
    eins.evaluate(aendern, [0, "nach dem Löschen"])
    eins.locator("#dialog h2", has_text="In einem anderen Fenster gelöscht").wait_for()
    pruefe(len(eins.evaluate(notizen)) == 1, "gelöschter Tanz taucht nicht still wieder auf")
    dialog_knopf(eins, "Als Kopie behalten")
    warte(eins, "z.tanz.name.endsWith('(Kopie)') && !!z.musikBlob && z.tanz.aufstellungen.some((a) => a.notiz === 'nach dem Löschen') && location.hash.includes(z.tanz.id) && document.getElementById('lade').hidden")
    pruefe(True, "als Kopie bleibt er samt Musik erhalten")
    zwei.close()

    # Ersetzen mit ungesicherten Änderungen
    eins.evaluate("history.replaceState(null, '', location.pathname)"); eins.reload(); warte(eins, "z.listeFertig")
    importieren(eins, beispiel_tanz(), vorbereiten=True)
    warte(eins, "z.tanz.id === 'tanz-beispiel'")
    eins.evaluate(aendern, [0, "nie gesichert"])
    eins.wait_for_function(f"{notizen}.then((x) => x.some((y) => y[1].includes('nie gesichert')))")
    eins.evaluate("(async () => { const S = await import('./js/speicher.js'), t = await S.tanzLaden('tanz-beispiel'); t.sequenzen.push({ id: 'eigen', name: 'Mein Teil', von: 1, bis: 5 }); await S.tanzSpeichern(t); })()")
    eins.set_input_files("#tanz-oeffnen", beispiel_tanz())
    d = eins.locator("#dialog")
    d.locator("h2", has_text="Diesen Tanz gibt es schon").wait_for()
    foto(eins, "ersetzen-warnung")
    pruefe("noch nicht gesichert" in d.inner_text() and d.locator(".primaer").inner_text() == "Als Kopie", "„Ersetzen“ warnt vor ungesicherten Änderungen, „Als Kopie“ ist hervorgehoben")
    dialog_knopf(eins, "Ersetzen")
    pwarte(eins, "z.tanz && !z.laedt && z.tanz.id === 'tanz-beispiel'")
    pruefe(pz(eins, "z.tanz.sequenzen.some((s) => s.name === 'Mein Teil') && z.tanz.geaendertAm > z.tanz.gesichertAm"), "danach mit eigenem Teil: gilt nicht als gesichert")

    # Vorlagen: gleicher Name
    eins.evaluate("history.replaceState(null, '', location.pathname)"); eins.reload(); warte(eins, "z.listeFertig")
    eins.evaluate("""(async () => { const S = await import('./js/speicher.js'), p = (name) => ({ name, kuerzel: 'X', farbe: '#f5c400', foto: null });
      await S.vorlageSpeichern({ id: 'g1', art: 'gruppe', name: 'Garde', personen: [p('A'), p('B')] }); await S.vorlageSpeichern({ id: 'g2', art: 'gruppe', name: 'Garde 2', personen: [p('C')] }); })()""")
    eins.reload(); warte(eins, "z.listeFertig")
    gruppen = lambda: eins.evaluate("window.tanzapp.z.vorlagen.map((v) => [v.id, v.name, v.personen.length])")

    def umbenennen(name):
        eins.locator("[data-aktion=vorlage-umbenennen][data-id=g2]").click()
        eins.locator("#dialog [name=name]").fill(name)
        dialog_knopf(eins, "Speichern")
        eins.locator("#dialog h2", has_text="Diesen Namen gibt es schon").wait_for()
    umbenennen("Garde")
    foto(eins, "vorlage-gleicher-name")
    dialog_knopf(eins, "Beide behalten")
    warte(eins, "z.vorlagen.some((v) => v.name === 'Garde (2)')")
    pruefe(gruppen() == [["g1", "Garde", 2], ["g2", "Garde (2)", 1]], f"gleicher Name: beide Gruppen bleiben ({gruppen()})")
    umbenennen("Garde")
    dialog_knopf(eins, "Die andere ersetzen")
    warte(eins, "z.vorlagen.length === 1")
    pruefe(gruppen() == [["g2", "Garde", 1]], "nur auf ausdrücklichen Wunsch wird ersetzt, ohne doppelten Rest")
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


# Langsames Gerät: Jeder Sprung im Video dauert ms länger
SPRUNG_LAHM = """(ms) => { const d = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime'), s = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'seeking'), p = HTMLVideoElement.prototype;
  Object.defineProperty(p, 'currentTime', { configurable: true, get() { return d.get.call(this); }, set(x) { clearTimeout(this.__u); this.__u = setTimeout(() => { this.__u = 0; d.set.call(this, x); }, ms); } });
  Object.defineProperty(p, 'seeking', { configurable: true, get() { return !!this.__u || s.get.call(this); } }); }"""
# Je Bild: wie lange läuft die Musik, während ein falsches Bild zu sehen ist (mehr als 0,15 s daneben, nicht verdeckt)?
GLEICHLAUF = """() => { const P = window.tanzapp.probe, a = document.getElementById('pr-audio'), m = window.__g = { an: true, daneben: 0, groesster: 0, steht: 0, zu: 0, lief: 0 }; let vorher = performance.now();
  const f = () => { if (!m.an) return; const j = performance.now(), dt = j - vorher, v = document.getElementById('pr-video'), x = P.z.tanz.videos.find((w) => w.id === P.z.videoId); vorher = j;
    if (a.paused) m.steht += dt; else m.lief += dt;
    if (x && v.offsetParent && !a.paused) { const ab = Math.abs((a.currentTime - x.start) / x.tempo - v.currentTime);
      if (document.getElementById('pr-film').classList.contains('holt')) m.zu += dt; else { m.groesster = Math.max(m.groesster, ab); if (ab > 0.15) m.daneben += dt; } }
    requestAnimationFrame(f); }; requestAnimationFrame(f); }"""


# Beim Ansehen: spielt je Bild wirklich nur das Video, und zeigen Kurve und Zeit seine Stelle?
NUR_VIDEO = """() => { const P = window.tanzapp.probe, a = document.getElementById('pr-audio'), m = window.__g = { an: true, daneben: 0, groesster: 0, steht: 0, doppelt: 0, stumm: 0, lief: 0 }; let vorher = performance.now();
  const f = () => { if (!m.an) return; const j = performance.now(), dt = j - vorher, v = document.getElementById('pr-video'), x = P.z.tanz.videos.find((w) => w.id === P.z.videoId), laeuft = !v.paused && !v.seeking; vorher = j;
    if (!a.paused && !a.muted && !v.paused) { if (v.muted) m.stumm += dt; else m.doppelt += dt; } // stummes Anlaufen vor dem Wechsel hört niemand
    if (laeuft && P.z.quelle === 'video') m.lief += dt; else if (a.paused) m.steht += dt;
    if (x && laeuft && P.z.quelle === 'video') { const ab = Math.abs(P.position() - x.start - v.currentTime * x.tempo); m.groesster = Math.max(m.groesster, ab); if (ab > 0.15) m.daneben += dt; }
    requestAnimationFrame(f); }; requestAnimationFrame(f); }"""


def gleichlauf(browser, basis):
    """Nutzer 23.12.2026: „Nach Betätigung der -5 oder +5 kommt wieder Stück für Stück Versatz rein“: Beim Ansehen steuern Kurve und Tasten
    deshalb das Video mit eigenem Ton. Nur beim Zuordnen laufen Musik und Bild nebeneinander („lieber kurz laden als asynchron abspielen“)."""
    print("Reihe: Musik und Video im Gleichlauf")
    film = testvideo(browser)
    for lahm in (0, 600):
        fehler = []
        kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
        pfad = os.path.join(TMP, "gleichlauf-tanz.wostehich.json")
        inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
        inhalt["musik"]["daten"] = base64.b64encode(musik_zufall(60)).decode()
        inhalt["tanz"]["musik"]["dauer"] = 60
        json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
        importieren(seite, pfad)
        for t in (5, 32):
            stelle(seite, t)
            hinzufuegen(seite, "video-einsetzen", film)
            pwarte(seite, f"z.tanz.videos.some((v) => v.start === {t}) && document.getElementById('pr-video').readyState >= 1")
            seite.locator("#pr-ueber [data-pr=fenster-zu]").tap()
        reiter(seite, "vid")
        stelle(seite, 8)
        if lahm:
            seite.evaluate(SPRUNG_LAHM, lahm)
        r = rechteck(seite, "#pr-ueberblick")
        tippen = lambda t: seite.touchscreen.tap(r["l"] + r["b"] * t / 60, r["o"] + r["h"] / 2)
        plus, minus, spielen, noch = (seite.locator(q) for q in ("[data-pr=schritt][data-d='5']", "[data-pr=schritt][data-d='-5']", ".pr-spielen", "[data-pr=nochmal]"))
        wer = "langsames Gerät" if lahm else "schnelles Gerät"

        def mehrmals(*knoepfe):
            for k in knoepfe:
                k.tap()
                seite.wait_for_timeout(150)

        def reiter_wechsel():
            reiter(seite, "auf")
            seite.wait_for_timeout(1200)
            reiter(seite, "vid")

        def messen(wie, liste):
            aus = {}
            for name, tun, ms in liste:
                seite.evaluate(wie)
                tun()
                seite.wait_for_timeout(ms)  # echte Zeit: Gemessen wird das laufende Abspielen
                aus[name] = seite.evaluate("(() => { __g.an = false; return __g; })()")
            return aus
        erg = messen(NUR_VIDEO, (("Abspielen", spielen.tap, 2000), ("+5", plus.tap, 2200), ("−5", minus.tap, 2200), ("zehnmal −5/+5", lambda: mehrmals(*[plus, minus] * 5), 2500), ("Tippen im Überblick", lambda: tippen(12), 2200),
                                 ("anderes Video", lambda: tippen(40), 2500), ("zurück", lambda: tippen(10), 2500), ("Nochmal", noch.tap, 2200), ("Reiter", reiter_wechsel, 2500),
                                 ("Anhalten und weiter", lambda: (spielen.tap(), seite.wait_for_timeout(300), spielen.tap()), 2200), ("Übergang ins nächste Video", lambda: tippen(30.5), 4000)))
        schlecht = {n: {k: round(w, 2) for k, w in e.items() if k != "an"} for n, e in erg.items() if e["daneben"] > 120 or e["doppelt"] > 0 or e["stumm"] > 400 or e["lief"] < 500}
        pruefe(not schlecht, f"{wer}: bei {len(erg)} Bedienungen ist nur das Video zu hören, Kurve und Zeit folgen ihm {schlecht or ''}")
        steht = {n: round(e["steht"]) for n, e in erg.items() if n not in ("Abspielen", "Anhalten und weiter", "zehnmal −5/+5")}
        pruefe(max(steht.values()) < 2 * lahm + 800, f"{wer}: Pause beim Springen höchstens {max(steht.values())} ms")
        # Zuordnen: Musik und Bild nebeneinander
        spielen.tap()
        tippen(8)
        seite.locator("#pr-video-ecke").tap()
        erg = messen(GLEICHLAUF, (("Abspielen am Video", seite.locator("#pr-ueber [data-pr=video-spielen]").tap, 2500), ("+5", plus.tap, 2500), ("−5", minus.tap, 2500), ("dreimal +5", lambda: mehrmals(plus, plus, plus), 2500), ("Nochmal", noch.tap, 2500)))
        schlecht = {n: [round(e["daneben"]), round(e["groesster"], 2)] for n, e in erg.items() if e["daneben"] > 250 or e["lief"] < 500}
        pruefe(not schlecht, f"{wer}, beim Zuordnen: nie ein falsches Bild neben der Musik {schlecht or ''}")
        steht = {n: round(e["steht"]) for n, e in erg.items() if n in ("+5", "−5", "Nochmal")}
        pruefe(max(steht.values()) < lahm + 700, f"{wer}, beim Zuordnen: die Musik wartet nur kurz (höchstens {max(steht.values())} ms)")
        if lahm:
            # Bild kommt gar nicht: Musik wartet nicht ewig
            seite.evaluate(SPRUNG_LAHM, 60000)
            plus.tap()
            seite.locator("#pr-wartet").wait_for()
            foto(seite, "gleichlauf-wartet")
            seite.wait_for_function("!document.getElementById('pr-audio').paused", timeout=9000)
            seite.wait_for_function("document.getElementById('pr-film').classList.contains('holt')")
            foto(seite, "gleichlauf-ohne-bild")
            pruefe(True, "Zuordnen, das Bild kommt nicht: Musik spielt nach 6 s allein, statt des falschen Bildes steht „Video wird geladen“")
            # … und beim Ansehen: einmal neu laden, dann Aufstellung und Musik
            seite.locator("#pr-ueber [data-pr=fenster-zu]").tap()
            seite.locator("#pr-meldung", has_text="Weiter mit Aufstellung und Musik").wait_for(timeout=40000)
            pwarte(seite, "z.reiter === 'auf' && z.phase === 'spielt' && !document.getElementById('pr-audio').paused")
            pruefe(True, "Ansehen, das Video springt nicht: nach neuem Versuch Aufstellung und Musik, mit Hinweis")
        pruefe(not fehler, f"keine Seitenfehler {fehler}")
        kontext.close()


def verstaendlich(browser, basis):
    """Prüfung 23.12.2026: kaputte Dateien und voller Speicher in verständlichen Worten, „Dabei“ nennt nur, was wirklich mitkommt."""
    print("Reihe: Verständliche Meldungen")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
    for name, aendern in (("Musikdaten kaputt", lambda x: x["musik"].update(daten="%%%")), ("Tanz fehlt", lambda x: x.update(tanz=None))):
        inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
        aendern(inhalt)
        pfad = os.path.join(TMP, "kaputt.tanz-mit-mir.json")
        json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
        seite.set_input_files("#tanz-oeffnen", pfad)
        seite.locator("#dialog h2", has_text="Datei nicht geöffnet").wait_for()
        text = seite.locator("#dialog p").inner_text()
        pruefe(re.search("beschädigt|keine Tanzdatei", text) and not re.search("Error|atob|undefined|null", text), f"{name}: „{text}“")
        dialog_knopf(seite, "OK")
    seite.evaluate("() => { window.__put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function () { throw new DOMException('The current transaction exceeded its quota limitations.', 'QuotaExceededError'); }; }")
    seite.set_input_files("#tanz-oeffnen", beispiel_tanz())
    seite.wait_for_function("document.getElementById('meldung').textContent.includes('kein Platz mehr')")
    pruefe(True, "voller Speicher: „Auf dem Gerät ist kein Platz mehr“")
    seite.evaluate("() => { IDBObjectStore.prototype.put = window.__put; }")

    inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
    inhalt["tanz"]["aufstellungen"][0]["foto"] = {"bild": FOTO, "marken": {}}
    pfad = os.path.join(TMP, "dabei.tanz-mit-mir.json")
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    importieren(seite, pfad)
    seite.locator(".pr-menue-knopf").tap()
    seite.locator("#pr-blatt [data-pr=tanz-sichern]").first.tap()
    seite.locator("#pr-blatt [data-pr=weitergeben]").tap()
    text = seite.locator("#pr-inhalt")
    pruefe("Foto aus der Halle" in text.inner_text() and "mit Foto," not in text.inner_text(), "„Dabei“ nennt das Aufstellungsfoto, solange es mitkommt")
    seite.locator("#pr-blatt [data-feld=aufstellungsFotos]").uncheck()
    seite.wait_for_function("!document.getElementById('pr-inhalt').innerText.includes('Foto')")
    pruefe(True, "Haken weg: „Dabei“ nennt keine Fotos mehr")
    rest = [f for f in fehler if "kein Platz" not in f and "Quota" not in f]
    pruefe(not rest, f"keine Seitenfehler {rest}")
    kontext.close()


def zurueck_taste(browser, basis):
    """Prüfung 23.12.2026 (Version 53): Die Zurück-Taste schließt immer das Oberste und verlässt den Tanz, nie still die App."""
    print("Reihe: Zurück-Taste")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
    im_tanz = f"{PR}.z.offen && !{PR}.z.laedt && location.hash.includes('modus=ansicht')"
    liste = "!document.getElementById('start').hidden && document.getElementById('probe').hidden && document.getElementById('tanz').hidden && !location.hash"
    importieren(seite, beispiel_tanz())
    seite.locator("[data-pr=menue]").tap()
    seite.go_back()
    seite.wait_for_function(f"document.getElementById('pr-blatt').hidden && {im_tanz}")
    pruefe(True, "Menü offen: Zurück schließt nur das Menü")
    seite.locator("[data-pr=menue]").tap()
    seite.locator("[data-pr=lieder]").tap()
    seite.set_input_files("#li-datei", lied_datei("Neu.wav", 5, 21))
    seite.wait_for_function("window.tanzapp.lieder.z.stuecke.length === 2 && document.getElementById('li-frage').hidden")
    seite.go_back()
    seite.locator("#li-frage", has_text="Änderungen verwerfen?").wait_for()
    seite.wait_for_function(im_tanz)
    pruefe(True, "Schnitt mit Änderungen: Zurück fragt nach")
    seite.go_back()
    seite.wait_for_function(f"document.getElementById('li-frage').hidden && {im_tanz}")
    pruefe(lz(seite, "z.stuecke.length") == 2 and seite.locator("#lieder").is_visible(), "noch einmal Zurück: weiter bearbeiten, nichts verloren")
    seite.go_back()
    seite.locator("#li-frage button", has_text="Verwerfen").tap()
    seite.wait_for_selector("#lieder", state="hidden")
    seite.wait_for_function(im_tanz)
    seite.go_back()
    seite.wait_for_function(liste)
    pruefe(True, "Tanz offen: Zurück führt zur Übersicht")
    seite.go_forward()
    seite.wait_for_function(im_tanz)
    pruefe(True, "Vorwärts öffnet den Tanz wieder")
    # Mit dem Knopf geschlossen, wieder geöffnet, wieder geschlossen: kein Stapel aus alten Einträgen
    laenge = seite.evaluate("history.length")
    for _ in range(3):
        zur_liste(seite)
        seite.wait_for_function(liste)
        seite.locator("[data-aktion=tanz-oeffnen]:visible").first.tap()
        seite.wait_for_function(im_tanz)
    pruefe(seite.evaluate("history.length") == laenge, "Öffnen und Schließen häuft keine Einträge an")
    seite.reload()
    seite.wait_for_function(f"window.tanzapp?.bereit && {im_tanz}")
    seite.go_back()
    seite.wait_for_function(liste)
    pruefe(True, "nach dem Neuladen führt Zurück ebenfalls zur Übersicht")
    pruefe(not fehler, f"keine Seitenfehler {fehler[:3]}")
    kontext.close()

    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    importieren(seite, beispiel_tanz(), vorbereiten=True)
    seite.get_by_role("tab", name="Saal").click()
    seite.locator("[data-aktion=datei-menue]").click()
    seite.go_back()
    seite.wait_for_function("!document.getElementById('dialog').open && location.hash.includes('modus=bearbeiten')")
    pruefe(zw(seite, "!!z.tanz"), "Vorbereiten: Zurück schließt erst das Fenster")
    seite.locator("[data-feld=tanz-name]").fill("Neuer Name")
    seite.go_back()
    seite.wait_for_function(liste)
    seite.locator(".tanz-karte", has_text="Neuer Name").wait_for()
    pruefe(True, "Vorbereiten: Zurück zur Übersicht, die letzte Eingabe ist gespeichert")
    adresse = seite.evaluate("location.href") + "#tanz=tanz-beispiel&modus=ansicht"
    zwei = kontext.new_page()
    zwei.set_default_timeout(TIMEOUT)
    zwei.goto(adresse)
    zwei.wait_for_function(f"window.tanzapp?.bereit && {im_tanz}")
    zwei.go_back()
    zwei.wait_for_function(liste)
    pruefe(True, "direkt mit der Adresse geöffnet: Zurück führt zur Übersicht")
    pruefe(not fehler, f"keine Seitenfehler (Vorbereiten) {fehler[:3]}")
    kontext.close()


# Das Ablegen von Videos dauert (wie eine große Datei am Handy)
LANGSAM_ABLEGEN = """(() => { const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (w, k) {
    if (this.name !== 'videos') return put.apply(this, arguments);
    const bis = performance.now() + 1500, dies = this;
    const halten = () => { const r = dies.get('gibt-es-nicht'); r.onsuccess = () => { if (performance.now() < bis) halten(); else put.call(dies, w, k); }; return r; };
    return halten();
  }; })()"""


def video_bleibt(browser, basis):
    """Prüfung 23.12.2026 (Version 53): Verlassen beim Übernehmen, kürzere Ersatzdatei, Rückgängig, alte Reste."""
    print("Reihe: Videos bleiben da")
    lang, kurz = testvideo(browser), testvideo(browser, dauer=5)
    ids = "(async () => (await import('./js/speicher.js')).videoIds())()"
    for wo in ("Tanzansicht", "Vorbereiten"):
        for wann in ("beim Lesen", "beim Ablegen"):
            fehler = []
            handy = wo == "Tanzansicht"
            kontext = browser.new_context(viewport={"width": 390, "height": 664} if handy else {"width": 1280, "height": 800})
            kontext.add_init_script(LANGSAM_ABLEGEN)
            seite = kontext.new_page()
            seite.set_default_timeout(TIMEOUT)
            seite.on("pageerror", lambda e: fehler.append(str(e)))
            seite.goto(basis + "/")
            seite.wait_for_function("window.tanzapp && window.tanzapp.bereit")
            importieren(seite, beispiel_tanz(), vorbereiten=not handy)
            if handy:
                hinzufuegen(seite, "video-einsetzen", lang)
            else:
                seite.get_by_role("tab", name="Videos").click()
                seite.set_input_files("#video-neu", lang)
            if wann == "beim Ablegen":
                seite.wait_for_function(f"{PR}.z.schreibt.size === 1" if handy else "window.tanzapp.z.tanz.videos.length === 1")
            seite.locator("[data-pr=zurueck]" if handy else "[data-aktion=zur-liste]").click()
            seite.wait_for_function("!document.getElementById('start').hidden")
            seite.get_by_role("button", name="Beispieltanz öffnen").click()
            pwarte(seite, "z.offen && !z.laedt")
            seite.wait_for_function(f"{ids}.then((x) => x.length === 1 && x[0] === {PR}.z.tanz.videos[0]?.id)")
            pruefe(pz(seite, "z.tanz.videos.length") == 1 and not fehler, f"{wo}, {wann} verlassen: Video ist im Tanz und auf dem Gerät {fehler[:2]}")
            kontext.close()

    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
    importieren(seite, beispiel_tanz())
    hinzufuegen(seite, "video-einsetzen", lang)
    pwarte(seite, "z.schreibt.size === 0 && z.tanz.videos.length === 1")
    pruefe("Nur bis zum Schließen" not in seite.locator("#pr-ueber").inner_text(), "abgelegt: kein Hinweis „nur bis zum Schließen“")
    # Das Video fehlt auf dem Gerät; eine kürzere Datei wird gewählt
    seite.evaluate("(async () => { const S = await import('./js/speicher.js'); for (const id of await S.videoIds()) await S.videoLoeschen(id, 'tanz-beispiel'); })()")
    seite.reload()
    seite.wait_for_function(f"window.tanzapp?.bereit && {PR}.z.offen && !{PR}.z.laedt")
    seite.locator("[data-pr=menue]").tap()
    seite.locator("[data-pr=videos]").tap()
    with seite.expect_file_chooser() as wahl:
        seite.locator("[data-pr=video-datei]").tap()
    wahl.value.set_files(kurz)
    seite.wait_for_function("/Achtung: Es ist 0:05 lang statt 0:20/.test(document.getElementById('pr-meldung').textContent)")
    pruefe(abs(pz(seite, "z.tanz.videos[0].dauer") - 5) < 0.3, "kürzere Ersatzdatei: Hinweis, und die neue Länge gilt")
    for alt in (False, True):
        if alt:  # Eintrag aus Version 53, dessen Länge nicht zur Datei passt
            pz(seite, "(z.tanz.videos[0].dauer = 20)")
        else:
            seite.locator("#pr-ueber [data-pr=fenster-zu]").tap()
            reiter(seite, "vid")
        ende = pz(seite, "z.tanz.videos[0].start") + 5
        stelle(seite, ende - 2)
        seite.locator("[data-pr=spielen]").tap()
        seite.wait_for_function(f"{PR}.position() > {ende + 1.5}")
        pruefe(pz(seite, "z.phase") == "spielt", "Abspielen läuft über das Ende der kürzeren Datei hinaus" + (" (auch bei alten Einträgen)" if alt else ""))
        seite.locator("[data-pr=spielen]").tap()
    pruefe(not fehler, f"keine Seitenfehler {fehler[:3]}")
    kontext.close()

    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    importieren(seite, beispiel_tanz(), vorbereiten=True)
    seite.get_by_role("tab", name="Videos").click()
    seite.set_input_files("#video-neu", kurz)
    warte(seite, "z.videoAbgleich && z.tanz.videos.length === 1")
    seite.locator("[data-aktion=video-abgleich-ende]").click()
    seite.locator("[data-aktion=video-loeschen]").click()
    dialog_knopf(seite, "Entfernen")
    warte(seite, "z.tanz.videos.length === 0")
    seite.locator("#rueckgaengig").click()
    warte(seite, "z.tanz.videos.length === 1")
    pruefe(len(seite.evaluate(ids)) == 1 and "nicht geladen" not in seite.locator(".video-liste").inner_text(), "Video entfernen, dann Rückgängig: Die Datei ist auch noch da")
    seite.locator("#wiederholen").click()
    warte(seite, "z.tanz.videos.length === 0")
    seite.locator("[data-aktion=zur-liste]").click()
    seite.wait_for_function(f"{ids}.then((x) => x.length === 0)")
    pruefe(True, "nach dem Verlassen ist die Datei vom Gerät entfernt")
    rest = seite.evaluate("""(async () => { const S = await import('./js/speicher.js'); await S.videoSpeichern('rest', new Blob(['x']));
      const eins = await S.videosAufraeumen({}, 1e12), da = (await S.videoIds()).length;
      const zwei = await S.videosAufraeumen(eins, 1e12 + 9e7); return [eins, da, zwei, (await S.videoIds()).length]; })()""")
    pruefe(rest == [{"rest": 1000000000000}, 1, {}, 0], f"alte Reste gehen erst nach einem Tag {rest}")
    pruefe(not fehler, f"keine Seitenfehler (Rückgängig) {fehler[:3]}")
    kontext.close()


def tastatur_knoepfe(browser, basis):
    """Prüfung 23.12.2026 (Version 53): Tastatur am Rechner, abgeschnittene Knöpfe, ehrlicher Text beim Löschen."""
    print("Reihe: Tastatur, Knöpfe, Löschtext")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1024, "height": 768})
    seite.on("filechooser", lambda wahl: None)  # früh anmelden: Playwright fängt die Dateiwahl sonst manchmal zu spät ab (gemessen: gut die Hälfte)
    seite.locator("#neuer-tanz").focus()
    if not WEBKIT:  # Safari geht mit der Tabulatortaste je nach Einstellung nur in Eingabefelder
        seite.keyboard.press("Tab")
        pruefe(seite.evaluate("document.activeElement.id") == "tanz-oeffnen", "„Tanz öffnen“ ist mit der Tabulatortaste erreichbar")
        foto(seite, "tanz-oeffnen-fokus")
        with seite.expect_file_chooser() as wahl:
            seite.keyboard.press("Enter")
        pruefe(wahl.value is not None, "… und öffnet mit der Eingabetaste die Dateiwahl")
    importieren(seite, beispiel_tanz())
    seite.keyboard.press("Tab")
    seite.locator("[data-pr=menue]").focus()
    seite.keyboard.press("Space")
    seite.wait_for_selector("#pr-blatt", state="visible")
    pruefe(pz(seite, "z.phase") == "stopp", "Leertaste auf dem gewählten Menü-Knopf öffnet das Menü, die Musik bleibt aus")
    seite.locator("[data-pr=blatt-zu]").first.click()
    seite.keyboard.press("Space")
    pwarte(seite, "z.phase === 'spielt'")
    pruefe(True, "nach einem Mausklick startet die Leertaste die Musik")
    seite.keyboard.press("Space")
    zum_vorbereiten(seite)
    seite.mouse.click(500, 300)
    seite.keyboard.press("Control+a")
    pruefe(seite.evaluate("getSelection().toString().length") == 0, "Strg+A markiert keinen Seitentext")
    r = rechteck(seite, "#zeitleiste")
    x = lambda t: seite.evaluate(f"window.tanzapp.zeitZuPx({t}).x")
    seite.mouse.move(x(9) + 3, r["u"] - 8); seite.mouse.down(); seite.mouse.move(x(13) + 3, r["u"] - 8, steps=6); seite.mouse.up()
    zeit = zw(seite, "z.tanz.aufstellungen[1].zeit")
    pruefe(abs(zeit - 13) < 0.5, f"… und Ziehen in der Zeitleiste geht danach noch ({zeit})")
    for breite in (900, 1024, 1180, 1280):
        seite.set_viewport_size({"width": breite, "height": 768})
        raus = []
        for name in ("Ablauf", "Personen", "Musik", "Videos", "Saal"):
            seite.get_by_role("tab", name=name).click()
            raus += seite.evaluate("""() => { const t = document.getElementById('tafel-inhalt'), r = t.getBoundingClientRect().left + t.clientWidth;
              return [...t.querySelectorAll('button, label.knopf')].filter((b) => b.offsetParent && b.getBoundingClientRect().right > r + 1).map((b) => b.textContent.trim()); }""")
        pruefe(not raus, f"Vorbereiten bei {breite} px: kein Knopf abgeschnitten {raus}")
        if breite == 1024:
            foto(seite, "vorbereiten-1024-saal")
    # Löschen: nie gesichert, seitdem geändert, gesichert
    texte = seite.evaluate("""async () => { const M = await import('./js/modell.js'), t = (x) => M.loeschFolge({ nurAnsehen: false, gesichertAm: 0, geaendertAm: 5, ...x });
      return [t({}), t({ gesichertAm: 3 }), t({ gesichertAm: 5 }), t({ nurAnsehen: true })].map((f) => [f.text, f.sichern]); }""")
    pruefe("endgültig weg" in texte[0][0] and texte[0][1] and "Stand aus deiner Datei" in texte[1][0] and texte[1][1]
           and "wieder öffnen" in texte[2][0] and not texte[2][1] and "bekommen" in texte[3][0] and not texte[3][1], "Löschtext passt zum Sicherungsstand")
    seite.evaluate("window.tanzapp.z.tanz.gesichertAm = 0")
    seite.locator("[data-aktion=datei-menue]").click()
    seite.locator("#dialog button", has_text="löschen").click()
    seite.locator("#dialog", has_text="endgültig weg").wait_for()
    foto(seite, "loeschen-vorbereiten")
    with seite.expect_download():
        dialog_knopf(seite, "Erst sichern")
    warte(seite, "z.tanz.gesichertAm > 0")
    pruefe(True, "Vorbereiten: „Erst sichern“ sichert, der Tanz bleibt")
    dunkel = seite.evaluate("""async () => { const M = await import('./js/modell.js');
      const l = (h) => { const n = parseInt(h.slice(1), 16), f = (x) => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(n >> 16) + 0.7152 * f((n >> 8) & 255) + 0.0722 * f(n & 255); };
      const k = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      return M.FARBEN.map((f) => [f, k(l(f), M.hell(f) ? l('#1d232b') : 1)]).filter((x) => x[1] < 4.5); }""")
    pruefe(not dunkel, f"Kürzel auf allen Farben lesbar, Kontrast mindestens 4,5 {dunkel}")
    pruefe(not fehler, f"keine Seitenfehler {fehler[:3]}")
    kontext.close()


def eigenes_bleibt(browser, basis):
    """Prüfung von Version 59 (24.12.2026): Getipptes, Plätze, eigene Videos und Änderungen gehen nicht still verloren;
    „Du wartest“ und die Pause der Schleife stimmen."""
    print("Reihe: Eigenes bleibt")
    fehler = []
    # Eingabetaste, „Fertig“, Foto-Markierung: Tanz nur am Handy
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
    seite.locator("#neuer-tanz").tap()
    seite.wait_for_selector("#dialog[open] input[name=name]")
    seite.keyboard.press("Enter")
    pruefe(seite.locator("#dialog").is_visible(), "Eingabetaste ohne Namen: Das Fenster bleibt offen")
    seite.locator("#dialog [name=name]").fill("Mit Eingabetaste")
    seite.locator("#dialog [name=name]").press("Enter")
    pwarte(seite, "z.tanz && z.tanz.name === 'Mit Eingabetaste'")
    pruefe(True, "Eingabetaste legt den Tanz an")
    seite.locator("[data-pr=menue]").tap()
    seite.locator("#pr-blatt [data-pr=personen]").tap()
    seite.locator("#pr-blatt [name=namen]").fill("Ada\nBen")
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()
    pruefe(pz(seite, "z.tanz.personen.map((p) => p.name)") == ["Ada", "Ben"], "„Fertig“ übernimmt getippte Namen")
    seite.locator("[data-pr=menue]").tap()
    seite.locator("#pr-blatt [data-pr=personen]").tap()
    seite.locator("#pr-blatt [name=namen]").fill("Cem")
    seite.locator("#pr-blatt [type=submit]").tap()
    seite.locator("#pr-blatt .pr-wer li").nth(2).wait_for()
    seite.locator("#pr-blatt [data-pr=blatt-zu]").tap()
    pruefe(pz(seite, "z.tanz.personen.length") == 3, "„Hinzufügen“ und dann „Fertig“: nichts doppelt")
    kontext.close()

    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
    inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
    lang = musik_zufall(40)
    inhalt["musik"]["daten"] = base64.b64encode(lang).decode()
    t = inhalt["tanz"]
    t["musik"]["dauer"] = 40
    ids = [p["id"] for p in t["personen"]]
    bild = "data:image/png;base64," + base64.b64encode(open(testbild(300, 200), "rb").read()).decode()
    a = t["aufstellungen"][0]
    for i in ids[:2]:
        a["plaetze"][i].update(x=-1, y=1)
    a["foto"] = {"bild": bild, "marken": {ids[0]: {"u": 0.2, "v": 0.3}}}
    t["sequenzen"] = [{"id": "s1", "name": "Schleife", "von": 5, "bis": 7}]
    pfad = os.path.join(TMP, "eigenes.tanz-mit-mir.json")
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    importieren(seite, pfad, fokus=t["personen"][0]["name"])
    seite.wait_for_function("!document.getElementById('pr-mein').textContent.includes('Du wartest')")
    pruefe(pz(seite, "P.meinText(z.tanz.aufstellungen[0])").startswith("Du wartest") is False, "im Foto markiert: kein „Du wartest“")
    fokus_waehlen(seite, t["personen"][1]["name"])
    pruefe(pz(seite, "P.meinText(z.tanz.aufstellungen[0])").startswith("Du wartest"), "andere sind markiert, diese Person nicht: „Du wartest“")

    # Schleife: In der Pause steht der Anfang, „Wiederholen“ aus gilt sofort
    pruefe(pz(seite, "z.wiederholen"), "Wiederholen ist an")
    reiter(seite, "teile")
    seite.locator("[data-seq=s1]:visible").first.tap()
    reiter(seite, "auf")
    pwarte(seite, "z.phase === 'pause'")
    pruefe(abs(seite.evaluate(f"{PR}.position()") - 5) < 0.01, "Pause der Schleife zeigt den Anfang des Teils")
    seite.wait_for_function("document.getElementById('pr-danach').textContent !== 'Jetzt laufen'")
    foto(seite, "schleife-pause")
    ende = pz(seite, "z.phaseEnde")
    pause_waehlen(seite, 10)
    pruefe(pz(seite, "z.phase") == "pause" and abs(pz(seite, "z.phaseEnde") - ende - 5000) < 1, "längere Pause gewählt: gilt schon für die laufende Pause")
    pause_waehlen(seite, "aus")
    pruefe(pz(seite, "z.phase") == "stopp", "„Wiederholen“ in der Pause aus: hält an")
    seite.wait_for_timeout(10600)  # echte Pause von 10 s abwarten
    pruefe(pz(seite, "z.phase") == "stopp", "… und startet nicht von selbst wieder")

    # Neue Fassung mit 20 s Lied davor: eigener Teil und eigenes Video wandern mit
    seite.evaluate("""async () => { const S = await import('./js/speicher.js'), t = await S.tanzLaden('tanz-beispiel');
      t.sequenzen.push({ id: 'eigen', name: 'Mein Teil', von: 12, bis: 18 }); t.videos.push({ id: 'v-eigen', name: 'Mein Video', start: 10, dauer: 8, tempo: 1 }); await S.tanzSpeichern(t); }""")
    neu = json.load(open(pfad, encoding="utf-8"))
    def ton(b):
        with wave.open(io.BytesIO(b)) as w:
            return w.getparams(), w.readframes(w.getnframes())
    p, vorn = ton(musik_zufall(20, 99))
    aus = io.BytesIO()
    with wave.open(aus, "wb") as w:
        w.setparams(p)
        w.writeframes(vorn + ton(lang)[1])
    neu["musik"]["daten"] = base64.b64encode(aus.getvalue()).decode()
    neu["tanz"]["musik"]["dauer"] = 60
    neu["tanz"]["geaendertAm"] = 1
    for x in neu["tanz"]["aufstellungen"]:
        x["zeit"] += 20
    neu["tanz"]["sequenzen"][0].update(von=25, bis=27)
    pfad2 = os.path.join(TMP, "eigenes-neu.tanz-mit-mir.json")
    json.dump(neu, open(pfad2, "w", encoding="utf-8"))
    def ersetzen(datei_):
        seite.evaluate("history.replaceState(null, '', location.pathname)")
        seite.reload()
        warte(seite, "z.listeFertig")
        seite.set_input_files("#tanz-oeffnen", datei_)
        seite.locator("#dialog h2", has_text="Diesen Tanz gibt es schon").wait_for()
    ersetzen(pfad2)
    text = seite.locator("#dialog").inner_text()
    pruefe("nichts geändert" in text and "Stand der Datei" in text and "Achtung" not in text and seite.locator("#dialog .primaer").inner_text() == "Ersetzen", "hier nichts geändert: beide Zeiten, keine Warnung")
    dialog_knopf(seite, "Ersetzen")
    pwarte(seite, "z.tanz && !z.laedt && z.tanz.musik.dauer === 60")
    stand = pz(seite, "[z.tanz.sequenzen.map((s) => [s.name, s.von, s.bis]), z.tanz.videos.map((v) => v.start)]")
    teile = {n: (v, b) for n, v, b in stand[0]}
    pruefe(teile.get("Schleife") == (25, 27) and abs(teile["Mein Teil"][0] - 32) < 0.1 and abs(teile["Mein Teil"][1] - 38) < 0.1 and len(stand[1]) == 1 and abs(stand[1][0] - 30) < 0.1,
           f"„Ersetzen“ mit neuer Musik: eigener Teil und eigenes Video wandern mit ({stand})")

    # Ganz andere, kürzere Musik: nichts raten, sondern sagen
    fremd = json.load(open(pfad, encoding="utf-8"))
    fremd["musik"]["daten"] = base64.b64encode(musik_zufall(30, 5)).decode()
    fremd["tanz"]["musik"]["dauer"] = 30
    pfad3 = os.path.join(TMP, "eigenes-fremd.tanz-mit-mir.json")
    json.dump(fremd, open(pfad3, "w", encoding="utf-8"))
    ersetzen(pfad3)
    dialog_knopf(seite, "Ersetzen")
    seite.locator("#dialog h2", has_text="Bitte kurz prüfen").wait_for()
    text = seite.locator("#dialog").inner_text()
    foto(seite, "ersetzen-pruefen")
    pruefe("andere" in text and "Mein Teil" in text, "ganz andere Musik: Hinweis, und der Teil hinter dem Ende ist genannt")
    dialog_knopf(seite, "OK")
    pruefe(pz(seite, "z.tanz.sequenzen.every((s) => s.bis <= 30)"), "kein Teil hinter dem Ende der Musik")

    # Eigene Änderung ist schon gesichert, die Datei ist älter: beide Zeiten nennen
    seite.evaluate("""async () => { const S = await import('./js/speicher.js'), t = await S.tanzLaden('tanz-beispiel');
      t.geaendertAm = Date.now(); t.gesichertAm = t.geaendertAm + 1; await S.tanzSpeichern(t); }""")
    ersetzen(pfad2)
    d = seite.locator("#dialog")
    pruefe("Hier geändert" in d.inner_text() and "Stand der Datei" in d.inner_text() and "also älter" in d.inner_text() and d.locator(".primaer").inner_text() == "Als Kopie",
           "gesicherte eigene Änderung, ältere Datei: Zeiten genannt, „Als Kopie“ hervorgehoben")
    foto(seite, "ersetzen-aelter")
    dialog_knopf(seite, "Abbrechen")
    kontext.close()

    # Saalmaße am Rechner: kleiner und zurück
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1280, "height": 800})
    importieren(seite, beispiel_tanz(), vorbereiten=True)
    # Tanzende mit genauem Platz, Wartende nur als „wartet“
    orte = "z.tanz.aufstellungen.map((a) => Object.values(a.plaetze).map((p) => p.x >= 0 && p.y >= 0 && p.x <= z.tanz.buehne.breite && p.y <= z.tanz.buehne.tiefe ? [p.x, p.y, !!p.tanzt] : 'wartet'))"
    vorher, b, h = zw(seite, orte), zw(seite, "z.tanz.buehne.breite"), zw(seite, "z.tanz.buehne.tiefe")
    seite.get_by_role("tab", name="Saal").click()
    def feld(n, w):
        seite.locator(f"[data-feld={n}]").fill(str(w))
        seite.locator(f"[data-feld={n}]").press("Tab")
        warte(seite, f"z.tanz.buehne.{n} === {w}")
    feld("breite", 3)
    pruefe("neben der Tanzfläche" in seite.locator("#meldung").inner_text(), "Fläche kleiner: sagt, wer daneben steht")
    foto(seite, "saal-kleiner")
    feld("tiefe", 2)
    feld("breite", b)
    feld("tiefe", h)
    pruefe(zw(seite, orte) == vorher, "Saal kleiner und zurück: alle Tanzenden wie vorher, Wartende warten")
    kontext.close()
    pruefe(not fehler, f"keine Seitenfehler {fehler}")


def verdeckt_video(browser, basis):
    """Version 64 (24.12.2026, Prüfung von -63): Das Ende eines Teils gilt verdeckt auch beim Ton aus dem Video, gleich nach dem Start
    und nach dem Fortsetzen am Gerät; endet das Video vorher, übernimmt die Musik. Verdeckt heißt hier: hidden und kein Bildtakt."""
    print("Reihe: Verdeckt mit Video")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 844}, has_touch=True, is_mobile=True)
    seite.add_init_script("""(() => { let weg = false; const raf = window.requestAnimationFrame.bind(window), los = [];
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => weg });
      window.requestAnimationFrame = (f) => { if (!weg) return raf((t) => { if (weg) los.push(f); else f(t); }); los.push(f); return 0; };
      window.__verdeckt = (w) => { weg = w; document.dispatchEvent(new Event('visibilitychange')); if (!w) for (const f of los.splice(0)) window.requestAnimationFrame(f); }; })()""")
    seite.reload()
    inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
    inhalt["musik"]["daten"] = base64.b64encode(musik_zufall(40)).decode()
    inhalt["tanz"]["musik"]["dauer"] = 40
    inhalt["tanz"]["sequenzen"] = [{"id": "lang", "name": "Im Video", "von": 11, "bis": 13}, {"id": "kurz", "name": "Darüber hinaus", "von": 16, "bis": 20}]
    pfad, clip = os.path.join(TMP, "verdeckt.tanz-mit-mir.json"), os.path.join(TMP, "verdeckt-aufnahme.mp4")
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    open(clip, "wb").write(aufnahme(10.0, 8))  # liegt bei 10 bis 18 s
    importieren(seite, pfad)
    stelle(seite, 10)
    hinzufuegen(seite, "video-einsetzen", clip)
    pwarte(seite, "z.tanz.videos.length === 1 && z.videoId && document.getElementById('pr-video').readyState >= 1")
    seite.locator("#pr-ueber [data-pr=fenster-zu]").tap()
    still = "document.getElementById('pr-audio').paused && document.getElementById('pr-video').paused"
    ton = "document.getElementById('pr-audio')"

    def teil(id):
        # über die Funktion hinter der Taste: Unter „Video“ gibt es keine Tasten für Teile
        seite.evaluate("(id) => document.querySelector(`#probe [data-seq=\"${id}\"]`).click()", id)

    def schleife(an):
        seite.evaluate("(an) => { const z = window.tanzapp.probe.z; z.wiederholen = an; z.pause = 0; z.vorlauf = 0; }", an)

    reiter(seite, "vid")
    for an, steht in ((False, 13), (True, 11)):
        schleife(an)
        teil("lang")
        pwarte(seite, "z.phase === 'spielt' && z.quelle === 'video' && P.position() > 11.3")
        seite.evaluate("__verdeckt(true)")
        pruefe(pz(seite, "z.phase") == "spielt", "Ton aus dem Video läuft verdeckt weiter")
        hoch = seite.evaluate(f"""() => new Promise((ok) => {{ const z = window.tanzapp.probe.z, v = document.getElementById('pr-video'); let h = 0;
          const u = setInterval(() => {{ if (!v.paused) h = Math.max(h, z.tanz.videos[0].start + v.currentTime); if (({still}) || h > 16) {{ clearInterval(u); ok(h); }} }}, 20); }})""")
        pruefe(12.9 <= hoch <= 13.6, f"Ton aus dem Video, Wiederholen {'an' if an else 'aus'}: hält verdeckt am Ende des Teils ({hoch:.2f} statt 13)")
        seite.evaluate("__verdeckt(false)")
        seite.wait_for_timeout(700)  # echte Zeit: Es darf nichts von selbst loslaufen
        pruefe(pz(seite, f"z.phase === 'stopp' && {still}") and abs(pz(seite, "P.position()") - steht) < 0.1, f"zurück: still bei {steht} s")

    # Das Video endet vor dem Teil: Musik übernimmt, noch verdeckt
    schleife(False)
    teil("kurz")
    pwarte(seite, "z.phase === 'spielt' && z.quelle === 'video' && P.position() > 16.2")
    seite.evaluate("__verdeckt(true)")
    seite.wait_for_function(f"!{ton}.paused && {ton}.currentTime > 18", polling=50)
    pruefe(pz(seite, "z.quelle") == "musik" and seite.evaluate(f"{ton}.currentTime") < 19, "Video zu Ende: Musik übernimmt verdeckt an derselben Stelle")
    seite.wait_for_function(still, polling=50)
    ende = seite.evaluate(f"{ton}.currentTime")
    pruefe(19.9 <= ende <= 20.6, f"und hält am Ende des Teils ({ende:.2f} statt 20)")
    seite.evaluate("__verdeckt(false)")

    # Gleich nach dem Start verdeckt (nur Musik): Der Sprung an den Anfang gilt als angekommen, das Ende greift
    seite.evaluate("() => { const z = window.tanzapp.probe.z; z.tanz.videos = []; }")
    reiter(seite, "teile")
    pwarte(seite, "!z.videoId")
    schleife(True)
    seite.evaluate("""() => { document.querySelector('#probe [data-seq="lang"]').click(); }""")
    seite.wait_for_function(f"!{ton}.paused", polling=5)
    seite.evaluate("__verdeckt(true)")
    seite.wait_for_function(f"{ton}.currentTime > 12", polling=50)
    seite.wait_for_function(f"{ton}.paused || {ton}.currentTime > 14.5", polling=50)
    pruefe(pz(seite, f"z.phase === 'stopp' && {ton}.paused && Math.abs({ton}.currentTime - 11) < 0.1"), "sofort nach dem Start verdeckt: hält und wartet am Anfang des Teils")
    # Am gesperrten Gerät fortgesetzt: noch ein Durchgang, wieder nur bis zum Ende
    seite.evaluate(f"{ton}.play()")
    seite.wait_for_function(f"{ton}.currentTime > 12", polling=50)
    seite.wait_for_function(f"{ton}.paused || {ton}.currentTime > 14.5", polling=50)
    pruefe(pz(seite, f"z.phase === 'stopp' && {ton}.paused && Math.abs({ton}.currentTime - 11) < 0.1"), "am Gerät fortgesetzt: ein Durchgang, dann wieder still")
    seite.evaluate("__verdeckt(false)")
    pruefe(not fehler, f"keine Seitenfehler ({fehler})")
    kontext.close()


def wach_und_wohin(browser, basis):
    """Version 61 (24.12.2026): Bildschirm wach, Musik startet nach der Rückkehr nicht von selbst, Zustand folgt dem Gerät,
    „In 0:08 loslaufen“ mit Ring am Ziel, neue Aufstellung mit Foto abbrechen, fremder Kreis wählt die Person."""
    print("Reihe: Wach und wohin")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
    seite.add_init_script("""(() => { let weg = false; window.__wach = 0; window.__gefragt = 0;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => weg });
      window.__verdeckt = (w) => { weg = w; document.dispatchEvent(new Event('visibilitychange')); };
      Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async () => { __gefragt++; __wach++; let da = true;
        const w = new EventTarget(); w.release = async () => { if (da) { da = false; __wach--; w.dispatchEvent(new Event('release')); } }; return w; } } }); })()""")
    seite.reload()
    inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
    t = inhalt["tanz"]
    t["sequenzen"] = [{"id": "s1", "name": "Kurz", "von": 4, "bis": 6}]
    pfad = os.path.join(TMP, "wach.tanz-mit-mir.json")
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    importieren(seite, pfad)
    pruefe(seite.evaluate("__wach") == 0, "nur geöffnet: Bildschirm darf ausgehen")

    # Ansage: Sekunden bis zum Loslaufen, aus den Daten abgeleitet
    start = seite.evaluate("async () => { const M = await import('./js/modell.js'), t = window.tanzapp.probe.z.tanz; return M.uebergang(t, M.sortierteAufstellungen(t)[1]).start; }")
    stelle(seite, start - 3)
    seite.wait_for_function("document.getElementById('pr-danach').textContent.startsWith('In 0:03 loslaufen: ')")
    d = seite.locator("#pr-danach")
    pruefe("laufen" in d.get_attribute("class") and d.evaluate("(e) => getComputedStyle(e).backgroundColor + getComputedStyle(e).color") == "rgb(200, 32, 43)rgb(255, 255, 255)" and seite.evaluate("(() => { const e = document.getElementById('pr-danach'); return e.scrollWidth <= e.parentElement.clientWidth + 1; })()"), f"3 s vorher, weiß auf Rot: „{d.inner_text()}“")
    foto(seite, "ansage-loslaufen")

    # Bildschirm wach, solange die Musik läuft
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'spielt' && P.position() > 0.2")
    seite.wait_for_function("__wach === 1")
    pruefe(seite.evaluate("__gefragt") == 1, "Musik läuft: Bildschirm bleibt wach, nur einmal angefragt")
    # Das Gerät hält an und setzt fort: Der Spieler folgt
    seite.evaluate("document.getElementById('pr-audio').pause()")
    pwarte(seite, "z.phase === 'stopp'")
    seite.evaluate("document.getElementById('pr-audio').play()")
    pwarte(seite, "z.phase === 'spielt'")
    pruefe(True, "Gerät setzt die Musik fort: Anzeige „läuft“")
    seite.locator(".pr-spielen").tap()
    seite.wait_for_function("document.getElementById('pr-audio').paused")
    pruefe(pz(seite, "z.phase") == "stopp" and seite.evaluate("__wach") == 1, "ein Tipp hält an; kurz danach noch wach")

    # Vorlauf und Pause der Schleife: nach der Rückkehr still
    reiter(seite, "teile")
    seite.locator("[data-seq=s1]:visible").first.tap()
    pwarte(seite, "z.phase === 'pause'")
    seite.evaluate("__verdeckt(true)")
    pruefe(pz(seite, "z.phase") == "stopp", "Pause der Schleife verdeckt: hält an")
    seite.evaluate("__verdeckt(false)")
    seite.wait_for_timeout(5600)  # echte Pause von 5 s abwarten
    pruefe(pz(seite, "z.phase") == "stopp" and seite.evaluate("document.getElementById('pr-audio').paused"), "zurück in der App: keine Musik von selbst")
    # Laufende Musik bleibt beim Verdecken; das Ende des Teils gilt auch ohne Bildtakt
    seite.locator("[data-seq=s1]:visible").first.tap()
    pwarte(seite, "z.phase === 'spielt' && P.position() > 4.2")
    seite.evaluate("""() => { window.__raf = requestAnimationFrame; window.__los = []; window.requestAnimationFrame = (f) => { __los.push(f); return 0; }; __verdeckt(true); }""")
    pruefe(pz(seite, "z.phase") == "spielt", "laufende Musik läuft verdeckt weiter")
    # höchste gehörte Stelle: Mit Wiederholen wartet die Musik danach schon am Anfang des Teils
    ende = seite.evaluate("""() => new Promise((ok) => { const a = document.getElementById('pr-audio'); let h = 0;
      const u = setInterval(() => { if (!a.paused) h = Math.max(h, a.currentTime); if (a.paused || h > 8) { clearInterval(u); ok(h); } }, 20); })""")
    pruefe(5.9 <= ende <= 6.6, f"verdeckt: hält am Ende des Teils an ({ende:.2f} statt 6)")
    seite.evaluate("() => { window.requestAnimationFrame = __raf; for (const f of __los) requestAnimationFrame(f); __verdeckt(false); }")
    pruefe(pz(seite, "z.phase") == "stopp", "danach bleibt es still")

    # Fokus: Ring und Ansage nur, wenn die Person wirklich läuft
    stelle(seite, start - 2)
    fokus_waehlen(seite, t["personen"][0]["name"])
    reiter(seite, "auf")
    seite.wait_for_timeout(300)
    foto(seite, "ansage-fokus")
    seite.evaluate("""() => { const z = window.tanzapp.probe.z, l = [...z.tanz.aufstellungen].sort((a, b) => a.zeit - b.zeit); window.__alt = structuredClone(l[1].plaetze[z.fokus]); l[1].plaetze[z.fokus] = structuredClone(l[0].plaetze[z.fokus]); }""")
    seite.wait_for_function("document.getElementById('pr-danach').textContent.startsWith('Danach: ')")
    pruefe(True, "Person bleibt stehen: kein „loslaufen“")
    stelle(seite, start + 0.2)
    seite.wait_for_function("document.getElementById('pr-danach').textContent === 'Du bleibst, wo du bist'")
    pruefe(not pz(seite, "document.getElementById('pr-danach').classList.contains('laufen')"), "während die anderen laufen: „Du bleibst, wo du bist“")
    seite.evaluate("() => { const z = window.tanzapp.probe.z, l = [...z.tanz.aufstellungen].sort((a, b) => a.zeit - b.zeit); l[1].plaetze[z.fokus] = __alt; }")

    # Tippflächen mindestens 44 px hoch (auch knapp über dem sichtbaren Rand trifft man den Knopf)
    hoch = seite.evaluate("""() => [...document.querySelectorAll('.pr-reiter button, .pr-chip')].filter((e) => e.offsetParent).map((e) => { const r = e.getBoundingClientRect(), x = r.left + r.width / 2; let n = 0;
      if (x < 0 || x > innerWidth) return 99; for (let y = r.top - 10; y < r.bottom + 10; y += 0.5) { const el = document.elementFromPoint(x, y); if (el && e.contains(el)) n += 0.5; } return n; })""")
    pruefe(len(hoch) >= 3 and min(hoch) >= 43.5, f"Reiter und Einstellknöpfe: mindestens 44 px zum Tippen ({hoch})")

    # Verlassen gibt den Bildschirm frei
    seite.evaluate("history.back()")
    seite.wait_for_function("document.getElementById('probe').hidden && __wach === 0")
    pruefe(True, "Tanz verlassen: Bildschirm wieder frei")
    kontext.close()

    # Neue Aufstellung mit Foto: Abbrechen lässt nichts zurück; fremder Kreis
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
    importieren(seite, beispiel_tanz())
    vorher = pz(seite, "JSON.stringify(z.tanz.aufstellungen)")
    def neu_mit_foto():
        stelle(seite, 7)
        hinzufuegen(seite, "foto-neu", testbild())
        seite.wait_for_selector("#foto-ansicht:not([hidden])")
        foto_ruhig(seite)
    neu_mit_foto()
    foto(seite, "foto-neu-abbrechen")
    pruefe(seite.locator("#foto-abbrechen").is_visible() and seite.locator("#foto-loeschen").is_hidden(), "neue Aufstellung: „Abbrechen“ statt „Foto löschen“")
    seite.locator("#foto-abbrechen").tap()
    pwarte(seite, "z.tanz && !document.getElementById('probe').hidden && document.getElementById('foto-ansicht').hidden")
    pruefe(pz(seite, "JSON.stringify(z.tanz.aufstellungen)") == vorher, "Abbrechen: alles wie vorher")
    neu_mit_foto()
    foto_tippen(seite, 0.2, 0.32)
    warte(seite, "z.tanz.aufstellungen.some((a) => a.foto && Object.keys(a.foto.marken).length === 1)")
    seite.locator("#foto-abbrechen").tap()
    dialog_knopf(seite, "Weiter antippen")
    pruefe(seite.locator("#foto-ansicht").is_visible(), "mit angetippten Köpfen: Rückfrage, „Weiter antippen“ bleibt")
    for u in (0.5, 0.8):
        foto_tippen(seite, u, 0.32)
    warte(seite, "z.tanz.aufstellungen.some((a) => a.foto && Object.keys(a.foto.marken).length === 3)")
    marken = "JSON.stringify(z.tanz.aufstellungen.find((a) => a.foto).foto.marken)"
    alt = zw(seite, marken)
    dran = zw(seite, "z.fotoEdit.person")
    andere = next(i for i, m in json.loads(alt).items() if i != dran)
    m = json.loads(alt)[andere]
    foto_ruhig(seite)
    foto_tippen(seite, m["u"], m["v"])
    warte(seite, f"z.fotoEdit.person === '{andere}'")
    pruefe(zw(seite, marken) == alt, "alle markiert, fremden Kreis angetippt: Person gewählt, nichts verschoben")
    foto(seite, "foto-fremder-kreis")
    foto_tippen(seite, m["u"], 0.6)
    warte(seite, f"Math.abs(z.tanz.aufstellungen.find((a) => a.foto).foto.marken['{andere}'].v - 0.6) < 0.02")
    pruefe(True, "danach die neue Stelle antippen: diese Person sitzt dort")
    seite.locator("#foto-abbrechen").tap()
    dialog_knopf(seite, "Verwerfen")
    pwarte(seite, "z.tanz && !document.getElementById('probe').hidden && document.getElementById('foto-ansicht').hidden")
    pruefe(pz(seite, "JSON.stringify(z.tanz.aufstellungen)") == vorher, "Verwerfen: alles wie vorher")
    kontext.close()
    pruefe(not fehler, f"keine Seitenfehler {fehler}")


def bild_gross(browser, basis):
    """Version 62 (24.12.2026): Tipp auf die Aufstellung füllt den Bildschirm, nur Abspielen bleibt; Kreis zeigt weiter den Namen."""
    print("Reihe: Bild groß")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 390, "height": 664}, has_touch=True, is_mobile=True)
    inhalt = json.load(open(beispiel_tanz(), encoding="utf-8"))
    t = inhalt["tanz"]
    p0, p1 = t["personen"][0], t["personen"][1]
    bild = "data:image/png;base64," + base64.b64encode(open(testbild(), "rb").read()).decode()
    t["aufstellungen"].sort(key=lambda a: a["zeit"])
    t["aufstellungen"][0]["foto"] = {"bild": bild, "marken": {p0["id"]: {"u": 0.2, "v": 0.4}, p1["id"]: {"u": 0.8, "v": 0.4}}}
    pfad = os.path.join(TMP, "gross.tanz-mit-mir.json")
    json.dump(inhalt, open(pfad, "w", encoding="utf-8"))
    importieren(seite, pfad)
    seite.locator("#pr-foto img").wait_for()
    klein = rechteck(seite, "#pr-foto")
    lang = lambda r: max(r["b"], r["h"])

    def auf_bild(u, v):  # Stelle im (vielleicht gedrehten) Foto auf dem Bildschirm
        r = rechteck(seite, "#pr-foto")
        if "gedreht" in seite.locator("#probe").get_attribute("class"):
            return r["l"] + (1 - v) * r["b"], r["o"] + u * r["h"]
        return r["l"] + u * r["b"], r["o"] + v * r["h"]

    def gross(an):
        seite.wait_for_function(f"document.getElementById('probe').classList.contains('bild-gross') === {str(an).lower()}")

    def frei():  # Abspielen und „kleiner“ liegen neben dem Bild und im Fenster
        return seite.evaluate("""() => { const f = document.querySelector('.pr-buehne').getBoundingClientRect();
          return ['.pr-spielen', '#pr-gross'].every((s) => { const k = document.querySelector(s).getBoundingClientRect(), o = document.elementFromPoint(k.x + k.width / 2, k.y + k.height / 2);
            return o && o.closest(s) && k.left >= 0 && k.right <= innerWidth && k.bottom <= innerHeight && (k.top >= f.bottom - 1 || k.left >= f.right - 1); }); }""")

    seite.touchscreen.tap(*auf_bild(0.5, 0.9))
    gross(True)
    r = rechteck(seite, "#pr-foto")
    pruefe(lang(r) > 1.4 * lang(klein) and r["l"] >= -1 and r["l"] + r["b"] <= 391 and r["o"] >= -1, f"Tipp auf das Foto: gut die Hälfte größer ({lang(klein):.0f} → {lang(r):.0f} px), ganz zu sehen")
    pruefe(frei(), "Abspielen und „kleiner“ liegen neben dem Bild")
    pruefe(not seite.locator("#pr-fokus").is_visible() and not seite.locator(".pr-nochmal").is_visible() and seite.locator(".pr-spielen").is_visible(), "sonst ist nichts zu sehen")
    foto(seite, "bild-gross-foto")
    seite.touchscreen.tap(*auf_bild(0.8, 0.4))
    seite.locator("#pr-name-gross").wait_for()
    pruefe(seite.locator("#pr-name-gross-name").inner_text() == p1["name"] and pz(seite, "z.gross"), "Tipp auf einen Kreis: Name, Bild bleibt groß")
    foto(seite, "bild-gross-name")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'spielt' && P.position() > 0.2")
    seite.locator(".pr-spielen").tap()
    pwarte(seite, "z.phase === 'stopp'")
    pruefe(pz(seite, "z.gross"), "Abspielen und Anhalten: Bild bleibt groß")
    seite.set_viewport_size({"width": 740, "height": 340})
    seite.wait_for_function("!document.getElementById('probe').classList.contains('gedreht')")
    r = rechteck(seite, "#pr-foto")
    pruefe(r["h"] > 330 and r["b"] > r["h"] and frei(), "Handy quer: Foto gerade und so hoch wie der Bildschirm")
    foto(seite, "bild-gross-quer")
    seite.set_viewport_size({"width": 390, "height": 664})
    seite.wait_for_function("document.getElementById('probe').classList.contains('gedreht')")
    seite.touchscreen.tap(*auf_bild(0.5, 0.9))
    gross(False)
    nachher = rechteck(seite, "#pr-foto")
    pruefe(abs(nachher["b"] - klein["b"]) < 1 and seite.locator("#pr-fokus").is_visible(), "noch ein Tipp: alles wie vorher")

    # Aufstellung ohne Foto: der Plan, auch gedreht trifft der Tipp den richtigen Kreis
    stelle(seite, seite.evaluate("async () => { const M = await import('./js/modell.js'); return M.sortierteAufstellungen(window.tanzapp.probe.z.tanz)[1].zeit + 0.1; }"))
    seite.locator("#pr-plan").wait_for()
    seite.locator("#pr-gross").tap()
    gross(True)
    seite.wait_for_function("(() => { const p = document.getElementById('pr-plan'); return Math.abs(p.width - Math.round(p.clientWidth * devicePixelRatio)) <= 1; })()")
    foto(seite, "bild-gross-plan")
    ort = seite.evaluate("""async () => { const M = await import('./js/modell.js'), B = await import('./js/buehne.js'), P = window.tanzapp.probe, z = P.z, p = document.getElementById('pr-plan');
      const st = M.stellungBei(z.tanz, P.position()), ab = P.planAbbildung(), w = p.clientWidth, h = p.clientHeight, r = p.getBoundingClientRect(), dreh = document.getElementById('probe').classList.contains('gedreht');
      const treffer = {}; let leer = null;
      for (let y = 4; y < h; y += 4) for (let x = 4; x < w; x += 4) { const id = B.personBei(z.tanz, ab, st, x, y, 26);
        if (id) (treffer[id] ||= []).push([x, y]); else if (!leer) leer = [x, y]; }
      const [id, l] = Object.entries(treffer)[0], m = [0, 1].map((i) => l.reduce((s, q) => s + q[i], 0) / l.length);
      const schirm = ([x, y]) => dreh ? [r.right - y, r.top + x] : [r.left + x, r.top + y];
      return { name: z.tanz.personen.find((q) => q.id === id).name, kreis: schirm(m), leer: schirm(leer), dreh }; }""")
    seite.touchscreen.tap(*ort["kreis"])
    seite.locator("#pr-name-gross").wait_for()
    pruefe(seite.locator("#pr-name-gross-name").inner_text() == ort["name"] and pz(seite, "z.gross"), f"Plan (gedreht: {ort['dreh']}): Tipp trifft den richtigen Kreis")
    seite.touchscreen.tap(*ort["leer"])
    gross(False)
    pruefe(True, "Plan daneben angetippt: wieder klein")
    # Zurück-Taste und Esc machen nur das Bild klein
    seite.locator("#pr-gross").tap()
    gross(True)
    seite.go_back()
    gross(False)
    pruefe(pz(seite, "z.offen"), "Zurück-Taste: Bild klein, Tanz bleibt offen")
    seite.set_viewport_size({"width": 1280, "height": 800})
    seite.locator("#pr-gross").click()
    gross(True)
    pruefe(frei() and rechteck(seite, ".pr-buehne")["b"] > 1100, "großer Bildschirm: Bild füllt das Fenster")
    seite.keyboard.press("Escape")
    gross(False)
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


def kleine_befunde(browser, basis):
    """Version 64: kleine Befunde aus der Prüfung von Version 53"""
    print("Kleine Befunde")
    fehler = []
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 667, "height": 375}, has_touch=True, is_mobile=True)
    ganz = "(s) => { const r = document.querySelector(s).getBoundingClientRect(), t = document.elementFromPoint(r.x + r.width / 2, r.bottom - 2); return r.top >= 0 && r.bottom <= innerHeight && !!t && !!t.closest(s); }"
    # Handy quer: „Anlegen“ bleibt zu sehen, oben wie unten im Fenster
    seite.get_by_role("button", name="Neuer Tanz").first.tap()
    seite.wait_for_selector("#dialog [name=name]")
    lagen = []
    for y in (0, 9999):
        seite.evaluate("(y) => { document.getElementById('dialog').scrollTop = y; }", y)
        lagen.append(seite.evaluate(ganz, "#dialog .primaer"))
    pruefe(lagen == [True, True], f"Handy quer, Neuer Tanz: „Anlegen“ immer ganz zu sehen {lagen}")
    seite.evaluate("document.getElementById('dialog').scrollTop = 0")
    foto(seite, "befunde-neuer-tanz-quer")
    dialog_knopf(seite, "Abbrechen")

    # Falsche Dateien beim Öffnen
    bild = {"name": "IMG_1.jpg", "mimeType": "image/jpeg", "buffer": open(testbild(), "rb").read()}
    lied = lied_datei("Lied.wav", 5, 3)
    for datei, satz in ((bild, "Das ist ein Foto, keine Tanzdatei"), (lied, "Das ist ein Lied, keine Tanzdatei"),
                        ({"name": "Plan.docx", "mimeType": "", "buffer": b"PK\x03\x04" + b"0" * 60}, "Das ist ein Dokument, keine Tanzdatei")):
        seite.set_input_files("#tanz-oeffnen", datei)
        seite.locator("#dialog[open]").wait_for()
        text = seite.locator("#dialog").inner_text()
        pruefe(satz in text and "ZIP" not in text, f"Tanz öffnen: „{satz}“")
        dialog_knopf(seite, "OK")

    # Handy quer: „Speichern“ beim neuen Teil
    importieren(seite, beispiel_tanz())
    reiter(seite, "teile")
    seite.locator("[data-pr=neu]:visible, .pr-neu:visible").first.tap()
    seite.locator("[data-pr=anfang-hier]").tap()
    stelle(seite, 5)
    seite.locator("[data-pr=ende-hier]").tap()
    seite.locator("[data-pr=neu-speichern]").wait_for()
    pruefe(seite.evaluate(ganz, "[data-pr=neu-speichern]"), "Handy quer, neuer Teil: „Speichern“ ganz zu sehen")
    pruefe(rechteck(seite, "#pr-ueber h2 button")["h"] >= 44, "„Abbrechen“ ist mindestens 44 px hoch")
    foto(seite, "befunde-neuer-teil-quer")
    seite.locator("[data-pr=neu-speichern]").tap()
    seite.locator("[data-pr=neu-speichern]").wait_for(state="detached")
    seite.locator("[data-pr=aendern-fertig]").tap()

    # Meldung: verdeckt weder Teile noch Tasten
    frei = """() => { const P = window.tanzapp.probe, m = document.getElementById('pr-meldung');
      m.textContent = 'Datei gespeichert. Du kannst sie jetzt verschicken.'; m.hidden = false;
      const a = m.getBoundingClientRect(), b = [...document.querySelectorAll('#probe button')].filter((x) => x.offsetParent && x.getBoundingClientRect().width);
      const drauf = b.filter((x) => { const r = x.getBoundingClientRect(); return r.left < a.right - 1 && r.right > a.left + 1 && r.top < a.bottom - 4 && r.bottom > a.top + 4; }).map((x) => x.innerText);
      return drauf; }"""
    for b, h in ((667, 375), (844, 390), (390, 664)):
        seite.set_viewport_size({"width": b, "height": h})
        ruhig(seite)
        drauf = seite.evaluate(frei)
        pruefe(drauf == [], f"Meldung bei {b} × {h} verdeckt keine Taste {drauf}")
        foto(seite, f"befunde-meldung-{b}")
    seite.evaluate("document.getElementById('pr-meldung').hidden = true")

    # Sehr kurzer Teil am Musikende: „+1 s“ schiebt den Anfang nicht zurück
    kurz, d = seite.evaluate("""() => { const z = window.tanzapp.probe.z, d = Math.floor(z.tanz.musik.dauer * 10) / 10, s = z.tanz.sequenzen.at(-1);
      s.von = d - 0.5; s.bis = d; return [s.id, d]; }""")
    von = lambda: seite.evaluate("(id) => window.tanzapp.probe.z.tanz.sequenzen.find((s) => s.id === id).von", kurz)
    reiter(seite, "teile")
    seite.locator(f"[data-pr=aendern][data-id='{kurz}']").tap()
    knopf = lambda teil, um: seite.locator(f"[data-pr=fein][data-teil={teil}][data-d='{um}']")
    knopf("von", 1).tap()
    pruefe(abs(von() - (d - 0.5)) < 0.06, "Kurzer Teil am Ende: „+1 s“ lässt den Anfang stehen")
    knopf("von", -1).tap()
    pruefe(abs(von() - (d - 1.5)) < 0.06, "„−1 s“ schiebt ihn früher")
    seite.locator("[data-pr=aendern-fertig]").tap()

    # Lied und Foto statt Video, danach ein echtes: früher/später steht dabei
    hinzufuegen(seite, "video-einsetzen", [lied])
    seite.wait_for_function("/Das ist ein Lied, kein Video/.test(document.getElementById('pr-meldung').textContent)")
    pruefe(pz(seite, "z.tanz.videos.length") == 0, "Lied als Video: klare Meldung, kein Eintrag")
    seite.set_input_files("#pr-video-datei", [bild])
    seite.wait_for_function("/Das ist ein Foto, kein Video/.test(document.getElementById('pr-meldung').textContent)")
    pruefe(pz(seite, "z.tanz.videos.length") == 0, "Foto als Video: klare Meldung, kein Eintrag")
    seite.set_input_files("#pr-video-datei", [testvideo(browser)])
    seite.locator(".pr-schub").wait_for()
    pruefe("früher" in seite.locator(".pr-schub").inner_text() and "später" in seite.locator(".pr-schub").inner_text(), "Video verschieben: „früher“ und „später“ stehen dabei")
    foto(seite, "befunde-video-schub")
    seite.set_viewport_size({"width": 667, "height": 375})
    ruhig(seite)
    pruefe(seite.evaluate(ganz, "[data-pr=video-entfernen]"), "Handy quer: alle Tasten des Videos zu sehen")
    foto(seite, "befunde-video-schub-quer")
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()

    # Vorbereiten am iPad: ungültige Maße, Lied als Video, Knöpfe der Zeitleiste
    kontext, seite = seite_oeffnen(browser, basis, fehler, viewport={"width": 1194, "height": 834}, has_touch=True, is_mobile=True)
    importieren(seite, beispiel_tanz(), vorbereiten=True)
    r = rechteck(seite, ".zoom .knopf")
    pruefe(r["b"] >= 44 and r["h"] >= 44, "iPad: „−“ und „+“ der Zeitleiste sind 44 px groß")
    seite.locator("[data-reiter=saal]").first.tap()
    for feld, wert, satz in (("breite", "50", "Die Breite kann 3 bis 40 m sein"), ("tiefe", "1", "Die Tiefe kann 2 bis 30 m sein")):
        alt = zw(seite, f"z.tanz.buehne.{feld}")
        el = seite.locator(f"[data-feld={feld}]")
        el.fill(wert)
        el.press("Tab")
        seite.wait_for_function("(t) => document.getElementById('meldung').textContent.includes(t)", arg=satz)
        pruefe(float(el.input_value()) == alt == zw(seite, f"z.tanz.buehne.{feld}"), f"{feld} {wert} m: Meldung, alter Wert bleibt stehen")
    foto(seite, "befunde-ipad")
    pruefe(not fehler, f"keine Seitenfehler {fehler}")
    kontext.close()


REIHEN = [kleine_befunde, verdeckt_video, video_reihe, lieder, lied_austauschen, rueckgaengig_weit, kopie, fokus, abspielen, vorlagen, fotos, probe, pult, hinzu, teile, video_speicher, haenger, blockade, bearbeiten, datei, offline, umzug, handy_tanz, handy_neu, handy_vorlagen, handy_film, video_ton, sprung, alles_dabei, voll_geladen, kalte_musik, rueckkehr, bild_verfehlt, ladefehler, rueckmeldung, fremde_datei, nichts_verlieren, gleichlauf, verstaendlich, hilfe, startseite, symbole, zurueck_taste, video_bleibt, tastatur_knoepfe, eigenes_bleibt, wach_und_wohin, bild_gross]  # lange zuerst


# Ungefähre Laufzeit je Reihe in Sekunden (gemessen 21.12.2026), damit die Gruppen gleich lang werden
DAUER = {"kleine_befunde": 5, "verdeckt_video": 14, "bild_gross": 6, "wach_und_wohin": 25, "eigenes_bleibt": 17, "kopie": 6, "rueckgaengig_weit": 12, "lied_austauschen": 10, "zurueck_taste": 8, "video_bleibt": 25, "tastatur_knoepfe": 8, "video_reihe": 17, "lieder": 16, "probe": 16, "vorlagen": 14, "abspielen": 10, "fotos": 8, "fokus": 6, "pult": 8, "hinzu": 5, "teile": 5, "bearbeiten": 4,
         "datei": 3, "offline": 3, "umzug": 2, "video_speicher": 2, "haenger": 1, "blockade": 1, "handy_tanz": 3, "handy_neu": 4, "handy_vorlagen": 4, "handy_film": 6, "video_ton": 25, "sprung": 18, "alles_dabei": 18, "rueckmeldung": 12, "voll_geladen": 25, "kalte_musik": 35, "rueckkehr": 8, "bild_verfehlt": 8, "ladefehler": 6, "fremde_datei": 8, "nichts_verlieren": 8, "gleichlauf": 119, "verstaendlich": 4, "haenger": 30, "hilfe": 2, "startseite": 1, "symbole": 1}


def parallel(gruppen_zahl):
    """Alle Reihen in mehreren Prozessen (je eigener Browser und Server). Jede Gruppe zählt mit ihrem Exit-Code;
    eine Gruppe ohne Zusammenfassung oder ohne Prüfung gilt als rot."""
    import subprocess
    gesamt = time.time()
    # Das Testvideo einmal vorab erzeugen, sonst schreiben mehrere Prozesse gleichzeitig dieselbe Datei
    with sync_playwright() as p:
        browser = browser_starten(p, webkit=False)  # das Testvideo erzeugt immer Chromium
        testvideo(browser)
        browser.close()
    gruppen = [[] for _ in range(gruppen_zahl)]
    for reihe in sorted(REIHEN, key=lambda r: -DAUER.get(r.__name__, 10)):  # längste zuerst in die kürzeste Gruppe
        min(gruppen, key=lambda g: sum(DAUER.get(n, 10) for n in g)).append(reihe.__name__)
    prozesse = [(g, subprocess.Popen([sys.executable, os.path.abspath(__file__), *g], stdout=subprocess.PIPE,
                                     stderr=subprocess.STDOUT, text=True)) for g in gruppen if g]
    summe = [0, 0, 0]
    rot = False
    for g, proz in prozesse:
        ausgabe, _ = proz.communicate()
        print(ausgabe.rstrip().rsplit("\n\n", 1)[0] if "Prüfungen," in ausgabe else ausgabe, flush=True)
        treffer = re.search(r"^(\d+) Prüfungen, (\d+) Fehler, (\d+) abgebrochene Reihen", ausgabe, re.M)
        if not treffer or proz.returncode != 0 or int(treffer.group(1)) == 0:
            rot = True
            print(f"  GRUPPE ROT ({', '.join(g)}): Exit {proz.returncode}" + ("" if treffer else ", keine Zusammenfassung"), flush=True)
        if treffer:
            summe = [a + int(b) for a, b in zip(summe, treffer.groups())]
    print(f"\n{summe[0]} Prüfungen, {summe[1]} Fehler, {summe[2]} abgebrochene Reihen ({time.time() - gesamt:.0f} s, {len(prozesse)} parallel)")
    if rot or summe[0] == 0 or summe[1] or summe[2]:
        sys.exit(1)
    print("Alles grün.")


def main():
    auswahl = sys.argv[1:]
    gruppen_zahl = int(os.environ.get("PARALLEL", "3"))
    if not auswahl and gruppen_zahl > 1:
        return parallel(gruppen_zahl)
    srv, basis = server_starten()
    abgebrochen = []
    gesamt = time.time()
    with sync_playwright() as p:
        browser = browser_starten(p)
        for reihe in REIHEN:
            if auswahl and reihe.__name__ not in auswahl:
                continue
            start = time.time()
            vorher = geprueft
            try:
                reihe(browser, basis)
                if geprueft == vorher:
                    raise RuntimeError("keine Prüfung ausgeführt")
            except Exception as e:  # Absturz = Fehler, auch ohne FEHLER-Zeile
                abgebrochen.append(f"{reihe.__name__}: {e}")
                zeilen = [z for z in str(e).splitlines() if z.strip()]
                print(f"  ABBRUCH {reihe.__name__}: " + "\n    ".join(zeilen[:8]), flush=True)
                # Stelle im Test (letzte Zeile aus pruefen.py), damit ein Abbruch ohne Rätselraten zu finden ist
                stelle = [f for f in traceback.extract_tb(e.__traceback__) if f.filename.endswith("pruefen.py") and f.name != "main"]
                for f in stelle[:2]:
                    print(f"    bei Zeile {f.lineno} ({f.name}): {f.line}", flush=True)
            print(f"  ({time.time() - start:.1f} s)")
        browser.close()
    srv.shutdown()
    print(f"\n{geprueft} Prüfungen, {len(fehlschlaege)} Fehler, {len(abgebrochen)} abgebrochene Reihen ({time.time() - gesamt:.0f} s)")
    if fehlschlaege or abgebrochen or geprueft == 0:
        sys.exit(1)
    print("Alles grün.")


if __name__ == "__main__":
    main()
