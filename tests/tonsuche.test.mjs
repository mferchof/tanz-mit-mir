// Tonsuche (Node): erfundene „Musik“ aus zufälligen Tönen, daraus „Probenaufnahmen“ mit Rauschen.
import test from "node:test";
import assert from "node:assert/strict";
import * as T from "../web/js/tonsuche.js";

function zufall(saat) { let s = saat; return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648); }

// Folge von Tönen mit zufälliger Höhe, Länge und Lautstärke (8000 Hz). periodisch: immer dieselben 8 Töne.
function musik(sekunden, saat, periodisch = false) {
  const r = zufall(saat), x = new Float32Array(sekunden * T.RATE), muster = [];
  for (let i = 0; i < 8; i++) muster.push([150 + r() * 1500, 0.5, 0.3 + r() * 0.5]);
  let t = 0, k = 0;
  while (t < sekunden) {
    const [f, l, a] = periodisch ? muster[k++ % 8] : [150 + r() * 1500, 0.12 + r() * 0.5, 0.2 + r() * 0.8];
    const i0 = Math.floor(t * T.RATE);
    for (let i = 0; i < l * T.RATE && i0 + i < x.length; i++) x[i0 + i] += a * Math.sin((2 * Math.PI * f * i) / T.RATE) * Math.exp((-4 * i) / (l * T.RATE));
    t += l;
  }
  return x;
}
function aufnahme(x, von, sekunden, rauschen, saat) {
  const r = zufall(saat), y = x.slice(Math.floor(von * T.RATE), Math.floor((von + sekunden) * T.RATE));
  for (let i = 0; i < y.length; i++) y[i] = y[i] * 0.6 + (r() * 2 - 1) * rauschen;
  return y;
}

test("findet die Stelle einer verrauschten Aufnahme, auch kurz und am Anfang", async () => {
  const x = musik(120, 7), mix = T.mixVorbereiten(await T.merkmale(x));
  for (const [von, laenge] of [[47.3, 40], [3.1, 20], [90, 30]]) {
    const f = await T.suchen(mix, await T.merkmale(aufnahme(x, von, laenge, 0.3, 3)));
    assert.equal(f.urteil, "sicher", `ab ${von} s: ${JSON.stringify({ ...f, teile: undefined })}`);
    assert.ok(Math.abs(f.beginn - von) < 0.03, `ab ${von} s gefunden bei ${f.beginn}`);
    assert.equal(f.tempo, 1);
  }
});

test("fremde Musik und sich genau wiederholende Musik werden nie „sicher“ zugeordnet", async () => {
  const mix = T.mixVorbereiten(await T.merkmale(musik(120, 7)));
  const fremd = await T.suchen(mix, await T.merkmale(musik(30, 99)));
  assert.equal(fremd.urteil, "nicht", `fremd: z ${fremd.z}`);
  const p = musik(120, 5, true), pmix = T.mixVorbereiten(await T.merkmale(p));
  const wieder = await T.suchen(pmix, await T.merkmale(aufnahme(p, 40, 20, 0.05, 4)));
  assert.notEqual(wieder.urteil, "sicher", `wiederholend: z ${wieder.z}, Abstand ${wieder.abstand}`);
});

test("herunterrechnen auf 8000 Hz behält die Länge", () => {
  assert.equal(T.herunterrechnen(new Float32Array(44100), 44100).length, 8000);
});
