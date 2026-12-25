import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tonspur } from "../web/js/filmton.js";

// Künstliche Aufnahme (Ton 440 Hz, graues Bild) in der Form, die die iPhone-Kamera schreibt: MOV, Tonbeschreibung Fassung 1,
// „esds“ in „wave“. Erzeugt mit ffmpeg: -c:v libx264 -c:a aac -ac 1 -f mov
const mov = readFileSync(new URL("./daten/iphone-art.mov", import.meta.url));
const bytes = async (b) => Buffer.from(await b.arrayBuffer());
const ab = (d, wort, von = 0) => { const i = d.indexOf(wort, von, "latin1"); assert.ok(i >= 0, wort); return i; };

test("Tonspur aus MOV: schlichte M4A-Datei mit denselben Tonpaketen", async () => {
  const alt = mov.lastIndexOf("stsd", mov.length, "latin1") + 16;
  assert.equal(mov.readUInt16BE(alt + 12), 1, "Prüfling hat die Fassung, die Safari ablehnt");
  const e = await tonspur(new Blob([mov])), neu = await bytes(e.blob);
  assert.equal(e.stille, 0);
  assert.equal(neu.toString("latin1", 4, 12), "ftypM4A ");
  const m = ab(neu, "stsd") + 16;
  assert.equal(neu.toString("latin1", m, m + 4), "mp4a");
  assert.equal(neu.readUInt16BE(m + 12), 0, "Fassung 0");
  assert.equal(neu.toString("latin1", m + 36, m + 40), "esds", "esds direkt dahinter");
  assert.ok(!neu.includes("wave") && !neu.includes("avc1"), "kein Bild, keine MOV-Eigenheiten");
  assert.ok(neu.includes("elst"), "Anlaufpakete bleiben verzeichnet, sonst wäre der Ton etwa 25 ms verschoben");
  // Die Orte stimmen: Noch einmal ausgepackt kommt genau dieselbe Datei heraus
  const noch = await tonspur(e.blob);
  assert.deepEqual(await bytes(noch.blob), neu);
  // Das erste Tonpaket steht so auch im Film
  const d = ab(neu, "mdat") + 4;
  assert.ok(mov.includes(neu.subarray(d, d + 60)));
  assert.equal(neu.readUInt32BE(d - 8), neu.length - d + 8, "Länge der Tondaten");
});

test("Tonspur: Film ohne Ton, andere Dateien, abgeschnittene Datei", async () => {
  const ohne = Buffer.from(mov);
  for (let i = ohne.indexOf("soun", 0, "latin1"); i >= 0; i = ohne.indexOf("soun", i + 4, "latin1")) ohne.write("text", i, "latin1");
  await assert.rejects(tonspur(new Blob([ohne])), (e) => e.ohneTon === true);
  assert.equal(await tonspur(new Blob(["RIFF1234WAVEfmt und so weiter"])), null);
  assert.equal(await tonspur(new Blob([])), null);
  assert.equal(await tonspur(new Blob([mov.subarray(0, 3000)])), null);
});
