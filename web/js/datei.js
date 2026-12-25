// Tanzdatei: eine JSON-Datei mit Tanz und (base64) Musik. Endung .tanz-mit-mir.json (vor 1.0 .narren-navi.json
// und .wostehich.json, beide werden weiter gelesen), damit iPhone und Co. sie als JSON erkennen und in der Dateien-App auswählen lassen.
// Mit Videos: eine ZIP-Datei (js/paket.js) mit derselben JSON-Datei und den Videos, Endung .tanz-mit-mir.zip.
// Vorlagen-Datei: Säle und Gruppen, Endung .tanz-mit-mir-vorlagen.json.
import { musikLaden } from "./speicher.js";
import { auspacken, istPaket, packen, pruefsumme, tanzdateiIn, videoIn } from "./paket.js";
import { FORMAT, FORMAT_VERSION, VORLAGEN_FORMAT, falscheDatei, kopie, tanzPruefen, vorlagenDateiPruefen } from "./modell.js";

export const ENDUNG = ".tanz-mit-mir.json";
export const PAKET_ENDUNG = ".tanz-mit-mir.zip";
export const VORLAGEN_ENDUNG = ".tanz-mit-mir-vorlagen.json";

function blobZuBase64(blob) {
  return new Promise((ok, fehler) => {
    const leser = new FileReader();
    leser.onload = () => ok(String(leser.result).split(",", 2)[1] || "");
    leser.onerror = () => fehler(leser.error);
    leser.readAsDataURL(blob);
  });
}

function base64ZuBlob(b64, typ) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: typ || "application/octet-stream" });
}

export function dateiname(tanz, zumUeben, endung = ENDUNG) {
  const basis = (tanz.name || "Tanz").replace(/[\\/:*?"<>|]+/g, "").trim() || "Tanz";
  return basis + (zumUeben ? " (zum Üben)" : "") + endung;
}

const ARTEN = { "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "video/x-m4v": "m4v", "audio/wav": "wav" };
// schon berechnete Prüfsummen (Video-Id → { groesse, summe }): Umschalten im Fenster soll nicht alles neu lesen
const summen = new Map();

// optionen: { fotos: bool, aufstellungsFotos: bool, zumUeben: bool, videos: Map(Video-Id → Blob) | null,
//   fortschritt(Anteil 0–1), abbruch: AbortSignal }
export async function tanzZuDatei(tanz, musikBlob, optionen = {}) {
  const t = kopie(tanz);
  if (!optionen.fotos) for (const p of t.personen) p.foto = null;
  if (!optionen.aufstellungsFotos) for (const a of t.aufstellungen) a.foto = null;
  if (optionen.zumUeben) t.nurAnsehen = true;
  delete t.gesichertAm; delete t.uebernommenAm;
  // Aus mehreren Liedern: die Lieder selbst mitgeben, das andere Gerät setzt sie wieder zusammen (die fertige Musik ist
  // unkomprimiert und ein Vielfaches so groß). Fehlt eins, kommt die fertige Musik in die Datei.
  let stuecke = null;
  if ((t.stuecke || []).length) {
    stuecke = {};
    for (const s of t.stuecke) if (!stuecke[s.datei]) {
      const b = await musikLaden(s.datei);
      if (!b) { stuecke = null; t.stuecke = []; break; }
      stuecke[s.datei] = { typ: b.type, daten: await blobZuBase64(b) };
    }
  }
  t.version = stuecke ? FORMAT_VERSION : 1;
  const inhalt = {
    format: FORMAT, version: t.version, erstelltAm: new Date().toISOString(),
    tanz: t, ...(stuecke ? { stuecke } : {}),
    musik: musikBlob && !stuecke ? { name: tanz.musik?.name || "musik", typ: musikBlob.type, daten: await blobZuBase64(musikBlob) } : null,
  };
  const videos = (t.videos || []).filter((v) => optionen.videos && optionen.videos.get(v.id));
  if (!videos.length) return new File([JSON.stringify(inhalt)], dateiname(tanz, optionen.zumUeben), { type: "application/json" });
  inhalt.videoDateien = {};
  const eintraege = [], alles = videos.reduce((s, v) => s + optionen.videos.get(v.id).size, 0) || 1;
  let gelesen = 0;
  for (const [i, v] of videos.entries()) {
    const blob = optionen.videos.get(v.id), endung = (/\.([a-z0-9]{2,4})$/i.exec(blob.name || "") || [])[1] || ARTEN[blob.type] || "mp4";
    const name = `Videos/${String(i + 1).padStart(2, "0")} ${v.name.replace(/[\\/:*?"<>|]+/g, "").trim() || "Video"}.${endung}`;
    inhalt.videoDateien[v.id] = { datei: name, typ: blob.type || "" };
    let bekannt = summen.get(v.id);
    if (!bekannt || bekannt.groesse !== blob.size) {
      bekannt = { groesse: blob.size, summe: await pruefsumme(blob, (n) => { gelesen += n; optionen.fortschritt && optionen.fortschritt(gelesen / alles); }, optionen.abbruch) };
      summen.set(v.id, bekannt);
    } else gelesen += blob.size;
    eintraege.push({ name, blob, summe: bekannt.summe });
  }
  const json = new Blob([JSON.stringify(inhalt)], { type: "application/json" });
  eintraege.unshift({ name: "Tanz" + ENDUNG, blob: json, summe: await pruefsumme(json) });
  return new File([packen(eintraege)], dateiname(tanz, optionen.zumUeben, PAKET_ENDUNG), { type: "application/zip" });
}

// optionen: { fotos: bool }
export function vorlagenZuDatei(vorlagen, optionen = {}) {
  const liste = kopie(vorlagen);
  if (!optionen.fotos) for (const v of liste) for (const p of v.personen || []) p.foto = null;
  const text = JSON.stringify({ format: VORLAGEN_FORMAT, version: 1, erstelltAm: new Date().toISOString(), vorlagen: liste });
  return new File([text], "Tanz mit mir Vorlagen" + VORLAGEN_ENDUNG, { type: "application/json" });
}

// Ergebnis: { tanz, musik: Blob|null, stuecke: Map(Kennung → Blob), videos: Map(Video-Id → File) } oder bei einer Vorlagen-Datei { vorlagen: [...] }.
// Wirft Error mit verständlichem Text.
export async function dateiZuTanz(datei) {
  try { return await dateiLesen(datei); } catch (e) {
    if (e && e.name === "Error") throw e; // selbst formuliert
    console.warn(e);
    throw new Error("Die Datei ist beschädigt. Bitte noch einmal schicken lassen oder neu übertragen.");
  }
}
async function dateiLesen(datei) {
  const falsch = falscheDatei(datei, "tanz");
  if (falsch) throw new Error(falsch);
  let inhalt, paket = null;
  if (await istPaket(datei)) {
    paket = await auspacken(datei);
    datei = tanzdateiIn(paket);
    if (!datei) throw new Error("In dieser ZIP-Datei ist kein Tanz von „Tanz mit mir“.");
  }
  try {
    inhalt = JSON.parse(await datei.text());
  } catch (e) {
    throw new Error("Die Datei lässt sich nicht lesen. Ist es eine Tanzdatei von „Tanz mit mir“?");
  }
  if (inhalt && inhalt.format === VORLAGEN_FORMAT) return { vorlagen: vorlagenDateiPruefen(inhalt) };
  if (!inhalt || inhalt.format !== FORMAT) throw new Error("Das ist keine Tanzdatei von „Tanz mit mir“.");
  if (inhalt.version > FORMAT_VERSION) throw new Error("Die Datei stammt aus einer neueren Version der App. Bitte die App aktualisieren.");
  const tanz = tanzPruefen(inhalt.tanz);
  const musik = inhalt.musik && inhalt.musik.daten ? base64ZuBlob(inhalt.musik.daten, inhalt.musik.typ) : null;
  const stuecke = new Map(Object.entries(inhalt.stuecke || {}).filter(([, x]) => x && x.daten).map(([k, x]) => [k, base64ZuBlob(x.daten, x.typ)]));
  if (!stuecke.size) tanz.stuecke = [];
  const videos = new Map();
  if (paket) for (const [id, x] of Object.entries(inhalt.videoDateien || {})) { const v = videoIn(paket, x); if (v) videos.set(id, v); }
  return { tanz, musik, stuecke, videos };
}

// Teilen-Menü des Geräts, sonst herunterladen. Ergebnis: "geteilt" | "geladen" | "abgebrochen" (das iPhone
// meldet das auch, wenn es die Datei gespeichert hat) | "unklar" (Teilen ging nicht)
export async function weitergeben(datei) {
  if (navigator.canShare && navigator.share) {
    try {
      if (navigator.canShare({ files: [datei] })) {
        // Nur die Datei, ohne title/text: Das iPhone legt beides bei „In Dateien sichern“ als eigene Textdatei daneben
        await navigator.share({ files: [datei] });
        return "geteilt";
      }
    } catch (e) {
      if (e && e.name === "AbortError") return "abgebrochen";
      // Sonst herunterladen; als App auf dem Home-Bildschirm geht das am iPhone nicht
      if (matchMedia("(display-mode: standalone)").matches && matchMedia("(pointer: coarse)").matches) return "unklar";
    }
  }
  herunterladen(datei);
  return "geladen";
}

export function herunterladen(datei) {
  const url = URL.createObjectURL(datei);
  const a = document.createElement("a");
  a.href = url;
  a.download = datei.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 300000);
}
