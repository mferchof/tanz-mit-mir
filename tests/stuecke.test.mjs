import test from "node:test";
import assert from "node:assert/strict";
import * as M from "../web/js/modell.js";
import * as St from "../web/js/stuecke.js";

const stueck = (id, von, bis, mehr = {}) => ({ id, datei: "d-" + id, name: id, von, bis, dauer: 200, lied: true, ...mehr });
// Zwei Lieder: A (10–40 s aus der Datei) liegt bei 0–30, B (0–50) bei 30–80
const ALT = [stueck("A", 10, 40), stueck("B", 0, 50)];
function tanz() {
  const t = M.neuerTanz("Test");
  t.musik = { name: "mix.wav", typ: "audio/wav", dauer: 80 };
  for (const [id, zeit] of [["a1", 0], ["a2", 20], ["a3", 30], ["a4", 60]]) t.aufstellungen.push({ id, name: "", zeit, uebergangSek: 4, plaetze: {}, foto: null });
  t.sequenzen = [{ id: "sA", name: "A", von: 0, bis: 30 }, { id: "sB", name: "B", von: 30, bis: 80 }, { id: "h", name: "Hebung", von: 50, bis: 65 }];
  t.videos = [{ id: "v1", name: "v1", start: 55, dauer: 10, tempo: 1 }, { id: "v2", name: "v2", start: 25, dauer: 30, tempo: 1 }];
  return t;
}
const zeiten = (t) => Object.fromEntries(t.aufstellungen.map((a) => [a.id, a.zeit]));
const teile = (t) => Object.fromEntries(t.sequenzen.map((s) => [s.name, [s.von, s.bis]]));
const starts = (t) => Object.fromEntries(t.videos.map((v) => [v.id, v.start]));

test("Stücke: nichts geändert, nichts verschoben", () => {
  const t = tanz(), v = St.stueckeAnwenden(t, ALT, ALT.map((s) => ({ ...s })));
  assert.ok(!St.etwasVerloren(v));
  assert.deepEqual(zeiten(t), { a1: 0, a2: 20, a3: 30, a4: 60 });
  assert.deepEqual(teile(t), { A: [0, 30], B: [30, 80], Hebung: [50, 65] });
  assert.deepEqual(starts(t), { v1: 55, v2: 25 });
});

test("Stücke tauschen: Aufstellungen, Teile und Videos wandern mit ihrem Lied", () => {
  const t = tanz(), v = St.stueckeAnwenden(t, ALT, [ALT[1], ALT[0]]);
  assert.ok(!St.etwasVerloren(v));
  assert.deepEqual(zeiten(t), { a1: 50, a2: 70, a3: 0, a4: 30 });
  assert.deepEqual(teile(t), { A: [50, 80], B: [0, 50], Hebung: [20, 35] });
  assert.deepEqual(starts(t), { v1: 25, v2: -5 }, "v2 liegt überwiegend in B und folgt B");
});

test("Lied dazwischen: Späteres rückt nach hinten, das neue Lied bekommt einen Teil", () => {
  const t = tanz(), C = stueck("C", 5, 25, { name: "Mitte" });
  St.stueckeAnwenden(t, ALT, [ALT[0], C, ALT[1]]);
  assert.deepEqual(zeiten(t), { a1: 0, a2: 20, a3: 50, a4: 80 });
  assert.deepEqual(teile(t), { A: [0, 30], B: [50, 100], Hebung: [70, 85], Mitte: [30, 50] });
});

test("Lied vorne kürzen: Was wegfällt, wird gemeldet und an den Rand geschoben oder gelöscht", () => {
  const neu = [ALT[0], stueck("B", 25, 50)]; // von B fehlen jetzt die ersten 25 s (alt 30–55)
  const t = tanz(), v = St.stueckeAnwenden(t, ALT, neu);
  assert.deepEqual(v.aufstellungen, [{ id: "a3", name: "Aufstellung 3" }]);
  assert.deepEqual(zeiten(t), { a1: 0, a2: 20, a3: 30, a4: 35 });
  assert.deepEqual(teile(t), { A: [0, 30], B: [30, 55], Hebung: [30, 40] }, "Hebung behält den Rest");
  assert.deepEqual(starts(t), { v1: 30, v2: 25 });
  const t2 = tanz();
  St.stueckeAnwenden(t2, ALT, neu, "weg");
  assert.deepEqual(zeiten(t2), { a1: 0, a2: 20, a4: 35 });
});

test("Lied entfernen: sein eigener Teil geht still mit, alles andere wird gemeldet", () => {
  const t = tanz(), v = St.stueckeAnwenden(t, ALT, [ALT[0]], "weg");
  assert.deepEqual(v.aufstellungen.map((a) => a.id), ["a3", "a4"]);
  assert.deepEqual(v.teile.map((s) => s.name), ["Hebung"]);
  assert.deepEqual(v.videos.map((s) => s.id), ["v1"]);
  assert.deepEqual([zeiten(t), teile(t), starts(t)], [{ a1: 0, a2: 20 }, { A: [0, 30] }, { v2: 25 }]);
});

test("Zwei Aufstellungen an derselben Schnittstelle bleiben beide erreichbar", () => {
  const t = tanz();
  St.stueckeAnwenden(t, ALT, [ALT[0]], "rand");
  assert.deepEqual(zeiten(t), { a1: 0, a2: 20, a3: 30, a4: 30.1 });
});

test("Teilen und die Mitte herausnehmen", () => {
  let neu = St.teilen(ALT, "B", 20);
  assert.deepEqual(neu.map((s) => [s.name, s.von, s.bis]), [["A", 10, 40], ["B", 0, 20], ["B 2", 20, 50]]);
  neu = St.teilen(neu, neu[2].id, 40);
  assert.deepEqual(neu.map((s) => s.name), ["A", "B", "B 2", "B 3"]);
  const ohneMitte = neu.filter((s) => s.name !== "B 2"); // 20–40 aus B fehlt: alt 50–70
  const t = tanz(), v = St.stueckeAnwenden(t, ALT, ohneMitte);
  assert.deepEqual(v.aufstellungen.map((a) => a.id), ["a4"]);
  assert.equal(St.gesamt(ohneMitte), 60);
  assert.deepEqual(teile(t).B, [30, 50]);
  assert.deepEqual(teile(t)["B 3"], [50, 60]);
  assert.equal(St.teilen(ALT, "B", 0.2), null, "zu nah am Rand");
});

test("Erstes Lied in einen Tanz ohne Musik: Aufstellungen bleiben, beim zweiten Lied entstehen Teile für beide", () => {
  const t = tanz(); t.sequenzen = []; t.musik = null;
  St.stueckeAnwenden(t, [], [stueck("A", 0, 200)]);
  assert.deepEqual([zeiten(t), t.sequenzen.length], [{ a1: 0, a2: 20, a3: 30, a4: 60 }, 0]);
  St.stueckeAnwenden(t, [stueck("A", 0, 200)], [stueck("A", 0, 200), stueck("B", 0, 50)]);
  assert.deepEqual(teile(t), { A: [0, 200], B: [200, 250] });
});

test("Vorhandener Mix: kein zusätzlicher Teil für ihn; umbenanntes Lied benennt seinen Teil mit", () => {
  const t = tanz(); t.stuecke = [];
  const alt = St.anfangsStuecke(t);
  assert.deepEqual(alt, [{ id: "mix", datei: null, name: "mix", von: 0, bis: 80, dauer: 80, lied: false }]);
  assert.ok(St.eineGanzeDatei(alt));
  St.stueckeAnwenden(t, alt, [...alt, stueck("C", 0, 20)]);
  assert.deepEqual(Object.keys(teile(t)).sort(), ["A", "B", "C", "Hebung"]);
  const t2 = tanz();
  St.stueckeAnwenden(t2, ALT, [{ ...ALT[0], name: "Einmarsch" }, ALT[1]]);
  assert.deepEqual(teile(t2).Einmarsch, [0, 30]);
});

test("Stelle nach dem Ende der Musik bleibt hinter dem Ende", () => {
  const t = tanz(); t.aufstellungen[3].zeit = 83;
  St.stueckeAnwenden(t, ALT, [ALT[0], stueck("B", 0, 40)]);
  assert.equal(zeiten(t).a4, 73);
});

test("Fertiger Schnitt: Abschnitte mit anderem Tempo und etwas Spiel am Rand", () => {
  // alt 0–30 liegt neu bei 100, alt 30–80 bei 5 und 10 % schneller
  const karte = { abschnitte: [{ a0: 0.6, a1: 29.5, n0: 100.6, f: 1 }, { a0: 30.4, a1: 80, n0: 5.36, f: 0.9 }], altEnde: 80, neuEnde: 140, spiel: 1 };
  const t = tanz(), v = St.umrechnen(t, karte);
  assert.ok(!St.etwasVerloren(v));
  assert.deepEqual(zeiten(t), { a1: 100, a2: 120, a3: 5, a4: 32 });
  assert.deepEqual(teile(t).Hebung, [23, 36.5]);
});

test("Stücke aus einer Datei: ungültige Angaben fallen weg", () => {
  assert.deepEqual(M.stueckePruefen([{ datei: "x", von: 5, bis: 2 }, { von: 0, bis: 3 }, null, { id: 7, datei: "y", von: 0, bis: 3 }]),
    [{ id: "7", datei: "y", name: "Lied", von: 0, bis: 3, dauer: 3, lied: true }]);
  assert.deepEqual(M.stueckePruefen(undefined), []);
});

test("Lied austauschen: Zeiten im Lied bleiben, spätere Lieder rücken mit", () => {
  const t = tanz(), v = St.stueckeAnwenden(t, ALT, St.austauschen(ALT, "A", { datei: "x", name: "Neu", dauer: 45 }));
  assert.ok(!St.etwasVerloren(v));
  assert.deepEqual(zeiten(t), { a1: 0, a2: 20, a3: 45, a4: 75 });
  assert.deepEqual(teile(t), { Neu: [0, 45], B: [45, 95], Hebung: [65, 80] }, "der Teil des Lieds heißt wie das neue");
  assert.deepEqual(starts(t), { v1: 70, v2: 40 });
});

test("Lied austauschen und vorn kürzen: gezählt wird ab dem neuen Anfang", () => {
  const neu = St.austauschen(ALT, "B", { datei: "x", name: "Neu", dauer: 70 }).map((s) => (s.id === "B" ? { ...s, von: 8 } : s));
  const t = tanz(), v = St.stueckeAnwenden(t, ALT, neu);
  assert.ok(!St.etwasVerloren(v));
  assert.deepEqual(zeiten(t), { a1: 0, a2: 20, a3: 30, a4: 60 });
  assert.deepEqual(teile(t), { A: [0, 30], Neu: [30, 92], Hebung: [50, 65] });
});

test("Kürzeres Lied: Was hinten fehlt, wird gemeldet; ein zweiter Austausch holt es zurück", () => {
  const kurz = St.austauschen(ALT, "B", { datei: "x", name: "Kurz", dauer: 25 });
  const t = tanz(), v = St.stueckeAnwenden(t, ALT, kurz);
  assert.deepEqual(v.aufstellungen.map((a) => a.id), ["a4"]);
  assert.deepEqual(zeiten(t), { a1: 0, a2: 20, a3: 30, a4: 55 });
  assert.deepEqual(teile(t), { A: [0, 30], Kurz: [30, 55], Hebung: [50, 55] });
  const t2 = tanz(), v2 = St.stueckeAnwenden(t2, ALT, St.austauschen(kurz, "B", { datei: "y", name: "Lang", dauer: 60 }));
  assert.ok(!St.etwasVerloren(v2));
  assert.deepEqual(zeiten(t2), { a1: 0, a2: 20, a3: 30, a4: 60 });
});

test("Gleich lange Datei ist dasselbe Lied: Der Ausschnitt bleibt", () => {
  const s = St.austauschen(ALT, "A", { datei: "x", name: "A neu", dauer: 200.3 })[0];
  assert.deepEqual([s.von, s.bis, s.datei], [10, 40, "x"]);
});

test("Austauschen und Teilen in beiden Reihenfolgen", () => {
  // Erst austauschen, dann die Mitte des neuen Lieds herausnehmen (20–25 s)
  let neu = St.austauschen(ALT, "B", { datei: "x", name: "Neu", dauer: 60 });
  neu = St.teilen(neu, "B", 20); neu = St.teilen(neu, neu[2].id, 25);
  neu = neu.filter((s, i) => i !== 2);
  const t = tanz(), v = St.stueckeAnwenden(t, ALT, neu);
  assert.ok(!v.aufstellungen.length);
  assert.deepEqual(zeiten(t), { a1: 0, a2: 20, a3: 30, a4: 55 });
  // Erst teilen, dann nur die vordere Hälfte gegen ein längeres Lied austauschen: die hintere behält ihres
  neu = St.teilen(ALT, "B", 20);
  neu = St.austauschen(neu, "B", { datei: "x", name: "Neu", dauer: 35 });
  const t2 = tanz(), v2 = St.stueckeAnwenden(t2, ALT, neu);
  assert.ok(!v2.aufstellungen.length);
  assert.deepEqual(zeiten(t2), { a1: 0, a2: 20, a3: 30, a4: 75 });
  // Hintere Hälfte austauschen
  neu = St.teilen(ALT, "B", 20);
  neu = St.austauschen(neu, neu[2].id, { datei: "x", name: "Neu", dauer: 35 });
  const t3 = tanz();
  St.stueckeAnwenden(t3, ALT, neu);
  assert.deepEqual(zeiten(t3), { a1: 0, a2: 20, a3: 30, a4: 60 });
});
