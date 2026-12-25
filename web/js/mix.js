// Lieder zu einer Musikdatei zusammensetzen (WAV, 44,1 kHz, stereo). Harte Übergänge (Nutzer 22.12.2026); nur 4 ms Ein-
// und Ausblenden an den Schnitten, damit es nicht knackt. Immer nur ein Lied ist entpackt, sonst reicht am Handy der
// Speicher nicht (ein Lied von 4 Minuten braucht entpackt gut 80 MB).
export const RATE = 44100;
const BLENDE = Math.round(0.004 * RATE);

async function entpacken(blob) {
  const ctx = new OfflineAudioContext(2, 1, RATE), daten = await blob.arrayBuffer();
  return new Promise((ok, nein) => {
    const fehler = (e) => nein(e || new Error("Das Lied ließ sich nicht lesen."));
    const r = ctx.decodeAudioData(daten, ok, fehler); // ältere Safari-Versionen kennen nur die Rückruf-Form
    if (r && r.catch) r.catch(fehler);
  });
}

export function wavKopf(bytes) {
  const v = new DataView(new ArrayBuffer(44)), text = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  text(0, "RIFF"); v.setUint32(4, 36 + bytes, true); text(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true); text(36, "data"); v.setUint32(40, bytes, true);
  return v.buffer;
}

// Ausschnitt als 16-Bit-Werte (links, rechts, links …). kanaele = [Float32Array, Float32Array]
export function ausschnitt(kanaele, von, anzahl) {
  const aus = new Int16Array(anzahl * 2), [l, r] = [kanaele[0], kanaele[1] || kanaele[0]];
  for (let i = 0; i < anzahl; i++) {
    const g = Math.min(1, (i + 1) / BLENDE, (anzahl - i) / BLENDE) * 32767, j = von + i;
    aus[2 * i] = Math.max(-1, Math.min(1, l[j] || 0)) * g;
    aus[2 * i + 1] = Math.max(-1, Math.min(1, r[j] || 0)) * g;
  }
  return aus;
}

// holen(datei) → Blob|null. Ergebnis: { blob, dauer, fehlen: [Namen] }; ein nicht lesbares Lied bleibt still, damit
// alle Zeiten stimmen. fortschritt(nr, von)
export async function zusammensetzen(stuecke, holen, fortschritt = () => {}) {
  const teile = [], fehlen = [];
  let offen = null, buffer = null, proben = 0;
  for (const [i, s] of stuecke.entries()) {
    fortschritt(i + 1, stuecke.length);
    if (offen !== s.datei || !buffer) {
      buffer = null; offen = s.datei; // das vorige Lied erst freigeben
      try { const b = await holen(s.datei); if (b) buffer = await entpacken(b); } catch (e) { /* unten gemeldet */ }
      if (!buffer) fehlen.push(s.name);
    }
    const von = Math.round(s.von * RATE), anzahl = Math.round(s.bis * RATE) - von;
    const werte = buffer ? ausschnitt([buffer.getChannelData(0), buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : null], von, anzahl) : new Int16Array(anzahl * 2);
    teile.push(new Blob([werte])); // als Blob darf der Browser es auslagern
    proben += anzahl;
  }
  return { blob: new Blob([wavKopf(proben * 4), ...teile], { type: "audio/wav" }), dauer: proben / RATE, fehlen };
}
