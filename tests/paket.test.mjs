import test from "node:test";
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { auspacken, istPaket, packen, pruefsumme } from "../web/js/paket.js";

const eintrag = async (name, inhalt) => { const blob = new Blob([inhalt]); return { name, blob, summe: await pruefsumme(blob) }; };

test("Prüfsumme: bekannter Wert, auch über mehrere Stücke", async () => {
  assert.equal(await pruefsumme(new Blob(["123456789"])), 0xcbf43926);
  let gelesen = 0;
  await pruefsumme(new Blob([new Uint8Array(9 * 1024 * 1024)]), (n) => { gelesen += n; });
  assert.equal(gelesen, 9 * 1024 * 1024);
});

test("Packen und Auspacken: alles unverändert, Umlaute im Namen", async () => {
  const daten = new Uint8Array(100000).map((_, i) => (i * 7) % 251);
  const paket = packen([await eintrag("Tanz.json", "{}"), await eintrag("Videos/01 Über Kür.mp4", daten)]);
  assert.equal(await istPaket(paket), true);
  assert.equal(await istPaket(new Blob(['{"format": "x", "laenger": 1234567}'])), false);
  const raus = await auspacken(paket);
  assert.deepEqual([...raus.keys()], ["Tanz.json", "Videos/01 Über Kür.mp4"]);
  assert.deepEqual(new Uint8Array(await raus.get("Videos/01 Über Kür.mp4").arrayBuffer()), daten);
});

test("Abgeschnittene Datei wird erkannt", async () => {
  const paket = packen([await eintrag("Tanz.json", "{}"), await eintrag("a.mp4", new Uint8Array(5000))]);
  await assert.rejects(auspacken(paket.slice(0, paket.size - 60)), /unvollständig/);
});

test("Fremde Programme lesen das Paket, und die App liest neu gepackte (komprimierte) Dateien", async () => {
  const ordner = mkdtempSync(join(tmpdir(), "tanz-paket-"));
  try {
    const paket = packen([await eintrag("Tanz.json", '{"a":1}'), await eintrag("Videos/01 Kür.mp4", "x".repeat(4000))]);
    writeFileSync(join(ordner, "p.zip"), new Uint8Array(await paket.arrayBuffer()));
    const skript = "import zipfile,sys; o=sys.argv[1]; z=zipfile.ZipFile(o+'/p.zip'); assert z.testzip() is None; print(z.namelist()[1]);\n"
      + "n=zipfile.ZipFile(o+'/n.zip','w',zipfile.ZIP_DEFLATED); [n.writestr('Ordner/'+i, z.read(i)) for i in z.namelist()]; n.close()";
    assert.equal(execFileSync("python3", ["-c", skript, ordner], { env: { ...process.env, PYTHONIOENCODING: "utf-8" } }).toString().trim(), "Videos/01 Kür.mp4");
    const { readFileSync } = await import("node:fs");
    const raus = await auspacken(new Blob([readFileSync(join(ordner, "n.zip"))]));
    assert.equal(await raus.get("Ordner/Tanz.json").text(), '{"a":1}');
    assert.equal((await raus.get("Ordner/Videos/01 Kür.mp4").text()).length, 4000);
  } finally { rmSync(ordner, { recursive: true, force: true }); }
});
