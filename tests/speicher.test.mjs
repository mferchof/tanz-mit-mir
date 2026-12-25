// Speicher ohne Browser: nachgebautes indexedDB, dessen erstes Öffnen scheitert
import test from "node:test";
import assert from "node:assert/strict";

test("Öffnen des Speichers scheitert einmal: der nächste Zugriff versucht es neu", async () => {
  let versuche = 0;
  globalThis.indexedDB = { open() {
    const anfrage = {};
    versuche += 1;
    const klappt = versuche > 1;
    queueMicrotask(() => {
      if (!klappt) { anfrage.error = new Error("gerade gestört"); return anfrage.onerror(); }
      anfrage.result = { transaction() {
        const tx = { objectStore: () => ({ getAll: () => ({ result: [] }) }) };
        queueMicrotask(() => tx.oncomplete());
        return tx;
      } };
      anfrage.onsuccess();
    });
    return anfrage;
  } };
  const S = await import("../web/js/speicher.js");
  await assert.rejects(S.alleVorlagen(), /gerade gestört/);
  assert.deepEqual(await S.alleVorlagen(), []);
  assert.equal(versuche, 2);
});
