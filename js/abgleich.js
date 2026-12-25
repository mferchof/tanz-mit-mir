// Fertiger Schnitt: Wo liegt die bisherige Musik in der neuen Datei? Nur über den Ton, ohne Browser-Funktionen.
// 1. Die bisherige Musik in überlappende Fenster teilen und jedes in der neuen suchen (Verfahren wie tonsuche.js).
// 2. Je Fenster mehrere mögliche Stellen (Refrains gleichen sich); die Folge wählen, in der Nachbarn zusammenpassen.
// 3. Was so nicht gefunden wird, mit anderem Tempo suchen (90–112 %).
// 4. Fenster mit gleichem Versatz zu Abschnitten verbinden und deren Ränder auf 10 ms genau bestimmen.
// Ergebnis passt zu stuecke.js: Abschnitte { a0, a1, n0, f } (Sekunden; f = Länge neu / Länge alt).
import { SEK, merkmale, mixVorbereiten, strecken, korrelieren } from "./tonsuche.js";

export const FENSTER_S = 12, SCHRITT_S = 6;
// Übereinstimmung r (0…1): Dieselbe Aufnahme erreicht fast 1, ein anderer Takt mit demselben Schlagzeug auch schon 0,9.
// Deshalb zählt der Abstand zur 1: wert(r) = 15,6 bei 1, 9 bei 0,92, 6 bei 0,8, 2,6 bei 0,5
const wert = (r) => -4 * Math.log(1.02 - Math.min(1, r));
const MINDEST = 3.5;                 // ab hier zählt eine Stelle (r ≈ 0,6)
const KLAR = 10;                     // so gut (r ≈ 0,94) genügen ein oder zwei Fenster, sonst müssen drei hintereinander passen:
                                     // Fremde Musik mit gleichem Schlagzeug trifft einzeln oft, aber nicht in Folge
const ZUFALL = 6.5;                  // Deutlichkeit z, die auch der Zufall erreicht (siehe GRENZE in tonsuche.js)
const WECHSEL = 5;                   // so viel besser muss eine Stelle sein, die nicht an die vorige anschließt
const BODEN = 0.01;                  // siehe merkmale in tonsuche.js
const PASST = 0.15;                  // Sekunden Abweichung, die noch als „schließt an“ gilt
export const SPIEL = 1;              // Sekunden, um die die Ränder der Abschnitte ungenau sein dürfen (für stuecke.js)
const TEMPI = Array.from({ length: 23 }, (_, i) => Math.round((0.9 + i * 0.01) * 100) / 100).filter((f) => f !== 1);

// Bis zu fünf Stellen, an denen das Fenster in der neuen Musik liegen kann: [{ n (s), w }]
// Fenster der bisherigen Musik ab Schritt a, um den Faktor f gestreckt; n = Stelle des Fensteranfangs in der neuen Musik
function fensterSuchen(mix, alt, a, laenge, f) {
  const teil = strecken(alt.map((v) => v.subarray(a, a + laenge)), f), nV = teil[0].length, { L, n, summen } = mix;
  const c = korrelieren(mix, teil, 0, nV), minU = Math.floor(nV / 2), von = -(nV - minU), bis = n - minU;
  let e = 0;
  for (const v of teil) for (const x of v) e += x * x;
  const r = new Float32Array(bis - von + 1);
  for (let l = von; l <= bis; l++) {
    const ne = summen[Math.min(n, l + nV)] - summen[Math.max(0, l)];
    r[l - von] = c[(l + L) % L] / L / Math.sqrt(Math.max(1e-9, e * Math.max(ne, e / 4)));
  }
  // Deutlichkeit z wie in tonsuche.js: hilft, wenn Klang oder Geräusche die Übereinstimmung drücken
  let m = 0, q = 0;
  for (const x of r) { m += x; q += x * x; }
  m /= r.length;
  const sd = Math.sqrt(Math.max(1e-12, q / r.length - m * m)), guete = (x) => Math.max(wert(x), MINDEST + (x - m) / sd - ZUFALL);
  const aus = [];
  while (aus.length < 5) {
    let best = 0, wo = 0;
    for (let i = 0; i < r.length; i++) if (r[i] > best && !aus.some((x) => Math.abs(x.i - i) < 20)) { best = r[i]; wo = i; }
    if (guete(best) < MINDEST) break;
    const y0 = r[wo - 1] || 0, y2 = r[wo + 1] || 0, nenner = y0 - 2 * best + y2;
    const fein = nenner < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / nenner)) : 0;
    aus.push({ i: wo, n: (wo + von + fein) * SEK, w: guete(best), f });
  }
  return aus;
}

// Beste Folge von Stellen: Summe der Werte, Abzug für jeden Sprung
function folge(fenster) {
  let vorher = [{ wert: 0, k: null, zurueck: null }];
  const wege = [];
  fenster.forEach((w, i) => {
    const jetzt = [null, ...w.kandidaten].map((k) => {
      let best = null;
      for (const v of vorher) {
        const schliesst = k && v.k && k.f === v.k.f && Math.abs(k.n - v.k.n - (w.a - fenster[i - 1].a) * SEK * k.f) <= PASST;
        const summe = v.wert + (k ? k.w - MINDEST - (schliesst ? 0 : WECHSEL) : 0);
        if (!best || summe > best.wert) best = { wert: summe, k, zurueck: v };
      }
      return best;
    });
    wege.push(jetzt); vorher = jetzt;
  });
  let x = vorher.reduce((a, b) => (b.wert > a.wert ? b : a));
  for (let i = fenster.length - 1; i >= 0; i--) { fenster[i].wahl = x.k; x = x.zurueck; }
}

// Aufeinanderfolgende Fenster, die zusammenpassen, zu Abschnitten verbinden (Zeiten in Sekunden)
function verbinden(fenster, laenge) {
  const liste = [];
  for (const w of fenster) {
    if (!w.wahl) continue;
    const a = w.a * SEK, k = w.wahl, g = liste[liste.length - 1], letztes = g && g.punkte[g.punkte.length - 1];
    if (g && g.f === k.f && Math.abs(k.n - letztes.n - (a - letztes.a) * k.f) <= PASST) { g.punkte.push({ a, n: k.n, w: k.w }); g.a1 = a + laenge * SEK; }
    else liste.push({ a0: a, a1: a + laenge * SEK, f: k.f, punkte: [{ a, n: k.n, w: k.w }] });
  }
  return liste.filter((g) => g.punkte.length > 2 || Math.max(...g.punkte.map((p) => p.w)) >= KLAR).map((g) => {
    // Gerade durch die Fundstellen; das Tempo wird nur mitbestimmt, wenn es abweicht und genug Fenster da sind
    const m = (h) => g.punkte.reduce((s, p) => s + h(p), 0) / g.punkte.length, ma = m((p) => p.a), mn = m((p) => p.n);
    let f = g.f;
    if (f !== 1 && g.punkte.length >= 4) f = m((p) => (p.a - ma) * (p.n - mn)) / m((p) => (p.a - ma) ** 2);
    return { a0: g.a0, a1: g.a1, f, versatz: mn - ma * f, w: m((p) => p.w) }; // neu = alt * f + versatz
  });
}

// Dieselbe Stelle der neuen Musik kann nur einmal vergeben sein (ein weggefallener Refrain findet sonst den gebliebenen):
// Der besser passende Abschnitt behält sie, der andere wird gekürzt oder entfällt.
function einmalig(liste) {
  const fest = [], neu = (g) => [g.a0 * g.f + g.versatz, g.a1 * g.f + g.versatz];
  for (const g of [...liste].sort((a, b) => b.w * Math.sqrt(b.a1 - b.a0) - a.w * Math.sqrt(a.a1 - a.a0))) {
    const ganz = g.a1 - g.a0;
    for (const h of fest) {
      const [g0, g1] = neu(g), [h0, h1] = neu(h);
      if (g1 <= h0 || g0 >= h1) continue;
      if (h0 - g0 > g1 - h1) g.a1 = Math.min(g.a1, (h0 - g.versatz) / g.f); else g.a0 = Math.max(g.a0, (h1 - g.versatz) / g.f);
    }
    if (g.a1 - g.a0 > Math.max(FENSTER_S / 2, ganz * 0.4)) fest.push(g);
  }
  return fest.sort((a, b) => a.a0 - b.a0);
}

// Unterschied beider Musiken je Schritt von alt (0 = gleich, etwa 2 = fremd), wenn der Abschnitt g gilt
function unterschied(alt, neu, g, von, bis) {
  const s = new Float64Array(Math.max(0, bis - von)), nN = neu[0].length;
  for (let i = von; i < bis; i++) {
    const p = i * g.f + g.versatz / SEK, j = Math.floor(p + 1e-6), u = Math.max(0, p - j);
    if (j < 0 || j + 1 >= nN) { s[i - von] = 3; continue; }
    let w = 0;
    for (let b = 0; b < alt.length; b++) { const d = alt[b][i] - (neu[b][j] * (1 - u) + neu[b][j + 1] * u); w += d * d; }
    s[i - von] = Math.min(3, w / alt.length);
  }
  return s;
}

// Ränder genau setzen: Zwischen zwei Abschnitten endet der erste dort und beginnt der zweite dort, wo zusammen am meisten
// passt; dazwischen darf etwas fehlen.
function raender(liste, alt, neu) {
  const n = alt[0].length, halb = Math.round(FENSTER_S / SEK / 2);
  const grenze = liste.map((g) => { // was in der Mitte des Abschnitts üblich ist, plus etwas
    const s = unterschied(alt, neu, g, Math.round(g.a0 / SEK), Math.min(n, Math.round(g.a1 / SEK))).sort();
    return 1.5 * s.slice(0, Math.max(1, s.length >> 1)).reduce((a, b) => a + b, 0) / Math.max(1, s.length >> 1) + 0.1;
  });
  for (let i = 0; i <= liste.length; i++) {
    const L = liste[i - 1], R = liste[i];
    const von = L ? Math.max(0, Math.round(L.a1 / SEK) - halb) : 0, bis = R ? Math.min(n, Math.round(R.a0 / SEK) + halb) : n;
    if (bis <= von) continue;
    const sl = L && unterschied(alt, neu, L, von, bis), sr = R && unterschied(alt, neu, R, von, bis), weite = bis - von;
    // summe = Gewinn, wenn L die ersten k Schritte bekommt (bestL bei wo); rest = Gewinn, wenn R ab k beginnt
    let summe = 0, bestL = 0, wo = 0, rest = 0;
    if (R) for (let k = 0; k < weite; k++) rest += grenze[i] - sr[k];
    let best = { w: rest, l: 0, r: 0 };
    for (let k = 1; k <= weite; k++) {
      if (L) { summe += grenze[i - 1] - sl[k - 1]; if (summe > bestL) { bestL = summe; wo = k; } }
      if (R) rest -= grenze[i] - sr[k - 1];
      if (bestL + rest > best.w) best = { w: bestL + rest, l: wo, r: k };
    }
    if (L) L.e1 = (von + best.l) * SEK;
    if (R) R.e0 = (von + best.r) * SEK;
  }
  for (const g of liste) { g.a0 = g.e0 ?? g.a0; g.a1 = g.e1 ?? g.a1; }
  return liste.filter((g) => g.a1 - g.a0 > 1);
}

// Bleibt in der neuen Musik zwischen zwei Abschnitten eine kurze Lücke (Geräusch oder Blende über dem Übergang), gehört
// sie je zur Hälfte dazu, soweit die bisherige Musik dort noch weitergeht.
function luecken(liste, altEnde, neuEnde) {
  const neu = [...liste].sort((a, b) => a.a0 * a.f + a.versatz - b.a0 * b.f - b.versatz);
  for (let i = 1; i < neu.length; i++) {
    const L = neu[i - 1], R = neu[i], weite = R.a0 * R.f + R.versatz - L.a1 * L.f - L.versatz;
    if (weite <= 0 || weite > 6) continue;
    const nach = liste.find((g) => g.a0 >= L.a1 - 1e-6 && g !== L), vor = [...liste].reverse().find((g) => g.a1 <= R.a0 + 1e-6 && g !== R);
    const platzL = nach ? nach.a0 - L.a1 : Infinity, platzR = vor ? R.a0 - vor.a1 : R.a0;
    const mitte = nach === R ? Math.min(platzL, platzR) / 2 : Infinity;
    L.a1 += Math.min(weite / 2 / L.f, platzL, mitte); R.a0 -= Math.min(weite / 2 / R.f, platzR, mitte);
  }
  // ebenso ganz am Anfang und ganz am Ende der neuen Musik
  const A = neu[0], E = neu[neu.length - 1];
  if (A) {
    const vorn = A.a0 * A.f + A.versatz, hinten = neuEnde - E.a1 * E.f - E.versatz;
    const vor = Math.max(0, ...liste.filter((g) => g !== A && g.a1 <= A.a0 + 1e-6).map((g) => g.a1));
    const nach = Math.min(altEnde, ...liste.filter((g) => g !== E && g.a0 >= E.a1 - 1e-6).map((g) => g.a0));
    if (vorn > 0 && vorn <= 6) A.a0 -= Math.min(vorn / A.f, A.a0 - vor);
    if (hinten > 0 && hinten <= 6) E.a1 += Math.min(hinten / E.f, nach - E.a1);
  }
  return liste;
}

// alt, neu: Ton mit 8000 Hz mono (tonsuche.tonLesen). fortschritt(0…1).
// Ergebnis: { abschnitte, altEnde, neuEnde, spiel, anteil (0…1 der bisherigen Musik gefunden), erklaert (0…1 der neuen
// Musik kommt aus der bisherigen), fehlt: [{ von, bis }] }
export async function abgleichen(altTon, neuTon, fortschritt = () => {}) {
  const alt = await merkmale(altTon, BODEN); fortschritt(0.1);
  const neu = await merkmale(neuTon, BODEN); fortschritt(0.2);
  const n = alt[0].length, altEnde = altTon.length / 8000, neuEnde = neuTon.length / 8000;
  const leer = { abschnitte: [], altEnde, neuEnde, spiel: SPIEL, anteil: 0, erklaert: 0, fehlt: [{ von: 0, bis: altEnde }] };
  const laenge = Math.min(n, Math.round(FENSTER_S / SEK)), schritt = Math.round(SCHRITT_S / SEK);
  if (laenge < 200 || neu[0].length < 200) return leer;
  const mix = mixVorbereiten(neu, Math.ceil(laenge * 1.2)), fenster = [];
  mix.summen = new Float64Array(mix.n + 1); // Stärke der neuen Musik, aufsummiert
  for (let i = 0; i < mix.n; i++) { let q = 0; for (const v of neu) q += v[i] * v[i]; mix.summen[i + 1] = mix.summen[i] + q; }
  for (let a = 0; a + laenge <= n; a += schritt) fenster.push({ a, kandidaten: [], wahl: null });
  if (n - laenge - fenster[fenster.length - 1].a > schritt / 4) fenster.push({ a: n - laenge, kandidaten: [], wahl: null });
  for (const [i, w] of fenster.entries()) { w.kandidaten = fensterSuchen(mix, alt, w.a, laenge, 1); fortschritt(0.2 + (0.4 * (i + 1)) / fenster.length); await atmen(); }
  folge(fenster);
  // Lange Strecken ohne Fund: vielleicht ein anderes Tempo. Probe mit dem mittleren Fenster, dann alle dieser Strecke.
  const strecken_ = [];
  fenster.forEach((w, i) => { if (w.wahl) return; const s = strecken_[strecken_.length - 1]; if (s && s[s.length - 1] === i - 1) s.push(i); else strecken_.push([i]); });
  const suchen = strecken_.filter((s) => s.length >= 2).sort((a, b) => b.length - a.length).slice(0, 5);
  let schonmal = null;
  for (const [k, s] of suchen.entries()) {
    // Schon 1 % daneben passt ein 12-s-Fenster nicht mehr: erst mit halben Fenstern grob, dann mit ganzen genau
    const probe = [...new Set([s[Math.floor(s.length / 2)], s[Math.floor(s.length / 4)]])];
    let best = { f: 0, w: 0 };
    const versuche = async (faktoren, l) => {
      let b = { f: 0, w: 0 };
      for (const f of faktoren) {
        for (const i of probe) { const x = fensterSuchen(mix, alt, fenster[i].a, l, f)[0]; if (x && x.w > b.w) b = { f, w: x.w }; }
        await atmen();
      }
      return b;
    };
    if (schonmal) best = await versuche([schonmal], laenge);
    if (best.w < 5.5) {
      const grob = await versuche(TEMPI, laenge >> 1);
      if (grob.f) best = await versuche([-0.0075, -0.005, -0.0025, 0, 0.0025, 0.005, 0.0075].map((d) => grob.f + d), laenge);
    }
    if (best.w >= MINDEST + 0.5) {
      schonmal = best.f;
      for (const i of s) { fenster[i].kandidaten.push(...fensterSuchen(mix, alt, fenster[i].a, laenge, best.f)); await atmen(); }
    }
    fortschritt(0.6 + (0.35 * (k + 1)) / suchen.length);
  }
  if (suchen.length) folge(fenster);
  const abschnitte = luecken(raender(einmalig(verbinden(fenster, laenge)), alt, neu), altEnde, neuEnde).map((g) => ({ a0: g.a0, a1: g.a1, n0: g.a0 * g.f + g.versatz, f: g.f }));
  const fehlt = [];
  let bis = 0;
  for (const g of abschnitte) { if (g.a0 - bis > 2) fehlt.push({ von: bis, bis: g.a0 }); bis = Math.max(bis, g.a1); }
  if (altEnde - bis > 2) fehlt.push({ von: bis, bis: altEnde });
  fortschritt(1);
  return { abschnitte, altEnde, neuEnde, spiel: SPIEL, anteil: Math.min(1, abschnitte.reduce((s, g) => s + g.a1 - g.a0, 0) / altEnde),
    erklaert: Math.min(1, abschnitte.reduce((s, g) => s + (g.a1 - g.a0) * g.f, 0) / neuEnde), fehlt };
}

const atmen = () => new Promise((r) => setTimeout(r, 0));
