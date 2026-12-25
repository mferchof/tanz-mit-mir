"""Erfundene Testmusik (WAV): Klicks im Takt mit betonter „1“ zu Beginn jedes Achters, oder zufällige Töne, die sich
nicht wiederholen (für die Tonsuche), dazu ein verrauschter Ausschnitt daraus als „Probenaufnahme“."""
import io
import math
import struct
import wave


def wav_bytes(dauer=30.0, bpm=120.0, erste=1.0, rate=22050):
    n = int(dauer * rate)
    daten = bytearray(n * 2)
    schlag = 60.0 / bpm
    t, nr = erste, 0
    while t < dauer:
        start = int(t * rate)
        laenge = int(0.04 * rate)
        freq = 1600 if nr % 8 == 0 else 900
        for i in range(laenge):
            if start + i >= n:
                break
            wert = int(12000 * math.sin(2 * math.pi * freq * i / rate) * (1 - i / laenge))
            struct.pack_into("<h", daten, (start + i) * 2, wert)
        t += schlag
        nr += 1
    puffer = io.BytesIO()
    with wave.open(puffer, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(bytes(daten))
    return puffer.getvalue()


def _wav(werte, rate):
    daten = bytearray(len(werte) * 2)
    for i, w in enumerate(werte):
        struct.pack_into("<h", daten, i * 2, max(-32767, min(32767, int(w * 32767))))
    puffer = io.BytesIO()
    with wave.open(puffer, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(bytes(daten))
    return puffer.getvalue()


def zufall_toene(dauer=40.0, saat=7, rate=22050):
    """Folge zufälliger Töne (Höhe, Länge, Lautstärke): jede Stelle klingt anders."""
    import random
    r = random.Random(saat)
    n = int(dauer * rate)
    werte = [0.0] * n
    t = 0.0
    while t < dauer:
        f, laenge, laut = 150 + r.random() * 1500, 0.12 + r.random() * 0.45, 0.2 + r.random() * 0.6
        i0 = int(t * rate)
        for i in range(int(laenge * rate)):
            if i0 + i >= n:
                break
            werte[i0 + i] += laut * math.sin(2 * math.pi * f * i / rate) * math.exp(-4 * i / (laenge * rate))
        t += laenge
    return werte


def musik_zufall(dauer=40.0, saat=7, rate=22050):
    return _wav([w * 0.8 for w in zufall_toene(dauer, saat, rate)], rate)


def aufnahme(von, laenge, dauer=40.0, saat=7, rate=22050, rauschen=0.15):
    """Verrauschter Ausschnitt ab von (Sekunden) aus musik_zufall: so klingt ein Probenvideo."""
    import random
    r = random.Random(1)
    werte = zufall_toene(dauer, saat, rate)[int(von * rate):int((von + laenge) * rate)]
    return _wav([w * 0.5 + (r.random() * 2 - 1) * rauschen for w in werte], rate)


if __name__ == "__main__":
    import sys
    with open(sys.argv[1] if len(sys.argv) > 1 else "test.wav", "wb") as f:
        f.write(wav_bytes())
