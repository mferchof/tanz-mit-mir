// Fertiger Schnitt (Node): erfundene Lieder mit Schlagzeug, Strophen und genau gleichen Refrains, daraus „geschnittene“
// Mixe: umsortiert, gekürzt, schneller, mit Geräuschen darüber.
import test from "node:test";
import assert from "node:assert/strict";
import { RATE } from "../web/js/tonsuche.js";
import { abgleichen } from "../web/js/abgleich.js";

function zufall(saat) { let s = saat; return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648); }

// Lied aus Takten: Schlagzeug immer gleich, dazu Akkorde und Melodie; jeder zweite Block von 8 Takten ist der Refrain
export function lied(sekunden, saat, bpm) {
  const r = zufall(saat), x = new Float32Array(Math.round(sekunden * RATE)), beat = 60 / bpm;
  const ton = (t, f, l, a) => { const i0 = Math.round(t * RATE), n = Math.round(l * RATE); for (let i = 0; i < n && i0 + i < x.length; i++) x[i0 + i] += a * Math.sin((2 * Math.PI * f * i) / RATE) * Math.exp((-4 * i) / n); };
  const knall = (t, l, a) => { const i0 = Math.round(t * RATE), n = Math.round(l * RATE); for (let i = 0; i < n && i0 + i < x.length; i++) x[i0 + i] += a * (r() * 2 - 1) * Math.exp((-5 * i) / n); };
  const block = () => Array.from({ length: 64 }, () => (r() < 0.65 ? 220 * Math.pow(2, Math.floor(r() * 24) / 12) : 0)), refrain = block();
  for (let b = 0, noten = null; b * beat < sekunden; b++) {
    const t = b * beat;
    if (b % 32 === 0) noten = (b / 32) % 2 ? refrain : block();
    ton(t, 60, 0.15, 0.9); if (b % 2) knall(t, 0.12, 0.5); knall(t + beat / 2, 0.04, 0.2);
    for (let h = 0; h < 2; h++) { const f = noten[(b % 32) * 2 + h]; if (f) ton(t + (h * beat) / 2, f, beat * 0.6, 0.45); }
  }
  return x;
}
const von = (x, a, b) => x.slice(Math.round(a * RATE), Math.round(b * RATE));
function zusammen(...teile) { const y = new Float32Array(teile.reduce((n, t) => n + t.length, 0)); let i = 0; for (const t of teile) { y.set(t, i); i += t.length; } return y; }
const schneller = (x, f) => Float32Array.from({ length: Math.floor(x.length * f) }, (_, i) => { const p = i / f, j = Math.floor(p); return x[j] * (1 - p + j) + (x[j + 1] || 0) * (p - j); });
function darueber(x, a, sek, staerke) { const r = zufall(5), y = x.slice(); for (let i = Math.round(a * RATE); i < (a + sek) * RATE && i < y.length; i++) y[i] = y[i] * 0.5 + (r() * 2 - 1) * staerke; return y; }

const A = lied(75, 11, 128), B = lied(90, 12, 132), C = lied(60, 13, 96), alt = zusammen(A, B, C); // A 0–75, B 75–165, C 165–225
// Wo landet die Stelle t der alten Musik? null = in keinem Abschnitt
const wo = (e, t) => { const q = e.abschnitte.find((g) => t >= g.a0 && t < g.a1); return q ? q.n0 + (t - q.a0) * q.f : null; };
function stimmt(e, paare, spiel = 0.06) {
  for (const [t, soll] of paare) {
    const ist = wo(e, t);
    assert.ok(soll === null ? ist === null : ist !== null && Math.abs(ist - soll) < spiel, `${t} s: ${ist} statt ${soll}; ${JSON.stringify(e.abschnitte)}`);
  }
}

test("Schnitt: umsortiert und gekürzt", async () => {
  const neu = zusammen(von(C, 5, 50), von(A, 0, 40), von(B, 20, 90)); // C ab 0, A ab 45, B ab 85
  const e = await abgleichen(alt, neu);
  stimmt(e, [[2, 47], [38, 83], [50, null], [70, null], [85, null], [97, 87], [160, 150], [167, null], [172, 2], [213, 43], [220, null]]);
  assert.ok(e.anteil > 0.65 && e.anteil < 0.72, String(e.anteil));
  const kanten = e.abschnitte.flatMap((g) => [g.a0, g.a1]);
  for (const k of [40, 95, 170, 215]) assert.ok(kanten.some((x) => Math.abs(x - k) < 0.6), `Rand bei ${k}: ${kanten}`);
});

test("Schnitt: ein Stück aus der Mitte entfernt, Geräusch über dem Übergang", async () => {
  const neu = darueber(zusammen(von(A, 0, 30), von(A, 50, 75), B), 28, 4, 0.8);
  const e = await abgleichen(zusammen(A, B), neu);
  stimmt(e, [[10, 10], [26, 26], [40, null], [55, 35], [74, 54], [80, 60], [160, 140]]);
});

test("Schnitt: ein Lied schneller, eins unverändert", async () => {
  const neu = zusammen(schneller(A, 0.94), B);
  const e = await abgleichen(zusammen(A, B), neu);
  stimmt(e, [[5, 4.7], [40, 37.6], [70, 65.8], [80, 75.5], [150, 145.5]], 0.12);
});

test("Schnitt: fremde Musik wird nicht zugeordnet", async () => {
  const e = await abgleichen(A, lied(100, 77, 140));
  assert.ok(e.anteil < 0.15, JSON.stringify(e.abschnitte));
});
