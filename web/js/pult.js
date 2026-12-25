// Das Pult der Tanzansicht (Prototyp „Laufband“, Nutzer 22.12.2026): Überblick über den ganzen Tanz und darunter das
// Laufband, die Wellenform, die unter einem festen Strich durchläuft. Hier nur Zeichnen und Ziehen, kein Zustand;
// was gezeigt wird, kommt als `d` aus probe.js:
// { tanz, t (Stelle, vor dem Anfang negativ), start (Startpunkt), dauer, spitzen (Float32Array|null), wartet
//   (Wellenform wird noch berechnet), marken (true: Zeitmarken statt Wellenform), teile (sortiert), teilId (gewählter Teil), videos (die es auf dem Gerät gibt) }
import * as M from "./modell.js";

export const PRO_SEK = 50;               // Spitzenwerte der Musik je Sekunde
export const SEK_JE_PX = 14 / 390;       // Laufband: 14 Sekunden auf der Breite eines Handys
export const FARBEN = {
  band: "#c8202b", bandRuht: "#ffffff", tinte: "#1d232b", hell: "#eef1f4", grund: "#1a1d22",
  kommt: "#c9cfd6", war: "#59616d", teilKommt: "#ff6b73", teilWar: "#b84d55", laufen: "rgba(255,107,115,0.15)",
  start: "#ffffff", jetzt: "#ff3b46", video: "#b79cff",
};
const F = FARBEN;
const SCHRIFT = '"Barlow Condensed", "Arial Narrow", sans-serif';

function flaeche(c) {
  const d = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
  const x = c.getContext("2d");
  x.setTransform(d, 0, 0, d, 0, 0);
  x.clearRect(0, 0, w, h);
  return [x, w, h];
}

// Lautester Wert zwischen a und b (Sekunden); ohne Wellenform eine flache Linie
function laut(spitzen, a, b) {
  if (!spitzen) return 0;
  const ende = Math.min(spitzen.length, Math.max(a * PRO_SEK + 1, b * PRO_SEK));
  let m = 0;
  for (let i = Math.max(0, Math.floor(a * PRO_SEK)); i < ende; i++) if (spitzen[i] > m) m = spitzen[i];
  return m;
}

// Zeitmarken statt Wellenform: Striche alle `fein` Sekunden, alle `grob` Sekunden ein langer mit Uhrzeit
const uhr = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
function marken(x, d, px, von, bis, oben, unten, fein, grob, schrift) {
  const teil = d.teile.find((s) => s.id === d.teilId) || null, hoehe = unten - oben;
  x.font = `600 ${schrift}px ${SCHRIFT}`; x.textBaseline = "middle"; x.textAlign = "left";
  for (let t = Math.max(0, Math.floor(von / fein) * fein); t <= Math.min(d.dauer, bis); t += fein) {
    const lang = t % grob === 0, im = teil && t >= teil.von && t < teil.bis;
    x.fillStyle = im ? (t < d.t ? F.teilWar : F.teilKommt) : t < d.t ? F.war : F.kommt;
    x.fillRect(px(t) - 1, lang ? oben : unten - hoehe * 0.3, 2, lang ? hoehe : hoehe * 0.3);
    if (lang && px(t) + 4 + x.measureText(uhr(t)).width < px(d.dauer)) x.fillText(uhr(t), px(t) + 4, oben + hoehe * 0.35);
  }
}

// Überlappende Teile liegen in zwei Bahnen übereinander
export function bahnen(teile) {
  const enden = [-1, -1];
  return teile.map((s) => { const k = s.von >= enden[0] - 0.05 ? 0 : 1; enden[k] = Math.max(enden[k], s.bis); return { s, k }; });
}

// Klebeband eines Teils; der Name bleibt sichtbar, solange noch ein Stück vom Band im Bild ist
function band(x, links, oben, breite, hoehe, text, aktiv) {
  x.fillStyle = aktiv ? F.band : F.bandRuht;
  x.fillRect(links + 1, oben, Math.max(2, breite - 2), hoehe);
  const tx = Math.max(links, 0) + 6, platz = links + breite - tx - 4;
  if (!text || platz < 14) return;
  x.save();
  x.beginPath(); x.rect(tx, oben, platz, hoehe); x.clip();
  x.fillStyle = aktiv ? "#ffffff" : F.tinte; x.font = `700 ${Math.min(17, hoehe - 2)}px ${SCHRIFT}`; x.textBaseline = "middle"; x.textAlign = "left";
  x.fillText(text, tx, oben + hoehe / 2 + 1);
  x.restore();
}

// „Jetzt“: roter Strich mit dunklem Rand, damit er auch auf der roten Wellenform und auf weißem Klebeband steht
function jetztStrich(x, p, h) {
  x.fillStyle = F.grund; x.fillRect(p - 3, 0, 6, h);
  x.fillStyle = F.jetzt; x.fillRect(p - 1.5, 0, 3, h);
}

export function laufbandMalen(c, d) {
  const [x, w, h] = flaeche(c);
  if (!w || !h) return;
  const links = d.t - (w / 2) * SEK_JE_PX, px = (s) => (s - links) / SEK_JE_PX, rechts = links + w * SEK_JE_PX;
  const reihen = bahnen(d.teile), zwei = reihen.some((r) => r.k), th = zwei ? 15 : 21;
  const oben = (zwei ? 32 : 23), unten = 20, mitte = oben + (h - oben - unten) / 2, amp = (h - oben - unten) / 2 - 2;
  const teil = d.teile.find((s) => s.id === d.teilId) || null, liste = M.sortierteAufstellungen(d.tanz);
  // Zeit, in der gelaufen wird
  x.fillStyle = F.laufen;
  for (const a of liste) { const u = M.uebergang(d.tanz, a); if (u.vorher && u.ende > links && u.start < rechts) x.fillRect(px(u.start), oben, px(u.ende) - px(u.start), h - oben); }
  // Wellenform: Balken hängen an der Musik, nicht am Bildschirm, sonst flimmern sie beim Laufen
  const schritt = 4 * SEK_JE_PX;
  if (d.marken) marken(x, d, px, links - 5, rechts, oben + 3, h - unten - 3, 1, 5, 18);
  else for (let i = Math.max(0, Math.floor(links / schritt)); i * schritt < Math.min(d.dauer, rechts); i++) {
    const t = i * schritt, v = Math.max(1, laut(d.spitzen, t, t + schritt) * amp), im = teil && t >= teil.von && t < teil.bis;
    x.fillStyle = im ? (t < d.t ? F.teilWar : F.teilKommt) : t < d.t ? F.war : F.kommt;
    x.fillRect(px(t), mitte - v, 3, v * 2);
  }
  // Wo es ein Video gibt
  x.fillStyle = F.video;
  for (const v of d.videos) { const a = Math.max(-4, px(v.start)), b = Math.min(w + 4, px(M.videoEnde(v))); if (b > a) x.fillRect(a, h - unten - 1, b - a, 3); }
  for (const { s, k } of reihen) if (s.bis > links && s.von < rechts) band(x, px(s.von), k * 16, px(s.bis) - px(s.von), th, s.name, !!teil && teil.id === s.id);
  // Aufstellungen: Strich und Name; der Name endet vor der nächsten
  x.font = `700 15px ${SCHRIFT}`; x.textBaseline = "middle"; x.textAlign = "left";
  liste.forEach((a, i) => {
    const p = px(a.zeit), ende = liste[i + 1] ? px(liste[i + 1].zeit) : p + 400;
    if (ende < 0 || p > w) return;
    x.fillStyle = F.hell; x.fillRect(p, oben, 2, h - oben);
    x.save(); x.beginPath(); x.rect(p, h - unten, Math.max(0, ende - p - 4), unten); x.clip();
    // Der Name der laufenden Aufstellung bleibt links stehen, bis die nächste ihn hinausschiebt
    const text = `${i + 1}  ${M.aufstellungName(d.tanz, a)}`;
    x.fillText(text, Math.max(p + 6, Math.min(6, ende - 10 - x.measureText(text).width)), h - unten / 2 + 1);
    x.restore();
  });
  // Startpunkt (Fähnchen) und der feste Strich für „jetzt“
  const ps = px(d.start);
  x.fillStyle = F.start; x.fillRect(ps - 1.5, 0, 3, h);
  x.beginPath(); x.moveTo(ps, oben); x.lineTo(ps + 13, oben + 7); x.lineTo(ps, oben + 14); x.fill();
  jetztStrich(x, w / 2, h);
  if (d.wartet) {
    const text = "Wellenform kommt gleich"; x.font = `600 15px ${SCHRIFT}`;
    const b = x.measureText(text).width + 12;
    x.fillStyle = "rgba(26,29,34,0.85)"; x.fillRect(w - b - 6, mitte - 11, b, 22);
    x.fillStyle = F.kommt; x.fillText(text, w - b, mitte + 1);
  }
}

export function ueberblickMalen(c, d) {
  const [x, w, h] = flaeche(c);
  if (!w || !h) return;
  const px = (s) => (s / d.dauer) * w, reihen = bahnen(d.teile), zwei = reihen.some((r) => r.k), teil = d.teile.find((s) => s.id === d.teilId) || null;
  const th = zwei ? 4 : 7, oben = (th + 1) * (zwei ? 2 : 1) + 1, mitte = (oben + h - 3) / 2, amp = (h - 3 - oben) / 2 - 1;
  // lange Marken so weit auseinander, dass die Uhrzeiten nebeneinander passen
  const grob = [10, 20, 30, 60, 120, 300].find((s) => px(s) >= 44) || 600;
  if (d.marken) marken(x, d, px, 0, d.dauer, oben, h - 4, grob / 2, grob, Math.min(14, h - 4 - oben));
  else for (let i = 0; i * 3 < w; i++) {
    const t = ((i * 3) / w) * d.dauer, v = Math.max(0.75, laut(d.spitzen, t, t + (3 / w) * d.dauer) * amp), im = teil && t >= teil.von && t < teil.bis;
    x.fillStyle = im ? (t < d.t ? F.teilWar : F.teilKommt) : t < d.t ? F.war : F.kommt;
    x.fillRect(i * 3, mitte - v, 2, v * 2);
  }
  for (const { s, k } of reihen) band(x, px(s.von), k * (th + 1), px(s.bis) - px(s.von), th, "", !!teil && teil.id === s.id);
  x.fillStyle = F.video;
  for (const v of d.videos) x.fillRect(px(v.start), h - 3, Math.max(2, px(M.videoEnde(v)) - px(v.start)), 3);
  x.fillStyle = F.start; x.fillRect(px(d.start) - 1.5, 0, 3, h);
  jetztStrich(x, px(Math.max(0, d.t)), h);
}

// Beim Loslassen auf den Anfang eines Teils oder eine Aufstellung einrasten, wenn sie nah genug liegt (Sekunden)
export function einrasten(tanz, t, nah) {
  let beste = t, abstand = nah;
  for (const x of [0, ...tanz.aufstellungen.map((a) => a.zeit), ...(tanz.sequenzen || []).map((s) => s.von)]) {
    if (Math.abs(x - t) < abstand) { abstand = Math.abs(x - t); beste = x; }
  }
  return beste;
}

// Ziehen am Laufband (wie an einer Platte) oder im Überblick (springt unter den Finger).
// h = { bereit(), stelle(), dauer(), tanz(), beginn(), zieht(t), fertig(t), abbruch() }; ein Tippen ist ein Ziehen ohne Weg.
export function ziehbar(el, art, h) {
  let finger = null, x0 = 0, t0 = 0, bewegt = false, t = 0;
  const im = (x) => { const r = el.getBoundingClientRect(); return M.klemme((x - r.left) / r.width, 0, 1) * h.dauer(); };
  el.addEventListener("pointerdown", (e) => {
    if (finger !== null || !h.bereit() || e.button > 0) return;
    finger = e.pointerId; x0 = e.clientX; t0 = t = Math.max(0, h.stelle()); bewegt = false;
    try { el.setPointerCapture(finger); } catch (err) { /* egal */ }
    if (art === "ueberblick") { h.beginn(); h.zieht(t = im(e.clientX)); }
  });
  el.addEventListener("pointermove", (e) => {
    if (e.pointerId !== finger) return;
    if (art === "ueberblick") { h.zieht(t = im(e.clientX)); return; }
    const weg = e.clientX - x0;
    if (!bewegt && Math.abs(weg) < 6) return;
    if (!bewegt) { bewegt = true; h.beginn(); }
    h.zieht(t = M.klemme(t0 - weg * SEK_JE_PX, 0, h.dauer()));
  });
  el.addEventListener("pointerup", (e) => {
    if (e.pointerId !== finger) return;
    finger = null;
    if (art === "ueberblick") { h.fertig(einrasten(h.tanz(), t, (6 / el.clientWidth) * h.dauer())); return; }
    if (!bewegt) { // Tippen: an diese Stelle springen
      const r = el.getBoundingClientRect();
      h.beginn();
      t = M.klemme(t0 + (e.clientX - r.left - r.width / 2) * SEK_JE_PX, 0, h.dauer());
    }
    h.fertig(einrasten(h.tanz(), t, (bewegt ? 9 : 20) * SEK_JE_PX));
  });
  el.addEventListener("pointercancel", (e) => { if (e.pointerId === finger) { finger = null; h.abbruch(); } });
}
