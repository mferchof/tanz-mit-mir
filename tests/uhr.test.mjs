import test from "node:test";
import assert from "node:assert/strict";
import { neueUhr } from "../web/js/uhr.js";

// Bilder mit 60/s über `sek` Sekunden; musik(s) = was audio.currentTime s Sekunden nach dem Start meldet
function lauf(musik, sek, tempo = 1, bild = () => 1 / 60) {
  const u = neueUhr(), w = [];
  for (let s = 0, i = 0; s < sek; s += bild(i++)) w.push({ s, t: u.weiter(musik(s), 1000 + s * 1000, tempo), ct: musik(s) });
  return w;
}
// nie zurück, nie deutlich schneller als die Musik
function ruhig(w, tempo = 1) {
  for (let i = 1; i < w.length; i++) {
    const d = w[i].t - w[i - 1].t, dt = w[i].s - w[i - 1].s;
    assert.ok(d >= -1e-9, `zurück um ${d} bei ${w[i].s}`);
    assert.ok(d <= dt * tempo * 1.26 + 1e-9, `Sprung um ${d} bei ${w[i].s}`);
  }
}
const nah = (w, ab, spiel) => { for (const x of w.filter((y) => y.s > ab)) assert.ok(Math.abs(x.t - x.ct) < spiel, `${x.t} statt ${x.ct} bei ${x.s}`); };

test("Uhr: Ton kommt verspätet: Anzeige wartet und läuft dann ruhig los", () => {
  for (const still of [0, 0.1, 0.35, 0.8]) {
    const w = lauf((s) => 5 + Math.max(0, s - still), 4);
    ruhig(w); nah(w, still + 1, 0.02);
    assert.equal(w.filter((x) => x.s < still && x.t !== 5).length, 0, "steht, bis der Ton kommt");
  }
});

test("Uhr: Zeit in Stufen ergibt eine gleichmäßige Bewegung", () => {
  for (const stufe of [0.02, 0.05, 0.2]) {
    const w = lauf((s) => 5 + Math.floor(Math.max(0, s - 0.3) / stufe) * stufe, 5);
    ruhig(w); nah(w, 2.5, stufe + 0.04);
    const spaet = w.filter((x) => x.s > 2.5), wege = spaet.slice(1).map((x, i) => (x.t - spaet[i].t) * 60);
    assert.ok(Math.max(...wege) - Math.min(...wege) < 0.12, `Tempo schwankt bei Stufe ${stufe}: ${Math.min(...wege)}–${Math.max(...wege)}`);
  }
});

test("Uhr: Browser meldet erst zu viel und nimmt es zurück", () => {
  const w = lauf((s) => (s < 0.25 ? 5 + s : 5 + Math.max(0, s - 0.3)), 5);
  ruhig(w); nah(w, 3, 0.03);
});

test("Uhr: ausgelassene Bilder und anderes Tempo", () => {
  const w = lauf((s) => 5 + Math.max(0, s - 0.2) * 0.75, 6, 0.75, (i) => (i % 40 === 0 ? 0.12 : 1 / 60));
  ruhig(w, 0.75); nah(w, 2, 0.03);
});

test("Uhr: Musik stockt: Anzeige wartet; neue Stelle: springt sofort", () => {
  const w = lauf((s) => 5 + Math.min(s, 1), 4);
  assert.ok(w.at(-1).t < 6.45, String(w.at(-1).t));
  const u = neueUhr();
  u.weiter(5, 0); u.weiter(5.02, 20); u.weiter(5.04, 40);
  assert.equal(u.weiter(20, 60), 20);
  u.neu();
  assert.equal(u.stelle(7), 7);
});
