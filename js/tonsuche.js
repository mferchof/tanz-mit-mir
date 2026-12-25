// Tonsuche: An welcher Stelle der Musik beginnt ein Probenvideo? Nur über den Ton.
// Verfahren (Tontest 21.12.2026, am iPhone mit einem echten WhatsApp-Video geprüft):
//   1. Ton auf 8000 Hz mono bringen.
//   2. Alle 10 ms die Einsätze in 16 Frequenzbändern bestimmen (wie stark die Lautstärke zunimmt).
//   3. Beide Verläufe gegeneinander verschieben und vergleichen (Kreuzkorrelation per FFT), für Tempo 100/90/75 %.
//   4. Kontrolle: Teilstücke des Videos (gut 20 s) einzeln suchen. Landen sie an derselben Stelle, ist der Fund sicher.
// Bis auf tonLesen ohne Browser-Funktionen, damit es auch in Node testbar ist.

import { tonspur } from "./filmton.js";

export const RATE = 8000;
const FENSTER = 512, SCHRITT = 80;
export const SEK = SCHRITT / RATE; // 10 ms je Schritt
export const TEMPI = [1, 0.9, 0.75];
// Grenzen aus den Messungen vom 21.12.2026: Zufallsgipfel erreichen eine Deutlichkeit (z) von 4,5–6, Musik, die sich
// genau wiederholt, bis 7,8; echte Funde 13–35. Der Abstand zum Zweitbesten taugt nur ohne Teilstücke (kurze Videos),
// denn Wiederholungen in der Musik ergeben zweite Gipfel.
export const GRENZE = { sicher: 8, unsicher: 6.5, abstandKurz: 1.5, teilePassen: 0.75, teilToleranz: 0.1 };

const atmen = () => new Promise((r) => setTimeout(r, 0)); // Anzeige zwischendurch zu Wort kommen lassen

const plaene = new Map();
function plan(n) {
  if (plaene.has(n)) return plaene.get(n);
  const bits = Math.round(Math.log2(n)), rev = new Uint32Array(n), cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < bits; b++) r = (r << 1) | ((i >> b) & 1); rev[i] = r; }
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
  const p = { rev, cos, sin };
  plaene.set(n, p);
  return p;
}

// Schnelle Fourier-Transformation an Ort und Stelle (n Zweierpotenz). Rückwärts ohne Teilen durch n.
export function fft(re, im, rueckwaerts = false) {
  const n = re.length, p = plan(n);
  for (let i = 0; i < n; i++) {
    const j = p.rev[i];
    if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let groesse = 2; groesse <= n; groesse <<= 1) {
    const halb = groesse >> 1, schritt = n / groesse;
    for (let i = 0; i < n; i += groesse) {
      for (let j = 0, k = 0; j < halb; j++, k += schritt) {
        const wr = p.cos[k], wi = rueckwaerts ? p.sin[k] : -p.sin[k], a = i + j, b = a + halb;
        const tr = re[b] * wr - im[b] * wi, ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }
}

// Ton einer Datei lesen: Float32Array mit 8000 Hz mono. Nur im Browser. film: erst nur die Tonspur herausholen
// (js/filmton.js: Safari liest MOV vom iPhone nicht, und ein ganzer Film sprengt am Handy den Speicher)
export async function tonLesen(blob, film = false) {
  if (film) {
    const spur = await tonspur(blob).catch((e) => { if (e.ohneTon) throw e; return null; });
    if (spur) {
      try {
        const ton = await entpacken(spur.blob), davor = Math.round(spur.stille * RATE);
        if (!davor) return ton;
        const mit = new Float32Array(davor + ton.length);
        mit.set(ton, davor);
        return mit;
      } catch (e) { /* dann mit der ganzen Datei versuchen */ }
    }
  }
  return entpacken(blob);
}

async function entpacken(blob) {
  let ctx;
  try { ctx = new OfflineAudioContext(1, 1, RATE); } catch (e) { ctx = new OfflineAudioContext(1, 1, 44100); }
  const daten = await blob.arrayBuffer();
  const buf = await new Promise((ok, nein) => {
    const fehler = (e) => nein(e || new Error("Der Ton ließ sich nicht lesen."));
    const r = ctx.decodeAudioData(daten, ok, fehler); // ältere Safari-Versionen kennen nur die Rückruf-Form
    if (r && r.catch) r.catch(fehler);
  });
  const n = buf.length, kanaele = buf.numberOfChannels, mono = new Float32Array(n);
  for (let k = 0; k < kanaele; k++) { const d = buf.getChannelData(k); for (let i = 0; i < n; i++) mono[i] += d[i] / kanaele; }
  return buf.sampleRate === RATE ? mono : herunterrechnen(mono, buf.sampleRate);
}

export function herunterrechnen(x, rate) {
  const r = rate / RATE, m = Math.floor(x.length / r), y = new Float32Array(m);
  for (let i = 0; i < m; i++) {
    const a = Math.floor(i * r), b = Math.max(a + 1, Math.floor((i + 1) * r));
    let s = 0;
    for (let j = a; j < b; j++) s += x[j];
    y[i] = s / (b - a);
  }
  return y;
}

// 16 Bänder zwischen 80 und 3800 Hz, gleichmäßig auf der Tonleiter verteilt (Grenzen in FFT-Feldern)
const BAENDER = (() => {
  const g = [], unten = 80, oben = 3800, n = 16;
  for (let i = 0; i <= n; i++) g.push(Math.max(1, Math.round((unten * Math.pow(oben / unten, i / n)) / (RATE / FENSTER))));
  for (let i = 1; i <= n; i++) if (g[i] <= g[i - 1]) g[i] = g[i - 1] + 1;
  return g;
})();

function normieren(v) {
  let s = 0, q = 0;
  for (const w of v) { s += w; q += w * w; }
  const m = s / v.length, sd = Math.sqrt(Math.max(1e-12, q / v.length - m * m));
  return v.map((w) => (w - m) / sd);
}

// Einsätze je Band: Array von 16 Float32Array (je Schritt von 10 ms), auf Mittelwert 0 und Streuung 1 gebracht.
// boden > 0: Leises zählt erst ab diesem Anteil der mittleren Stärke seines Bandes (für den fertigen Schnitt: Rauschen
// und verlustreiches Speichern stören in den Pausen sonst mehr als die Musik nützt)
export async function merkmale(x, boden = 0) {
  const nF = Math.max(0, Math.floor((x.length - FENSTER) / SCHRITT) + 1), nB = BAENDER.length - 1;
  const fenster = new Float64Array(FENSTER).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FENSTER));
  const re = new Float64Array(FENSTER), im = new Float64Array(FENSTER);
  const energie = Array.from({ length: nB }, () => new Float32Array(nF));
  for (let f = 0; f < nF; f++) {
    const a = f * SCHRITT;
    for (let i = 0; i < FENSTER; i++) { re[i] = x[a + i] * fenster[i]; im[i] = 0; }
    fft(re, im);
    for (let b = 0; b < nB; b++) {
      let s = 0;
      for (let k = BAENDER[b]; k < BAENDER[b + 1]; k++) s += re[k] * re[k] + im[k] * im[k];
      energie[b][f] = boden ? s : Math.log(1e-7 + s);
    }
    if (f % 4000 === 3999) await atmen();
  }
  if (boden) for (const e of energie) {
    let m = 0;
    for (const w of e) m += w / nF;
    for (let f = 0; f < nF; f++) e[f] = Math.log(1e-7 + boden * m + e[f]);
  }
  return energie.map((e) => {
    const o = new Float32Array(nF);
    for (let f = 1; f < nF; f++) o[f] = Math.max(0, e[f] - e[f - 1]);
    const g = new Float32Array(nF); // leicht glätten, damit kleine Zeitfehler nicht stören
    for (let f = 0; f < nF; f++) g[f] = 0.25 * (o[f - 1] || 0) + 0.5 * o[f] + 0.25 * (o[f + 1] || 0);
    return normieren(g);
  });
}

// Musik einmal vorbereiten: Merkmale und ihre Spektren (für alle Videos dieses Tanzes wiederverwendbar).
// laengstes = so viele Schritte ist das Gesuchte höchstens lang
export function mixVorbereiten(baender, laengstes = baender[0].length) {
  let L = 1;
  while (L < baender[0].length + laengstes) L <<= 1;
  const spektren = baender.map((v) => {
    const re = new Float64Array(L), im = new Float64Array(L);
    re.set(v);
    fft(re, im);
    return { re, im };
  });
  return { n: baender[0].length, L, spektren };
}

// Video bei Tempo t gefilmt: 1 s Video = t s Musik. Merkmale auf die Zeitachse der Musik bringen.
export function strecken(baender, tempo) {
  if (tempo === 1) return baender;
  return baender.map((v) => {
    const n = Math.floor(v.length * tempo), o = new Float32Array(n);
    for (let j = 0; j < n; j++) { const p = j / tempo, i = Math.floor(p), a = p - i; o[j] = (v[i] || 0) * (1 - a) + (v[i + 1] || 0) * a; }
    return normieren(o);
  });
}

// c[lag] = Summe über Bänder und t von mix[t + lag] · video[von + t]
export function korrelieren(mix, baender, von, laenge) {
  const { L, spektren } = mix;
  const sr = new Float64Array(L), si = new Float64Array(L), re = new Float64Array(L), im = new Float64Array(L);
  baender.forEach((v, b) => {
    re.fill(0); im.fill(0);
    re.set(v.subarray(von, von + laenge));
    fft(re, im);
    const M = spektren[b];
    for (let k = 0; k < L; k++) { sr[k] += M.re[k] * re[k] + M.im[k] * im[k]; si[k] += M.im[k] * re[k] - M.re[k] * im[k]; }
  });
  fft(sr, si, true);
  return sr;
}

// Bestes Lag (das Video liegt mindestens zur Hälfte in der Musik), Deutlichkeit z und Abstand zum Zweitbesten
function auswerten(c, nM, nV, L) {
  const minU = Math.floor(nV / 2);
  let best = -Infinity, bestLag = 0, s = 0, q = 0, n = 0;
  for (let lag = -(nV - minU); lag <= nM - minU; lag++) {
    const w = c[(lag + L) % L];
    s += w; q += w * w; n++;
    if (w > best) { best = w; bestLag = lag; }
  }
  const m = s / n, sd = Math.sqrt(Math.max(1e-12, q / n - m * m)), abstand = 1.5 / SEK;
  let zweit = -Infinity;
  for (let lag = -(nV - minU); lag <= nM - minU; lag++) {
    const w = c[(lag + L) % L];
    if (Math.abs(lag - bestLag) > abstand && w > zweit) zweit = w;
  }
  // Gipfel zwischen zwei Schritten genauer bestimmen (Parabel durch drei Punkte)
  const y0 = c[(bestLag - 1 + L) % L], y2 = c[(bestLag + 1 + L) % L], nenner = y0 - 2 * best + y2;
  const fein = nenner < 0 ? (0.5 * (y0 - y2)) / nenner : 0;
  return { lag: bestLag + fein, z: (best - m) / sd, abstand: (best - m) / Math.max(1e-9, zweit - m) };
}

// Ergebnis: { beginn (s in der Musik, an der das Video bei 0 s steht; darf negativ sein), tempo, urteil:
//   "sicher" | "unsicher" | "nicht", z, abstand, teile: [{ von, abw }] }
export async function suchen(mix, videoBaender) {
  if (!videoBaender[0] || videoBaender[0].length < 200) return { beginn: 0, tempo: 1, urteil: "nicht", z: 0, abstand: 0, teile: [] };
  const kandidaten = [];
  for (const tempo of TEMPI) {
    const vb = strecken(videoBaender, tempo), nV = vb[0].length;
    if (nV + mix.n > mix.L) continue;
    kandidaten.push({ tempo, vb, nV, ...auswerten(korrelieren(mix, vb, 0, nV), mix.n, nV, mix.L) });
    await atmen();
  }
  if (!kandidaten.length) return { beginn: 0, tempo: 1, urteil: "nicht", z: 0, abstand: 0, teile: [] };
  kandidaten.sort((a, b) => b.z - a.z);
  const k = kandidaten[0];
  const teile = [], nT = k.nV * SEK >= 30 ? Math.max(2, Math.round((k.nV * SEK) / 22)) : 0;
  for (let i = 0; i < nT; i++) {
    const von = Math.floor((i * k.nV) / nT), laenge = Math.floor(((i + 1) * k.nV) / nT) - von;
    const a = auswerten(korrelieren(mix, k.vb, von, laenge), mix.n, laenge, mix.L);
    teile.push({ von: von * SEK, abw: (a.lag - von - k.lag) * SEK });
    await atmen();
  }
  const passen = teile.filter((t) => Math.abs(t.abw) <= GRENZE.teilToleranz).length;
  const bestaetigt = teile.length ? passen / teile.length >= GRENZE.teilePassen : k.abstand >= GRENZE.abstandKurz;
  const urteil = k.z >= GRENZE.sicher && bestaetigt ? "sicher" : k.z >= GRENZE.unsicher ? "unsicher" : "nicht";
  return { beginn: k.lag * SEK, tempo: k.tempo, urteil, z: k.z, abstand: k.abstand, teile };
}
