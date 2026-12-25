// Zeichnet die Tanzfläche mit Rand (Publikum, Elferrat, Wartebereiche), Personen, Wegen, Figuren und Warnungen.
import { SEITEN_ARTEN, BESCHRIFTUNG, aufBuehne, weg, uebergang, hell, sortierteAufstellungen, aufstellungName, warteZonen, randMeter } from "./modell.js";

export const RADIUS = 0.3; // Meter
const MIN_RADIUS_PX = 11;  // auf kleinen Bildschirmen bleiben Kürzel lesbar
export const GROESSEN = { klein: 1, mittel: 1.4, gross: 1.9 };
export const radiusPx = (ab) => Math.max(RADIUS * ab.s, MIN_RADIUS_PX) * (ab.groesse || 1);

export const FARBE = {
  boden: "#2b3038", rand: "#22262c", publikum: "#2a3440", elferrat: "#3d3346", warten: "#363b44",
  linie: "#59616d", linieHell: "#8a93a0", kreide: "#c9cfd6",
  rot: "#c8202b", text: "#eef1f4", auswahl: "#ffffff", fehlt: "#8a93a0",
};

// Umrechnung Meter ↔ Bildpunkte. vonHinten: um 180° gedreht (Sicht des Elferrats und der Tänzer), vorne ist oben.
// frei: unten freigehaltene Höhe (px), z. B. für die Beschriftung der kleinen Kachel
export function abbildung(tanz, w, h, vonHinten = false, frei = 0) {
  h = Math.max(1, h - frei);
  const { breite: B, tiefe: T } = tanz.buehne;
  const rand = randMeter(tanz);
  const pad = 4;
  const gesamtB = B + rand.links + rand.rechts;
  const gesamtH = T + rand.vorne + rand.hinten;
  const s = Math.max(0.5, Math.min((w - 2 * pad) / gesamtB, (h - 2 * pad) / gesamtH));
  // Mitte des sichtbaren Ausschnitts (Meter)
  const mx = (B + rand.rechts - rand.links) / 2, my = (T + rand.hinten - rand.vorne) / 2;
  const cx = w / 2, cy = h / 2;
  const r = vonHinten ? -1 : 1;
  return {
    s, tanzerSicht: vonHinten, rand,
    zuPx: (x, y) => ({ px: cx + r * (x - mx) * s, py: cy + r * (my - y) * s }),
    zuMeter: (px, py) => ({ x: mx + (r * (px - cx)) / s, y: my - (r * (py - cy)) / s }),
  };
}


function rechteck(ctx, ab, x0, y0, x1, y1) {
  const a = ab.zuPx(x0, y0), b = ab.zuPx(x1, y1);
  return [Math.min(a.px, b.px), Math.min(a.py, b.py), Math.abs(b.px - a.px), Math.abs(b.py - a.py)];
}

function schraffur(ctx, r) {
  ctx.save();
  ctx.beginPath(); ctx.rect(...r); ctx.clip();
  ctx.strokeStyle = "rgba(255,255,255,0.07)";
  ctx.lineWidth = 1;
  for (let d = -r[3]; d < r[2]; d += 9) {
    ctx.beginPath(); ctx.moveTo(r[0] + d, r[1]); ctx.lineTo(r[0] + d + r[3], r[1] + r[3]); ctx.stroke();
  }
  ctx.restore();
}

// Text an einer Seite, an der Seite entlang ausgerichtet und von innen lesbar
function seitenText(ctx, ab, x, y, text, seite, groesse, farbe) {
  const p = ab.zuPx(x, y);
  ctx.save();
  ctx.translate(p.px, p.py);
  let w = 0;
  if (seite === "links" || seite === "rechts") {
    const linksAufBild = (seite === "links") !== ab.tanzerSicht;
    w = linksAufBild ? -Math.PI / 2 : Math.PI / 2;
  }
  ctx.rotate(w);
  ctx.font = `700 ${groesse}px "Barlow Condensed", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = farbe;
  ctx.fillText(text, 0, 0);
  ctx.restore();
}

function boden(ctx, tanz, ab) {
  const { breite: B, tiefe: T, seiten } = tanz.buehne;
  const R = ab.rand;
  // Rand und Seitenstreifen
  ctx.fillStyle = FARBE.rand;
  ctx.fillRect(...rechteck(ctx, ab, -R.links, -R.vorne, B + R.rechts, T + R.hinten));
  const streifen = { vorne: [0, -R.vorne, B, 0], hinten: [0, T, B, T + R.hinten], links: [-R.links, 0, 0, T], rechts: [B, 0, B + R.rechts, T] };
  for (const seite of ["vorne", "hinten", "links", "rechts"]) {
    const art = seiten[seite];
    if (art === "publikum" || art === "elferrat") {
      ctx.fillStyle = FARBE[art];
      ctx.fillRect(...rechteck(ctx, ab, ...streifen[seite]));
    }
  }
  // Wartebereiche
  for (const z of warteZonen(tanz)) {
    const r = rechteck(ctx, ab, z.x0, z.y0, z.x1, z.y1);
    ctx.fillStyle = FARBE.warten;
    ctx.fillRect(...r);
    if (!ab.kompakt) schraffur(ctx, r);
  }
  // Tanzfläche
  ctx.fillStyle = FARBE.boden;
  ctx.fillRect(...rechteck(ctx, ab, 0, 0, B, T));
  if (ab.kompakt) { // kleine Vorschau: nur Flächen und die vordere Kante
    ctx.strokeStyle = "rgba(201,207,214,0.45)";
    ctx.lineWidth = 1;
    ctx.strokeRect(...rechteck(ctx, ab, 0, 0, B, T));
    const a = ab.zuPx(0, 0), b = ab.zuPx(B, 0);
    ctx.strokeStyle = FARBE.kreide; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(a.px, a.py); ctx.lineTo(b.px, b.py); ctx.stroke();
    return;
  }
  ctx.lineWidth = 1;
  ctx.strokeStyle = "rgba(255,255,255,0.07)";
  for (let dx = 0; dx <= B / 2; dx += 1) {
    for (const x of dx === 0 ? [B / 2] : [B / 2 - dx, B / 2 + dx]) {
      const a = ab.zuPx(x, 0), b = ab.zuPx(x, T);
      ctx.beginPath(); ctx.moveTo(a.px, a.py); ctx.lineTo(b.px, b.py); ctx.stroke();
    }
  }
  for (let dy = 0; dy <= T / 2; dy += 1) {
    for (const y of dy === 0 ? [T / 2] : [T / 2 - dy, T / 2 + dy]) {
      if (y <= 0 || y >= T) continue;
      const a = ab.zuPx(0, y), b = ab.zuPx(B, y);
      ctx.beginPath(); ctx.moveTo(a.px, a.py); ctx.lineTo(b.px, b.py); ctx.stroke();
    }
  }
  // Mittellinien
  ctx.setLineDash([6, 6]);
  ctx.strokeStyle = FARBE.linie;
  for (const [a, b] of [[ab.zuPx(B / 2, 0), ab.zuPx(B / 2, T)], [ab.zuPx(0, T / 2), ab.zuPx(B, T / 2)]]) {
    ctx.beginPath(); ctx.moveTo(a.px, a.py); ctx.lineTo(b.px, b.py); ctx.stroke();
  }
  ctx.setLineDash([]);
  // Kanten: vorne kräftig, Wände als dicke Linie
  ctx.strokeStyle = "rgba(201,207,214,0.45)";
  ctx.lineWidth = 1;
  ctx.strokeRect(...rechteck(ctx, ab, 0, 0, B, T));
  const kanten = { vorne: [[0, 0], [B, 0]], hinten: [[0, T], [B, T]], links: [[0, 0], [0, T]], rechts: [[B, 0], [B, T]] };
  for (const [seite, [[x0, y0], [x1, y1]]] of Object.entries(kanten)) {
    const art = seiten[seite];
    if (seite !== "vorne" && art !== "wand") continue;
    const a = ab.zuPx(x0, y0), b = ab.zuPx(x1, y1);
    ctx.strokeStyle = art === "wand" ? FARBE.linieHell : FARBE.kreide;
    ctx.lineWidth = art === "wand" ? 4 : 2;
    ctx.beginPath(); ctx.moveTo(a.px, a.py); ctx.lineTo(b.px, b.py); ctx.stroke();
  }

  // Meterzahlen an der vorderen Kante, von der Mitte aus
  const gross = Math.max(10, Math.min(15, ab.s * 0.3));
  ctx.font = `600 ${gross}px "Barlow Condensed", sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (let dx = 0; dx <= B / 2 + 1e-6; dx += 1) {
    for (const x of dx === 0 ? [B / 2] : [B / 2 - dx, B / 2 + dx]) {
      const kante = ab.zuPx(x, 0), text = ab.zuPx(x, -0.3);
      ctx.fillStyle = dx === 0 ? FARBE.auswahl : FARBE.linieHell;
      ctx.fillRect(kante.px - 1, kante.py - 4, 2, 8);
      ctx.fillText(String(dx), text.px, text.py);
    }
  }
  // Beschriftung der Seiten außen, Wartebereiche innen
  const schrift = Math.max(11, Math.min(18, ab.s * 0.42));
  const aussen = { vorne: [B / 2, -R.vorne + BESCHRIFTUNG / 2], hinten: [B / 2, T + R.hinten - BESCHRIFTUNG / 2],
    links: [-R.links + BESCHRIFTUNG / 2, T / 2], rechts: [B + R.rechts - BESCHRIFTUNG / 2, T / 2] };
  for (const seite of ["vorne", "hinten", "links", "rechts"]) {
    const art = seiten[seite];
    if (art === "frei") continue;
    const text = SEITEN_ARTEN[art] + (seite === "vorne" ? " (vorne)" : "");
    seitenText(ctx, ab, ...aussen[seite], text, seite, schrift, art === "elferrat" ? "#d9c2ec" : FARBE.linieHell);
  }
  for (const z of warteZonen(tanz)) {
    const seite = z.name.includes("links") ? "links" : z.name.includes("rechts") ? "rechts" : z.name;
    const cx = (z.x0 + z.x1) / 2, cy = (z.y0 + z.y1) / 2;
    const eck = z.name.includes("-");
    seitenText(ctx, ab, cx, eck ? z.y0 + 0.3 : cy + (seite === "links" || seite === "rechts" ? 0 : 0.75), "Warten",
      eck ? "vorne" : seite, Math.max(10, schrift * 0.8), "rgba(238,241,244,0.4)");
  }
}

function pfeilspitze(ctx, von, nach, groesse) {
  const w = Math.atan2(nach.py - von.py, nach.px - von.px);
  ctx.beginPath();
  ctx.moveTo(nach.px, nach.py);
  ctx.lineTo(nach.px - groesse * Math.cos(w - 0.45), nach.py - groesse * Math.sin(w - 0.45));
  ctx.lineTo(nach.px - groesse * Math.cos(w + 0.45), nach.py - groesse * Math.sin(w + 0.45));
  ctx.closePath();
  ctx.fill();
}

function wegZeichnen(ctx, tanz, ab, a, person, { stark = false } = {}) {
  const punkte = weg(tanz, a, person.id).map((p) => ab.zuPx(p.x, p.y));
  if (punkte.length < 2) return;
  const laenge = punkte.slice(1).reduce((s, p, i) => s + Math.hypot(p.px - punkte[i].px, p.py - punkte[i].py), 0);
  if (laenge < 2) return;
  ctx.save();
  ctx.strokeStyle = person.farbe;
  ctx.fillStyle = person.farbe;
  ctx.globalAlpha = stark ? 0.95 : 0.55;
  ctx.lineWidth = stark ? 3 : 1.6;
  ctx.setLineDash(stark ? [] : [5, 4]);
  ctx.beginPath();
  punkte.forEach((p, i) => (i ? ctx.lineTo(p.px, p.py) : ctx.moveTo(p.px, p.py)));
  ctx.stroke();
  ctx.setLineDash([]);
  const n = punkte.length;
  pfeilspitze(ctx, punkte[n - 2], punkte[n - 1], stark ? 11 : 8);
  ctx.restore();
}

// Der eigene Platz: weißer Ring, außen ein roter (Vereinsfarben); weiß trägt auf dem dunklen Boden, rot hebt ihn ab
function eigenerRing(ctx, px, py, r, breite) {
  ctx.lineWidth = breite;
  for (const [farbe, abstand] of [["#ffffff", 0], [FARBE.rot, breite]]) {
    ctx.strokeStyle = farbe;
    ctx.beginPath(); ctx.arc(px, py, r + abstand, 0, Math.PI * 2); ctx.stroke();
  }
}

// Gestrichelter Ring am nächsten Platz der hervorgehobenen Person („da muss ich hin“)
function zielRing(ctx, tanz, ab, a, person) {
  const punkte = weg(tanz, a, person.id), zu = punkte[punkte.length - 1];
  if (punkte.length < 2 || Math.hypot(zu.x - punkte[0].x, zu.y - punkte[0].y) < 0.05) return;
  const { px, py } = ab.zuPx(zu.x, zu.y);
  ctx.save();
  ctx.setLineDash(ab.kompakt ? [3, 3] : [6, 4]);
  eigenerRing(ctx, px, py, ab.kompakt ? 9 : radiusPx(ab) * 1.15 + 3.5, ab.kompakt ? 2 : 3);
  ctx.restore();
}

// Graue Fassung eines Porträtfotos (für „fehlt“ in der Probe), einmal je Bild berechnet.
// Bewusst Bildpunkt für Bildpunkt statt ctx.filter oder Mischmodus: beides verhält sich in Safari nicht verlässlich.
const grauFotos = new WeakMap();
function grauFoto(foto) {
  if (grauFotos.has(foto)) return grauFotos.get(foto);
  let c = null;
  try {
    const f = Math.min(1, 240 / Math.max(foto.naturalWidth, foto.naturalHeight));
    c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(foto.naturalWidth * f));
    c.height = Math.max(1, Math.round(foto.naturalHeight * f));
    const g = c.getContext("2d");
    g.drawImage(foto, 0, 0, c.width, c.height);
    const bild = g.getImageData(0, 0, c.width, c.height);
    const d = bild.data;
    for (let i = 0; i < d.length; i += 4) {
      const y = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      d[i] = d[i + 1] = d[i + 2] = y;
    }
    g.putImageData(bild, 0, 0);
  } catch (e) { c = null; /* Bild nicht lesbar: unten grau überdecken */ }
  grauFotos.set(foto, c);
  return c;
}

function personZeichnen(ctx, ab, person, st, { ausgewaehlt, gedimmt, hervor, foto, geist, fehlt }) {
  const { px, py } = ab.zuPx(st.x, st.y);
  if (ab.kompakt) { punktZeichnen(ctx, ab, person, px, py, { gedimmt, hervor, geist, fehlt }); return; }
  const r = radiusPx(ab) * (hervor ? 1.15 : 1);
  ctx.save();
  // Probe: Wer fehlt, wird grau gezeichnet; ein Porträtfoto bleibt (in Graustufen)
  const farbe = fehlt ? FARBE.fehlt : person.farbe;
  ctx.globalAlpha = geist ? 0.35 : gedimmt ? 0.22 : fehlt ? 0.6 : 1;
  if (geist) {
    ctx.strokeStyle = person.farbe;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.arc(px, py, r * 0.9, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    return;
  }
  // Kreis ohne Blickrichtung (Neuplanung F8)
  ctx.fillStyle = farbe;
  ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill();
  if (foto && foto.complete && foto.naturalWidth) {
    ctx.save();
    ctx.beginPath(); ctx.arc(px, py, Math.max(1, r - 2.5), 0, Math.PI * 2); ctx.clip();
    const grau = fehlt ? grauFoto(foto) : null;
    ctx.drawImage(grau || foto, px - r, py - r, 2 * r, 2 * r);
    if (fehlt && !grau) { ctx.fillStyle = "rgba(138, 147, 160, 0.7)"; ctx.fillRect(px - r, py - r, 2 * r, 2 * r); }
    ctx.restore();
  } else {
    ctx.fillStyle = hell(farbe) ? "#1d232b" : "#ffffff";
    ctx.font = `700 ${Math.max(9, r * 0.95)}px "Barlow Condensed", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(person.kuerzel || "?", px, py + 0.5);
  }
  if (hervor && !ausgewaehlt) eigenerRing(ctx, px, py, r + 3.5, 3);
  if (ausgewaehlt) {
    ctx.strokeStyle = FARBE.auswahl;
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(px, py, r + 3.5, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();
}

// Kleine Vorschau: Person als Farbpunkt ohne Kürzel (so groß wie im Maßstab, mindestens gut sichtbar);
// die eigene Person (Üben) größer mit weißem und rotem Ring, wer fehlt grau
function punktZeichnen(ctx, ab, person, px, py, { gedimmt, hervor, geist, fehlt }) {
  if (geist) return;
  const r = Math.max(4.5, Math.min(7, RADIUS * ab.s)) * (hervor ? 1.4 : 1);
  ctx.save();
  ctx.globalAlpha = gedimmt ? 0.45 : fehlt ? 0.6 : 1;
  ctx.fillStyle = fehlt ? FARBE.fehlt : person.farbe;
  ctx.beginPath(); ctx.arc(px, py, r, 0, Math.PI * 2); ctx.fill();
  ctx.lineWidth = 1; ctx.strokeStyle = "rgba(0,0,0,0.55)"; ctx.stroke();
  if (hervor) { ctx.globalAlpha = 1; eigenerRing(ctx, px, py, r + 1.5, 2); }
  ctx.restore();
}

// optionen: { tanz, stellung, w, h, tanzerSicht, bearbeiten: Aufstellung|null, auswahl: Set, hervor: id|null,
//             fotos: Map, zielAufstellung: Aufstellung|null (Übergang, in den gerade gelaufen wird) }
export function zeichnen(ctx, o) {
  const { tanz, w, h } = o;
  const ab = abbildung(tanz, w, h, o.tanzerSicht, o.kompakt ? 24 : 0);
  ab.groesse = o.groesse || 1;
  ab.kompakt = !!o.kompakt;
  ctx.clearRect(0, 0, w, h);
  if (w < 40 || h < 40) return ab; // noch nicht ausgelegt
  boden(ctx, tanz, ab);

  const personen = tanz.personen;
  const liste = sortierteAufstellungen(tanz);

  // Bearbeiten: vorige Plätze als Geister und Wege in diese Aufstellung hinein
  if (o.bearbeiten) {
    const u = uebergang(tanz, o.bearbeiten);
    if (u.vorher) {
      for (const p of personen) {
        const alt = u.vorher.plaetze[p.id];
        const neu = o.bearbeiten.plaetze[p.id];
        if (alt && neu && Math.hypot(alt.x - neu.x, alt.y - neu.y) > 0.05) {
          personZeichnen(ctx, ab, p, alt, { geist: true });
        }
      }
      for (const p of personen) {
        const gewaehlt = o.auswahl.has(p.id);
        if (!o.hervor || o.hervor === p.id) {
          wegZeichnen(ctx, tanz, ab, o.bearbeiten, p, { stark: gewaehlt });
        }
      }
    }
  } else {
    // Üben: Weg der hervorgehobenen Person durch den aktuellen und den nächsten Übergang
    if (o.hervor) {
      const p = personen.find((q) => q.id === o.hervor);
      if (p && o.zielAufstellung) {
        wegZeichnen(ctx, tanz, ab, o.zielAufstellung, p, { stark: true });
        zielRing(ctx, tanz, ab, o.zielAufstellung, p);
        const k = liste.indexOf(o.zielAufstellung);
        if (liste[k + 1]) wegZeichnen(ctx, tanz, ab, liste[k + 1], p, {});
      }
    }
  }

  // Personen: hervorgehobene zuletzt (oben)
  const reihenfolge = [...personen].sort((a, b) => (a.id === o.hervor) - (b.id === o.hervor) || o.auswahl.has(a.id) - o.auswahl.has(b.id));
  for (const p of reihenfolge) {
    const st = o.stellung[p.id];
    if (!st) continue;
    personZeichnen(ctx, ab, p, st, {
      ausgewaehlt: o.auswahl.has(p.id),
      gedimmt: !!o.hervor && o.hervor !== p.id,
      hervor: o.hervor === p.id,
      foto: o.fotos.get(p.id),
      fehlt: !!o.fehlen && o.fehlen.has(p.id),
    });
  }
  return ab;
}

// Treffer: Person unter dem Zeiger (in Bildpunkten). Ergebnis: id oder null.
// Liegen zwei fast übereinander, gewinnt die nicht ausgewählte: so kommt man an die untere heran.
export function personBei(tanz, ab, stellung, px, py, mindestPx = 22, auswahl = new Set()) {
  let beste = null, besterWert = Infinity;
  for (const p of tanz.personen) {
    const st = stellung[p.id];
    if (!st) continue;
    const q = ab.zuPx(st.x, st.y);
    const d = Math.hypot(q.px - px, q.py - py);
    const grenze = Math.max(radiusPx(ab) * 1.2, mindestPx);
    const wert = d + (auswahl.has(p.id) ? 4 : 0);
    if (d < grenze && wert < besterWert) { beste = p.id; besterWert = wert; }
  }
  return beste;
}

// Auswahl „Kopie einer Aufstellung“: je Aufstellung Foto oder kleiner Plan, Name und Stelle. attr = Attribute je Knopf
export function aufstellungsWahlHtml(tanz, vonHinten, attr, zeit) {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`), { breite: W, tiefe: T } = tanz.buehne;
  const plan = (a) => `<svg viewBox="-0.2 -0.2 ${W + 0.4} ${T + 0.4}" aria-hidden="true"><rect width="${W}" height="${T}" rx="0.15"/>${tanz.personen.map((p) => {
    const s = a.plaetze[p.id];
    return s && aufBuehne(tanz, s) ? `<circle cx="${vonHinten ? W - s.x : s.x}" cy="${vonHinten ? s.y : T - s.y}" r="${Math.max(W, T) / 24}" fill="${esc(p.farbe)}"/>` : "";
  }).join("")}</svg>`;
  return `<div class="auf-wahl">${sortierteAufstellungen(tanz).map((a) => `<button type="button" ${attr} data-id="${esc(a.id)}">
    <span class="auf-bild">${a.foto ? `<img src="${esc(a.foto.bild)}" alt="">` : plan(a)}</span>
    <b>${esc(aufstellungName(tanz, a))}</b><small>${zeit(a.zeit)}</small></button>`).join("")}</div>`;
}

export { aufBuehne };
