// Zeitleiste: oben die Spur der Teile (Klebeband, ziehen legt einen an), Wellenform, Übergänge, Aufstellungsmarken
// (wie Klebeband), Abspielkopf, Schleife.
import { sortierteAufstellungen, sortierteTeile, uebergang, formatZeit } from "./modell.js";

const F = {
  grund: "#ffffff", welle: "#c3cad3", welleGespielt: "#8f99a6", spur: "#eef1f4", spurText: "#7a8491",
  uebergang: "rgba(200,32,43,0.10)", marke: "#5b6573", markeAktiv: "#c8202b",
  kopf: "#1d232b", schleife: "rgba(46,196,230,0.14)", schleifeRand: "#2ec4e6",
  teil: "#ffffff", teilText: "#1d232b", teilRand: "#7a8491", gewaehlt: "#c8202b",
  neu: "rgba(46,196,230,0.35)", neuRand: "#1495b5",
};

export const MARKE_H = 18;  // Band für Aufstellungsmarken unten
export const TEIL_H = 20;   // je Bahn für Teile, ganz oben
export const RAND_PX = 6;   // so nah am Rand eines Teils lässt er sich ziehen

// Teile auf Bahnen verteilen (überlappende untereinander): höchstens 3 Bahnen (unter 120 px Höhe 2); ab 60 px Höhe
// ist immer mindestens eine Bahn da, damit man dort einen neuen Teil ziehen kann.
export function teilBahnen(tanz, h) {
  if (h < 60) return { liste: [], hoehe: 0 };
  const max = h >= 120 ? 3 : 2;
  const enden = [];
  const liste = sortierteTeile(tanz).map((s) => {
    let bahn = enden.findIndex((e) => e <= s.von + 1e-6);
    if (bahn < 0) bahn = enden.length < max ? enden.length : enden.indexOf(Math.min(...enden));
    enden[bahn] = Math.max(enden[bahn] || 0, s.bis);
    return { s, bahn };
  });
  return { liste, hoehe: Math.max(1, enden.length) * TEIL_H };
}

// Teil unter dem Zeiger in der Spur der Teile: { s, rand } mit rand "von"/"bis", wenn der Zeiger an einem Rand ist.
// Ohne Treffer: null. Ränder haben Vorrang (auch knapp außerhalb), damit kurze Teile greifbar bleiben.
export function teilBei(tanz, v, px, py, h) {
  const { liste } = teilBahnen(tanz, h);
  let treffer = null;
  for (const { s, bahn } of liste) {
    const y0 = bahn * TEIL_H;
    if (py < y0 || py >= y0 + TEIL_H) continue;
    const x0 = v.zuPx(s.von), x1 = v.zuPx(s.bis);
    if (Math.abs(px - x0) <= RAND_PX) return { s, rand: "von" };
    if (Math.abs(px - x1) <= RAND_PX) return { s, rand: "bis" };
    if (px > x0 && px < x1) treffer = { s, rand: null };
  }
  return treffer;
}

// Liegt der Punkt in der Spur der Teile?
export function inTeilSpur(tanz, py, h) {
  return py >= 0 && py < teilBahnen(tanz, h).hoehe;
}

// Wellenform aus AudioBuffer: Spitzenwerte in n Fächern
export function spitzenwerte(buffer, n = 2000) {
  const kanal = buffer.getChannelData(0);
  const zweiter = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null;
  const schritt = Math.max(1, Math.floor(kanal.length / n));
  const werte = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let m = 0;
    const ende = Math.min(kanal.length, (i + 1) * schritt);
    for (let j = i * schritt; j < ende; j += 4) {
      const v = Math.abs(kanal[j]) + (zweiter ? Math.abs(zweiter[j]) : 0);
      if (v > m) m = v;
    }
    werte[i] = zweiter ? m / 2 : m;
  }
  let max = 0.0001;
  for (const v of werte) if (v > max) max = v;
  for (let i = 0; i < n; i++) werte[i] /= max;
  return werte;
}

export function ansicht(von, bis, w) {
  const spanne = Math.max(0.5, bis - von);
  return {
    von, bis,
    zuPx: (t) => ((t - von) / spanne) * w,
    zuZeit: (px) => von + (px / w) * spanne,
  };
}

// o: { tanz, w, h, von, bis, zeit, dauer, spitzen, aktivAufstellung, schleife: {von,bis}|null, teilGewaehlt: id,
//      teilNeu: {von,bis}|null (angefangener Teil), hinweis: Text in der leeren Spur }
export function zeichnen(ctx, o) {
  const { tanz, w, h } = o;
  const v = ansicht(o.von, o.bis, w);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = F.grund;
  ctx.fillRect(0, 0, w, h);
  const teile = teilBahnen(tanz, h);
  if (teile.hoehe) {
    ctx.fillStyle = F.spur;
    ctx.fillRect(0, 0, w, teile.hoehe);
  }

  // Schleife
  if (o.schleife) {
    const x0 = v.zuPx(o.schleife.von), x1 = v.zuPx(o.schleife.bis);
    ctx.fillStyle = F.schleife;
    ctx.fillRect(x0, 0, x1 - x0, h);
    ctx.fillStyle = F.schleifeRand;
    ctx.fillRect(x0, 0, 2, h);
    ctx.fillRect(x1 - 2, 0, 2, h);
  }

  // Teile als Klebeband mit Namen; der gewählte rot
  ctx.font = '700 13px "Barlow Condensed", sans-serif';
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  if (!teile.liste.length && !o.teilNeu && o.hinweis) {
    ctx.fillStyle = F.spurText;
    ctx.fillText(o.hinweis, 8, TEIL_H / 2 + 1);
  }
  for (const { s, bahn } of teile.liste) {
    const x0 = v.zuPx(s.von), x1 = v.zuPx(s.bis);
    if (x1 <= 0 || x0 >= w) continue;
    const y0 = bahn * TEIL_H + 2, hb = TEIL_H - 4;
    const gewaehlt = o.teilGewaehlt === s.id;
    ctx.fillStyle = gewaehlt ? F.gewaehlt : F.teil;
    ctx.fillRect(x0, y0, x1 - x0, hb);
    if (!gewaehlt) { ctx.strokeStyle = F.teilRand; ctx.lineWidth = 1.5; ctx.strokeRect(x0 + 0.75, y0 + 0.75, x1 - x0 - 1.5, hb - 1.5); }
    ctx.save();
    ctx.beginPath(); ctx.rect(Math.max(0, x0), y0, Math.min(w, x1) - Math.max(0, x0), hb); ctx.clip();
    ctx.fillStyle = gewaehlt ? "#ffffff" : F.teilText;
    ctx.fillText(s.name, Math.max(0, x0) + 5, y0 + hb / 2 + 1);
    ctx.restore();
  }
  // Angefangener Teil (Anfang gesetzt oder gerade gezogen)
  if (o.teilNeu) {
    const a = Math.min(o.teilNeu.von, o.teilNeu.bis), b = Math.max(o.teilNeu.von, o.teilNeu.bis);
    const x0 = v.zuPx(a), x1 = Math.max(v.zuPx(b), x0 + 2);
    ctx.fillStyle = F.neu;
    ctx.fillRect(x0, 0, x1 - x0, h);
    ctx.fillStyle = F.neuRand;
    ctx.fillRect(x0 - 1, 0, 2, h);
    ctx.fillRect(x1 - 1, 0, 2, Math.max(teile.hoehe, TEIL_H));
  }
  const oben = Math.max(teile.hoehe, 0);

  // Wellenform
  const mitte = oben + (h - oben - MARKE_H) / 2;
  const hoehe = (h - oben - MARKE_H) / 2 - 3;
  if (o.spitzen && o.dauer > 0) {
    const n = o.spitzen.length;
    for (let x = 0; x < w; x += 2) {
      const t = v.zuZeit(x);
      if (t < 0 || t > o.dauer) continue;
      const i = Math.min(n - 1, Math.floor((t / o.dauer) * n));
      const a = Math.max(1, o.spitzen[i] * hoehe);
      ctx.fillStyle = t <= o.zeit ? F.welleGespielt : F.welle;
      ctx.fillRect(x, mitte - a, 1.5, 2 * a);
    }
  } else {
    ctx.fillStyle = F.welle;
    ctx.fillRect(0, mitte, w, 1);
  }

  // Übergänge und Aufstellungsmarken
  const liste = sortierteAufstellungen(tanz);
  for (const a of liste) {
    const u = uebergang(tanz, a);
    if (u.ende > u.start) {
      const x0 = v.zuPx(u.start), x1 = v.zuPx(u.ende);
      ctx.fillStyle = F.uebergang;
      ctx.fillRect(x0, oben, x1 - x0, h - oben);
    }
  }
  ctx.font = '600 12px "Barlow Condensed", sans-serif';
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  liste.forEach((a, i) => {
    const x = v.zuPx(a.zeit);
    if (x < -60 || x > w + 2) return;
    const aktiv = o.aktivAufstellung === a.id;
    ctx.fillStyle = aktiv ? F.markeAktiv : F.marke;
    ctx.fillRect(x - 1, oben, 2, h - oben);
    // Klebeband-Streifen mit Nummer
    const text = String(i + 1);
    const breite = Math.max(18, ctx.measureText(text).width + 10);
    ctx.save();
    ctx.translate(x, h - MARKE_H / 2);
    ctx.rotate(-0.04);
    ctx.fillRect(-1, -MARKE_H / 2 + 1, breite, MARKE_H - 2);
    ctx.fillStyle = "#ffffff";
    ctx.fillText(text, 4, 1);
    ctx.restore();
  });

  // Abspielkopf
  const xk = v.zuPx(o.zeit);
  ctx.fillStyle = F.kopf;
  ctx.fillRect(xk - 1, 0, 2, h);
  ctx.beginPath();
  ctx.moveTo(xk - 6, 0); ctx.lineTo(xk + 6, 0); ctx.lineTo(xk, 7); ctx.closePath();
  ctx.fill();
  return v;
}

// Aufstellungsmarke unter dem Zeiger (nur unteres Band oder Linie ±6 px)
export function markeBei(tanz, v, px, py, h) {
  let beste = null, besterAbstand = Infinity;
  for (const a of sortierteAufstellungen(tanz)) {
    const x = v.zuPx(a.zeit);
    const imBand = py > h - MARKE_H - 2 && px >= x - 4 && px <= x + 26;
    const d = Math.abs(px - x);
    if ((imBand || d < 7) && d < besterAbstand) { beste = a; besterAbstand = d; }
  }
  return beste;
}

export { formatZeit };
