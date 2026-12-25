// Ruhige Uhr für die Anzeige zur laufenden Musik (Nutzer 22.12.2026: „Nach jedem Start der Musik ruckelt die Musikkurve“).
// Reine Rechnung ohne DOM, in Node testbar.
// audio.currentTime taugt nicht direkt: Es springt in Stufen, und nach dem Start meldet der Browser „läuft“, bevor der Ton
// kommt (am Handy einige Zehntel). Deshalb: stehen bleiben, bis sich die Musik wirklich bewegt, dann gleichmäßig
// mitrechnen und Abweichungen über das Tempo der Anzeige ausgleichen. Zurück geht es nie, gesprungen wird nur ab SPRUNG.
const SPRUNG = 0.6;       // Sekunden: so weit daneben ist es eine neue Stelle
const AUSGLEICH = 0.4;    // Sekunden, in denen eine Abweichung etwa ausgeglichen ist …
const HOECHSTENS = 0.25;  // … aber die Anzeige läuft dabei höchstens um diesen Anteil schneller oder langsamer
const HAENGT = 400;       // ms ohne neue Zeit: Die Musik stockt, die Anzeige wartet

export function neueUhr() {
  let t = null, uhr = 0, ct0 = 0, ctVorher = 0, geaendert = 0, laeuft = false, rest = 0;
  return {
    // Musik neu gestartet, gesprungen oder angehalten
    neu() { t = null; },
    // Bewegt sich die Musik schon?
    laeuft: () => t !== null && laeuft,
    // Stelle ohne Weiterrechnen; ct = audio.currentTime
    stelle(ct) { return t === null ? ct : t; },
    // einmal je Bild; jetzt in ms (Zeitstempel des Bildes), tempo = Abspieltempo
    weiter(ct, jetzt, tempo = 1) {
      if (t === null) { t = ct0 = ctVorher = ct; uhr = geaendert = jetzt; laeuft = false; rest = 0; return t; }
      const dt = Math.max(0, jetzt - uhr) / 1000;
      uhr = Math.max(uhr, jetzt);
      if (!laeuft) {
        if (Math.abs(ct - ct0) < 0.001) return t;
        laeuft = true;
      }
      const steht = jetzt - geaendert > HAENGT && ct === ctVorher;
      if (!steht) t += dt * tempo;
      if (ct !== ctVorher) { ctVorher = ct; geaendert = jetzt; rest = ct - t; } // nur frische Werte zählen, Stufen nicht
      if (Math.abs(rest) > SPRUNG) { t = ct; rest = 0; return t; }
      const grenze = HOECHSTENS * dt * tempo, schritt = Math.max(-grenze, Math.min(grenze, rest * Math.min(1, dt / AUSGLEICH)));
      if (!steht) { t += schritt; rest -= schritt; }
      return t;
    },
  };
}
