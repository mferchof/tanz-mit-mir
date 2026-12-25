// Musik aus mehreren Stücken (Nutzer 22.12.2026: „gerade in der Anfangsphase ist noch nichts geschnitten“). Reine
// Rechnung ohne DOM, in Node testbar.
// tanz.stuecke = [{ id, datei, name, von, bis, dauer, lied }] in der Reihenfolge des Tanzes: Ausschnitt von … bis …
// (Sekunden) aus einer Musikdatei (`datei` = Kennung im Speicher). Abgespielt wird eine daraus zusammengesetzte
// Musikdatei (js/mix.js); alle Zeiten im Tanz beziehen sich weiter auf diese eine Musik. Ohne Stücke (leere Liste) ist
// die Musik eine einzige, ungekürzte Datei.
// Ändern sich die Stücke oder kommt der fertige Schnitt, wandern Aufstellungen, Teile und Videos mit: Abschnitte
// { a0, a1, n0, f } sagen, welches Stück der alten Musik wo in der neuen liegt (f = Länge neu / Länge alt).
import { neueId, runde, teilAnStelle, videoEnde } from "./modell.js";

export const laenge = (s) => Math.max(0, s.bis - s.von);

// Stücke mit ihrer Lage in der gesamten Musik: ab … ende
export function plan(stuecke) {
  let ab = 0;
  return stuecke.map((s) => { const p = { ...s, ab, ende: ab + laenge(s) }; ab = p.ende; return p; });
}
export const gesamt = (stuecke) => stuecke.reduce((n, s) => n + laenge(s), 0);

// Ausgangslage zum Bearbeiten: die gespeicherten Stücke oder die eine Musikdatei als erstes Stück (datei null = die
// Musik, die der Tanz gerade hat)
export function anfangsStuecke(tanz) {
  if (tanz.stuecke && tanz.stuecke.length) return tanz.stuecke.map((s) => ({ ...s }));
  const m = tanz.musik;
  if (!m || !(m.dauer > 0)) return [];
  return [{ id: "mix", datei: null, name: String(m.name || "Musik").replace(/\.[^.]+$/, ""), von: 0, bis: m.dauer, dauer: m.dauer, lied: m.lied === true }];
}

// Stück an der Stelle s seiner Datei in zwei teilen (z. B. um die Mitte herauszunehmen). Beide erben die Herkunft.
export function teilen(stuecke, id, s) {
  const i = stuecke.findIndex((x) => x.id === id), p = stuecke[i];
  if (!p || s - p.von < 0.5 || p.bis - s < 0.5) return null;
  // Ausgetauschtes Lied: Ab jetzt steht fest, welche Sekunde der Datei zum alten Anfang gehört
  const erstes = { ...p, bis: s, ...(p.tausch ? { tausch: { ...p.tausch, neu: p.tausch.neu ?? p.von } } : {}) };
  const zweites = { ...erstes, id: neueId(), von: s, bis: p.bis, aus: p.aus || p.id, name: naechsterName(stuecke, p.name) };
  return [...stuecke.slice(0, i), erstes, zweites, ...stuecke.slice(i + 1)];
}
function naechsterName(stuecke, name) {
  const basis = name.replace(/ \d+$/, "");
  let n = 2;
  while (stuecke.some((s) => s.name === `${basis} ${n}`)) n++;
  return `${basis} ${n}`;
}

// Lied gegen eine andere Datei austauschen (Nutzer 23.12.2026): Was bei Sekunde 12 des alten Lieds lag, liegt danach bei
// Sekunde 12 des neuen. Gezählt wird ab dem Anfang des Ausschnitts, auch wenn man das neue Lied vorn noch kürzt.
// tausch = { von, bis: ersetzter Ausschnitt in der alten Datei, neu: Sekunde der neuen Datei, die zu `von` gehört (null =
// ihr Anfang) }; nur bis zum Übernehmen. Gleich lange Dateien sind dasselbe Lied: Der Ausschnitt bleibt dann.
export function austauschen(stuecke, id, { datei, name, dauer }) {
  return stuecke.map((s) => {
    if (s.id !== id) return s;
    const v = s.tausch, a = v ? v.von + (v.neu === null ? 0 : s.von - v.neu) : s.von;
    const tausch = { von: a, bis: !v ? s.bis : v.neu === null ? v.bis : Math.min(v.bis, a + laenge(s)), neu: null };
    const gleich = Math.abs(dauer - s.dauer) < 0.5, bisEnde = s.bis > s.dauer - 0.05;
    return { ...s, datei, name, dauer, von: gleich ? s.von : 0, bis: gleich && !bisEnde ? Math.min(s.bis, dauer) : dauer, lied: true, tausch };
  });
}

// Welche Abschnitte der alten Musik liegen wo in der neuen?
export function abschnitteAus(alt, neu) {
  const liste = [], N = plan(neu);
  for (const P of plan(alt)) for (const Q of N) {
    if (Q.id !== P.id && Q.aus !== P.id) continue;
    // v: um so viel liegt dieselbe Stelle in der alten Datei weiter hinten (nur nach einem Austausch ungleich 0)
    const x = Q.tausch, v = x ? x.von - (x.neu ?? Q.von) : 0;
    const lo = Math.max(P.von, Q.von + v, x ? x.von : 0), hi = Math.min(P.bis, Q.bis + v, x ? x.bis : Infinity);
    if (hi - lo > 0.001) liste.push({ a0: P.ab + lo - P.von, a1: P.ab + hi - P.von, n0: Q.ab + lo - v - Q.von, f: 1 });
  }
  return liste.sort((a, b) => a.a0 - b.a0);
}

// Stelle t der alten Musik in der neuen. seite: An einer Nahtstelle gehört ein Anfang ("vor") zum folgenden, ein Ende
// ("nach") zum vorigen Abschnitt. da = false: Die Stelle gibt es nicht mehr, t ist dann der nächste erhaltene Rand.
export function neueStelle(t, karte, seite = "vor") {
  const { abschnitte, altEnde, neuEnde, spiel = 0.02 } = karte;
  if (t >= altEnde - 1e-6 && seite === "vor") return { t: neuEnde + (t - altEnde), da: true }; // nach der Musik
  const wohin = (q) => q.n0 + (t - q.a0) * q.f;
  const drin = abschnitte.find((q) => (seite === "vor" ? t >= q.a0 - 1e-6 && t < q.a1 - 1e-6 : t > q.a0 + 1e-6 && t <= q.a1 + 1e-6));
  if (drin) return { t: wohin(drin), da: true };
  let nah = null, abstand = Infinity;
  for (const q of abschnitte) { const d = t < q.a0 ? q.a0 - t : t > q.a1 ? t - q.a1 : 0; if (d < abstand - 1e-9) { abstand = d; nah = q; } }
  if (!nah) return { t: 0, da: false };
  // Rundungsspiel gilt nur zur eigenen Seite hin: Ein Anfang genau am Ende eines Abschnitts gehörte zum nächsten Stück.
  // Beim fertigen Schnitt (spiel groß) sind die Ränder selbst ungenau, da zählt beides.
  const eigen = seite === "vor" ? t < nah.a0 : t > nah.a1;
  if (abstand <= spiel && (eigen || spiel > 0.05)) return { t: Math.min(Math.max(0, wohin(nah)), neuEnde), da: true };
  return { t: t < nah.a0 ? nah.n0 : nah.n0 + (nah.a1 - nah.a0) * nah.f, da: false };
}

// Was von [von, bis] der alten Musik übrig ist, je Abschnitt: { a0, a1, n0, n1 }
function reste(von, bis, abschnitte) {
  return abschnitte.map((q) => {
    const a0 = Math.max(von, q.a0), a1 = Math.min(bis, q.a1);
    return { a0, a1, n0: q.n0 + (a0 - q.a0) * q.f, n1: q.n0 + (a1 - q.a0) * q.f, f: q.f };
  }).filter((r) => r.a1 - r.a0 > 0.05);
}
const groesster = (r) => r.reduce((a, b) => (b.a1 - b.a0 > a.a1 - a.a0 ? b : a));

// Aufstellungen, Teile und Videos auf die neue Musik umrechnen (ändert tanz). Was in einem weggefallenen Abschnitt lag:
// modus "rand" = an die Schnittstelle schieben, "weg" = löschen. Teile ohne Rest entfallen immer.
// Ergebnis: { aufstellungen, teile, videos }, je Liste der betroffenen Einträge ({ id, name }).
export function umrechnen(tanz, karte, modus = "rand", { teileAusser = new Set() } = {}) {
  const verloren = { aufstellungen: [], teile: [], videos: [] };
  const { abschnitte, altEnde, neuEnde, spiel = 0.02 } = karte;
  const sortiert = [...tanz.aufstellungen].sort((a, b) => a.zeit - b.zeit), weg = new Set();
  sortiert.forEach((a, i) => {
    const r = neueStelle(a.zeit, karte);
    if (!r.da) { verloren.aufstellungen.push({ id: a.id, name: a.name || `Aufstellung ${i + 1}` }); if (modus === "weg") { weg.add(a.id); return; } }
    a.zeitNeu = runde(Math.max(0, r.t), 3);
  });
  tanz.aufstellungen = tanz.aufstellungen.filter((a) => !weg.has(a.id));
  for (const a of tanz.aufstellungen) { a.zeit = a.zeitNeu; delete a.zeitNeu; }
  // Zwei an derselben Schnittstelle: nacheinander, damit keine verdeckt wird
  let vorher = -1;
  for (const a of sortiert.filter((x) => !weg.has(x.id)).sort((x, y) => x.zeit - y.zeit)) { if (a.zeit < vorher + 0.1) a.zeit = runde(vorher + 0.1, 3); vorher = a.zeit; }

  tanz.sequenzen = (tanz.sequenzen || []).filter((s) => {
    if (teileAusser.has(s.id)) return true;
    const r = reste(s.von - spiel, s.bis + spiel, abschnitte);
    if (!r.length) { verloren.teile.push({ id: s.id, name: s.name }); return false; }
    const erster = r[0], letzter = r[r.length - 1], g = groesster(r);
    // Reicht der Teil über mehrere Stücke, die jetzt anders sortiert sind, bleibt sein größtes Stück
    const inFolge = r.every((x, i) => !i || x.n0 >= r[i - 1].n1 - 0.05);
    const [von, bis] = inFolge ? [erster.n0, letzter.n1] : [g.n0, g.n1];
    s.von = runde(Math.max(0, von + (inFolge && erster.a0 < s.von ? (s.von - erster.a0) * erster.f : 0)), 2);
    s.bis = runde(Math.min(neuEnde, bis - (inFolge && letzter.a1 > s.bis ? (letzter.a1 - s.bis) * letzter.f : 0)), 2);
    return s.bis - s.von > 0.05;
  });

  tanz.videos = (tanz.videos || []).filter((v) => {
    const von = Math.max(0, v.start), bis = v.dauer > 0 ? Math.min(altEnde, videoEnde(v)) : von + 0.1;
    if (von >= altEnde) { v.start = runde(neuEnde + v.start - altEnde, 2); return true; }
    const r = reste(von, bis, abschnitte);
    if (r.length) { const g = groesster(r); v.start = runde(g.n0 - (g.a0 - v.start) * g.f, 2); return true; }
    verloren.videos.push({ id: v.id, name: v.name });
    if (modus === "weg") return false;
    v.start = runde(neueStelle(von, karte).t, 2);
    return true;
  });
  return verloren;
}

// Neue Liste der Stücke auf den Tanz anwenden (ändert tanz). Jedes hinzugefügte Lied bekommt einen Teil mit seinem Namen
// (sobald es mehr als eins gibt); er folgt dem Lied, solange er genau über das ganze Lied geht.
export function stueckeAnwenden(tanz, alt, neu, modus = "rand") {
  const nah = (a, b) => Math.abs(a - b) < 0.06;
  const A = plan(alt), N = plan(neu), ganze = [];
  for (const P of A) {
    const s = (tanz.sequenzen || []).find((x) => nah(x.von, P.ab) && nah(x.bis, P.ende));
    if (s) ganze.push({ s, P, Q: N.find((x) => x.id === P.id) || N.find((x) => x.aus === P.id) || null });
  }
  const karte = { abschnitte: abschnitteAus(alt, neu), altEnde: gesamt(alt), neuEnde: gesamt(neu) };
  // Ohne bisherige Musik liegen die Aufstellungen schon auf der stillen Uhr: nichts umrechnen
  const verloren = alt.length ? umrechnen(tanz, karte, modus, { teileAusser: new Set(ganze.map((g) => g.s.id)) }) : { aufstellungen: [], teile: [], videos: [] };
  for (const { s, P, Q } of ganze) {
    if (!Q) { tanz.sequenzen = tanz.sequenzen.filter((x) => x !== s); continue; }
    s.von = runde(Q.ab, 2); s.bis = runde(Q.ende, 2);
    if (s.name === P.name) s.name = Q.name;
  }
  if (N.length > 1) for (const Q of N) {
    const neuDabei = !A.some((P) => P.id === Q.id), geteilt = neuDabei && Q.aus && A.some((P) => P.id === Q.aus);
    const soll = geteilt ? ganze.some((g) => g.P.id === Q.aus && g.Q !== Q) : Q.lied && (neuDabei || A.length <= 1);
    if (soll && !teilAnStelle(tanz, Q.ab, Q.ende)) tanz.sequenzen.push({ id: "stueck-" + Q.id, name: Q.name, von: runde(Q.ab, 2), bis: runde(Q.ende, 2) });
  }
  return verloren;
}

// Genügt die Datei selbst als Musik (ein einziges, ungekürztes Stück)?
export const eineGanzeDatei = (stuecke) => stuecke.length === 1 && stuecke[0].von < 0.01 && stuecke[0].bis > stuecke[0].dauer - 0.05;

export const etwasVerloren = (v) => v.aufstellungen.length + v.teile.length + v.videos.length > 0;
