// Speicher im Browser (IndexedDB): Tänze als Objekte, Musik und Videos als Blob getrennt, Vorlagen (Saal, Gruppe).
// Der Name „wostehich“ stammt vom ersten App-Namen und bleibt: So findet Tanz mit mir die vorhandenen Tänze wieder.
// Videos sind nach ihrer Video-Id abgelegt (nicht nach Tanz): Eine Kopie des Tanzes nutzt dasselbe Video.
import { auspacken, istPaket, tanzdateiIn, videoIn } from "./paket.js";

const DB_NAME = "wostehich";
const DB_VERSION = 3;
let dbVersprechen = null;
let blockadeMelden = () => {};
// Rückmeldung, wenn ein anderer Tab mit älterer Version die Erweiterung des Speichers blockiert (true) bzw. wieder frei (false)
export function beiBlockade(fn) { blockadeMelden = fn; }

function db() {
  if (!dbVersprechen) {
    dbVersprechen = new Promise((ok, fehler) => {
      const anfrage = indexedDB.open(DB_NAME, DB_VERSION);
      anfrage.onupgradeneeded = () => {
        const d = anfrage.result;
        if (!d.objectStoreNames.contains("taenze")) d.createObjectStore("taenze", { keyPath: "id" });
        if (!d.objectStoreNames.contains("musik")) d.createObjectStore("musik");
        if (!d.objectStoreNames.contains("videos")) d.createObjectStore("videos");
        if (!d.objectStoreNames.contains("vorlagen")) d.createObjectStore("vorlagen", { keyPath: "id" });
      };
      // Ein anderer Tab hält die alte Version offen und gibt sie nicht frei (z. B. von Safari stillgelegt):
      // weiter warten, aber Bescheid geben. Sobald er schließt, geht es von selbst weiter.
      anfrage.onblocked = () => blockadeMelden(true);
      anfrage.onsuccess = () => {
        blockadeMelden(false);
        // Neuere Version der App in einem anderen Fenster will die Datenbank erweitern: freigeben
        anfrage.result.onversionchange = () => { anfrage.result.close(); dbVersprechen = null; };
        // Das iPhone trennt die Verbindung, wenn die App länger im Hintergrund war: beim nächsten Zugriff neu verbinden
        anfrage.result.onclose = () => { dbVersprechen = null; };
        ok(anfrage.result);
      };
      anfrage.onerror = () => { dbVersprechen = null; fehler(anfrage.error); }; // nächster Zugriff versucht es neu
    });
  }
  return dbVersprechen;
}

// Verbindung verloren („Connection to Indexed Database server lost“, „closing“): einmal neu verbinden und wiederholen
async function mitVerbindung(schritt) {
  try { return await schritt(); } catch (e) {
    if (!e || !(e.name === "InvalidStateError" || /connection|closing/i.test(e.message || ""))) throw e;
    dbVersprechen = null;
    return schritt();
  }
}

const vorgang = (store, modus, arbeit) => mitVerbindung(() => einVorgang(store, modus, arbeit));
async function einVorgang(store, modus, arbeit) {
  const d = await db();
  return new Promise((ok, fehler) => {
    const tx = d.transaction(store, modus);
    const ergebnis = arbeit(tx.objectStore(store));
    // Safari liefert bei abgelehnten Daten oft tx.error = null; der Grund steht dann an der Anfrage
    const grund = () => (ergebnis && ergebnis.error) || tx.error || new Error("Der Browser hat das Speichern ohne Angabe von Gründen abgelehnt.");
    let fertig = false;
    tx.oncomplete = () => { fertig = true; ok(ergebnis && "result" in ergebnis ? ergebnis.result : undefined); };
    tx.onerror = () => { if (!fertig) { fertig = true; fehler(grund()); } };
    tx.onabort = () => { if (!fertig) { fertig = true; fehler(grund()); } };
  });
}

// Datei (Blob) speichern. Safari lehnt manche Dateien ab („Error preparing Blob/File data to be stored in object
// store“, vor allem beim privaten Surfen); dann als reinen Datenblock (ArrayBuffer) noch einmal versuchen.
async function blobSpeichern(store, id, blob) {
  try {
    await vorgang(store, "readwrite", (s) => s.put(blob, id));
  } catch (e1) {
    let daten;
    try { daten = await blob.arrayBuffer(); } catch (e) { throw e1; }
    try {
      await vorgang(store, "readwrite", (s) => s.put({ daten, typ: blob.type || "", name: blob.name || "" }, id));
    } catch (e2) {
      const text = (e) => (e && e.name && e.name !== "Error" ? e.name + ": " : "") + ((e && e.message) || String(e));
      throw new Error(text(e2) + (text(e2) !== text(e1) ? " (zuvor: " + text(e1) + ")" : ""));
    }
  }
}

async function blobLaden(store, id) {
  const w = await vorgang(store, "readonly", (s) => s.get(id));
  if (w && w.daten instanceof ArrayBuffer) return new Blob([w.daten], { type: w.typ || "" });
  return w || null;
}

export const alleVorlagen = () => vorgang("vorlagen", "readonly", (s) => s.getAll());
export const vorlageSpeichern = (v) => vorgang("vorlagen", "readwrite", (s) => s.put(v));
export const vorlageLoeschen = (id) => vorgang("vorlagen", "readwrite", (s) => s.delete(id));
export const alleTaenze = () => vorgang("taenze", "readonly", (s) => s.getAll());
export const tanzLaden = (id) => vorgang("taenze", "readonly", (s) => s.get(id));
export const tanzSpeichern = (tanz) => tanzMitMusikSpeichern(tanz, []);

// Welchen Stand jedes Tanzes dieses Fenster kennt. Liegt beim Speichern ein anderer im Speicher, hat ein anderes Fenster
// den Tanz geändert oder gelöscht: Dann nicht überschreiben (Prüfung 23.12.2026), sondern Fehler mit
// e.anderswo = "geaendert" | "geloescht".
const staende = new Map();
const standVon = (t) => `${t.geaendertAm}/${t.gesichertAm || 0}`;
export const standMerken = (t) => { staende.set(t.id, standVon(t)); };
function anderswo(da) {
  return Object.assign(new Error(`Der Tanz wurde in einem anderen Fenster ${da ? "geändert" : "gelöscht"}. Bitte die Seite neu laden.`), { anderswo: da ? "geaendert" : "geloescht" });
}

// Änderungen sofort speichern (die App kann jederzeit geschlossen werden). Läuft schon ein Speichern, wird danach
// einmal der neueste Stand geschrieben. kopie(tanz) macht den Schnappschuss; fehler(e) meldet ein Scheitern.
// Die zurückgegebene Funktion liefert ein Versprechen, das erfüllt ist, wenn alles gespeichert ist.
export function sofortSpeicher(kopie, fehler) {
  let laeuft = null, offen = null;
  return (tanz) => {
    offen = tanz;
    if (!laeuft) laeuft = (async () => {
      try {
        while (offen) { const t = kopie(offen); offen = null; await tanzMitMusikSpeichern(t, [], { pruefen: true }); }
      } catch (e) { offen = null; fehler(e); } finally { laeuft = null; }
    })();
    return laeuft;
  };
}
export const musikLaden = (id) => blobLaden("musik", id);
export const musikSpeichern = (id, blob) => blobSpeichern("musik", id, blob);

// Tanz und seine Musik zusammen in einem Schritt: Bricht etwas ab, bleibt beides beim alten Stand.
// pruefen: nur, wenn kein anderes Fenster den Tanz inzwischen geändert hat.
// musik = [[Kennung, Blob|null]]; null löscht den Eintrag. Lieder liegen unter „stueck-…“, die gesamte Musik unter der Tanz-Id.
export async function tanzMitMusikSpeichern(tanz, musik, { pruefen = false } = {}) {
  const versuch = (werte) => mitVerbindung(async () => {
    const d = await db();
    await new Promise((ok, nein) => {
      const tx = d.transaction(musik.length ? ["taenze", "musik"] : ["taenze"], "readwrite"), vorher = staende.get(tanz.id);
      let grund = null;
      tx.oncomplete = () => ok();
      tx.onerror = tx.onabort = () => {
        if (vorher === undefined) staende.delete(tanz.id); else staende.set(tanz.id, vorher);
        nein(grund || tx.error || new Error("Der Browser hat das Speichern ohne Angabe von Gründen abgelehnt."));
      };
      const put = (store, ...x) => { const r = store.put(...x); r.onerror = () => { grund = grund || r.error; }; return r; };
      const schreiben = () => {
        for (const [id, w] of werte) if (w) put(tx.objectStore("musik"), w, id); else tx.objectStore("musik").delete(id);
        const stand = standVon(tanz);
        put(tx.objectStore("taenze"), tanz).onsuccess = () => staende.set(tanz.id, stand);
      };
      const versuchen = (fn) => { try { fn(); } catch (e) { grund = e; tx.abort(); } };
      if (!pruefen || vorher === undefined) { versuchen(schreiben); return; }
      const da = tx.objectStore("taenze").get(tanz.id);
      da.onsuccess = () => versuchen(() => { if (!da.result || standVon(da.result) !== staende.get(tanz.id)) throw anderswo(da.result); schreiben(); });
    });
  });
  try { await versuch(musik); } catch (e) {
    if (e.anderswo || !musik.length) throw e; // wie blobSpeichern: manche Safari-Fassungen wollen reine Daten
    const roh = [];
    for (const [id, b] of musik) roh.push([id, b && { daten: await b.arrayBuffer(), typ: b.type || "", name: b.name || "" }]);
    await versuch(roh);
  }
}

// Wellenform eines Tanzes (das Auswerten der ganzen Musik dauert am Handy einige Sekunden); schluessel = Kennung der Musik
export const welleLaden = async (id, schluessel) => { const w = await vorgang("musik", "readonly", (s) => s.get("welle-" + id)); return w && w.schluessel === schluessel ? w.spitzen : null; };
export const welleSpeichern = (id, schluessel, spitzen) => vorgang("musik", "readwrite", (s) => s.put({ schluessel, spitzen }, "welle-" + id));

// Lieder löschen, die kein Tanz mehr benutzt
let nochGebraucht = () => [];
export const musikBehalten = (fn) => { nochGebraucht = fn; };
// „alt-<Zeit>-…“: von einer neuen abgelöste Musik, solange „Rückgängig“ sie braucht; Reste gehen nach einem Tag weg
export const musikFreigeben = (ids) => vorgang("musik", "readwrite", (s) => { let r; for (const id of ids) r = s.delete(id); return r; });
export async function musikAufraeumen() {
  const gebraucht = new Set([...(await alleTaenze()).flatMap((t) => (t.stuecke || []).map((s) => s.datei)), ...nochGebraucht()]);
  for (const k of await vorgang("musik", "readonly", (s) => s.getAllKeys())) {
    const uebrig = String(k).startsWith("stueck-") || (String(k).startsWith("alt-") && Date.now() - Number(String(k).split("-")[1]) > 86400000);
    if (uebrig && !gebraucht.has(k)) await vorgang("musik", "readwrite", (s) => s.delete(k));
  }
}

export const videoSpeichern = (id, blob) => blobSpeichern("videos", id, blob);

// Safari legt von einem Ausschnitt einer Datei (Blob.slice) die ganze Datei ab: Jedes Video aus einer ZIP lag bis Version 49 als
// komplette ZIP im Speicher, zu sehen erst nach dem nächsten Start (nachgestellt 23.12.2026 in WebKit 27.2, dauerhaftes Profil).
// Deshalb vor dem Speichern kopieren, in Stücken: Ein großes Video passt am iPhone nicht am Stück in den Arbeitsspeicher.
const STUECK = 8 * 1024 * 1024;
export async function eigenstaendig(datei) {
  const teile = [];
  for (let i = 0; i < datei.size; i += STUECK) teile.push(new Blob([await datei.slice(i, i + STUECK).arrayBuffer()]));
  return new File(teile, datei.name || "", { type: datei.type });
}

// So abgelegte Videos wieder herausholen und richtig speichern: Die ZIP enthält alles, was man dafür braucht
export async function videoLaden(id) {
  const b = await blobLaden("videos", id);
  if (!b || !(await istPaket(b))) return b;
  const paket = await auspacken(b), v = videoIn(paket, (JSON.parse(await tanzdateiIn(paket).text()).videoDateien || {})[id]);
  if (!v) return b;
  try { const eigen = await eigenstaendig(v); await videoSpeichern(id, eigen); return eigen; } catch (e) { return v; } // zu wenig Platz: wenigstens abspielen
}

// Für Fehlermeldungen: belegter und freier Platz laut Browser (Bytes) oder null
export async function platz() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const { usage, quota } = await navigator.storage.estimate();
      return { belegt: usage || 0, frei: Math.max(0, (quota || 0) - (usage || 0)) };
    }
  } catch (e) { /* nicht unterstützt */ }
  return null;
}
export const videoIds = () => vorgang("videos", "readonly", (s) => s.getAllKeys());

// Video löschen, wenn kein anderer Tanz (z. B. eine Kopie) es noch nutzt
export async function videoLoeschen(id, ausserTanz) {
  const andere = (await alleTaenze()).filter((t) => t.id !== ausserTanz && (t.videos || []).some((v) => v.id === id));
  if (!andere.length) await vorgang("videos", "readwrite", (s) => s.delete(id));
}

// Videos ohne Tanz (bis Version 53 blieben welche liegen) wegräumen. Erst, wenn sie bei einem früheren Start vor mehr als
// einem Tag auch schon übrig waren: Ein anderes Fenster könnte gerade eins übernehmen. gemerkt: { Id: seit }; Ergebnis: neu gemerkte
export async function videosAufraeumen(gemerkt, jetzt = Date.now()) {
  const benutzt = new Set((await alleTaenze()).flatMap((t) => (t.videos || []).map((v) => v.id))), neu = {};
  for (const id of await videoIds()) {
    if (benutzt.has(id)) continue;
    if (jetzt - (gemerkt[id] || jetzt) > 86400000) await videoLoeschen(id, null); else neu[id] = gemerkt[id] || jetzt;
  }
  return neu;
}

export async function tanzLoeschen(id) {
  const t = await tanzLoeschenVorbereiten(id);
  await vorgang("taenze", "readwrite", (s) => s.delete(id));
  await vorgang("musik", "readwrite", (s) => s.delete(id));
  await vorgang("musik", "readwrite", (s) => s.delete("welle-" + id));
  for (const v of t) await videoLoeschen(v, id);
  await musikAufraeumen();
}

async function tanzLoeschenVorbereiten(id) {
  const t = await tanzLaden(id);
  return ((t && t.videos) || []).map((v) => v.id);
}

// Bitte an den Browser, die Daten nicht bei Platzmangel zu löschen
export async function dauerhaftBitten() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch (e) { /* nicht unterstützt */ }
  return false;
}
