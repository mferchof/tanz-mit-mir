// Reine Logik von Tanz mit mir: kein DOM, kein Speicher. Auch in Node testbar.
//
// Koordinaten: x in Metern von links (Sicht von vorne), y in Metern von der vorderen Kante (0 = vorne).
// Um die Tanzfläche liegt ein Rand von SEITE Metern (Publikum, Elferrat, Wartebereiche).
// Eine Blickrichtung gibt es nicht mehr (Neuplanung F8); „r“ in älteren Dateien bleibt liegen und wird ignoriert.

export const NAME = "Tanz mit mir";
export const FORMAT = "wostehich";             // Kennung in Tanzdateien; bleibt, damit alte und neue Dateien zusammenpassen
export const VORLAGEN_FORMAT = "narren-navi-vorlagen"; // bleibt aus demselben Grund
export const FORMAT_VERSION = 2; // 2 = Musik aus mehreren Liedern; ohne sie schreibt datei.js weiter 1, damit ältere Apps die Datei lesen
export const SEITE = 2;              // Breite des Rands um die Tanzfläche in Metern
export const STANDARD_UEBERGANG = 4; // Sekunden zum Hinlaufen in eine Aufstellung (Neuplanung F3)
const ALT_BPM = 120;                 // nur zum Umrechnen älterer Dateien (Übergang in Zählzeiten)

// Farben wie Markierungsband auf dem Bühnenboden
export const FARBEN = ["#f5c400", "#ff5fa2", "#2ec4e6", "#5fd068", "#ff8a1f", "#a88bff",
  "#f2f2ee", "#ff4d4d", "#4c8dff", "#c6f432", "#1fbfa3", "#d9a066"];

export function neueId() {
  if (globalThis.crypto && crypto.randomUUID) return crypto.randomUUID();
  return "id-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

export function neuerTanz(name = "Neuer Tanz") {
  const jetzt = Date.now();
  return {
    format: FORMAT, version: FORMAT_VERSION,
    id: neueId(), name,
    buehne: { breite: 10, tiefe: 8, ...kopie(VORLAGEN.saal.buehne) },
    personen: [],
    lieder: [],
    aufstellungen: [],
    musik: null,           // { name, typ, dauer } – die Daten selbst liegen getrennt
    stuecke: [],           // Lieder, aus denen die Musik zusammengesetzt ist (js/stuecke.js); leer = eine einzige Datei
    videos: [],            // [{ id, name, start, dauer }] – die Videodateien liegen nur auf dem Gerät, nie in der Tanzdatei
    nurAnsehen: false,
    erstelltAm: jetzt, geaendertAm: jetzt, gesichertAm: 0,
  };
}

export function kuerzelAus(name) {
  const teile = String(name || "").trim().split(/[\s-]+/).filter(Boolean);
  if (!teile.length) return "?";
  if (teile.length === 1) return teile[0].slice(0, 2).toUpperCase();
  return (teile[0][0] + teile[teile.length - 1][0]).toUpperCase();
}

export function naechsteFarbe(tanz) {
  const benutzt = new Map();
  for (const p of tanz.personen) benutzt.set(p.farbe, (benutzt.get(p.farbe) || 0) + 1);
  let beste = FARBEN[0], wenigste = Infinity;
  for (const f of FARBEN) {
    const n = benutzt.get(f) || 0;
    if (n < wenigste) { wenigste = n; beste = f; }
  }
  return beste;
}

// ---------- Saal: was an den vier Seiten ist, wo gewartet wird ----------

export const SEITEN = ["vorne", "hinten", "links", "rechts"];
export const SEITEN_ARTEN = { publikum: "Publikum", elferrat: "Elferrat", wand: "Wand", frei: "frei" };
export const WARTEZONEN = {
  links: "links", rechts: "rechts", hinten: "hinten", vorne: "vorne",
  "hinten-links": "Ecke hinten links", "hinten-rechts": "Ecke hinten rechts",
  "vorne-links": "Ecke vorne links", "vorne-rechts": "Ecke vorne rechts",
};
export const VORLAGEN = {
  saal: { name: "Saal: Publikum an drei Seiten, hinten Elferrat",
    buehne: { seiten: { vorne: "publikum", links: "publikum", rechts: "publikum", hinten: "elferrat" },
      warten: ["hinten-links", "hinten-rechts", "vorne-links", "vorne-rechts"] } },
  buehne: { name: "Bühne: Publikum nur vorne",
    buehne: { seiten: { vorne: "publikum", links: "frei", rechts: "frei", hinten: "wand" }, warten: ["links", "rechts"] } },
};

// Ältere Tänze kennen keine Seiten: Sie hatten eine Bühne mit Publikum vorne und Wartebereichen links und rechts.
// Alles hier kann aus einer fremden Datei stammen: nur Zahlen im erlaubten Bereich und bekannte Wörter kommen durch.
export const MASSE = { breite: [3, 40], tiefe: [2, 30] };
export function buehneVervollstaendigen(b) {
  const alt = kopie(VORLAGEN.buehne.buehne), da = b && typeof b === "object" ? b : {}, seiten = {};
  for (const s of SEITEN) { const art = da.seiten && da.seiten[s]; seiten[s] = typeof art === "string" && Object.hasOwn(SEITEN_ARTEN, art) ? art : alt.seiten[s]; }
  const warten = Array.isArray(da.warten) ? [...new Set(da.warten.filter((w) => typeof w === "string" && Object.hasOwn(WARTEZONEN, w)))] : [];
  return { breite: zahlIn(da.breite, ...MASSE.breite, 10), tiefe: zahlIn(da.tiefe, ...MASSE.tiefe, 8), seiten, warten: warten.length ? warten : alt.warten };
}

// Zahl aus einer Datei: begrenzt; ist es keine, gilt der Ersatz
function zahlIn(wert, min, max, ersatz) {
  const n = typeof wert === "number" || (typeof wert === "string" && wert.trim()) ? +wert : NaN;
  return Number.isNaN(n) ? ersatz : klemme(n, min, max);
}
const LAENGSTE = 6 * 3600; // Sekunden; mehr ließe die Zeitleiste einfrieren
const objekte = (liste) => (Array.isArray(liste) ? liste : []).filter((x) => x && typeof x === "object");
// Bild nur als vollständig eingebettete Daten: Was dahinter steht, könnte sonst eine fremde Adresse aufrufen
const bildDaten = (b) => typeof b === "string" && /^data:image\/[a-z0-9]+;base64,[A-Za-z0-9+/]+={0,2}$/.test(b);
// Kennung eines Tanzes. „stueck-…“ und „welle-…“ sind im Musikspeicher für Lieder und Wellenformen vergeben
const tanzId = (id) => ((typeof id === "string" || typeof id === "number") && id !== "" && !/^(stueck|welle)-/.test(id) ? String(id) : neueId());

// Dunkle Schrift auf dieser Farbe? Maßgeblich ist der stärkere Kontrast (WCAG), nicht die gefühlte Helligkeit.
export function hell(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((x) => { x /= 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.215;
}

// Was nach dem Löschen bleibt: { text, sichern: vorher sichern anbieten? }
export function loeschFolge(t) {
  const wann = new Date(t.gesichertAm || 0).toLocaleString("de-DE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  if (t.nurAnsehen) return { text: "Mit der Datei, die du bekommen hast, kannst du ihn wieder öffnen.", sichern: false };
  if (!t.gesichertAm) return { text: "Du hast ihn noch nie als Datei gesichert. Nach dem Löschen ist er endgültig weg.", sichern: true };
  if (t.geaendertAm > t.gesichertAm) return { text: `Zurückholen kannst du nur den Stand aus deiner Datei vom ${wann}. Was du danach geändert hast, ist dann weg.`, sichern: true };
  return { text: `Mit deiner Datei vom ${wann} kannst du ihn wieder öffnen.`, sichern: false };
}

export const ungesichert = (t) => !t.nurAnsehen && t.geaendertAm > (t.gesichertAm || 0) && (t.aufstellungen.length > 0 || t.personen.length > 0);

// Rechtecke der Wartebereiche in Metern
export function warteZonen(tanz) {
  const { breite: B, tiefe: T, warten } = tanz.buehne;
  const S = SEITE;
  const zonen = {
    links: { x0: -S, x1: 0, y0: 0, y1: T }, rechts: { x0: B, x1: B + S, y0: 0, y1: T },
    hinten: { x0: 0, x1: B, y0: T, y1: T + S }, vorne: { x0: 0, x1: B, y0: -S, y1: 0 },
    "hinten-links": { x0: -S, x1: 0, y0: T, y1: T + S }, "hinten-rechts": { x0: B, x1: B + S, y0: T, y1: T + S },
    "vorne-links": { x0: -S, x1: 0, y0: -S, y1: 0 }, "vorne-rechts": { x0: B, x1: B + S, y0: -S, y1: 0 },
  };
  return (warten || ["links", "rechts"]).map((n) => ({ name: n, ...zonen[n] }));
}

function zonenPlaetze(tanz, zone) {
  const abstand = 0.65;
  const plaetze = [];
  const nx = Math.max(1, Math.floor((zone.x1 - zone.x0 - 0.3) / abstand) + 1);
  const ny = Math.max(1, Math.floor((zone.y1 - zone.y0 - 0.3) / abstand) + 1);
  const ox = zone.x0 + (zone.x1 - zone.x0 - (nx - 1) * abstand) / 2;
  const oy = zone.y0 + (zone.y1 - zone.y0 - (ny - 1) * abstand) / 2;
  // von der Tanzfläche aus gesehen: nächste Reihe zuerst
  const mx = tanz.buehne.breite / 2, my = tanz.buehne.tiefe / 2;
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) plaetze.push({ x: ox + i * abstand, y: oy + j * abstand });
  const randAbstand = (p) => Math.max(Math.abs(p.x - mx) - tanz.buehne.breite / 2, Math.abs(p.y - my) - tanz.buehne.tiefe / 2);
  plaetze.sort((a, b) => randAbstand(a) - randAbstand(b) || a.y - b.y || a.x - b.x);
  return plaetze;
}

// Warteplatz Nummer index: abwechselnd über die Wartebereiche verteilt.
export function seitenPlatz(tanz, index) {
  const zonen = warteZonen(tanz).map((z) => zonenPlaetze(tanz, z));
  const gesamt = zonen.reduce((s, z) => s + z.length, 0);
  let n = index % Math.max(1, gesamt);
  const runde_ = Math.floor(index / Math.max(1, gesamt));
  let p = null;
  // reihum: erster Platz jeder Zone, dann zweiter …
  for (let k = 0; p === null; k++) {
    for (const z of zonen) {
      if (k < z.length) { if (n === 0) { p = z[k]; break; } n--; }
    }
    if (k > 500) { p = zonen[0][0]; break; }
  }
  const versatz = runde_ * 0.15; // mehr Personen als Plätze: leicht versetzt
  return { x: runde(p.x + versatz), y: runde(p.y + versatz) };
}

export function aufBuehne(tanz, platz) {
  return !!platz && platz.x >= 0 && platz.x <= tanz.buehne.breite && platz.y >= 0 && platz.y <= tanz.buehne.tiefe;
}

export const BESCHRIFTUNG = 0.75; // Meter für „Publikum“, „Elferrat“ … außen

// Wie weit der sichtbare Rand an jeder Seite über die Tanzfläche hinausgeht (Meter):
// 2 m, wo ein Wartebereich liegt, dazu ein Streifen für die Beschriftung; vorne Platz für die Meterzahlen.
export function randMeter(tanz) {
  const { breite: B, tiefe: T, seiten } = tanz.buehne;
  const r = { links: 0, rechts: 0, vorne: 0, hinten: 0 };
  for (const z of warteZonen(tanz)) {
    if (z.x0 < -1e-6) r.links = SEITE;
    if (z.x1 > B + 1e-6) r.rechts = SEITE;
    if (z.y0 < -1e-6) r.vorne = SEITE;
    if (z.y1 > T + 1e-6) r.hinten = SEITE;
  }
  r.vorne = Math.max(r.vorne, 0.55);
  for (const s of SEITEN) if (seiten[s] !== "frei") r[s] += BESCHRIFTUNG;
  for (const s of SEITEN) r[s] = Math.max(r[s], 0.15);
  return r;
}

export function begrenzen(tanz, x, y) {
  const { breite, tiefe } = tanz.buehne;
  const r = randMeter(tanz);
  return { x: klemme(x, -r.links + 0.2, breite + r.rechts - 0.2), y: klemme(y, -r.vorne + 0.2, tiefe + r.hinten - 0.2) };
}

// Tanzfläche oder Wartebereiche ändern: Wer vorher wartete, rückt mit dem Rand mit oder bekommt einen
// neuen Warteplatz (andere Bereiche, oder der Platz läge außerhalb des Bildes). Wer tanzte, behält seinen Platz, auch
// wenn die Fläche jetzt kleiner ist (pl.tanzt merkt das): Beim Vergrößern steht er wieder richtig.
// Ergebnis: Ids der Personen, die in mindestens einer Aufstellung neben der Fläche tanzen.
export function buehneAendern(tanz, aendern) {
  const wartet = tanz.aufstellungen.map((a) => new Set(tanz.personen.filter((p) => a.plaetze[p.id] && !a.plaetze[p.id].tanzt && !aufBuehne(tanz, a.plaetze[p.id])).map((p) => p.id)));
  const { breite, tiefe, warten } = tanz.buehne, bisher = String(warten);
  aendern(tanz.buehne);
  const neu = tanz.buehne, gleich = String(neu.warten) === bisher;
  const daneben = new Set();
  tanz.aufstellungen.forEach((a, k) => tanz.personen.forEach((p, i) => {
    const pl = a.plaetze[p.id];
    if (!pl) return;
    if (wartet[k].has(p.id)) {
      const q = { x: runde(pl.x > breite ? pl.x + neu.breite - breite : pl.x), y: runde(pl.y > tiefe ? pl.y + neu.tiefe - tiefe : pl.y) }, g = begrenzen(tanz, q.x, q.y);
      const passt = gleich && !aufBuehne(tanz, q) && Math.abs(g.x - q.x) + Math.abs(g.y - q.y) < 0.01;
      if (!passt || q.x !== pl.x || q.y !== pl.y) Object.assign(pl, passt ? q : seitenPlatz(tanz, i), { wege: [] });
    } else if (aufBuehne(tanz, pl)) delete pl.tanzt;
    else { pl.tanzt = true; daneben.add(p.id); }
  }));
  return [...daneben];
}

export function neuePerson(tanz, name) {
  const p = { id: neueId(), name: name || `Person ${tanz.personen.length + 1}`, farbe: naechsteFarbe(tanz), foto: null };
  p.kuerzel = kuerzelAus(p.name);
  const index = tanz.personen.length;
  tanz.personen.push(p);
  for (const a of tanz.aufstellungen) a.plaetze[p.id] = { ...seitenPlatz(tanz, index), notiz: "", wege: [] };
  return p;
}

// Namensliste aus einem Textfeld: ein Name pro Zeile
export const namenAus = (text) => String(text || "").split("\n").map((s) => s.trim().slice(0, 60)).filter(Boolean);

export function personEntfernen(tanz, personId) {
  tanz.personen = tanz.personen.filter((p) => p.id !== personId);
  for (const a of tanz.aufstellungen) {
    delete a.plaetze[personId];
    if (a.foto) delete a.foto.marken[personId];
    a.figuren = a.figuren.map((f) => ({ ...f, personen: f.personen.filter((id) => id !== personId) }))
      .filter((f) => f.personen.length >= 2);
  }
}

// ---------- Lieder (benannte Marken in der Musik) ----------
// Tempo, Zählzeiten und Mittippen sind entfallen (Neuplanung F3, 21.12.2026): Zeiten liegen auf Sekunden.

export function sortierteLieder(tanz) {
  return [...tanz.lieder].sort((a, b) => a.zeit - b.zeit);
}

// Das Lied, in dem die Zeit t liegt (vor dem ersten Lied: das erste).
export function liedBei(tanz, t) {
  const lieder = sortierteLieder(tanz);
  if (!lieder.length) return null;
  let gefunden = lieder[0];
  for (const l of lieder) if (l.zeit <= t + 1e-6) gefunden = l;
  return gefunden;
}

// Auf Zehntelsekunden runden (Einrasten beim Setzen und Ziehen)
export function aufZehntel(t) {
  return Math.max(0, Math.round(t * 10) / 10);
}

// ---------- Aufstellungen und Übergänge ----------

export function sortierteAufstellungen(tanz) {
  return [...tanz.aufstellungen].sort((a, b) => a.zeit - b.zeit);
}

export function neueAufstellung(tanz, zeit, vorlage) {
  const a = {
    id: neueId(), name: "", zeit: runde(zeit, 3), uebergangSek: STANDARD_UEBERGANG, notiz: "",
    plaetze: {}, figuren: [], medien: [], foto: null,
  };
  const stellung = vorlage || stellungBei(tanz, zeit);
  tanz.personen.forEach((p, i) => {
    const s = stellung[p.id] || seitenPlatz(tanz, i);
    a.plaetze[p.id] = { x: runde(s.x), y: runde(s.y), notiz: "", wege: [] };
    const von = tanz.aufstellungen.find((q) => q.id === s.aufstellung);
    if (von && von.plaetze[p.id] && von.plaetze[p.id].tanzt && !aufBuehne(tanz, s)) a.plaetze[p.id].tanzt = true;
  });
  tanz.aufstellungen.push(a);
  return a;
}

// Dieselbe Aufstellung noch einmal an anderer Stelle (Refrain): Name, Plätze, Notizen und Foto; danach unabhängig voneinander
export function aufstellungKopieren(tanz, a, zeit) {
  const k = { ...kopie(a), id: neueId(), zeit: runde(zeit, 3) };
  tanz.aufstellungen.push(k);
  return k;
}

export function aufstellungNummer(tanz, a) {
  return sortierteAufstellungen(tanz).indexOf(a) + 1;
}

export function aufstellungName(tanz, a) {
  return a.name || `Aufstellung ${aufstellungNummer(tanz, a)}`;
}

// Zeitraum, in dem in Aufstellung a hineingelaufen wird. Die erste Aufstellung hat keinen Übergang.
export function uebergang(tanz, a) {
  const liste = sortierteAufstellungen(tanz);
  const k = liste.indexOf(a);
  if (k <= 0) return { start: a.zeit, ende: a.zeit, vorher: null };
  const vorher = liste[k - 1];
  const dauer = Number.isFinite(a.uebergangSek) ? a.uebergangSek : STANDARD_UEBERGANG;
  return { start: Math.max(vorher.zeit, a.zeit - dauer), ende: a.zeit, vorher };
}

function platzVon(tanz, a, personId) {
  const p = a && a.plaetze[personId];
  if (p) return p;
  const i = tanz.personen.findIndex((q) => q.id === personId);
  return { ...seitenPlatz(tanz, Math.max(0, i)), notiz: "", wege: [] };
}

// Weg einer Person in Aufstellung a hinein: gerade vom alten zum neuen Platz. Zwischenpunkte (wege) aus älteren
// Dateien werden ignoriert (Entscheidung 21.12.2026).
export function weg(tanz, a, personId) {
  const { vorher } = uebergang(tanz, a);
  const ziel = platzVon(tanz, a, personId);
  if (!vorher) return [{ x: ziel.x, y: ziel.y }];
  const start = platzVon(tanz, vorher, personId);
  return [{ x: start.x, y: start.y }, { x: ziel.x, y: ziel.y }];
}

function punktAufWeg(punkte, anteil) {
  if (punkte.length === 1) return { ...punkte[0] };
  const laengen = [];
  let gesamt = 0;
  for (let i = 1; i < punkte.length; i++) {
    const l = Math.hypot(punkte[i].x - punkte[i - 1].x, punkte[i].y - punkte[i - 1].y);
    laengen.push(l); gesamt += l;
  }
  if (gesamt < 1e-9) return { ...punkte[punkte.length - 1] };
  let rest = anteil * gesamt;
  for (let i = 0; i < laengen.length; i++) {
    if (rest <= laengen[i] || i === laengen.length - 1) {
      const u = laengen[i] > 0 ? Math.min(1, rest / laengen[i]) : 1;
      return { x: punkte[i].x + (punkte[i + 1].x - punkte[i].x) * u, y: punkte[i].y + (punkte[i + 1].y - punkte[i].y) * u };
    }
    rest -= laengen[i];
  }
  return { ...punkte[punkte.length - 1] };
}

// Weich anlaufen und abbremsen
export function sanft(u) {
  return 0.5 - 0.5 * Math.cos(Math.PI * klemme(u, 0, 1));
}

// Stellung aller Personen zur Zeit t: { [personId]: { x, y, laeuft, aufstellung } }
export function stellungBei(tanz, t) {
  const liste = sortierteAufstellungen(tanz);
  const ergebnis = {};
  if (!liste.length) {
    tanz.personen.forEach((p, i) => { ergebnis[p.id] = { ...seitenPlatz(tanz, i), laeuft: false, aufstellung: null }; });
    return ergebnis;
  }
  let k = liste.findIndex((a) => a.zeit > t + 1e-6);
  if (k === -1) k = liste.length; // nach der letzten Aufstellung
  for (const p of tanz.personen) {
    if (k === 0 || k === liste.length) {
      const a = k === 0 ? liste[0] : liste[liste.length - 1];
      const pl = platzVon(tanz, a, p.id);
      ergebnis[p.id] = { x: pl.x, y: pl.y, laeuft: false, aufstellung: a.id };
      continue;
    }
    const ziel = liste[k];
    const { start, ende, vorher } = uebergang(tanz, ziel);
    const alt = platzVon(tanz, vorher, p.id);
    if (t < start || ende - start < 1e-6) {
      ergebnis[p.id] = { x: alt.x, y: alt.y, laeuft: false, aufstellung: vorher.id };
      continue;
    }
    const u = sanft((t - start) / (ende - start));
    const neu = platzVon(tanz, ziel, p.id);
    const pkt = punktAufWeg(weg(tanz, ziel, p.id), u);
    const bewegt = Math.hypot(neu.x - alt.x, neu.y - alt.y) > 1e-6;
    ergebnis[p.id] = { x: pkt.x, y: pkt.y, laeuft: bewegt, aufstellung: null };
  }
  return ergebnis;
}

// Aufstellung, die zur Zeit t gerade steht (oder in die gerade gelaufen wird: { ziel }).
export function aufstellungBei(tanz, t) {
  const liste = sortierteAufstellungen(tanz);
  if (!liste.length) return { steht: null, ziel: null };
  let steht = null;
  for (const a of liste) if (a.zeit <= t + 1e-6) steht = a;
  const ziel = liste.find((a) => a.zeit > t + 1e-6) || null;
  if (ziel) {
    const u = uebergang(tanz, ziel);
    if (t >= u.start && u.ende > u.start) return { steht: null, ziel, vorher: u.vorher };
  }
  return { steht: steht || liste[0], ziel };
}

// ---------- Abspielen ----------

export function dauerOhneMusik(tanz) {
  const letzte = Math.max(0, ...tanz.aufstellungen.map((a) => a.zeit), ...tanz.lieder.map((l) => l.zeit));
  return Math.max(60, letzte + 16);
}

export function gesamtdauer(tanz) {
  return tanz.musik && tanz.musik.dauer > 0 ? tanz.musik.dauer : dauerOhneMusik(tanz);
}

// Abspielbereich für „ab dieser Aufstellung“: Beginn des Übergangs hinein (minus Vorlauf) bis zur nächsten.
export function bereichFuerAufstellung(tanz, a, vorlauf = 0) {
  const liste = sortierteAufstellungen(tanz);
  const k = liste.indexOf(a);
  const { start } = uebergang(tanz, a);
  const naechste = liste[k + 1];
  return { von: Math.max(0, start - vorlauf), bis: naechste ? naechste.zeit : gesamtdauer(tanz) };
}

// ---------- Hilfen ----------

// Grenze eines Teils setzen, mindestens 1 s lang. Ist er schon kürzer, bleibt die Grenze stehen, statt in die
// Gegenrichtung zu springen (Prüfung 23.12.2026: „+1 s“ schob den Anfang am Musikende zurück)
export function teilGrenzeSetzen(s, teil, wert, dauer) {
  s[teil] = runde(teil === "von" ? klemme(wert, 0, Math.max(s.von, s.bis - 1)) : klemme(wert, Math.min(s.bis, s.von + 1), dauer), 1);
}

// Was für eine Datei ist das? Endung zuerst: Manche Geräte nennen M4A „video/mp4“. Leer: nicht zu erkennen
const ENDUNGEN = {
  foto: /\.(jpe?g|png|heic|heif|gif|webp|tiff?)$/i, lied: /\.(mp3|m4a|wav|aac|ogg|flac|wma)$/i, video: /\.(mp4|mov|m4v|webm|avi|mkv|3gp)$/i,
  dokument: /\.(docx?|xlsx?|pptx?|pdf|odt|ods|odp|pages|numbers|key|txt|rtf)$/i, tanz: /\.(tanz-mit-mir|narren-navi|wostehich)\.(json|zip)$/i,
};
export function dateiArt(datei) {
  const name = datei.name || "", typ = datei.type || "";
  return Object.keys(ENDUNGEN).find((k) => ENDUNGEN[k].test(name))
    || (/^image\//.test(typ) ? "foto" : /^audio\//.test(typ) ? "lied" : /^video\//.test(typ) ? "video" : "");
}
// Satz für eine Datei der falschen Art, sonst "". gebraucht: "foto" | "lied" | "video" | "tanz"
export function falscheDatei(datei, gebraucht) {
  const art = dateiArt(datei);
  if (!art || art === gebraucht) return "";
  const ist = { foto: "ein Foto", lied: "ein Lied", video: "ein Video", dokument: "ein Dokument", tanz: "eine Tanzdatei" }[art];
  const kein = { foto: "kein Foto", lied: "kein Lied", video: "kein Video", tanz: "keine Tanzdatei von „Tanz mit mir“" }[gebraucht];
  return `Das ist ${ist}, ${kein}.${art === "tanz" ? " Öffnen kannst du sie auf der Startseite mit „Tanz öffnen“." : ""}`;
}

export function formatZeit(s) {
  if (!isFinite(s)) return "0:00";
  const neg = s < 0; s = Math.abs(s);
  const m = Math.floor(s / 60);
  const sek = s - m * 60;
  return (neg ? "−" : "") + m + ":" + sek.toFixed(1).padStart(4, "0").replace(".", ",");
}

export function platzText(tanz, platz) {
  if (!aufBuehne(tanz, platz)) {
    if (platz.tanzt) return "tanzt neben der Fläche";
    const z = warteZonen(tanz).find((q) => platz.x >= q.x0 - 1e-6 && platz.x <= q.x1 + 1e-6 && platz.y >= q.y0 - 1e-6 && platz.y <= q.y1 + 1e-6);
    return z ? `wartet (${WARTEZONEN[z.name]})` : "außerhalb der Tanzfläche";
  }
  const mitte = tanz.buehne.breite / 2;
  const dx = runde(platz.x - mitte, 1);
  const seite = Math.abs(dx) < 0.05 ? "Mitte" : `${zahl(Math.abs(dx))} m ${dx < 0 ? "links" : "rechts"} der Mitte`;
  return `${seite}, ${zahl(runde(platz.y, 1))} m von vorne`;
}

export function zahl(x) {
  return String(x).replace(".", ",");
}

export function runde(x, stellen = 2) {
  const f = 10 ** stellen;
  return Math.round(x * f) / f;
}

export function klemme(x, a, b) {
  return Math.min(b, Math.max(a, x));
}

export function kopie(o) {
  return JSON.parse(JSON.stringify(o));
}

// Angaben einer Person aus einer Datei: Foto nur als eingebettetes Bild (nie eine Internetadresse), Farbe nur #rrggbb
function personPruefen(p, i = 0) {
  const name = String(p.name || `Person ${i + 1}`);
  return {
    name, kuerzel: String(p.kuerzel || kuerzelAus(name)).slice(0, 3),
    farbe: /^#[0-9a-f]{6}$/i.test(p.farbe || "") ? p.farbe : FARBEN[i % FARBEN.length],
    foto: bildDaten(p.foto) ? p.foto : null,
  };
}

// Tanz aus einer Datei prüfen und auf den aktuellen Stand bringen. Wirft Error mit verständlichem Text.
export function tanzPruefen(t) {
  if (!t || typeof t !== "object" || t.format !== FORMAT) throw new Error("Das ist keine Tanzdatei von „Tanz mit mir“.");
  if (t.version > FORMAT_VERSION) throw new Error("Die Datei stammt aus einer neueren Version der App. Bitte die App aktualisieren.");
  const tanz = { ...neuerTanz(), ...t };
  tanz.id = tanzId(t.id); tanz.name = String(t.name || "Tanz"); tanz.nurAnsehen = !!t.nurAnsehen;
  for (const k of ["erstelltAm", "geaendertAm", "gesichertAm", "uebernommenAm"]) tanz[k] = zahlIn(tanz[k], 0, 8e15, 0);
  tanz.musik = t.musik && typeof t.musik === "object" ? { ...t.musik, name: String(t.musik.name || "Musik"), dauer: zahlIn(t.musik.dauer, 0, LAENGSTE, 0) } : null;
  tanz.buehne = buehneVervollstaendigen(t.buehne);
  tanz.personen = objekte(t.personen)
    .map((p, i) => ({ ...p, id: String(p.id || neueId()), ...personPruefen(p, i) }));
  const alteLieder = objekte(t.lieder).map((l) => ({ zeit: zahlIn(l.zeit, 0, LAENGSTE, 0), bpm: zahlIn(l.bpm, 20, 400, 0) || ALT_BPM })).sort((a, b) => a.zeit - b.zeit);
  tanz.lieder = objekte(t.lieder).map((l) => ({ id: String(l.id || neueId()), name: String(l.name || ""), zeit: zahlIn(l.zeit, 0, LAENGSTE, 0) }));
  // Übergang: neu in Sekunden; ältere Dateien hatten Zählzeiten im Tempo des Lieds (einmal umrechnen)
  const uebergangSek = (a) => {
    if (Number.isFinite(+a.uebergangSek) && a.uebergangSek !== null && a.uebergangSek !== "") return Math.max(0, +a.uebergangSek);
    if (a.uebergang == null || !Number.isFinite(+a.uebergang)) return STANDARD_UEBERGANG;
    let bpm = alteLieder.length ? alteLieder[0].bpm : ALT_BPM;
    for (const l of alteLieder) if (l.zeit <= +a.zeit - 1e-3) bpm = l.bpm;
    return runde(Math.max(0, +a.uebergang) * 60 / bpm, 2);
  };
  const plaetze = (x) => Object.fromEntries(Object.entries(x && typeof x === "object" ? x : {})
    .filter(([, p]) => p && typeof p === "object" && Number.isFinite(p.x) && Number.isFinite(p.y))
    .map(([id, p]) => [id, { ...p, x: klemme(p.x, -100, 200), y: klemme(p.y, -100, 200), notiz: String(p.notiz || "") }]));
  tanz.aufstellungen = objekte(t.aufstellungen).map((a) => ({
    id: String(a.id || neueId()), name: String(a.name || ""), zeit: zahlIn(a.zeit, 0, LAENGSTE, 0), uebergangSek: uebergangSek(a),
    notiz: String(a.notiz || ""), plaetze: plaetze(a.plaetze), figuren: objekte(a.figuren).filter((f) => Array.isArray(f.personen)), medien: Array.isArray(a.medien) ? a.medien : [],
    foto: aufstellungsFotoPruefen(a.foto, tanz.personen),
  }));
  tanz.videos = (Array.isArray(t.videos) ? t.videos : []).filter((v) => v && v.id).map((v) => ({
    id: String(v.id), name: String(v.name || "Video"), start: zahlIn(v.start, -LAENGSTE, LAENGSTE, 0),
    dauer: zahlIn(v.dauer, 0, LAENGSTE, 0), tempo: +v.tempo > 0 ? zahlIn(v.tempo, 0.1, 10, 1) : 1,
  }));
  tanz.sequenzen = (Array.isArray(t.sequenzen) ? t.sequenzen : [])
    .filter((s) => s && Number.isFinite(+s.von) && Number.isFinite(+s.bis) && +s.bis > +s.von)
    .map((s) => ({ id: String(s.id || neueId()), name: String(s.name || "Teil"), von: +s.von, bis: +s.bis }));
  tanz.stuecke = stueckePruefen(t.stuecke);
  liederZuTeilen(tanz);
  return tanz;
}

// Lieder, aus denen die Musik besteht; Unbrauchbares fällt weg
export function stueckePruefen(liste) {
  return (Array.isArray(liste) ? liste : []).filter((s) => s && s.datei && Number.isFinite(+s.von) && Number.isFinite(+s.bis) && +s.bis > +s.von && +s.von >= 0 && +s.bis <= LAENGSTE)
    .map((s) => ({ id: String(s.id || neueId()), datei: String(s.datei), name: String(s.name || "Lied"), von: +s.von, bis: +s.bis, dauer: +s.dauer > 0 ? +s.dauer : +s.bis, lied: s.lied !== false }));
}

// Lieder und Teile sind seit 22.12.2026 eins: Ein Lied (Marke) wird einmal zum Teil vom Liedanfang bis zum nächsten
// Lied bzw. zum Ende der Musik. Gibt es an der Stelle schon einen Teil, kommt keiner dazu. Danach ist tanz.lieder leer.
export function liederZuTeilen(tanz) {
  const lieder = [...(tanz.lieder || [])].sort((a, b) => a.zeit - b.zeit);
  if (!lieder.length) return 0;
  const ende = gesamtdauer(tanz);
  const neu = [];
  lieder.forEach((l, i) => {
    const von = runde(Math.max(0, l.zeit), 1);
    const bis = runde(Math.min(ende, lieder[i + 1] ? lieder[i + 1].zeit : ende), 1);
    if (bis - von < 0.5 || teilAnStelle(tanz, von, bis)) return;
    neu.push({ id: "lied-" + l.id, name: l.name || `Lied ${i + 1}`, von, bis });
  });
  tanz.sequenzen = [...(tanz.sequenzen || []), ...neu];
  tanz.lieder = [];
  return neu.length;
}

// ---------- Sequenzen ----------
// Sequenz (in der Oberfläche „Teil“) = benannter Musikausschnitt von … bis … Von selbst da ist nur „Ganzer Tanz“;
// die Teile stehen in tanz.sequenzen (frühere Lieder sind dort schon umgerechnet, siehe liederZuTeilen).

export function sortierteTeile(tanz) {
  return [...(tanz.sequenzen || [])].sort((a, b) => a.von - b.von || a.bis - b.bis);
}

export function sequenzen(tanz) {
  const ende = gesamtdauer(tanz);
  const liste = [{ id: "ganz", name: "Ganzer Tanz", von: 0, bis: ende, art: "ganz" }];
  for (const s of sortierteTeile(tanz)) liste.push({ ...s, art: "eigen" });
  return liste;
}

export function neueSequenz(tanz, von, bis, name) {
  if (bis < von) [von, bis] = [bis, von];
  if (bis - von < 1) bis = von + 1;
  const s = { id: neueId(), name: name || `Teil ${(tanz.sequenzen || []).length + 1}`, von: runde(Math.max(0, von), 1), bis: runde(Math.min(gesamtdauer(tanz), bis), 1) };
  tanz.sequenzen = [...(tanz.sequenzen || []), s];
  return s;
}

// Gibt es schon einen eigenen Teil an genau dieser Stelle (auf 0,1 s)?
export function teilAnStelle(tanz, von, bis) {
  const a = runde(Math.min(von, bis), 1), b = runde(Math.max(von, bis), 1);
  return (tanz.sequenzen || []).find((s) => Math.abs(s.von - a) < 0.05 && Math.abs(s.bis - b) < 0.05) || null;
}

// „Teil ab dieser Aufstellung“: vom Beginn des Laufens hinein bis zur nächsten Aufstellung, mit ihrem Namen.
// Ergebnis: { teil, neu } (neu = false, wenn es ihn an dieser Stelle schon gibt)
export function teilAbAufstellung(tanz, a) {
  const { von, bis } = bereichFuerAufstellung(tanz, a, 0);
  const da = teilAnStelle(tanz, von, bis);
  if (da) return { teil: da, neu: false };
  return { teil: neueSequenz(tanz, von, bis, aufstellungName(tanz, a)), neu: true };
}

// Beim „Ersetzen“ durch eine neue Fassung: eigene bleiben, die aus der Datei kommen dazu; gleiche (Name und Stelle)
// werden zusammengelegt.
export function sequenzenZusammenfuehren(lokal = [], ausDatei = []) {
  const gleich = (a, b) => a.name.trim().toLowerCase() === b.name.trim().toLowerCase() && Math.abs(a.von - b.von) < 0.05 && Math.abs(a.bis - b.bis) < 0.05;
  const ergebnis = [...ausDatei];
  for (const s of lokal) if (!ergebnis.some((d) => d.id === s.id || gleich(d, s))) ergebnis.push(s);
  return ergebnis;
}

// Teile, die ganz hinter dem Ende der Musik liegen, entfallen, überstehende enden dort. Ergebnis: Namen der entfallenen
export function teileKuerzen(tanz) {
  const ende = tanz.musik && tanz.musik.dauer > 0 ? tanz.musik.dauer : Infinity, weg = [];
  tanz.sequenzen = tanz.sequenzen.filter((s) => {
    if (s.von > ende - 0.5) { weg.push(s.name); return false; }
    if (s.bis > ende + 0.05) s.bis = runde(ende, 2);
    return true;
  });
  return weg;
}

// „Ersetzen“: Wurde der Tanz hier geändert, seit er zuletzt aus einer Datei kam? aelter: Die Datei ist nicht neuer.
export function ersetzenFolge(hier, datei) {
  const geaendert = !hier.nurAnsehen && hier.geaendertAm > (hier.uebernommenAm || 0) && hier.geaendertAm !== datei.geaendertAm;
  return { geaendert, ungesichert: ungesichert(hier), aelter: geaendert && datei.geaendertAm < hier.geaendertAm };
}

// Videos beim „Ersetzen“: die aus der Datei, dazu die nur hier hinzugefügten (gleiche Id: die aus der Datei gilt)
export function videosZusammenfuehren(lokal = [], ausDatei = []) {
  return [...ausDatei, ...lokal.filter((v) => !ausDatei.some((d) => d.id === v.id))];
}

// ---------- Videos ----------

// start: Stelle in der Musik (Sekunden), an der das Video bei 0 s steht. Darf negativ sein (Video beginnt vor der Musik).
// tempo: Tempo der Musik beim Filmen (0,9 = bei 90 % gefilmt: 1 s Video zeigt 0,9 s Musik).
export function videoZeit(video, musikZeit) {
  return (musikZeit - (video.start || 0)) / (video.tempo || 1);
}

// Stelle in der Musik, an der das Video endet
export const videoEnde = (video) => (video.start || 0) + (video.dauer || 0) * (video.tempo || 1);

// Alle Videos, die die Stelle t enthalten, das neueste (zuletzt hinzugefügte) zuerst. nur: Ids, die auf dem Gerät da sind.
export function videosBei(tanz, t, nur = null) {
  return (tanz.videos || []).filter((v) => (!nur || nur.has(v.id)) && v.dauer > 0 && t >= v.start - 0.05 && t <= videoEnde(v)).reverse();
}

// Video für die Stelle t: das gewünschte, wenn es die Stelle enthält, sonst das neueste
export function videoBei(tanz, t, nur = null, wunsch = null) {
  const liste = videosBei(tanz, t, nur);
  return liste.find((v) => v.id === wunsch) || liste[0] || null;
}

// Abgleich: Diese Stelle im Video gehört zu dieser Stelle in der Musik.
export function videoStart(musikZeit, videoZeitpunkt, tempo = 1) {
  return runde(musikZeit - videoZeitpunkt * tempo, 3);
}

// Wo steht das Video bei dieser Musikzeit? { zeit, lage: 'vorher' | 'laeuft' | 'danach' }
export function videoLage(video, musikZeit) {
  const v = videoZeit(video, musikZeit);
  if (v < 0) return { zeit: 0, lage: "vorher" };
  if (video.dauer > 0 && v > video.dauer) return { zeit: video.dauer, lage: "danach" };
  return { zeit: v, lage: "laeuft" };
}

// ---------- Vorlagen: Saal, Gruppe, ganzer Tanz ----------
// Vorlage: { id, art: "saal" | "gruppe", name, buehne? , personen? }

export function saalVorlageAus(tanz, name) {
  return { id: neueId(), art: "saal", name: name || "Saal", buehne: kopie(tanz.buehne) };
}

export function saalAnwenden(tanz, vorlage) {
  return buehneAendern(tanz, () => { tanz.buehne = buehneVervollstaendigen(kopie(vorlage.buehne)); });
}

export function gruppeAus(tanz, name) {
  return {
    id: neueId(), art: "gruppe", name: name || "Gruppe",
    personen: tanz.personen.map((p) => ({ name: p.name, kuerzel: p.kuerzel, farbe: p.farbe, foto: p.foto || null })),
  };
}

// Personen aus einer Gruppe in den Tanz; namen: nur diese (sonst alle). Gleichnamige werden übersprungen.
export function personenAusGruppe(tanz, gruppe, namen = null) {
  let neu = 0;
  for (const q of gruppe.personen) {
    if (namen && !namen.includes(q.name)) continue;
    if (tanz.personen.some((p) => p.name === q.name)) continue;
    const p = neuePerson(tanz, q.name);
    Object.assign(p, { kuerzel: q.kuerzel || p.kuerzel, farbe: q.farbe || p.farbe, foto: q.foto || null });
    neu++;
  }
  return neu;
}

// Fehler in verständlichen Worten; voller Speicher kommt je nach Browser verschieden verpackt an
export function fehlerText(e) {
  if (!e) return "unbekannter Fehler (der Browser hat keinen Grund genannt)";
  const name = e.name && e.name !== "Error" && e.name !== "TypeError" ? e.name + ": " : "", text = name + (e.message || String(e));
  return /quota/i.test(text) ? "Auf dem Gerät ist kein Platz mehr. Bitte Platz schaffen, z. B. alte Tänze oder Videos entfernen, und noch einmal versuchen." : text;
}

// Was „Als Datei sichern“ in die Datei schreibt und was nicht (Nutzer 22.12.2026: „klar darstellen“)
// videosDabei: Zahl der Videos, die mit in die Datei kommen
export function sicherungsInhalt(t, videosDabei = 0) {
  const n = (zahl, eins, viele) => `${zahl} ${zahl === 1 ? eins : viele}`;
  const pFotos = t.personen.filter((p) => p.foto).length, aFotos = t.aufstellungen.filter((a) => a.foto).length;
  const videos = (t.videos || []).length, teile = (t.sequenzen || []).length;
  const drin = ["Saal und Bühne"];
  if (t.personen.length) drin.push(n(t.personen.length, "Person", "Personen") + (pFotos ? `, ${pFotos} mit Foto` : ""));
  if (t.musik) drin.push((t.stuecke || []).length ? `Musik (${n(t.stuecke.length, "Lied", "Lieder")}, ungekürzt)` : "Musik");
  if (t.aufstellungen.length) drin.push(n(t.aufstellungen.length, "Aufstellung", "Aufstellungen") + (aFotos ? `, ${aFotos} mit Foto aus der Halle` : ""));
  if (teile) drin.push(n(teile, "Teil", "Teile"));
  const ohne = videos - videosDabei;
  if (videosDabei) drin.push(n(videosDabei, "Video", "Videos"));
  if (ohne) drin.push(`${videosDabei ? "von " : ""}${n(ohne, "Video", "Videos")} nur Name und Stelle`);
  const nichtDrin = [];
  if (ohne) nichtDrin.push(ohne === 1 ? "ein Video selbst" : `${ohne} Videos selbst`);
  nichtDrin.push("wen du gerade ansiehst und wer fehlt: das merkt sich nur dieses Gerät");
  return { drin, nichtDrin };
}

// Neuer Tanz aus einem bestehenden: alles kopiert, eigene Id, bearbeitbar, noch nicht gesichert
export function tanzAusVorlage(vorlage, name) {
  const t = kopie(vorlage);
  const jetzt = Date.now();
  Object.assign(t, { id: neueId(), name: name || vorlage.name, nurAnsehen: false, erstelltAm: jetzt, geaendertAm: jetzt, gesichertAm: 0 });
  if (vorlage.nurAnsehen) t.stuecke = []; // Wer nur üben darf, hat die einzelnen Lieder nicht: Die Musik ist dann eine Datei
  return t;
}

// Lieder aus einer Datei bekommen neue Kennungen: Mit denen aus der Datei ließe sich die Musik eines anderen Tanzes
// überschreiben oder mitbenutzen, denn alle liegen im selben Speicher. dateien = Map(Kennung → Blob); Ergebnis ebenso,
// nur mit den Liedern, die der Tanz wirklich benutzt.
export function liederNeuBenennen(tanz, dateien) {
  const neu = new Map(), raus = new Map();
  for (const s of tanz.stuecke) {
    if (!neu.has(s.datei)) neu.set(s.datei, "stueck-" + neueId());
    if (dateien.has(s.datei)) raus.set(neu.get(s.datei), dateien.get(s.datei));
    s.datei = neu.get(s.datei);
  }
  return raus;
}

export function vorlagePruefen(v) {
  if (!v || typeof v !== "object" || !["saal", "gruppe"].includes(v.art)) return null;
  const basis = { id: String(v.id || neueId()), art: v.art, name: String(v.name || (v.art === "saal" ? "Saal" : "Gruppe")).slice(0, 80) };
  if (v.art === "saal") return { ...basis, buehne: buehneVervollstaendigen(v.buehne) };
  const personen = (Array.isArray(v.personen) ? v.personen : []).filter((p) => p && p.name)
    .map((p) => personPruefen({ ...p, name: String(p.name).slice(0, 60) }));
  return { ...basis, personen };
}

// Inhalt einer Vorlagen-Datei prüfen; Ergebnis: Liste gültiger Vorlagen
export function vorlagenDateiPruefen(inhalt) {
  if (!inhalt || inhalt.format !== VORLAGEN_FORMAT) throw new Error("Das ist keine Vorlagen-Datei von „Tanz mit mir“.");
  if (inhalt.version > 1) throw new Error("Die Datei stammt aus einer neueren Version der App. Bitte die App aktualisieren.");
  return (Array.isArray(inhalt.vorlagen) ? inhalt.vorlagen : []).map(vorlagePruefen).filter(Boolean);
}

// ---------- Fotos der Aufstellungen ----------
// a.foto = { bild: "data:image/jpeg;base64,…", marken: { personId: { u, v, fu?, fv? } }, boden: { bild: [4 × {u, v}] } | null }
// u, v: Kopf im Bild, fu, fv: Füße; Lage von links oben, 0–1 (unabhängig von der angezeigten Größe).
// boden.bild: die vier Ecken der Tanzfläche im Foto, Reihenfolge wie ECKEN. Daraus wird der Fußpunkt zum Platz.

export const ECKEN = [
  { schluessel: "vorne-links", name: "vorne links" }, { schluessel: "vorne-rechts", name: "vorne rechts" },
  { schluessel: "hinten-rechts", name: "hinten rechts" }, { schluessel: "hinten-links", name: "hinten links" },
];

const zahl01 = (n) => n !== null && n !== "" && Number.isFinite(+n);

export function aufstellungsFotoPruefen(f, personen = []) {
  if (!f || typeof f !== "object" || !bildDaten(f.bild)) return null;
  const ids = new Set(personen.map((p) => p.id));
  const marken = {};
  for (const [id, m] of Object.entries(f.marken || {})) {
    if (!ids.has(id) || !m || !zahl01(m.u) || !zahl01(m.v)) continue;
    marken[id] = { u: klemme(+m.u, 0, 1), v: klemme(+m.v, 0, 1) };
    if (zahl01(m.fu) && zahl01(m.fv)) Object.assign(marken[id], { fu: klemme(+m.fu, 0, 1), fv: klemme(+m.fv, 0, 1) });
  }
  const b = f.boden;
  const boden = b && Array.isArray(b.bild) && b.bild.length === 4 && b.bild.every((p) => p && zahl01(p.u) && zahl01(p.v))
    ? { bild: b.bild.map((p) => ({ u: +p.u, v: +p.v })) } : null;
  return { bild: f.bild, marken, boden };
}

// Ecken der Tanzfläche in Metern, Reihenfolge wie ECKEN
export function eckenMeter(tanz) {
  const { breite: B, tiefe: T } = tanz.buehne;
  return [{ x: 0, y: 0 }, { x: B, y: 0 }, { x: B, y: T }, { x: 0, y: T }];
}

// Bildpunkt (u, v) eines Fotos → Platz auf der Fläche in Metern; null ohne Ecken
export function fotoZuFlaeche(tanz, foto, u, v) {
  if (!foto || !foto.boden) return null;
  const H = homographie(foto.boden.bild.map((p) => [p.u, p.v]), eckenMeter(tanz).map((p) => [p.x, p.y]));
  if (!H) return null;
  const [x, y] = abbilden(H, u, v);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

// Umkehrung (Platz → Bildpunkt), z. B. für das Raster über dem Foto
export function flaecheZuFoto(tanz, foto, x, y) {
  if (!foto || !foto.boden) return null;
  const H = homographie(eckenMeter(tanz).map((p) => [p.x, p.y]), foto.boden.bild.map((p) => [p.u, p.v]));
  if (!H) return null;
  const [u, v] = abbilden(H, x, y);
  return Number.isFinite(u) && Number.isFinite(v) ? { u, v } : null;
}

// Plätze der Aufstellung aus den Fußpunkten im Foto setzen. Ergebnis: Zahl der gesetzten Plätze.
export function plaetzeAusFoto(tanz, a) {
  if (!a.foto || !a.foto.boden) return 0;
  let n = 0;
  for (const [id, m] of Object.entries(a.foto.marken)) {
    if (m.fu == null || m.fv == null || !tanz.personen.some((p) => p.id === id)) continue;
    const f = fotoZuFlaeche(tanz, a.foto, m.fu, m.fv);
    if (!f) continue;
    const g = begrenzen(tanz, f.x, f.y);
    a.plaetze[id] = { notiz: "", wege: [], ...(a.plaetze[id] || {}), x: runde(g.x), y: runde(g.y) };
    delete a.plaetze[id].tanzt;
    n++;
  }
  return n;
}

// Vier Punkte taugen nicht für eine Entzerrung, wenn drei davon fast auf einer Linie liegen
export function punkteUngeeignet(punkte, min = 1e-3) {
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) for (let k = j + 1; k < 4; k++) {
    const [a, b, c] = [punkte[i], punkte[j], punkte[k]];
    const flaeche = Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    if (flaeche < min) return true;
  }
  return false;
}

// Perspektivische Abbildung (Homographie) aus vier Punktpaaren [[x, y], …] → 3×3-Matrix als Array (9 Zahlen)
export function homographie(von, nach) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = von[i], [X, Y] = nach[i];
    A.push([x, y, 1, 0, 0, 0, -x * X, -y * X]); b.push(X);
    A.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]); b.push(Y);
  }
  const h = loese(A, b);
  return h ? [...h, 1] : null;
}

// Lineares Gleichungssystem (Gauß mit Spaltenpivot); null, wenn nicht lösbar
function loese(A, b) {
  const n = b.length;
  const M_ = A.map((zeile, i) => [...zeile, b[i]]);
  for (let s = 0; s < n; s++) {
    let p = s;
    for (let i = s + 1; i < n; i++) if (Math.abs(M_[i][s]) > Math.abs(M_[p][s])) p = i;
    if (Math.abs(M_[p][s]) < 1e-12) return null;
    [M_[s], M_[p]] = [M_[p], M_[s]];
    for (let i = 0; i < n; i++) {
      if (i === s) continue;
      const f = M_[i][s] / M_[s][s];
      for (let k = s; k <= n; k++) M_[i][k] -= f * M_[s][k];
    }
  }
  return M_.map((zeile, i) => zeile[n] / zeile[i]);
}

export function abbilden(H, x, y) {
  const w = H[6] * x + H[7] * y + H[8];
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}



// Nächste Person ohne Markierung nach der gegebenen (in der Reihenfolge der Personenliste, ringsum)
// mitFuessen: Nur wer auch die Füße markiert hat, gilt als fertig (wenn es einen Plan aus dem Foto gibt).
export function naechsteOhneMarke(tanz, a, nachId = null, mitFuessen = false) {
  const liste = tanz.personen;
  const i = liste.findIndex((p) => p.id === nachId);
  const reihe = [...liste.slice(i + 1), ...liste.slice(0, i + 1)];
  const marken = (a.foto && a.foto.marken) || {};
  const fertig = (id) => !!marken[id] && (!mitFuessen || marken[id].fu != null);
  return (reihe.find((p) => !fertig(p.id) && p.id !== nachId) || null)?.id ?? null;
}
