"""Erfundenes Testvideo (WebM, VP9, ohne Ton): ein gelber Balken wandert von links nach rechts.

Erzeugt mit dem ffmpeg, das Playwright mitbringt (~/.cache/ms-playwright/ffmpeg-*/ffmpeg-linux). Es liest nur JPEG;
die Bilder malt deshalb der Test-Browser (Canvas). Das Ergebnis landet zwischengespeichert in tests/ausgabe/
(nicht im Repo).
"""
import base64
import glob
import os
import shutil
import subprocess

HIER = os.path.dirname(os.path.abspath(__file__))
AUSGABE = os.path.join(HIER, "ausgabe")

BILDER_JS = """([n, b, h]) => {
  const c = document.createElement('canvas'); c.width = b; c.height = h;
  const g = c.getContext('2d');
  const bilder = [];
  for (let i = 0; i < n; i++) {
    g.fillStyle = '#2b3038'; g.fillRect(0, 0, b, h);
    g.fillStyle = '#f5c400'; g.fillRect(Math.round(i / n * b) - 6, 0, 12, h);
    bilder.push(c.toDataURL('image/jpeg', 0.8).split(',')[1]);
  }
  return bilder;
}"""


def ffmpeg():
    treffer = sorted(glob.glob(os.path.expanduser("~/.cache/ms-playwright/ffmpeg-*/ffmpeg-linux")))
    if not treffer and shutil.which("ffmpeg"):  # Mac: ffmpeg aus Homebrew
        return shutil.which("ffmpeg")
    if not treffer:
        raise RuntimeError("Kein ffmpeg von Playwright gefunden (playwright install ffmpeg)")
    return treffer[-1]


def testvideo(browser, dauer=20, fps=5, breite=160, hoehe=90):
    pfad = os.path.join(AUSGABE, f"testvideo-{dauer}s.webm")
    if os.path.exists(pfad):
        return pfad
    os.makedirs(AUSGABE, exist_ok=True)
    befehl = [ffmpeg(), "-hide_banner", "-loglevel", "error", "-y", "-f", "image2pipe", "-framerate", str(fps),
              "-c:v", "mjpeg", "-i", "pipe:0", "-c:v", "libvpx-vp9", "-b:v", "200k", "-pix_fmt", "yuv420p",
              "-g", str(fps), pfad]
    seite = browser.new_page()
    bilder = seite.evaluate(BILDER_JS, [dauer * fps, breite, hoehe])
    seite.close()
    proz = subprocess.Popen(befehl, stdin=subprocess.PIPE)
    for b in bilder:
        proz.stdin.write(base64.b64decode(b))
    proz.stdin.close()
    if proz.wait() != 0 or not os.path.exists(pfad):
        raise RuntimeError("Testvideo konnte nicht erzeugt werden")
    return pfad


if __name__ == "__main__":
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        b = p.chromium.launch()
        print(testvideo(b))
        b.close()
