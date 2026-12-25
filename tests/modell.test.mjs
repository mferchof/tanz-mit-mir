// Logik-Tests (Node): node --test tests/modell.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as M from "../web/js/modell.js";

function beispiel() {
  const t = M.neuerTanz("Probe");
  t.lieder.push({ id: "l1", name: "Lied 1", zeit: 2 }, { id: "l2", name: "Lied 2", zeit: 34 });
  const a = M.neuePerson(t, "Anna Beispiel");
  const b = M.neuePerson(t, "Ben");
  const a1 = M.neueAufstellung(t, 2);
  a1.plaetze[a.id] = { x: 2, y: 2, r: 0, notiz: "", wege: [] };
  a1.plaetze[b.id] = { x: 8, y: 2, r: 0, notiz: "", wege: [] };
  const a2 = M.neueAufstellung(t, 10);
  a2.plaetze[a.id] = { x: 8, y: 2, r: 90, notiz: "", wege: [] };
  a2.plaetze[b.id] = { x: 2, y: 2, r: 0, notiz: "", wege: [] };
  return { t, a, b, a1, a2 };
}

test("Aufstellung kopieren: alles dabei, danach unabhängig", () => {
  const { t, a, a1 } = beispiel();
  Object.assign(a1, { name: "Refrain", notiz: "Arme hoch", foto: { bild: "data:image/png;base64,AA==", marken: { [a.id]: { u: 0.5, v: 0.5 } }, boden: null } });
  const k = M.aufstellungKopieren(t, a1, 20);
  assert.notEqual(k.id, a1.id);
  assert.deepEqual({ ...k, id: 0, zeit: 0 }, { ...a1, id: 0, zeit: 0 });
  assert.equal(M.aufstellungNummer(t, k), 3);
  k.plaetze[a.id].x = 5; k.foto.marken[a.id].u = 0.1;
  assert.equal(a1.plaetze[a.id].x, 2);
  assert.equal(a1.foto.marken[a.id].u, 0.5);
});

test("Kürzel aus Namen", () => {
  assert.equal(M.kuerzelAus("Anna Beispiel"), "AB");
  assert.equal(M.kuerzelAus("ben"), "BE");
  assert.equal(M.kuerzelAus(""), "?");
});

test("neue Personen warten im Wartebereich und bekommen verschiedene Farben", () => {
  const t = M.neuerTanz();
  assert.deepEqual(t.buehne.warten, ["hinten-links", "hinten-rechts", "vorne-links", "vorne-rechts"],
    "neuer Tanz: Vorlage Saal, gewartet wird in den vier Ecken");
  const p = [];
  for (let i = 0; i < 4; i++) p.push(M.neuePerson(t));
  const plaetze = [0, 1, 2, 3].map((i) => M.seitenPlatz(t, i));
  const inEcke = (q) => (q.x < 0 || q.x > t.buehne.breite) && (q.y < 0 || q.y > t.buehne.tiefe);
  assert.ok(plaetze.every(inEcke), "alle in einer Ecke");
  assert.equal(new Set(plaetze.map((q) => (q.x < 0 ? "l" : "r") + (q.y < 0 ? "v" : "h"))).size, 4, "auf alle vier Ecken verteilt");
  assert.equal(new Set(plaetze.map((q) => q.x + "|" + q.y)).size, 4, "jeder einen eigenen Platz");
  assert.equal(new Set(p.map((q) => q.farbe)).size, 4);
  assert.match(M.platzText(t, plaetze[0]), /wartet \(Ecke hinten links\)/);
});

test("Wartebereiche links und rechts (Bühne) und Ecken", () => {
  const t = M.neuerTanz();
  t.buehne = M.buehneVervollstaendigen({ breite: 10, tiefe: 8 }); // alter Tanz ohne Seiten
  assert.deepEqual(t.buehne.warten, ["links", "rechts"]);
  assert.equal(t.buehne.seiten.vorne, "publikum");
  const pl = M.seitenPlatz(t, 0), pr = M.seitenPlatz(t, 1);
  assert.ok(pl.x < 0 && pr.x > t.buehne.breite);
  assert.ok(!("r" in pl), "keine Blickrichtung mehr");
  t.buehne.warten = ["hinten-links"];
  const e = M.seitenPlatz(t, 0);
  assert.ok(e.x < 0 && e.y > t.buehne.tiefe);
  // mehr Personen als Plätze: trotzdem eigene Plätze
  const viele = Array.from({ length: 30 }, (_, i) => M.seitenPlatz(t, i));
  assert.equal(new Set(viele.map((q) => q.x + "|" + q.y)).size, 30);
});

test("Wartende neu verteilen, wenn sich der Wartebereich ändert", () => {
  const t = M.neuerTanz();
  t.buehne = M.buehneVervollstaendigen({ breite: 10, tiefe: 8 });
  const a = M.neuePerson(t, "A"), b = M.neuePerson(t, "B");
  const auf = M.neueAufstellung(t, 0);
  auf.plaetze[b.id] = { x: 5, y: 4, r: 0, notiz: "", wege: [] };
  M.buehneAendern(t, (q) => { q.warten = ["hinten"]; });
  assert.ok(auf.plaetze[a.id].y > t.buehne.tiefe, "Wartende jetzt hinten");
  assert.deepEqual([auf.plaetze[b.id].x, auf.plaetze[b.id].y], [5, 4], "Tanzende bleiben stehen");
});

test("Saal kleiner und zurück: Tanzende behalten ihren Platz, Wartende bleiben neben der Fläche", () => {
  const t = M.neuerTanz();
  t.buehne = M.buehneVervollstaendigen({ breite: 10, tiefe: 8 });
  const [a, b, c] = ["A", "B", "C"].map((n) => M.neuePerson(t, n));
  const auf = M.neueAufstellung(t, 0);
  Object.assign(auf.plaetze[b.id], { x: 9.5, y: 7.5 }); Object.assign(auf.plaetze[c.id], { x: 5, y: 4 });
  const orte = () => [a, b, c].map((p) => [auf.plaetze[p.id].x, auf.plaetze[p.id].y]), vorher = orte();
  const groesse = (x, y) => M.buehneAendern(t, (q) => { q.breite = x; q.tiefe = y; });
  assert.deepEqual(groesse(8, 6), [b.id], "genannt wird, wer tanzt und jetzt daneben steht");
  assert.deepEqual(orte()[1], [9.5, 7.5]);
  assert.equal(M.tanzPruefen(JSON.parse(JSON.stringify(t))).aufstellungen[0].plaetze[b.id].tanzt, true, "übersteht Sichern und Öffnen");
  const neu = M.neueAufstellung(t, 20);
  assert.deepEqual([a, b, c].map((p) => !!neu.plaetze[p.id].tanzt), [false, true, false], "eine neue Aufstellung übernimmt es");
  t.aufstellungen.pop();
  assert.deepEqual(groesse(10, 8), []);
  assert.deepEqual(orte(), vorher);
  assert.ok(!("tanzt" in auf.plaetze[b.id]));
  Object.assign(auf.plaetze[a.id], { x: 11, y: 4 });
  groesse(13, 8);
  assert.ok(!M.aufBuehne(t, auf.plaetze[a.id]), "breiter: Wer rechts wartet, wartet weiter");
});

test("Ersetzen: eigene Änderungen erkennen, auch wenn sie gesichert sind", () => {
  const hier = (x) => ({ nurAnsehen: false, aufstellungen: [1], personen: [], ...x });
  assert.deepEqual(M.ersetzenFolge(hier({ geaendertAm: 50, uebernommenAm: 50, gesichertAm: 50 }), { geaendertAm: 20 }), { geaendert: false, ungesichert: false, aelter: false }, "nur geöffnet");
  assert.deepEqual(M.ersetzenFolge(hier({ geaendertAm: 60, uebernommenAm: 50, gesichertAm: 70 }), { geaendertAm: 20 }), { geaendert: true, ungesichert: false, aelter: true });
  assert.equal(M.ersetzenFolge(hier({ geaendertAm: 60, uebernommenAm: 50, gesichertAm: 70 }), { geaendertAm: 90 }).aelter, false);
  assert.equal(M.ersetzenFolge(hier({ geaendertAm: 60, gesichertAm: 70 }), { geaendertAm: 60 }).geaendert, false, "die eigene Sicherung vom selben Stand");
});

test("Teile hinter dem Ende der Musik entfallen, überstehende enden dort", () => {
  const t = { musik: { dauer: 100 }, sequenzen: [{ name: "A", von: 10, bis: 20 }, { name: "B", von: 90, bis: 120 }, { name: "C", von: 100, bis: 135 }] };
  assert.deepEqual(M.teileKuerzen(t), ["C"]);
  assert.deepEqual(t.sequenzen.map((s) => s.bis), [20, 100]);
});

test("Übergang in Sekunden, voreingestellt 4 s", () => {
  const { t, a2 } = beispiel();
  const u = M.uebergang(t, a2);
  assert.deepEqual([u.start, u.ende], [6, 10]);
  a2.uebergangSek = 2;
  assert.equal(M.uebergang(t, a2).start, 8);
  a2.uebergangSek = 30; // länger als der Abstand: beginnt frühestens an der vorigen Aufstellung
  assert.equal(M.uebergang(t, a2).start, 2);
  assert.equal(M.aufZehntel(2.74), 2.7);
  assert.equal(M.aufZehntel(-1), 0);
});

test("Ältere Dateien: Übergang in Zählzeiten wird mit dem Tempo des Lieds in Sekunden umgerechnet, BPM entfällt", () => {
  const alt = {
    format: M.FORMAT, version: 1, name: "Alt", personen: [],
    lieder: [{ id: "l1", zeit: 0, bpm: 120 }, { id: "l2", zeit: 20, bpm: 90 }],
    aufstellungen: [
      { id: "a1", zeit: 0, uebergang: 8, plaetze: {} },
      { id: "a2", zeit: 10, uebergang: 8, plaetze: {} },     // Lied 1, 120 BPM: 8 × 0,5 s
      { id: "a3", zeit: 30, uebergang: 6, plaetze: {} },     // Lied 2, 90 BPM: 6 × 0,667 s
      { id: "a4", zeit: 40, plaetze: {} },                   // ohne Angabe: Standard
      { id: "a5", zeit: 50, uebergang: 8, uebergangSek: 1.5, plaetze: {} }, // schon neu: bleibt
    ],
  };
  const t = M.tanzPruefen(alt);
  assert.deepEqual(t.aufstellungen.map((a) => a.uebergangSek), [4, 4, 4, 4, 1.5]);
  assert.ok(t.aufstellungen.every((a) => !("uebergang" in a)) && t.lieder.every((l) => !("bpm" in l)), "alte Felder entfallen");
  assert.equal(M.tanzPruefen({ ...alt, aufstellungen: [{ id: "x", zeit: 30, uebergang: 3, plaetze: {} }] }).aufstellungen[0].uebergangSek, 2);
});

test("Stellung: stehen, laufen, ankommen", () => {
  const { t, a, b } = beispiel();
  let s = M.stellungBei(t, 5);
  assert.deepEqual([s[a.id].x, s[a.id].laeuft], [2, false]);
  s = M.stellungBei(t, 8); // Hälfte des Übergangs
  assert.ok(Math.abs(s[a.id].x - 5) < 1e-9 && s[a.id].laeuft);
  s = M.stellungBei(t, 10);
  assert.equal(s[a.id].x, 8);
  s = M.stellungBei(t, 99);
  assert.equal(s[b.id].x, 2);
});

test("Zwischenpunkte aus älteren Dateien werden ignoriert: der Weg ist gerade", () => {
  const { t, a, a2 } = beispiel();
  a2.plaetze[a.id].wege = [{ x: 5, y: 6 }];
  const w = M.weg(t, a2, a.id);
  assert.equal(w.length, 2);
  const s = M.stellungBei(t, 8);
  assert.ok(Math.abs(s[a.id].x - (w[0].x + w[1].x) / 2) < 1e-6 && Math.abs(s[a.id].y - (w[0].y + w[1].y) / 2) < 1e-6, "Hälfte des Wegs liegt in der Mitte der Geraden");
});

test("Abspielbereich ab Aufstellung mit Vorlauf", () => {
  const { t, a1, a2 } = beispiel();
  assert.deepEqual(M.bereichFuerAufstellung(t, a2, 2), { von: 4, bis: M.gesamtdauer(t) });
  assert.deepEqual(M.bereichFuerAufstellung(t, a1, 4), { von: 0, bis: 10 });
});

test("Person entfernen räumt Plätze und Figuren auf", () => {
  const { t, a, b, a1 } = beispiel();
  a1.figuren.push({ id: "f", name: "", personen: [a.id, b.id] });
  M.personEntfernen(t, b.id);
  assert.equal(t.personen.length, 1);
  assert.equal(a1.plaetze[b.id], undefined);
  assert.equal(a1.figuren.length, 0);
});

test("Tanzdatei prüfen", () => {
  assert.throws(() => M.tanzPruefen({ format: "anders" }), /keine Tanzdatei/);
  assert.throws(() => M.tanzPruefen({ format: "wostehich", version: 99 }), /neueren Version/);
  const { t } = beispiel();
  const zurueck = M.tanzPruefen(JSON.parse(JSON.stringify(t)));
  assert.equal(zurueck.aufstellungen.length, 2);
  assert.deepEqual(zurueck.personen, t.personen, "gültige Personen bleiben, wie sie sind");
});

test("Tanzdatei: Personen werden geprüft wie in einer Vorlage (keine fremden Adressen, nichts Unvollständiges)", () => {
  const bild = "data:image/jpeg;base64,AAAA";
  const { personen } = M.tanzPruefen({ format: M.FORMAT, version: 1, personen: [
    { id: "p1", name: "Anna", farbe: "#2EC4E6", foto: bild, eigenes: 1 },
    { id: "p2", name: "Ben", farbe: "red;background:url(https://fremd.example/x)", foto: "https://fremd.example/bild.png" },
    null, "quatsch",
    { farbe: 7, foto: { a: 1 }, kuerzel: 12345 },
  ] });
  assert.equal(personen.length, 3, "Leeres fällt weg");
  assert.deepEqual(personen[0], { id: "p1", name: "Anna", kuerzel: "AN", farbe: "#2EC4E6", foto: bild, eigenes: 1 });
  assert.equal(personen[1].foto, null);
  for (const p of personen) {
    assert.match(p.farbe, /^#[0-9a-f]{6}$/i);
    assert.ok(typeof p.id === "string" && p.id && typeof p.name === "string" && p.name);
    assert.ok(typeof p.kuerzel === "string" && p.kuerzel.length <= 3);
  }
  assert.equal(M.tanzPruefen({ format: M.FORMAT, personen: "x" }).personen.length, 0);
});

test("Foto der Aufstellung: leere Angaben gelten nicht als 0", () => {
  const f = M.aufstellungsFotoPruefen({ bild: "data:image/png;base64,AA", marken: { a: { u: null, v: 0.5 }, b: { u: 0, v: 0.5, fu: null, fv: 1 } },
    boden: { bild: [{ u: 0, v: 0 }, { u: 1, v: null }, { u: 1, v: 1 }, { u: 0, v: 1 }] } }, [{ id: "a" }, { id: "b" }]);
  assert.deepEqual(f.marken, { b: { u: 0, v: 0.5 } });
  assert.equal(f.boden, null);
});

test("Platz in Worten", () => {
  const t = M.neuerTanz();
  assert.equal(M.platzText(t, { x: 5, y: 2 }), "Mitte, 2 m von vorne");
  assert.equal(M.platzText(t, { x: 3.5, y: 1.25 }), "1,5 m links der Mitte, 1,3 m von vorne");
  assert.equal(M.platzText(t, { x: -1, y: 1 }), "außerhalb der Tanzfläche");
});

test("Video: Abgleich und Lage zur Musik", () => {
  const start = M.videoStart(5, 2); // Video 2 s gehört zu Musik 5 s
  assert.equal(start, 3);
  const v = { id: "v1", name: "Probe", start, dauer: 20 };
  assert.equal(M.videoZeit(v, 10), 7);
  assert.deepEqual(M.videoLage(v, 1), { zeit: 0, lage: "vorher" });
  assert.deepEqual(M.videoLage(v, 10), { zeit: 7, lage: "laeuft" });
  assert.deepEqual(M.videoLage(v, 30), { zeit: 20, lage: "danach" });
  // Video beginnt vor der Musik
  const frueh = { ...v, start: M.videoStart(0, 4) };
  assert.equal(frueh.start, -4);
  assert.deepEqual(M.videoLage(frueh, 0), { zeit: 4, lage: "laeuft" });
});

test("Video: ältere Dateien ohne Videos, unvollständige Angaben werden ergänzt", () => {
  const alt = M.tanzPruefen({ format: "wostehich", version: 1, name: "Alt" });
  assert.deepEqual(alt.videos, []);
  const t = M.tanzPruefen({ format: "wostehich", version: 1, videos: [{ id: "v1" }, null, { name: "ohne Id" }, { id: "v2", name: "B", start: "1.5", dauer: 12 }] });
  assert.deepEqual(t.videos, [{ id: "v1", name: "Video", start: 0, dauer: 0, tempo: 1 }, { id: "v2", name: "B", start: 1.5, dauer: 12, tempo: 1 }]);
});

test("Vorlagen: Saal speichern und in einem anderen Tanz anwenden", () => {
  const a = M.neuerTanz("A");
  a.buehne.breite = 12; a.buehne.seiten.rechts = "wand"; a.buehne.warten = ["links"];
  const v = M.saalVorlageAus(a, "Bürgerhaus");
  a.buehne.breite = 99; // Vorlage ist eine Kopie
  assert.equal(v.buehne.breite, 12);
  const b = M.neuerTanz("B");
  const p = M.neuePerson(b, "Erika Muster");
  M.neueAufstellung(b, 0);
  M.saalAnwenden(b, v);
  assert.equal(b.buehne.breite, 12);
  assert.equal(b.buehne.seiten.rechts, "wand");
  assert.ok(b.aufstellungen[0].plaetze[p.id].x < 0, "Wartende rücken in den Wartebereich links");
});

test("Vorlagen: Gruppe speichern und teilweise übernehmen", () => {
  const a = M.neuerTanz("A");
  for (const n of ["Erika Muster", "Fritz Probe", "Gina Test"]) M.neuePerson(a, n);
  a.personen[0].foto = "data:image/png;base64,AAA";
  const g = M.gruppeAus(a, "Garde");
  assert.equal(g.personen.length, 3);
  const b = M.neuerTanz("B");
  M.neuePerson(b, "Fritz Probe");
  assert.equal(M.personenAusGruppe(b, g, ["Erika Muster", "Fritz Probe"]), 1, "Fritz gibt es schon, Gina nicht gewählt");
  assert.deepEqual(b.personen.map((p) => p.name), ["Fritz Probe", "Erika Muster"]);
  assert.equal(b.personen[1].foto, "data:image/png;base64,AAA");
  assert.equal(b.personen[1].kuerzel, a.personen[0].kuerzel);
});

test("Vorlagen: ganzer Tanz als Vorlage, Vorlagen-Datei prüfen", () => {
  const a = M.neuerTanz("Showtanz 2026");
  M.neuePerson(a, "Erika Muster");
  M.neueAufstellung(a, 4);
  a.nurAnsehen = true; a.gesichertAm = 5;
  const b = M.tanzAusVorlage(a, "Showtanz 2027");
  assert.notEqual(b.id, a.id);
  assert.equal(b.name, "Showtanz 2027");
  assert.equal(b.aufstellungen.length, 1);
  assert.equal(b.nurAnsehen, false);
  assert.equal(b.gesichertAm, 0);
  b.aufstellungen[0].zeit = 9;
  assert.equal(a.aufstellungen[0].zeit, 4, "Original bleibt unverändert");

  const liste = M.vorlagenDateiPruefen({ format: "narren-navi-vorlagen", version: 1, vorlagen: [
    { id: "s1", art: "saal", name: "Saal", buehne: { breite: 11, tiefe: 7 } },
    { id: "g1", art: "gruppe", name: "Garde", personen: [{ name: "Erika Muster", farbe: "rot", foto: "javascript:x" }, { kuerzel: "XX" }] },
    { art: "unbekannt" },
  ] });
  assert.equal(liste.length, 2);
  assert.equal(liste[0].buehne.tiefe, 7);
  assert.ok(liste[0].buehne.seiten, "Saal-Angaben ergänzt");
  assert.equal(liste[1].personen.length, 1);
  assert.equal(liste[1].personen[0].foto, null, "nur echte Bilddaten als Foto");
  assert.match(liste[1].personen[0].farbe, /^#/);
  assert.throws(() => M.vorlagenDateiPruefen({ format: "wostehich" }), /keine Vorlagen-Datei/);
});

test("Fotos der Aufstellungen: prüfen, welche gerade gilt, nächste ohne Markierung", () => {
  const { t, a, b, a1, a2 } = beispiel();
  a1.foto = { bild: "data:image/jpeg;base64,AAA", marken: { [a.id]: { u: 0.2, v: 1.4 }, unbekannt: { u: 0.5, v: 0.5 }, [b.id]: { u: "x" } } };
  a2.foto = { bild: "javascript:alert(1)", marken: {} };
  const g = M.tanzPruefen({ ...t, format: M.FORMAT });
  const f1 = g.aufstellungen.find((x) => x.id === a1.id).foto;
  assert.deepEqual(f1.marken, { [a.id]: { u: 0.2, v: 1 } }, "nur bekannte Personen, Werte auf 0–1 begrenzt");
  assert.equal(g.aufstellungen.find((x) => x.id === a2.id).foto, null, "nur echte Bilddaten");

  a1.foto = { bild: "data:image/jpeg;base64,AAA", marken: { [a.id]: { u: 0.2, v: 0.4 } } };
  assert.equal(M.naechsteOhneMarke(t, a1, a.id), b.id);
  a1.foto.marken[b.id] = { u: 0.5, v: 0.5 };
  assert.equal(M.naechsteOhneMarke(t, a1, b.id), t.personen.find((p) => !a1.foto.marken[p.id])?.id ?? null);
  M.personEntfernen(t, a.id);
  assert.ok(!a1.foto.marken[a.id], "Person entfernen räumt ihre Markierung weg");
});

test("Foto: Ecken der Tanzfläche, Fußpunkt ergibt den Platz", () => {
  const { t, a, b, a1 } = beispiel();
  const { breite: B, tiefe: T } = t.buehne;
  a1.foto = {
    bild: "data:image/jpeg;base64,AAA",
    boden: { bild: [{ u: 0.1, v: 0.9 }, { u: 0.9, v: 0.9 }, { u: 0.7, v: 0.5 }, { u: 0.3, v: 0.5 }] },
    marken: { [a.id]: { u: 0.1, v: 0.6, fu: 0.1, fv: 0.9 }, [b.id]: { u: 0.5, v: 0.6, fu: 0.5, fv: 0.9 } },
  };
  const nah = (x, y) => Math.abs(x - y) < 1e-6;
  const ecke = M.fotoZuFlaeche(t, a1.foto, 0.7, 0.5);
  assert.ok(nah(ecke.x, B) && nah(ecke.y, T), "Ecke hinten rechts trifft");
  const zurueck = M.flaecheZuFoto(t, a1.foto, B / 2, T / 2);
  const hin = M.fotoZuFlaeche(t, a1.foto, zurueck.u, zurueck.v);
  assert.ok(nah(hin.x, B / 2) && nah(hin.y, T / 2), "hin und zurück");
  assert.ok(zurueck.v < 0.7, "Mitte der Fläche liegt wegen der Perspektive oberhalb der Bildmitte zwischen 0,5 und 0,9");
  assert.equal(M.plaetzeAusFoto(t, a1), 2);
  assert.ok(nah(a1.plaetze[a.id].x, 0) && nah(a1.plaetze[a.id].y, 0), "Füße an der Ecke vorne links");
  assert.ok(nah(a1.plaetze[b.id].x, B / 2) && nah(a1.plaetze[b.id].y, 0), "Füße vorne in der Mitte");

  const g = M.tanzPruefen({ ...t, format: M.FORMAT });
  const f = g.aufstellungen.find((x) => x.id === a1.id).foto;
  assert.equal(f.boden.bild.length, 4);
  assert.equal(f.marken[a.id].fv, 0.9, "Fußpunkt bleibt erhalten");
  a1.foto.boden = { bild: [{ u: 0, v: 0 }] };
  assert.equal(M.tanzPruefen({ ...t, format: M.FORMAT }).aufstellungen.find((x) => x.id === a1.id).foto.boden, null, "unvollständige Ecken verworfen");
  assert.equal(M.plaetzeAusFoto(t, { ...a1, foto: { ...a1.foto, boden: null } }), 0, "ohne Ecken keine Plätze");
});

test("Lieder werden einmal zu Teilen (Lied bis zum nächsten Lied bzw. Ende), ohne Doppelte", () => {
  const { t } = beispiel();
  t.musik = { name: "m", dauer: 60 };
  t.lieder[1].name = "";
  t.sequenzen = [{ id: "da", name: "Schon da", von: 2, bis: 34 }];
  assert.equal(M.liederZuTeilen(t), 1, "an der Stelle von Lied 1 gibt es schon einen Teil");
  assert.deepEqual(M.sortierteTeile(t).map((x) => [x.name, x.von, x.bis]), [["Schon da", 2, 34], ["Lied 2", 34, 60]], "ohne Namen: „Lied N“");
  assert.equal(t.lieder.length, 0, "danach keine Lieder mehr");
  assert.equal(M.liederZuTeilen(t), 0, "zweites Mal: nichts");
  const alt = { format: M.FORMAT, version: 1, name: "Alt", personen: [], aufstellungen: [], musik: { name: "m", dauer: 40 },
    lieder: [{ id: "b", name: "Zwei", zeit: 20 }, { id: "a", name: "Eins", zeit: 0.04 }] };
  const datei = M.tanzPruefen(M.kopie(alt));
  assert.deepEqual(datei.sequenzen.map((x) => [x.id, x.name, x.von, x.bis]), [["lied-a", "Eins", 0, 20], ["lied-b", "Zwei", 20, 40]], "beim Öffnen einer Datei");
  assert.equal(M.sequenzenZusammenfuehren(datei.sequenzen, M.tanzPruefen(M.kopie(alt)).sequenzen).length, 2,
    "„Ersetzen“ mit derselben alten Datei verdoppelt nichts");
});

test("Teile: Ganzer Tanz und die Teile nach Anfang sortiert; Zusammenführen beim Ersetzen", () => {
  const { t } = beispiel();
  t.musik = { name: "m", dauer: 60 };
  M.liederZuTeilen(t);
  const s = M.sequenzen(t);
  assert.deepEqual(s.map((x) => [x.name, x.von, x.bis, x.art]), [["Ganzer Tanz", 0, 60, "ganz"], ["Lied 1", 2, 34, "eigen"], ["Lied 2", 34, 60, "eigen"]]);
  const neu = M.neueSequenz(t, 20.04, 12.96);
  assert.deepEqual([neu.name, neu.von, neu.bis], ["Teil 3", 13, 20], "Anfang und Ende vertauscht: richtig herum, auf 0,1 s");
  assert.equal(M.neueSequenz(t, 30, 30.2).bis, 31, "mindestens 1 s lang");
  assert.deepEqual(M.sequenzen(t).map((x) => x.name), ["Ganzer Tanz", "Lied 1", "Teil 3", "Teil 4", "Lied 2"], "nach Anfang sortiert");
  const geprueft = M.tanzPruefen({ ...M.kopie(t), format: M.FORMAT, sequenzen: [...t.sequenzen, { name: "kaputt", von: 5, bis: 2 }] });
  assert.equal(geprueft.sequenzen.length, 4, "Sequenz ohne Länge wird verworfen");
  const lokal = [{ id: "a", name: "Hebung", von: 10, bis: 20 }, { id: "b", name: "Schluss", von: 50, bis: 60 }];
  const datei = [{ id: "x", name: "hebung ", von: 10.01, bis: 20 }, { id: "y", name: "Anfang", von: 0, bis: 8 }];
  assert.deepEqual(M.sequenzenZusammenfuehren(lokal, datei).map((x) => x.id), ["x", "y", "b"], "gleiche zusammengelegt, eigene bleiben");
});

test("Teil ab dieser Aufstellung, Teil an einer Stelle", () => {
  const { t, a2 } = beispiel();
  t.musik = { name: "m", dauer: 60 };
  a2.uebergangSek = 3;
  const a3 = M.neueAufstellung(t, 20);
  const { teil, neu } = M.teilAbAufstellung(t, a2);
  assert.ok(neu);
  assert.deepEqual([teil.name, teil.von, teil.bis], [M.aufstellungName(t, a2), 7, 20], "vom Laufen hinein (10 − 3 s) bis zur nächsten");
  assert.equal(M.teilAbAufstellung(t, a2).neu, false, "an derselben Stelle kein zweiter");
  assert.equal(t.sequenzen.length, 1);
  assert.deepEqual([M.teilAbAufstellung(t, a3).teil.von, t.sequenzen[1].bis], [20 - a3.uebergangSek, 60], "letzte: bis zum Ende der Musik");
  assert.equal(M.teilAnStelle(t, 20.02, 6.96).id, teil.id, "Stelle auf 0,1 s, Reihenfolge egal");
  assert.equal(M.teilAnStelle(t, 7, 21), null);
});

test("Videos: Tempo beim Filmen, neuestes Video an einer Stelle, Zusammenführen", () => {
  const t = M.neuerTanz();
  t.videos = [{ id: "v1", name: "alt", start: 10, dauer: 30, tempo: 1 }, { id: "v2", name: "neu", start: 20, dauer: 20, tempo: 0.9 }];
  assert.equal(M.videoEnde(t.videos[1]), 38);
  assert.equal(M.videoZeit(t.videos[1], 29), 10, "bei 90 % gefilmt: 9 s Musik = 10 s Video");
  assert.equal(M.videoStart(29, 10, 0.9), 20);
  assert.equal(M.videoBei(t, 15).id, "v1");
  assert.equal(M.videoBei(t, 25).id, "v2", "neuestes gewinnt");
  assert.equal(M.videoBei(t, 41), null);
  assert.equal(M.videoBei(t, 25, new Set(["v1"])).id, "v1", "nur Videos, die auf dem Gerät da sind");
  assert.deepEqual(M.videosBei(t, 25).map((v) => v.id), ["v2", "v1"], "alle an dieser Stelle, neuestes zuerst");
  assert.equal(M.videoBei(t, 25, null, "v1").id, "v1", "gewähltes Video geht vor");
  assert.equal(M.videoBei(t, 15, null, "v2").id, "v1", "gewähltes Video nur, wo es liegt");
  assert.equal(M.tanzPruefen({ format: M.FORMAT, videos: [{ id: "v", start: 1, dauer: 2 }] }).videos[0].tempo, 1, "ältere Dateien: Tempo 100 %");
  assert.deepEqual(M.videosZusammenfuehren([{ id: "v1" }, { id: "v9" }], [{ id: "v1", start: 3 }]).map((v) => v.id), ["v1", "v9"]);
});

test("Werte aus einer fremden Datei: nur Zahlen im Rahmen, bekannte Wörter, vollständig eingebettete Bilder", () => {
  const boese = '10"><img src=x onerror="window.__x=1">';
  const b = M.buehneVervollstaendigen({ breite: boese, tiefe: 1e9, seiten: { links: "constructor", rechts: "wand", neu: boese }, warten: ["toString", "links", "links"], extra: boese });
  assert.deepEqual(b, { breite: 10, tiefe: 30, seiten: { vorne: "publikum", hinten: "wand", links: "frei", rechts: "wand" }, warten: ["links"] });
  assert.equal(M.buehneVervollstaendigen({ breite: "12.5", tiefe: null }).breite, 12.5);
  assert.equal(M.buehneVervollstaendigen({ breite: 5, tiefe: null }).tiefe, 8);
  const leck = "data:image/png;base64,AAAA'),url('http://127.0.0.1/leck", gut = "data:image/jpeg;base64,AAA=";
  const t = M.tanzPruefen({ format: M.FORMAT, id: 7, name: { a: 1 }, personen: [{ id: "a", name: "A", foto: leck }, { id: "b", name: "B", foto: gut }, null],
    musik: { name: "m", dauer: 1e12 }, lieder: { a: 1 }, videos: [{ id: "v", start: 1e12, dauer: 1e12, tempo: 1e9 }],
    aufstellungen: [null, { id: "x", zeit: 1e12, plaetze: { a: { x: "1", y: 2 }, b: { x: 1e9, y: 2 }, c: null }, figuren: {}, foto: { bild: leck } }] });
  assert.equal(t.id, "7");
  assert.deepEqual(t.personen.map((p) => p.foto), [null, gut]);
  assert.equal(t.musik.dauer, 21600);
  assert.deepEqual([t.videos[0].start, t.videos[0].dauer, t.videos[0].tempo], [21600, 21600, 10]);
  assert.equal(t.aufstellungen.length, 1);
  assert.deepEqual([t.aufstellungen[0].zeit, Object.keys(t.aufstellungen[0].plaetze), t.aufstellungen[0].foto], [21600, ["b"], null]);
  for (const id of ["stueck-1", "welle-1", {}, ""]) assert.notEqual(M.tanzPruefen({ format: M.FORMAT, id }).id, id);
  assert.deepEqual(M.tanzPruefen({ format: M.FORMAT, aufstellungen: { a: 1 } }).aufstellungen, []);
});

test("Lieder aus einer Datei bekommen neue Kennungen", () => {
  const t = { stuecke: [{ datei: "tanz-a" }, { datei: "stueck-1" }, { datei: "stueck-1" }, { datei: "fehlt" }] };
  const r = M.liederNeuBenennen(t, new Map([["tanz-a", "A"], ["stueck-1", "B"], ["unbenutzt", "C"]]));
  assert.deepEqual([...r.values()], ["A", "B"]);
  assert.ok(t.stuecke.every((s) => /^stueck-.{20,}/.test(s.datei)));
  assert.ok(t.stuecke[1].datei === t.stuecke[2].datei && r.has(t.stuecke[0].datei) && !r.has(t.stuecke[3].datei));
});

test("Dateien der falschen Art beim Namen nennen", () => {
  const f = (name, type = "") => ({ name, type });
  assert.equal(M.falscheDatei(f("IMG.HEIC"), "video"), "Das ist ein Foto, kein Video.");
  assert.equal(M.falscheDatei(f("Lied.m4a", "video/mp4"), "video"), "Das ist ein Lied, kein Video.");
  assert.equal(M.falscheDatei(f("Aufnahme", "audio/mpeg"), "tanz"), "Das ist ein Lied, keine Tanzdatei von „Tanz mit mir“.");
  assert.match(M.falscheDatei(f("Tanz.narren-navi.zip", "application/zip"), "lied"), /^Das ist eine Tanzdatei, kein Lied\. .*„Tanz öffnen“/);
  for (const [d, art] of [[f("a.mov"), "video"], [f("a.jpg"), "foto"], [f("a.wav"), "lied"], [f("Tanz.tanz-mit-mir.json"), "tanz"], [f("Tanz.tanz-mit-mir.zip"), "tanz"], [f("Tanz.narren-navi.json"), "tanz"], [f("Tanz.wostehich.json"), "tanz"], [f("Tanz.json"), "tanz"], [f("Tanz.zip"), "tanz"], [f("ohne"), "video"]]) assert.equal(M.falscheDatei(d, art), "");
});

test("Teil-Grenzen: mindestens 1 s, nie in die Gegenrichtung", () => {
  const setzen = (von, bis, teil, um) => { const s = { von, bis }; M.teilGrenzeSetzen(s, teil, s[teil] + um, 30); return [s.von, s.bis]; };
  assert.deepEqual(setzen(29.5, 30, "von", 1), [29.5, 30]);
  assert.deepEqual(setzen(29.5, 30, "von", -1), [28.5, 30]);
  assert.deepEqual(setzen(0, 0.5, "bis", -1), [0, 0.5]);
  assert.deepEqual(setzen(5, 7, "von", 5), [6, 7]);
  assert.deepEqual(setzen(5, 7, "bis", -5), [5, 6]);
  assert.deepEqual(setzen(5, 29.5, "bis", 1), [5, 30]);
  assert.deepEqual(setzen(0.5, 9, "von", -1), [0, 9]);
});

test("Zeiten mit Komma", () => {
  assert.equal(M.formatZeit(63.25), "1:03,3"); assert.equal(M.formatZeit(-2), "−0:02,0"); assert.equal(M.formatZeit(NaN), "0:00");
});
