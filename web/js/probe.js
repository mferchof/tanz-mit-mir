// Die Tanzansicht für Probe und Üben (Nutzer 22.12.2026: „Gruppe und Ich sind doch im Prinzip das gleiche, der
// Unterschied ist nur der Fokus“; Prototyp „Laufband“ mit den Teile-Tasten): eine Ansicht, oben rechts der Fokus.
// Fokus „Alle“: niemand hervorgehoben. Fokus auf eine Person (je Tanz und Gerät gemerkt): ihr Kreis hervorgehoben, ihre
// Notiz. Wer fehlt, steht im selben Fenster und ist immer grau.
// Mitte: Umschalter Video | Aufstellung | Teile; gezeigt wird, was zur Stelle in der Musik passt. Auf großen
// Bildschirmen steht alles drei nebeneinander.
// Unten das Pult (js/pult.js): Überblick und Laufband zum Ziehen, Teile als Tasten, „Nochmal“ ab dem Startpunkt.
// Startpunkt: die zuletzt gewählte Stelle (gezogen, angetippt, Teil, ± 5 s); dorthin führen „Nochmal“ und das
// Wiederholen zurück.
// „+“: an der aktuellen Stelle ein Video, ein Foto (neue oder laufende Aufstellung) oder einen Teil hinzufügen.
// Aufbau: Das Gerüst steht in index.html (#probe). Bei jedem Bild wird nur nachgeführt, was sich ändert (Texte,
// Balken, Video); neu gebaut werden nur Teile und das Fenster über dem Spieler, wenn sich dort etwas ändert.
import * as M from "./modell.js";
import * as S from "./speicher.js";
import * as B from "./buehne.js";
import * as T from "./tonsuche.js";
import { tonspur } from "./filmton.js";
import * as Z from "./zeitleiste.js";
import * as P from "./pult.js";
import { neueUhr } from "./uhr.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const zeit = (t) => { t = Math.max(0, t); const m = Math.floor(t / 60), s = Math.floor(t % 60); return `${m}:${String(s).padStart(2, "0")}`; };
const zeitGenau = (t) => { const neg = t < 0; t = Math.abs(t); const m = Math.floor(t / 60); return `${neg ? "−" : ""}${m}:${(t - m * 60).toFixed(1).padStart(4, "0").replace(".", ",")}`; };
const { hell } = M;

const wurzel = $("#probe");
const audio = $("#pr-audio");
audio.preservesPitch = true; audio.webkitPreservesPitch = true; // einmal, nicht bei jedem Start
const leer = $("#pr-video"); // steht vorn, wenn es an der Stelle kein Video gibt
let video = leer;            // das Video, das vorn steht (trägt die Id „pr-video“)
const plan = $("#pr-plan");

const WAHL = { vorlauf: [0, 2, 5, 10], pause: [0, 3, 5, 10], tempo: [1, 0.9, 0.75] };
const gemerkt = (() => { try { return JSON.parse(localStorage.getItem("probe") || "{}"); } catch (e) { return {}; } })();
const wahl = (art, w, vorgabe) => (WAHL[art].includes(w) ? w : vorgabe);

const z = {
  tanz: null, musikBlob: null, musikUrl: null, zurueck: null, vorbereiten: null, lieder: null, vorlage: null, foto: null, loeschen: null, sichern: null,
  seqId: "ganz", start: 0,  // gewählter Teil und Startpunkt (Sekunden)
  fokus: null,              // Person im Mittelpunkt (localStorage „ich:<Tanz-Id>“, „-“ oder nichts = alle)
  fehlen: new Set(),        // gilt nur für diese Probe (sessionStorage)
  gross: false,             // Aufstellung füllt den Bildschirm (Antippen, Nutzer 24.12.2026)
  reiter: "auf",            // "vid" | "auf" | "teile"; am großen Bildschirm heißt "vid": das Video steht daneben
  vonHinten: gemerkt.vonHinten === true,
  spiegeln: localStorage.getItem("videoSpiegelnAn") === "1", // Video wie ein Spiegel, nur wenn eingeschaltet (je Gerät)
  // Einstellungen je Gerät. Vorlauf seit dem Pult voreingestellt 0 (Fassung 2): „Nochmal“ und Teile sollen sofort spielen
  wiederholen: gemerkt.wiederholen !== false, vorlauf: gemerkt.fassung === 2 ? wahl("vorlauf", gemerkt.vorlauf, 0) : 0,
  pause: wahl("pause", gemerkt.pause, 5), tempo: wahl("tempo", gemerkt.tempo, 1),
  zieh: null,               // Stelle unter dem Finger, solange am Pult gezogen wird
  spitzen: null, welleWartet: false, bandStand: 0,
  // stopp | stille (Vorlauf vor dem Anfang der Musik) | spielt | pause (zwischen zwei Wiederholungen)
  phase: "stopp", phaseEnde: 0,
  fenster: null,            // null | "neu" | "aendern" | "videos"
  filmId: null, filmAusListe: false, // Fenster „videos“: das eine Video, das bearbeitet wird (null = Liste)
  laedt: false,             // Musik, Videos und Wellenform werden geholt; so lange ist die Bedienung gesperrt
  bilder: [],               // entpackte Fotos, damit sie es bleiben
  dateien: new Map(),       // Videos dieses Tanzes (Id → Datei), beim Öffnen geholt
  wenFehlt: false,          // Personenliste: antippen = ansehen oder „fehlt heute“
  bau: null,                // Datei zum Sichern oder Weitergeben, während das Blatt offen ist
  neu: null, aendern: null, // Sequenz in Arbeit
  vorhanden: new Set(),     // Videos mit Datei auf diesem Gerät
  nurHier: new Map(),       // Videos, die der Browser nicht speichern wollte: nur bis zum Schließen (Id → Datei)
  ton: new Map(),           // Zuordnung je Video in dieser Sitzung: sucht | sicher | unsicher | nicht | fehler | hand
  tonGrund: new Map(),      // warum die Tonsuche nicht ging (Id → Satz)
  funde: new Map(),
  schreibt: new Set(),      // Videos, die gerade auf dem Gerät abgelegt werden
  liest: null,              // Versprechen, solange die Länge neuer Videos gelesen wird; so lange bleibt der Tanz offen
  mix: null, schlange: Promise.resolve(),
  videoId: null, videoUrl: null,
  quelle: "musik",          // was gerade zu hören ist und den Takt angibt: "musik" | "video" (nur während phase "spielt")
  tonId: null, tonStelle: 0, // Video, dessen Ton läuft, und die zuletzt gültige Stelle in der Musik
  wunsch: null,             // gewähltes Video, wenn es an einer Stelle mehrere gibt (sonst das neueste)
  hinzuBei: 0, hinzuTon: false, // „+“: Stelle beim Öffnen des Fensters; Videos über den Ton suchen oder hier einsetzen
  portraits: new Map(),
  offen: false,
  verloren: false,          // der Browser hat Musik oder ein Video geleert (nachsehen)
  unladbar: new Set(),      // Videos, die sich beim letzten Laden nicht laden ließen
  zuletzt: 0,               // letzte sichere Stelle in der Musik: Eine geleerte Musik steht wieder auf 0
};

// ---------- Öffnen und Schließen ----------

// Handy (F16/F23): schmaler als 700 px oder schmale Seite unter 500 px. Dort kein Weg ins Vorbereiten.
export const HANDY = matchMedia("(max-width: 699.98px), (max-height: 499.98px)");

// foto(aId, datei|null, bei, neuBei): Aufstellungsfoto aufnehmen bzw. die Köpfe darin antippen (nur bei bearbeitbaren
// Tänzen); neuBei = Stelle, an der das Foto eine neue Aufstellung wird;
// bei = { zeit, seqId, start }: Stelle, an der die Ansicht danach wieder öffnet
// loeschen(): Tanz vom Gerät löschen und zur Übersicht (am Handy der einzige Weg, Nutzer 22.12.2026)
// sichern = { datei(tanz, musik, optionen) → File, teilen(File) und weitergeben(File) → "geteilt" | "geladen" | "abgebrochen" } (nur bearbeitbare Tänze)
// lieder(tanz, musik): Schnittplatz öffnen (nur bearbeitbare Tänze)
// vorlage = { speichern(tanz), gruppe(tanz) → Zahl neuer Personen | null } (nur bearbeitbare Tänze)
export async function oeffnen({ tanz, musik, zurueck, vorbereiten = null, lieder = null, vorlage = null, foto = null, loeschen = null, sichern = null, eigen = null, videoWeg = null, bei = null, sichtbar = () => {} }) {
  z.tanz = tanz; z.musikBlob = musik; z.zurueck = zurueck; z.vorbereiten = vorbereiten; z.lieder = lieder; z.foto = foto; z.loeschen = loeschen;
  z.sichern = sichern; z.vorlage = vorlage; z.eigen = eigen; z.videoWeg = videoWeg;
  filmeWeg(); z.bilder = []; z.dateien = new Map(); z.filmId = null; z.wenFehlt = false; z.laedt = true;
  z.seqId = "ganz"; z.start = 0; z.zieh = null; z.phase = "stopp"; z.fenster = null; z.neu = null; z.aendern = null;
  z.ton.clear(); z.tonGrund.clear(); z.funde.clear(); z.wunsch = null; z.mix = null; z.schlange = Promise.resolve();
  if (!bei) z.reiter = "auf"; // Nutzer 23.12.2026: Standard ist die Aufstellung, das Video bei Bedarf
  z.quelle = "musik"; z.tonId = null; soll = null; z.gross = false;
  z.fehlen = fehlenGemerkt();
  z.fokus = fokusGemerkt();
  z.portraits.clear();
  for (const p of tanz.personen) if (p.foto) { const img = new Image(); img.onload = () => { letzteBuehne = ""; }; img.src = p.foto; z.portraits.set(p.id, img); }
  // Liste nicht lesbar: jedes Video einzeln versuchen, statt den Tanz ohne Videos zu zeigen
  try { z.vorhanden = new Set(await S.videoIds()); } catch (e) { z.vorhanden = new Set((tanz.videos || []).map((v) => v.id)); }
  if (z.musikUrl) URL.revokeObjectURL(z.musikUrl);
  z.musikUrl = musik ? URL.createObjectURL(musik) : null;
  if (z.musikUrl) audio.src = z.musikUrl; else audio.removeAttribute("src");
  audio.currentTime = 0; z.ladeStelle = 0;
  const welle = WELLENFORM ? welleRechnen(tanz, musik) : null;
  if (bei) {
    if ((tanz.sequenzen || []).some((s) => s.id === bei.seqId)) z.seqId = bei.seqId;
    z.start = M.klemme(bei.start || 0, 0, dauer());
    if (bei.zeit > 0 && z.musikUrl) z.ladeStelle = bei.zeit; // gesetzt, sobald die Musik geladen ist
  }
  $("#pr-name").textContent = tanz.name || "Tanz";
  wurzel.hidden = false;
  document.documentElement.classList.add("probe-offen");
  z.offen = true;
  z.verloren = false;
  aufbauen();
  cancelAnimationFrame(taktNr); // schon offen (z. B. nach „Lieder und Schnitt“): keine zweite Bildschleife
  taktNr = requestAnimationFrame(takt);
  const fertig = allesLaden(tanz, welle);
  sichtbar();
  const ganz = await fertig;
  if (z.tanz !== tanz || !z.offen) return;
  fehlendeMelden(ganz);
  sichernNachfragen();
  if (z.verloren) nachsehen();
}

// Wirklich alles laden, dann erst die Bedienung freigeben (Nutzer 23.12.2026: „Dann dauert es zwar am Anfang länger, aber die
// Bedienung zu Beginn ist nicht unbefriedigend“). Das iPhone lädt Musik und Video sonst erst beim ersten Abspielen und übergeht
// bis dahin Sprünge. Jedes Video läuft einmal stumm an; bereit bleiben danach nur das erste und das nächste. Die Musik kommt
// zuletzt: Zuerst geladen, war sie nach fünf Videos am iPhone nicht mehr bereit
// (Nutzer 23.12.2026: Start erst nach Sekunden, Sprünge verpuffen; mit einem einzigen langen Video ging es).
// Keine Gesamtfrist; nach TROTZDEM kann man selbst abkürzen, und jeder Schritt hat eine Frist.
const TROTZDEM = 10000, SCHRITT_FRIST = 15000;
const hoechstens = (versprechen, ms) => Promise.race([Promise.resolve(versprechen).catch(() => {}), new Promise((r) => setTimeout(r, ms))]);
const ereignis = (el, art, ms) => hoechstens(new Promise((r) => el.addEventListener(art, r, { once: true })), ms);
async function hinspringen(el, t) {
  if (el.currentTime === t && !el.seeking) return;
  const da = ereignis(el, "seeked", 3000);
  el.currentTime = t;
  await da;
}
// noch(): wird noch geladen? Nach „Trotzdem öffnen“ gehört das Element schon der Bedienung.
// Ergebnis: false, wenn der Browser dafür erst ein Tippen verlangt
// Meldet der Browser beim Laden oder Anlaufen einen Fehler, wird noch einmal geladen (WebKit scheitert manchmal an einer
// guten Datei, beim nächsten Mal geht es; gemessen 23.12.2026). Ohne das blieb das Video bis zum Schließen leer.
const LADE_VERSUCHE = 4;
const ereignisOderFehler = (el, art, ms) => hoechstens(Promise.race(["error", art].map((a) => new Promise((r) => el.addEventListener(a, r, { once: true })))), ms);
async function anlaufen(el, stelle, noch) {
  for (let n = 1; ; n++) {
    const wie = await einAnlauf(el, stelle, noch);
    if (!noch() || !el.error || n >= LADE_VERSUCHE) return wie !== "gesperrt";
    selbstLaden(el);
  }
}
async function einAnlauf(el, stelle, noch) {
  if (el.readyState < 1 && !el.error) await ereignisOderFehler(el, "loadedmetadata", SCHRITT_FRIST);
  if (el.readyState < 1 || el.error || !noch()) return "nein";
  el.muted = true;
  const da = ereignisOderFehler(el, "playing", SCHRITT_FRIST);
  const wie = await Promise.race([el.play().then(() => "ja", (e) => (e && e.name === "NotAllowedError" ? "gesperrt" : "nein")), new Promise((r) => setTimeout(r, SCHRITT_FRIST, "nein"))]);
  if (wie === "ja") await da;
  if (!noch() || el.error) return wie;
  el.pause();
  if (wie === "ja") await hinspringen(el, stelle);
  return wie;
}
// Die Musik wird beim Laden nur geholt und an ihre Stelle gelegt, nicht mehr stumm angespielt (bis Version 58 an drei Stellen,
// bis zu dreimal). Am iPhone lief sie dabei nie nachweisbar an: Das Öffnen dauerte dadurch lange, und danach kam sie erst nach
// Sekunden (Nutzer 23.12.2026). Den ersten Anlauf bekommt sie jetzt hörbar im Tippen auf Abspielen.
async function musikBereit(noch) {
  for (let n = 1; ; n++) {
    if (audio.readyState < 1 && !audio.error) await ereignisOderFehler(audio, "loadedmetadata", SCHRITT_FRIST);
    if (!noch()) return false;
    if (!audio.error || n >= LADE_VERSUCHE) break;
    selbstLaden(audio);
  }
  if (kaputt(audio)) return false;
  await hinspringen(audio, z.ladeStelle);
  return true;
}

// ---------- Messwerte (Menü) ----------
// Das iPhone verhält sich anders als jeder Browser auf dem Entwicklungsrechner. Deshalb hält die App fest, wie lange die Schritte
// beim Öffnen dauern und was nach dem Tippen auf Abspielen geschieht. Bleibt auf dem Gerät, ohne Namen, nur bis zum Schließen.
const mess = { laden: [], starts: [], jetzt: null, bewegt: true };
const MESS_ZEILEN = 14;
function messSchritt(text) {
  const jetzt = performance.now();
  if (mess.jetzt) mess.laden.push([mess.jetzt.text, jetzt - mess.jetzt.ab]);
  mess.jetzt = text ? { text, ab: jetzt } : null;
}
function messStart() {
  const neu = { ab: performance.now(), zeilen: [] };
  mess.starts = [...mess.starts.slice(0, 1), neu]; // der erste nach dem Öffnen und der letzte
}
function messen(text) {
  const s = mess.starts.at(-1);
  // Wiederholte Sprünge (sollPruefen) sollen den Rest nicht verdrängen
  if (s && s.zeilen.length < MESS_ZEILEN && s.zeilen.filter((x) => x[1] === text).length < 2) s.zeilen.push([performance.now() - s.ab, text, audio.currentTime]);
}
const MESS_ART = { play: "Start verlangt", playing: "Browser meldet: läuft", pause: "angehalten", waiting: "wartet auf Daten", stalled: "Daten stocken", seeking: "springt", seeked: "Sprung fertig", error: "Fehler", emptied: "geleert", loadedmetadata: "Musik geladen" };
for (const [art, text] of Object.entries(MESS_ART)) audio.addEventListener(art, () => { if (!z.laedt) messen(text); });
function messZeigen() {
  const s = (ms) => (ms / 1000).toFixed(1).replace(".", ","), stelle = (t) => t.toFixed(2).replace(".", ",");
  const zeilen = (l) => l.map(([a, b, c = ""]) => `<tr><td>${a}</td><td>${esc(b)}</td><td>${c}</td></tr>`).join("");
  const tafel = (titel, l) => `<h3>${titel}</h3><table>${zeilen(l)}</table>`;
  const system = (/OS (\d+[_\d]*) like Mac/.exec(navigator.userAgent) || [])[1];
  blatt(`<h2>Messwerte <button type="button" data-pr="blatt-zu">Fertig</button></h2>
    <div class="pr-mess"><p>Musik: ${z.musikBlob ? `${esc(z.musikBlob.type || "Art unbekannt")}, ${groesse(z.musikBlob.size)}, ${zeit(dauer())}` : "keine"}${system ? ` · iOS ${esc(system.replace(/_/g, "."))}` : ""}</p>
    ${tafel("Öffnen (Sekunden)", mess.laden.map(([t, ms]) => [s(ms), t]))}
    ${mess.starts.map((x, i) => tafel(i ? "Letztes Abspielen" : "Erstes Abspielen", x.zeilen.map(([ms, t, c]) => [s(ms), t, stelle(c)]))).join("")}</div>`);
}
async function allesLaden(tanz, welle) {
  const los = performance.now(), frei = $$("#probe > :not(#pr-lade, .pr-kopf, script), .pr-kopf > :not(.pr-zurueck, h1)");
  let abgekuerzt = false;
  const meins = () => z.tanz === tanz && z.offen && !abgekuerzt;
  // Die zuerst gebrauchten zuletzt: Sie bleiben bereit
  const videos = (tanz.videos || []).filter((v) => z.vorhanden.has(v.id)).sort((a, b) => a.start - b.start);
  const erstes = Math.max(0, videos.findIndex((v) => M.videoEnde(v) > z.ladeStelle));
  videos.push(...videos.splice(0, erstes)); videos.reverse();
  z.unladbar = new Set(); z.musikFehlt = false;
  const bilder = [...tanz.personen.map((p) => p.foto), ...tanz.aufstellungen.map((a) => a.foto && a.foto.bild)].filter(Boolean);
  const schritte = videos.length + 1 + (z.musikBlob ? 2 + !!welle : 0), kasten = $("#pr-lade"), trotzdem = $("#pr-lade-trotzdem"), losKnopf = $("#pr-lade-los");
  let fertig = 0;
  const jetzt = (text) => { if (!meins()) return; $("#pr-lade p").textContent = text; messSchritt(text); };
  mess.laden = []; mess.starts = []; mess.jetzt = null;
  const weiter = () => { fertig++; if (meins()) $("#pr-lade i").style.transform = `scaleX(${fertig / schritte})`; };
  $("#pr-lade i").style.transform = "scaleX(0)"; kasten.classList.remove("bereit"); trotzdem.hidden = losKnopf.hidden = true;
  $("#pr-lade strong").textContent = "Wird geladen"; jetzt("");
  wurzel.classList.add("laedt"); kasten.hidden = false; $("#pr-film").hidden = false;
  for (const el of frei) el.inert = true;
  const kuerzen = new Promise((r) => { trotzdem.onclick = () => { abgekuerzt = true; r(); }; });
  const knopfUhr = setTimeout(() => { if (meins()) trotzdem.hidden = false; }, TROTZDEM);
  let gesperrt = false;
  await Promise.race([kuerzen, (async () => {
    for (const [i, v] of videos.entries()) {
      if (!meins()) return;
      jetzt(videos.length === 1 ? "Video" : `Video ${i + 1} von ${videos.length}`);
      let b = null;
      try { b = await S.videoLaden(v.id); } catch (e) { /* wird beim Ansehen noch einmal versucht */ }
      if (!meins()) return;
      if (b) {
        z.dateien.set(v.id, b);
        const f = filmHolen(v.id, b), einstieg = M.videoZeit(v, Math.max(v.start, z.ladeStelle));
        if (!(await anlaufen(f.el, einstieg < v.dauer ? einstieg : 0, meins))) gesperrt = true;
        if (meins() && kaputt(f.el)) z.unladbar.add(v.id);
      } else z.unladbar.add(v.id);
      weiter();
    }
    if (!meins()) return;
    jetzt("Fotos");
    await hoechstens(Promise.all(bilder.map((src) => { const b = new Image(); b.src = src; z.bilder.push(b); return b.decode().catch(() => {}); })), SCHRITT_FRIST);
    weiter();
    if (z.musikBlob) {
      if (welle) { jetzt("Wellenform"); await hoechstens(welle, 60000); weiter(); }
      if (!meins()) return;
      jetzt("Musik");
      // Aus dem Arbeitsspeicher statt aus dem Speicher des Browsers: Sprünge sind dann sofort da
      const roh = await hoechstens(z.musikBlob.arrayBuffer(), SCHRITT_FRIST);
      if (!meins()) return;
      if (roh) { const alt = z.musikUrl; z.musikUrl = URL.createObjectURL(new Blob([roh], { type: z.musikBlob.type })); audio.src = z.musikUrl; audio.load(); if (alt) URL.revokeObjectURL(alt); }
      weiter();
      const da = await musikBereit(meins);
      if (!meins()) return;
      z.musikFehlt = !da;
      weiter();
    }
    if (!meins() || !gesperrt) return;
    // Der Browser spielt nichts ohne Tippen (z. B. nach dem Neuladen): dieses eine Tippen gibt alle Videos frei, die Musik
    // bekommt ihre Freigabe beim Tippen auf Abspielen
    clearTimeout(knopfUhr); trotzdem.hidden = true;
    $("#pr-lade strong").textContent = "Bereit"; jetzt("Musik und Videos sind geladen"); kasten.classList.add("bereit"); losKnopf.hidden = false;
    await new Promise((r) => { losKnopf.onclick = () => {
      losKnopf.hidden = true;
      const alle = [...filme.values()].map((f) => [f.el, f.el.currentTime]);
      r(Promise.all(alle.map(([el, t]) => anlaufen(el, t, meins)))); // alle play() noch in diesem Tippen
    }; });
  })()]);
  clearTimeout(knopfUhr);
  // Nicht nur aufblitzen: Man soll sehen, dass geladen wurde
  if (z.tanz === tanz && z.offen) await new Promise((r) => setTimeout(r, Math.max(0, 350 - (performance.now() - los))));
  if (z.tanz !== tanz || !z.offen) { if (!z.offen) for (const el of frei) el.inert = false; return; }
  const ganz = !abgekuerzt;
  messSchritt(null);
  abgekuerzt = true; // was noch läuft, hört auf
  audio.pause(); audio.muted = false;
  for (const f of filme.values()) { f.el.pause(); stumm(f.el); }
  if (z.musikUrl && audio.currentTime !== z.ladeStelle) { audio.currentTime = z.ladeStelle; sollSetzen(z.ladeStelle); }
  for (const el of frei) el.inert = false;
  wurzel.classList.remove("laedt"); kasten.hidden = true;
  z.laedt = false; letzteBuehne = ""; planStand = "";
  return ganz;
}
// Im Tippen auf „Öffnen“ aufrufen: Danach darf die App Musik und Videos von selbst laden und starten (iPhone)
export function wecken(videos = 0) {
  if (z.offen) return;
  audio.load();
  entsperrt = true;
  while (vorrat.length < Math.min(videos, FILME_MAX)) { const el = filmPlatz(); el.load(); vorrat.push(el); }
}

// ---------- Zurück aus dem Hintergrund ----------
// Solange die App nicht zu sehen ist, darf das iPhone ihr Musik und Videos wegnehmen. Der Tanz ist danach noch offen und sieht
// bereit aus. Deshalb beim Zurückkommen neu bereitstellen, mit „Wird geladen“ und an derselben Stelle: wenn sicher etwas fehlt
// oder man lange weg war. Kurze Wechsel stören nicht, laufende Musik bleibt unberührt.
const LANGE_WEG = 5 * 60000; // ms
const kaputt = (el) => !!el.error || el.readyState < 1;
// Mit der Verbindung zum Speicher gehen am iPhone auch die schon geholten Dateien verloren
const lesbar = (datei) => Promise.race([datei.slice(0, 16).arrayBuffer().then(() => true, () => false), new Promise((r) => setTimeout(r, 3000, false))]);
let siehtNach = false, wegSeit = 0;
async function nachsehen() {
  if (siehtNach || document.hidden || !z.offen || z.laedt) return;
  siehtNach = true;
  const tanz = z.tanz, stelle = z.zuletzt, lange = wegSeit > 0 && Date.now() - wegSeit > LANGE_WEG, meins = () => z.tanz === tanz && z.offen && !z.laedt && !document.hidden;
  wegSeit = 0;
  try {
    let gut = !lange && !z.verloren && !(z.musikUrl && kaputt(audio)) && ![...filme].some(([id, f]) => kaputt(f.el) && !z.unladbar.has(id));
    if (z.musikBlob && !(await lesbar(z.musikBlob))) {
      gut = false;
      const neu = await hoechstens(S.musikLaden(tanz.id), 5000);
      if (!meins()) return;
      if (neu) z.musikBlob = neu;
      z.dateien = new Map();
    }
    if (!meins() || gut) return;
    // Läuft die Musik (oder hat man gerade getippt): nur kaputte Videos weglegen, sie werden beim Ansehen neu geholt
    if (z.phase !== "stopp" || z.zieh !== null) { for (const [id, f] of [...filme]) if (kaputt(f.el)) filmWeg(id); return; }
    await neuBereitstellen(tanz, z.verloren || kaputt(audio) ? stelle : quellZeit());
  } finally { siehtNach = false; }
}
async function neuBereitstellen(tanz, stelle) {
  z.ladeStelle = M.klemme(stelle, 0, dauer());
  soll = null; z.laedt = true; z.verloren = false;
  filmeWeg(); z.dateien = new Map();
  const ganz = await allesLaden(tanz, null);
  if (z.tanz === tanz && z.offen) fehlendeMelden(ganz);
}
// Ließ sich ein Video nicht laden, das auch sagen; ganz: nicht mit „Trotzdem öffnen“ abgekürzt
function fehlendeMelden(ganz) {
  const fehlt = (z.tanz.videos || []).filter((v) => z.unladbar.has(v.id));
  if (ganz && z.musikFehlt && audio.error) melden("Die Musik lässt sich nicht lesen, vielleicht ist die Datei beschädigt. Bitte noch einmal schicken lassen oder die Musik neu hinzufügen.", 8000);
  else if (ganz && z.musikFehlt) melden("Die Musik ist noch nicht bereit und startet vielleicht verzögert. Hilft nichts: App ganz schließen und neu öffnen.", 8000);
  else if (fehlt.length) melden(`Nicht geladen: ${fehlt.map((v) => `„${v.name}“`).join(", ")}. Beim Ansehen versucht es die App noch einmal.`, 6000);
}
// Beim Laden weggewischt: Was gerade anlief, blieb hängen; danach noch einmal nachsehen
document.addEventListener("visibilitychange", () => {
  // Vorlauf oder Pause der Schleife: Beim Zurückkommen soll die Musik nicht von selbst losgehen (laufende Musik bleibt)
  // Ebenso, solange die Musik noch auf das Bild wartet: Der Start hinge am Bildtakt und käme erst beim Zurückkommen
  if (z.offen && (z.phase === "stille" || z.phase === "pause" || (document.hidden && halt))) anhalten();
  if (document.hidden) { wegSeit = Date.now(); if (z.laedt) z.verloren = true; } else nachsehen();
});
addEventListener("pageshow", (e) => { if (e.persisted) nachsehen(); });
// Geleert, ohne dass die App es wollte: Dann lädt der Browser selbst neu, spielt aber erst nach einem neuen Anlauf glatt
const gefuellt = new WeakSet();
// Lädt die App selbst neu, gilt das nicht als verloren
function selbstLaden(el) { gefuellt.delete(el); el.load(); }
wurzel.addEventListener("loadedmetadata", (e) => gefuellt.add(e.target), true);
wurzel.addEventListener("emptied", (e) => {
  const el = e.target;
  if (!gefuellt.delete(el) || !z.offen || z.laedt || !(el === audio || [...filme.values()].some((f) => f.el === el))) return;
  z.verloren = true; nachsehen();
}, true);

// Kurze Kennung der Musik: Größe und vier Stichproben
async function musikKennung(blob) {
  const n = 16384, teile = [0, 0.3, 0.6, 0.9].map((x) => { const ab = Math.floor(blob.size * x); return blob.slice(ab, ab + n); });
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", await new Blob(teile).arrayBuffer()));
  return blob.size + "-" + [...h.slice(0, 8)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// Wellenform: beim ersten Öffnen auswerten (am Handy je nach Länge der Musik ein paar Sekunden), danach gemerkt.
// Klappt es nicht, bleibt eine flache Linie; alles andere geht trotzdem.
// Versuch Version 58 (Nutzer 23.12.2026): Zeitmarken statt Wellenform, um zu sehen, ob sie das Öffnen bremst.
// true = Wellenform wie bis Version 57
const WELLENFORM = false;
async function welleRechnen(tanz, musik) {
  z.spitzen = null; z.welleWartet = !!musik; z.bandStand++;
  if (!musik) return;
  let spitzen = null, kennung = null;
  try { kennung = await musikKennung(musik); spitzen = await S.welleLaden(tanz.id, kennung); } catch (e) { /* dann auswerten */ }
  if (!spitzen) try {
    const ton = await T.tonLesen(musik);
    spitzen = Z.spitzenwerte({ numberOfChannels: 1, getChannelData: () => ton }, Math.max(1, Math.floor((ton.length / T.RATE) * P.PRO_SEK)));
    if (kennung) S.welleSpeichern(tanz.id, kennung, spitzen).catch(() => {});
  } catch (e) { /* ohne Wellenform weiter */ }
  if (z.tanz !== tanz || z.musikBlob !== musik) return;
  z.spitzen = spitzen; z.welleWartet = false; z.bandStand++;
}

export function schliessen() {
  anhalten();
  z.offen = false; z.laedt = false; bauAbbrechen(); z.dateien = new Map(); z.bilder = [];
  wachBis = 0; wachHalten(performance.now());
  wurzel.classList.remove("laedt", "bild-gross", "gedreht"); z.gross = false; $("#pr-lade").hidden = true;
  wurzel.hidden = true;
  document.documentElement.classList.remove("probe-offen");
  blattZu();
  filmeWeg(); vorrat.length = 0;
  audio.removeAttribute("src"); audio.load();
  if (z.musikUrl) URL.revokeObjectURL(z.musikUrl);
  z.musikUrl = null; z.tanz = null; z.musikBlob = null; z.spitzen = null; z.welleWartet = false;
}

function fehlenGemerkt() {
  try {
    const ids = JSON.parse(sessionStorage.getItem("fehlen:" + z.tanz.id) || "[]");
    return new Set(ids.filter((id) => z.tanz.personen.some((p) => p.id === id)));
  } catch (e) { return new Set(); }
}

function fokusGemerkt() {
  const w = localStorage.getItem("ich:" + z.tanz.id);
  return z.tanz.personen.some((p) => p.id === w) ? w : null;
}

function einstellungenMerken() {
  localStorage.setItem("probe", JSON.stringify({ fassung: 2, wiederholen: z.wiederholen, vorlauf: z.vorlauf, pause: z.pause, tempo: z.tempo, vonHinten: z.vonHinten }));
}

// Jede Änderung sofort speichern (die App kann jederzeit weggewischt werden)
let anderswo = () => {};
export function beiAnderswo(fn) { anderswo = fn; }
const sichern = S.sofortSpeicher(M.kopie, (e) => e.anderswo ? anderswo(e, z.tanz) : melden("Speichern fehlgeschlagen: " + M.fehlerText(e)));
let gespeichert = Promise.resolve();
function speichern() {
  z.tanz.geaendertAm = Date.now();
  gespeichert = sichern(z.tanz);
  return gespeichert;
}

export function melden(text, dauer = 3500) {
  const el = $("#pr-meldung");
  el.textContent = text; el.hidden = false;
  clearTimeout(melden.uhr);
  melden.uhr = setTimeout(() => { el.hidden = true; }, dauer);
}

// ---------- Sequenzen und Lage ----------

const sequenzen = () => M.sequenzen(z.tanz);
const seq = () => sequenzen().find((s) => s.id === z.seqId) || sequenzen()[0];
const dauer = () => M.gesamtdauer(z.tanz);
// Stelle in der Musik; während der Stille vor dem Anfang negativ, beim Ziehen die Stelle unter dem Finger.
// Läuft die Musik, kommt die Stelle aus der ruhigen Uhr (js/uhr.js), die `takt` einmal je Bild weiterstellt.
const uhr = neueUhr();
function position() {
  if (z.laedt) return z.ladeStelle;
  if (z.zieh !== null) return z.zieh;
  if (z.phase === "pause") return z.start; // „Zurück auf die Plätze“: gemeint ist der Anfang, nicht das Ende des Teils
  if (z.phase === "stille") return -Math.max(0, (z.phaseEnde - performance.now()) / 1000);
  const ct = quellZeit();
  return quelleSteht() ? ct : Math.min(uhr.stelle(ct), dauer());
}

// ---------- Ton aus der Musik oder aus dem Video ----------
// Nutzer 23.12.2026: Wer das Video ansieht, hört auch dessen Ton; Kurve und Tasten steuern dann das Video. Bild und Ton kommen
// aus derselben Datei und können nicht auseinanderlaufen (Musik und Video als zwei Dateien taten das am iPhone trotz aller
// Angleichung). Unter „Aufstellung“ und „Teile“, vor und nach dem Video und beim Zuordnen spielt die Musik.
// Angehalten gilt immer die Stelle der Musik.
const imVideo = () => wurzel.dataset.reiter === "vid" && z.fenster !== "videos";
const tonVideo = () => (z.tanz.videos || []).find((v) => v.id === z.tonId);
function rohZeit() {
  if (z.quelle !== "video") return audio.currentTime || 0;
  const v = tonVideo();
  return v && z.videoId === z.tonId && video.readyState >= 1 ? v.start + video.currentTime * (v.tempo || 1) : z.tonStelle;
}
// Zielstelle nach einem Sprung (Nutzer 22.12.2026: „dann fängt es wieder von ganz vorne an“). Das iPhone übergeht einen
// Sprung manchmal, solange Musik oder Video noch nicht bereit sind, und spielt dann ab 0:00. Deshalb gilt das Ziel, bis die
// Quelle wirklich dort ist; bis dahin wird der Sprung wiederholt (sollPruefen in takt).
// Das Ziel der Musik wird nie aufgegeben (bis Version 49 nach 3 s: Die Anzeige fiel auf den Anfang zurück, Nutzer 23.12.2026):
// Nach der Frist wird die Musik neu geladen und spielt dort weiter; nach SOLL_LADEN Versuchen hält sie am Ziel an.
const SOLL_FRIST = 3000, SOLL_HAENGT = 6000, SOLL_ERNEUT = 150, SOLL_LADEN = 3; // ms, ms, ms, Zahl
let soll = null, sollGeladen = 0; // { t, seit, zuletzt }; wie oft für dieses Ziel neu geladen
function sollSetzen(t) { const jetzt = performance.now(); soll = { t, seit: jetzt, zuletzt: jetzt }; }
function angekommen(ist) { return ist > soll.t - 0.5 && ist < soll.t + 1 + ((performance.now() - soll.seit) / 1000) * z.tempo; }
function quellZeit() {
  const ist = rohZeit();
  return soll && !angekommen(ist) ? soll.t : ist;
}
function sollPruefen(jetzt) {
  if (!soll) return;
  const el = z.quelle === "video" ? video : audio;
  const haengt = el.seeking || el.readyState < 1;
  if (haengt && jetzt - soll.seit < SOLL_HAENGT) return;
  if (!haengt && angekommen(rohZeit())) {
    // Angehalten ist man damit da; beim Spielen erst, wenn es von dort auch weiterläuft
    if (z.phase !== "spielt" || rohZeit() > soll.t + 0.05) { soll = null; sollGeladen = 0; }
    return;
  }
  if (jetzt - soll.seit > SOLL_FRIST) {
    if (z.quelle === "video") { videoTonScheitert("Sprung nicht möglich"); return; }
    if (sollGeladen < SOLL_LADEN && z.musikBlob) { sollGeladen++; if (z.phase === "spielt") musikNeuLaden(); else { sollSetzen(soll.t); selbstLaden(audio); } return; }
    if (z.phase === "spielt") { z.phase = "stopp"; audio.pause(); melden("Die Musik springt gerade nicht dorthin. Bitte noch einmal auf Abspielen tippen.", 6000); }
    sollSetzen(soll.t); return; // weiter versuchen, die Anzeige bleibt am Ziel
  }
  if (haengt) return;
  if (jetzt - soll.zuletzt < SOLL_ERNEUT) return;
  soll.zuletzt = jetzt;
  const v = tonVideo();
  if (z.quelle === "video" && v) video.currentTime = M.videoZeit(v, soll.t); else audio.currentTime = soll.t;
  uhr.neu();
}
const quelleSteht = () => (z.quelle === "video" ? video.paused || video.seeking : audio.paused || audio.seeking);

// Das Video, dessen Ton an der Stelle t spielen soll und kann, sonst null
function videoMitTon(t) {
  if (!imVideo() || !video.offsetParent || !z.videoUrl || video.readyState < 1 || laeuftAn === video || !gelaufen.has(video)) return null;
  const v = M.videoBei(z.tanz, t, verfuegbar(), z.wunsch);
  return v && v.id === z.videoId && t >= v.start && t < M.videoEnde(v) - 0.2
    && !(video.duration - M.videoZeit(v, t) < 0.1) ? v : null; // die Datei kann kürzer sein als der Eintrag
}

function aufVideo(v, t) {
  const nr = ++versuch, ziel = M.videoZeit(v, t);
  if (!audio.paused) audio.pause();
  if (Math.abs(video.currentTime - ziel) > (video.paused ? 0.15 : 0.35)) video.currentTime = ziel;
  z.phase = "spielt"; z.quelle = "video"; z.tonId = v.id; z.tonStelle = t;
  sollSetzen(t);
  beginn = performance.now(); beginnBei = video.currentTime;
  uhr.neu();
  video.playbackRate = z.tempo / (v.tempo || 1);
  video.defaultMuted = false; video.muted = false;
  video.play().catch((e) => { if (nr === versuch && z.quelle === "video") videoTonScheitert((e && e.name) || String(e)); });
}
// Startet das Video nicht: einmal neu laden; hilft das nicht, geht es mit Aufstellung und Musik weiter
let filmNeuGeladen = false;
function videoTonScheitert(grund) {
  if (grund === "NotAllowedError") { anhalten(); melden("Bitte noch einmal auf Abspielen tippen.", 6000); return; }
  const t = M.klemme(videoTonAus(), 0, dauer());
  if (!filmNeuGeladen) { filmNeuGeladen = true; selbstLaden(video); musikSpielen(t, true); return; }
  z.reiter = "auf"; reiterZeigen();
  musikSpielen(t);
  melden(`Das Video lässt sich gerade nicht abspielen (${grund}). Weiter mit Aufstellung und Musik.`, 6000);
}
// Zurück zur Musik: an derselben Stelle weiter
function aufMusik() {
  musikSpielen(M.klemme(videoTonAus(), 0, dauer()));
}
// Nur den Ton des Videos beenden; Ergebnis: Stelle in der Musik
function videoTonAus() {
  const t = quellZeit();
  if (z.quelle === "video") { z.quelle = "musik"; z.tonId = null; stumm(); }
  return t;
}

// Reiter gewählt (am großen Bildschirm: „Video ansehen“). Läuft es gerade, wechselt der Ton mit, an derselben Stelle.
function ansichtWaehlen(art) {
  const vorher = imVideo(), t = M.klemme(quellZeit(), 0, dauer());
  z.reiter = art; reiterZeigen();
  if (imVideo() === vorher) return;
  if (z.phase === "spielt") {
    if (z.quelle === "video" || halt) aufMusik();
    else if (videoMitTon(t) || aufBildWarten(t)) musikSpielen(t);
  } else if (imVideo()) {
    // Angehalten: im Tippen stumm anspielen, damit der Ton später von selbst einsetzen darf (iPhone), jedes für sich
    for (const { el } of filme.values()) { stumm(el); el.play().then(() => { if (z.phase !== "spielt" || el !== video) el.pause(); }).catch(() => {}); }
  }
}
// Hat das gezeigte Video überhaupt Ton? Sonst steht es dabei.
const ohneTon = new WeakMap(); // Datei → true | false
function ohneTonZeigen(v) {
  const datei = v && imVideo() ? z.nurHier.get(v.id) || z.dateien.get(v.id) : null;
  if (datei && !ohneTon.has(datei)) { ohneTon.set(datei, false); tonspur(datei).catch((e) => { if (e && e.ohneTon) ohneTon.set(datei, true); }); }
  $("#pr-ohneton").hidden = !datei || !ohneTon.get(datei);
}

// Was steht gerade, was kommt? In der Laufphase zeigt das Bild schon die nächste Aufstellung.
// In der Pause der Schleife gilt der Platz, von dem aus man losläuft.
// sek: Sekunden bis zum Loslaufen, so wie sie wirklich vergehen (Vorlauf vor dem Anfang und langsames Tempo zählen mit)
function lageBei(t, sek = null) {
  const liste = M.sortierteAufstellungen(z.tanz);
  if (!liste.length) return { zeige: null, text: "Noch keine Aufstellung", nr: "", danach: "", laufen: false };
  let { steht, ziel, vorher } = M.aufstellungBei(z.tanz, t);
  if (z.phase === "pause" && !steht && vorher) steht = vorher;
  const laufen = !steht && !!ziel;
  const jetzt = steht || ziel;
  const naechste = laufen ? ziel : liste[liste.indexOf(jetzt) + 1] || null;
  const bleibt = !!naechste && bleibtStehen(naechste);
  const bis = naechste && !laufen && !bleibt ? Math.ceil((sek ? sek(M.uebergang(z.tanz, naechste).start) : M.uebergang(z.tanz, naechste).start - t) - 0.001) : null;
  return {
    zeige: laufen ? ziel : jetzt, laufen: laufen && !bleibt, bald: bis !== null && bis <= 10,
    text: M.aufstellungName(z.tanz, laufen ? ziel : jetzt),
    nr: `Aufstellung ${liste.indexOf(laufen ? ziel : jetzt) + 1} von ${liste.length}`,
    danach: laufen ? (bleibt ? "Du bleibst, wo du bist" : "Jetzt laufen") : !naechste ? "Letzte Aufstellung"
      : bis === null ? `Danach: ${M.aufstellungName(z.tanz, naechste)}` : `In ${zeit(Math.max(0, bis))} loslaufen: ${M.aufstellungName(z.tanz, naechste)}`,
  };
}
// Fokus auf eine Person, die ihren Platz behält oder weiter wartet. Bei einer Aufstellung mit Foto sagt der Plan nichts
// Sicheres, solange die Person darauf noch wartet: dann false.
function bleibtStehen(a) {
  const { vorher } = M.uebergang(z.tanz, a), von = vorher && z.fokus && vorher.plaetze[z.fokus], zu = z.fokus && a.plaetze[z.fokus];
  if (!von || !zu) return false;
  const tanzt = (pl) => !!pl.tanzt || M.aufBuehne(z.tanz, pl);
  if (!tanzt(zu)) return !a.foto && !vorher.foto && !tanzt(von);
  return Math.hypot(von.x - zu.x, von.y - zu.y) < 0.05;
}

// ---------- Abspielen ----------

// Musik-App statt Nebengeräusch: Ohne diese Angabe friert WebKit am iPhone Ton manchmal ein (bugs.webkit.org 323022, Stand
// 23.12.2026). Sie spielt damit auch bei stumm geschaltetem Telefon.
try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch (e) { /* ältere Browser */ }
let entsperrt = false;
// t: Stelle, an der die Musik gleich in diesem Tippen startet; das genügt dem iPhone als Freigabe
async function entsperren(t = null) {
  // iPhone: Abspielen ist nur nach einem Tippen erlaubt, nach dem Countdown und bei Wiederholungen soll die Musik aber von
  // selbst starten. Dafür genügt load() in einem Tippen (WebKit), meist schon beim Öffnen (wecken). Bis Version 58 wurde sie
  // hier stumm angespielt: Am iPhone verging damit Zeit, und danach kam sie nicht voran (Nutzer 23.12.2026, Vorlauf 2 s).
  if (entsperrt) return;
  entsperrt = true;
  if (t !== null && !videoMitTon(t) && !aufBildWarten(t)) return;
  messen("Freigabe durch Laden");
  selbstLaden(audio);
}

// Spielt die Musik trotz Tippen nicht an (Nutzer 22.12.2026, am iPhone beim Zuordnen eines Videos), wird sie einmal neu
// geladen und noch einmal gestartet. Hilft auch das nicht, steht der Grund da, statt dass nichts passiert.
const ANLAUF = 5000; // ms ohne Bewegung, ab denen der Start als gescheitert gilt
let versuch = 0, beginn = 0, beginnBei = 0, neuGeladen = false, nochmalVersucht = false;
function musikScheitert(grund) {
  // Nur abgebrochen (z. B. weil gerade ein Video anläuft): erst einfach noch einmal, ohne neu zu laden
  if (grund === "AbortError" && !nochmalVersucht) { nochmalVersucht = true; musikSpielen(quellZeit(), true); return; }
  if (!neuGeladen && z.musikBlob) { musikNeuLaden(); return; }
  z.phase = "stopp";
  audio.pause();
  if (grund === "NotAllowedError") ohneHalt = true; // beim nächsten Tippen direkt starten
  melden(grund === "NotAllowedError" ? "Bitte noch einmal auf Abspielen tippen." : `Die Musik lässt sich nicht abspielen (${grund}). Bitte die App schließen und neu öffnen.`, 6000);
}
function musikNeuLaden() {
  const bei = soll ? soll.t : audio.currentTime || z.start, nr = ++versuch;
  messen("App lädt die Musik neu");
  neuGeladen = true; beginn = performance.now(); gefuellt.delete(audio); // hier selbst geleert
  sollSetzen(bei);
  audio.addEventListener("loadedmetadata", () => {
    if (nr !== versuch || z.phase !== "spielt") return;
    musikSpielen(bei, true);
  }, { once: true });
  const alt = z.musikUrl;
  z.musikUrl = URL.createObjectURL(z.musikBlob);
  audio.src = z.musikUrl; audio.load();
  if (alt) URL.revokeObjectURL(alt);
  beginnBei = audio.currentTime;
}
// ab der Stelle t
function musikSpielen(t, nochEinmal = false) {
  const nr = ++versuch;
  if (!nochEinmal) { neuGeladen = nochmalVersucht = filmNeuGeladen = false; sollGeladen = 0; }
  const wartet = !document.hidden && !videoMitTon(t) && aufBildWarten(t), seit = halt && Math.abs(halt.t - t) < 0.01 ? halt.seit : performance.now();
  halt = wartet ? { t, nr, seit } : null;
  if (wartet && !audio.paused) audio.pause();
  if (Math.abs((audio.currentTime || 0) - t) > 0.01) audio.currentTime = t;
  beginn = performance.now(); beginnBei = audio.currentTime;
  z.phase = "spielt";
  uhr.neu();
  mess.bewegt = false;
  if (wartet) { legMal = 0; sollSetzen(t); if (z.quelle === "video") { z.quelle = "musik"; z.tonId = null; stumm(); } return; }
  musikStarten(t, nr);
}
function musikStarten(t, nr) {
  const v = videoMitTon(t);
  if (v) { aufVideo(v, t); return; }
  sollSetzen(t);
  if (z.quelle === "video") { z.quelle = "musik"; z.tonId = null; stumm(); }
  if (audio.playbackRate !== z.tempo) audio.playbackRate = z.tempo;
  audio.play().catch((e) => {
    // Gleich wieder angehalten: kein Fehler. Inzwischen neu gestartet: Der alte Versuch darf das nicht anhalten
    if (nr === versuch && z.phase === "spielt") musikScheitert((e && e.name) || String(e));
  });
}

// Ab dem Startpunkt, mit Vorlauf; wo davor keine Musik ist, wird er zur Stille mit Countdown
function starten() {
  const anfang = z.start - z.vorlauf;
  if (anfang < 0) {
    videoTonAus(); soll = null; audio.pause(); audio.currentTime = 0;
    z.phase = "stille"; z.phaseEnde = performance.now() - anfang * 1000;
    messen(`Vorlauf ${-anfang} s`);
  } else {
    musikSpielen(anfang);
  }
}

// Ohne Musik führt Abspielen gleich dorthin, wo man sie hinzufügt
function ohneMusik() { if (z.lieder) liederZeigen(); else melden("Dieser Tanz hat noch keine Musik."); }
async function liederZeigen() {
  anhalten(); blattZu();
  await gespeichert;
  z.lieder(z.tanz, z.musikBlob);
}

async function spielenUmschalten() {
  if (!z.musikBlob) { ohneMusik(); return; }
  if (z.phase !== "stopp") { anhalten(); return; }
  messStart();
  const t = quellZeit(); // angehalten gilt die Stelle der Musik
  await entsperren(ohneStille(t));
  if (Math.abs(t - z.start) < 0.05 || t >= seq().bis - 0.05) starten(); else musikSpielen(t);
}

// Anfang ohne Countdown davor, sonst null
const ohneStille = (t) => (t - z.vorlauf >= 0 ? t : null);

// „Nochmal“: jederzeit zurück zum Startpunkt und spielen
async function nochmal() {
  if (!z.musikBlob) { ohneMusik(); return; }
  messStart();
  await entsperren(ohneStille(z.start));
  starten();
}

function anhalten() {
  const pause = z.phase === "pause"; // zwischen zwei Durchgängen: schon am Anfang stehen bleiben
  z.phase = "stopp"; halt = null;
  if (z.quelle === "video") video.pause(); // erst anhalten, dann ablesen: So liegt das Bild schon richtig und muss nicht springen
  const t = pause ? z.start : M.klemme(quellZeit(), 0, dauer()), springen = pause || z.quelle === "video" || !!soll;
  videoTonAus();
  if (!audio.paused) audio.pause();
  if (springen) { audio.currentTime = t; sollSetzen(t); }
}

// Startpunkt setzen. Liegt er nicht mehr im gewählten Teil, gilt wieder der ganze Tanz.
function startSetzen(t) {
  z.start = M.klemme(t, 0, Math.max(0, dauer() - 1));
  const s = seq();
  if (z.start < s.von - 0.05 || z.start > s.bis - 0.5) z.seqId = "ganz";
}

// Neue Stelle in der Musik (gezogen, angetippt, Pfeiltasten) = neuer Startpunkt; lief die Musik, läuft sie dort weiter
function stelleWaehlen(t, weiter) {
  startSetzen(t);
  if (!weiter) anhalten();
  if (weiter) musikSpielen(z.start); else { audio.currentTime = z.start; sollSetzen(z.start); }
}

// ± 5 s (Knöpfe und Pfeiltasten): wie Ziehen am Laufband, die neue Stelle gilt auch für „Nochmal“
function schritt(d) {
  if (!z.musikBlob) { ohneMusik(); return; }
  stelleWaehlen(Math.max(0, position()) + d, z.phase !== "stopp");
}

async function teilStarten(id) {
  if (!z.musikBlob) { ohneMusik(); return; }
  z.seqId = id;
  z.start = seq().von;
  await entsperren(ohneStille(z.start));
  starten();
}

// Hält die Musik von außen an (Anruf, Kopfhörer abgezogen, Browser), steht der Spieler auch. Das Ereignis kommt
// verzögert: Läuft die Musik inzwischen wieder (z. B. nach dem Entsperren), ist es überholt.
audio.addEventListener("pause", () => { if (!halt && z.quelle === "musik" && z.phase === "spielt" && audio.paused && !audio.ended) z.phase = "stopp"; });
// Umgekehrt: Setzt das Gerät die Musik selbst fort (nach einem Anruf, über die Kopfhörer), läuft auch der Spieler
audio.addEventListener("playing", () => {
  if (!z.offen || z.laedt || z.phase !== "stopp" || z.quelle !== "musik" || audio.paused) return;
  versuch++; halt = null; soll = null; uhr.neu();
  beginn = performance.now(); beginnBei = audio.currentTime; z.phase = "spielt";
});
const beiVideoPause = (e) => { if (e.target === video && z.quelle === "video" && z.phase === "spielt" && z.videoId === z.tonId && video.paused && !video.ended) anhalten(); };
// Verdeckt (Bildschirm gesperrt, andere App) läuft takt nicht. Dann hier, bei jedem Zeitereignis der Quelle: Sprung angekommen?
// Teil zu Ende? Video zu Ende, der Teil aber noch nicht: weiter mit der Musik.
function beiZeit(e) {
  if (!document.hidden || !z.offen || z.laedt || halt || z.phase !== "spielt" || e.target !== (z.quelle === "video" ? video : audio)) return;
  sollPruefen(performance.now());
  if (z.phase !== "spielt" || e.target !== (z.quelle === "video" ? video : audio)) return; // Sprung gescheitert
  const t = quellZeit();
  if (z.quelle === "video") z.tonStelle = t;
  if (t >= seq().bis - 0.02) sequenzEnde();
  else if (z.quelle === "video" && !video.seeking && (video.ended || !videoMitTon(t))) aufMusik();
}
audio.addEventListener("timeupdate", beiZeit);
audio.addEventListener("ended", () => { if (z.quelle === "musik" && z.phase === "spielt") sequenzEnde(); });

function sequenzEnde() {
  soll = null;
  if (z.quelle === "video") { videoTonAus(); video.pause(); audio.currentTime = Math.min(seq().bis, dauer()); }
  audio.pause();
  if (z.wiederholen) { z.phase = "pause"; z.phaseEnde = performance.now() + z.pause * 1000; if (document.hidden) anhalten(); } // verdeckt: am Anfang des Teils warten
  else { z.phase = "stopp"; audio.currentTime = Math.min(seq().bis, dauer()); }
}

// Bildschirm wach halten, solange geübt wird, und noch zwei Minuten nach dem Anhalten. Am iPhone in der App vom
// Home-Bildschirm ab iOS 18.4 (webkit.org/blog/16574, abgerufen 24.12.2026); ohne Unterstützung bleibt alles wie bisher.
const WACH_NACH = 120000;
let wach = null, wachFragt = false, wachNach = 0, wachBis = 0;
function wachHalten(jetzt) {
  if (z.phase !== "stopp") wachBis = jetzt + WACH_NACH;
  const soll = z.offen && !document.hidden && jetzt < wachBis;
  if (!soll) { if (wach) { wach.release().catch(() => {}); wach = null; } return; }
  if (wach || wachFragt || jetzt < wachNach || !navigator.wakeLock) return;
  wachFragt = true; wachNach = jetzt + 3000; // abgelehnt: nach 3 s noch einmal
  navigator.wakeLock.request("screen").then((w) => {
    wach = w;
    w.addEventListener("release", () => { if (wach === w) wach = null; }); // das Gerät gibt sie beim Verlassen der App frei
  }).catch(() => {}).finally(() => { wachFragt = false; if (!z.offen) wachHalten(performance.now()); });
}

let taktNr = 0;
function takt(bild) {
  if (!z.offen) return;
  wachHalten(performance.now());
  sollPruefen(performance.now());
  haltPruefen(performance.now());
  if (!z.laedt && !kaputt(audio)) z.zuletzt = quellZeit();
  if (z.phase === "spielt" && z.quelle === "video") {
    const t = quellZeit(), v = video.seeking ? tonVideo() : videoMitTon(t);
    z.tonStelle = t;
    if (!v || v.id !== z.tonId || video.ended) aufMusik();
  } else if (z.phase === "spielt" && imVideo() && uhr.laeuft()) {
    const v = videoMitTon(audio.currentTime);
    if (v) aufVideo(v, audio.currentTime);
  }
  if (quelleSteht()) uhr.neu(); else uhr.weiter(quellZeit(), bild || performance.now(), z.tempo);
  const jetzt = performance.now();
  if (!mess.bewegt && z.phase === "spielt" && !audio.paused && audio.currentTime > beginnBei + 0.01) { mess.bewegt = true; messen("Stelle bewegt sich"); }
  if (z.phase === "stille" && jetzt >= z.phaseEnde) musikSpielen(0);
  if (z.phase === "spielt" && !halt && jetzt - beginn > ANLAUF && !uhr.laeuft()) {
    if (z.quelle === "video") { if (video.currentTime === beginnBei) videoTonScheitert("keine Antwort"); }
    else if (audio.currentTime === beginnBei) musikScheitert("keine Antwort");
  }
  if (z.phase === "spielt" && quellZeit() >= seq().bis - 0.02) sequenzEnde();
  if (z.phase === "pause" && jetzt >= z.phaseEnde) starten();
  anzeigen();
  taktNr = requestAnimationFrame(takt);
}

// ---------- Anzeige (jedes Bild) ----------

function setzeText(el, text) { if (el.textContent !== text) el.textContent = text; }

let letzteBuehne = "", bandGezeichnet = "", sagte = "", teilImBild = "";
function anzeigen() {
  const s = seq(), t = position(), tt = Math.max(0, t), lage = lageBei(tt, (s) => Math.max(0, -t) + (s - tt) / (z.tempo || 1));
  wurzel.classList.toggle("spielt", z.phase !== "stopp");
  // Getippt, aber noch nichts zu hören oder noch nicht dort: groß sagen, dass es lädt (Nutzer 23.12.2026: „sieht aus, als ob
  // nichts funktioniert“), dazu der Ring am Knopf
  const jetzt = performance.now(), wartet = !z.laedt && !!z.musikUrl && ((z.phase === "spielt" && !uhr.laeuft() && jetzt - beginn > 250) || (!!soll && jetzt - soll.seit > 250 && !angekommen(rohZeit())));
  wurzel.classList.toggle("wartet", wartet);
  $("#pr-wartet").hidden = !wartet;
  if (wartet) $("#pr-wartet b").textContent = zeit(Math.max(0, quellZeit()));
  setzeText($("#pr-jetzt"), t < 0 ? "−" + zeit(-t + 0.999) : zeit(t));
  setzeText($("#pr-lage-nr"), lage.nr);
  setzeText($("#pr-lage-name"), lage.text);
  setzeText($("#pr-danach"), lage.danach);
  $("#pr-danach").classList.toggle("laufen", !!(lage.laufen || lage.bald));
  setzeText($("#pr-start"), "ab " + zeit(z.start));
  const mein = meinText(lage.zeige), meinEl = $("#pr-mein");
  setzeText(meinEl, mein);
  meinEl.hidden = !mein;
  const anteil = M.klemme((tt - s.von) / Math.max(0.1, s.bis - s.von), 0, 1);
  for (const k of $$("[data-seq]", wurzel)) {
    const aktiv = k.dataset.seq === s.id;
    if (k.getAttribute("aria-current") !== String(aktiv)) k.setAttribute("aria-current", String(aktiv));
    k.querySelector(".fuell").style.transform = `scaleX(${aktiv ? anteil : 0})`;
  }
  // Die Taste des gewählten Teils rollt ins Bild (nur beim Wechsel, damit man frei weiterwischen kann)
  if (s.id !== teilImBild) {
    teilImBild = s.id;
    const leiste = $("#pr-pads"), k = leiste.querySelector(`[data-seq="${CSS.escape(s.id)}"]`);
    if (k) leiste.scrollTo({ left: k.offsetLeft - (leiste.clientWidth - k.offsetWidth) / 2 });
  }
  const cd = $("#pr-countdown");
  cd.hidden = !(z.phase === "stille" || z.phase === "pause");
  if (!cd.hidden) {
    setzeText($("#pr-countdown-zahl"), String(Math.ceil(Math.max(0, (z.phaseEnde - performance.now()) / 1000))));
    setzeText($("#pr-countdown-text"), z.phase === "stille" ? "Musik beginnt gleich" : "Zurück auf die Plätze, gleich nochmal");
  }
  pultZeigen(t);
  buehneZeigen(lage.zeige, tt);
  videoNachfuehren(tt);
}

const lauf = $("#pr-lauf"), ueberblick = $("#pr-ueberblick");
function pultZeigen(t) {
  const stand = [t.toFixed(3), z.start, z.seqId, z.bandStand, lauf.clientWidth, lauf.clientHeight, ueberblick.clientWidth, window.devicePixelRatio].join("|");
  if (stand === bandGezeichnet) return;
  bandGezeichnet = stand;
  const da = verfuegbar();
  const d = { tanz: z.tanz, t, start: z.start, dauer: dauer(), spitzen: z.spitzen, wartet: z.welleWartet, marken: !WELLENFORM, teile: M.sortierteTeile(z.tanz), teilId: z.seqId,
    videos: (z.tanz.videos || []).filter((v) => da.has(v.id) && v.dauer > 0) };
  P.laufbandMalen(lauf, d);
  P.ueberblickMalen(ueberblick, d);
  const sagt = zeit(t);
  if (sagt !== sagte) {
    sagte = sagt;
    lauf.setAttribute("aria-valuemax", String(Math.round(d.dauer)));
    lauf.setAttribute("aria-valuenow", String(Math.max(0, Math.floor(t))));
    lauf.setAttribute("aria-valuetext", sagt);
  }
}

// Ziehen am Pult: Bild, Video und Musik folgen dem Finger; Loslassen setzt den Startpunkt
let liefVorher = false;
const griff = {
  bereit: () => z.offen && !!z.tanz && !!z.musikBlob, stelle: position, dauer, tanz: () => z.tanz,
  beginn: () => { liefVorher = z.phase !== "stopp"; const t = position(); anhalten(); z.zieh = Math.max(0, t); },
  zieht: (t) => { z.zieh = t; },
  fertig: async (t) => { z.zieh = null; if (liefVorher) await entsperren(); stelleWaehlen(t, liefVorher); },
  abbruch: () => { const t = z.zieh; z.zieh = null; if (t !== null) stelleWaehlen(t, false); },
};
P.ziehbar(lauf, "lauf", griff);
P.ziehbar(ueberblick, "ueberblick", griff);

// Fokus auf eine Person: was sie in dieser Aufstellung tun muss (Notiz aus dem Vorbereiten, „Du wartest“)
// Wer im Foto markiert ist, wartet nicht: Bei Tänzen nur mit Fotos stehen im Plan alle noch im Wartebereich. Sind im Foto
// noch keine Köpfe angetippt, weiß die App es nicht und sagt nichts.
function meinText(a) {
  const pl = z.fokus && a ? a.plaetze[z.fokus] : null;
  if (!pl) return "";
  const marken = a.foto && a.foto.bild ? a.foto.marken || {} : null;
  const da = pl.tanzt || M.aufBuehne(z.tanz, pl) || (marken && (marken[z.fokus] || !Object.keys(marken).length));
  return [da ? "" : "Du wartest", pl.notiz || ""].filter(Boolean).join(": ");
}

// Kopf: der Fokus („Alle“ oder eine Person), darunter klein, wie viele fehlen
function kopfZeigen() {
  const knopf = $("#pr-fokus"), p = z.tanz.personen.find((q) => q.id === z.fokus), n = z.fehlen.size;
  const fehlt = n ? `${n} fehl${n === 1 ? "t" : "en"}` : "";
  knopf.hidden = !z.tanz.personen.length;
  knopf.classList.toggle("person", !!p);
  knopf.innerHTML = `${p ? kreisHtml(p, "", false) : ""}<span class="pr-fokus-text"><b>${p ? esc(p.name.trim().split(/\s+/)[0]) : "Alle"}</b>${fehlt ? `<small>${fehlt}</small>` : ""}</span>
    <svg viewBox="0 0 12 8" aria-hidden="true"><path d="m1.5 1.5 4.5 4.5 4.5-4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  knopf.setAttribute("aria-label", `Zu sehen: ${p ? p.name : "Alle"}${fehlt ? `, ${fehlt}` : ""}. Ändern`);
}

// Noch keine Aufstellung: die nächsten Schritte als Knöpfe (Nutzer 22.12.2026: neuer Tanz auch am Smartphone)
function leerHtml() {
  const knopf = (aktion, text) => `<button type="button" class="pr-knopf zweit" data-pr="${aktion}">${text}</button>`;
  return `<p>${z.foto ? "So geht es weiter:" : "Noch keine Aufstellung"}</p>${!z.foto ? "" : (z.musikBlob ? "" : knopf("lieder", "Musik hinzufügen"))
    + (z.tanz.personen.length ? "" : knopf("personen", "Personen eintragen")) + knopf("foto-erste", "Foto als Aufstellung")}`;
}

// Aufstellung: Foto mit Kreisen (nur neu bauen, wenn sich Aufstellung oder Anwesenheit ändern), sonst Plan
function buehneZeigen(a, t) {
  const foto = a && a.foto && a.foto.bild ? a.foto : null;
  $("#pr-auf-ecke").hidden = !a || !z.foto;
  const schluessel = [a && a.id, !!foto, [...z.fehlen].join(","), z.fokus, z.tanz.personen.length].join("|");
  const fotoEl = $("#pr-foto");
  if (schluessel !== letzteBuehne) {
    letzteBuehne = schluessel;
    plan.hidden = !!foto || !a;
    fotoEl.hidden = !foto;
    $("#pr-auf-leer").hidden = !!a;
    if (!a) $("#pr-auf-leer").innerHTML = leerHtml();
    if (foto) {
      const kreise = Object.entries(foto.marken || {}).map(([pid, m]) => {
        const p = z.tanz.personen.find((q) => q.id === pid);
        return p ? kreisHtml(p, `left:${(m.u * 100).toFixed(2)}%;top:${(m.v * 100).toFixed(2)}%;`) : "";
      }).join("");
      fotoEl.innerHTML = `<img src="${esc(foto.bild)}" alt="Foto der Aufstellung ${esc(M.aufstellungName(z.tanz, a))}">${kreise}`;
      fotoEl.classList.toggle("mit-ich", !!(z.fokus && foto.marken && foto.marken[z.fokus]));
      const img = fotoEl.querySelector("img");
      const seite = () => { if (img.naturalWidth) fotoEl.style.setProperty("--seite", img.naturalWidth / img.naturalHeight); };
      if (img.complete) seite(); else img.onload = seite;
    } else fotoEl.innerHTML = "";
  }
  grossZeigen(a, foto);
  if (!plan.hidden) planZeichnen(t);
}

// Bild groß: nur Bild, Abspielen und „kleiner“ bleiben. Ein querformatiges Bild ist hochkant schon so breit wie das Handy,
// größer wird es nur gedreht (wie ein Video im Vollbild); dreht sich der Bildschirm mit, liegt es wieder gerade.
const HOCHKANT = matchMedia("(orientation: portrait)");
function grossZeigen(a, foto) {
  if (!a || z.fenster || z.laedt) z.gross = false;
  let quer = false;
  if (z.gross && HOCHKANT.matches) {
    const img = foto && $("#pr-foto img"), r = M.randMeter(z.tanz), b = z.tanz.buehne;
    quer = (img ? img.naturalWidth / (img.naturalHeight || 1) : (b.breite + r.links + r.rechts) / (b.tiefe + r.vorne + r.hinten)) > 1.1;
  }
  wurzel.classList.toggle("bild-gross", z.gross);
  wurzel.classList.toggle("gedreht", quer);
  const k = $("#pr-gross");
  k.hidden = !a;
  if (k.getAttribute("aria-pressed") !== String(z.gross)) {
    k.setAttribute("aria-pressed", String(z.gross));
    k.setAttribute("aria-label", z.gross ? "Bild wieder klein" : "Bild groß zeigen");
  }
}
function grossSetzen(an) {
  z.gross = an;
  $("#pr-name-gross").hidden = true;
}

function kreisHtml(p, lage, knopf = true) {
  const fehlt = z.fehlen.has(p.id);
  const klasse = `pr-kreis${fehlt ? " fehlt" : ""}${knopf && p.id === z.fokus ? " ich" : ""}${!p.foto && hell(p.farbe) ? " hell" : ""}`;
  const stil = `${lage}--farbe:${esc(p.farbe)};${p.foto ? `background-image:url('${esc(p.foto)}');` : ""}`;
  const inhalt = p.foto ? "" : esc(p.kuerzel);
  return knopf
    ? `<button type="button" class="${klasse}" data-pr="name" data-id="${esc(p.id)}" style="${stil}" aria-label="${esc(p.name)}${fehlt ? ", fehlt" : ""}">${inhalt}</button>`
    : `<span class="${klasse}" style="${stil}" aria-hidden="true">${inhalt}</span>`;
}

let planAbbildung = null, planStand = "";
function planZeichnen(t) {
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(plan.clientWidth * dpr), h = Math.round(plan.clientHeight * dpr);
  const stand = [t.toFixed(2), w, h, [...z.fehlen].join(","), z.portraits.size, letzteBuehne, z.vonHinten].join("|");
  if (stand === planStand) return;
  planStand = stand;
  if (plan.width !== w || plan.height !== h) { plan.width = w; plan.height = h; }
  if (!w || !h) return; // ausgeblendet
  // Sehr wenig Platz (Fenster offen, kleines Handy quer): schlichte Fassung, Personen als Farbpunkte ohne Beschriftung
  const kompakt = w / dpr < 260 || h / dpr < 150;
  const ctx = plan.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  planAbbildung = B.zeichnen(ctx, {
    tanz: z.tanz, stellung: M.stellungBei(z.tanz, t), w: w / dpr, h: h / dpr, tanzerSicht: z.vonHinten, bearbeiten: null,
    auswahl: new Set(), hervor: z.fokus, fotos: z.portraits, zielAufstellung: z.fokus ? M.aufstellungBei(z.tanz, t).ziel : null, fehlen: z.fehlen,
    groesse: kompakt ? 0.55 : w / dpr < 330 || h / dpr < 260 ? 1 : 1.35, kompakt,
  });
}

// Das Video für die laufende Stelle: das neueste, das sie enthält und auf diesem Gerät da ist
const verfuegbar = () => new Set([...z.vorhanden, ...z.nurHier.keys()]);

// Zwei Plätze: das laufende Video und das nächste (naechstesHolen), damit der Übergang ohne Lücke geht. Version 49 hielt alle
// bereit; mit fünf Videos war am iPhone dann die Musik nicht mehr bereit (Nutzer 23.12.2026).
const FILME_MAX = 2;
const filme = new Map(); // Video-Id → { el, url }, zuletzt gezeigte hinten
const vorrat = [];       // freie Plätze; im Tippen angelegt (wecken) dürfen sie von selbst starten, deshalb wiederverwenden
function filmPlatz() {
  const el = document.createElement("video");
  el.className = "pr-video"; el.preload = "auto"; el.playsInline = true; el.disablePictureInPicture = true;
  el.setAttribute("playsinline", ""); el.setAttribute("muted", "");
  el.preservesPitch = true; el.webkitPreservesPitch = true;
  stumm(el);
  el.addEventListener("pause", beiVideoPause);
  el.addEventListener("timeupdate", beiZeit); el.addEventListener("ended", beiZeit);
  return el;
}
function filmHolen(id, datei) {
  let f = filme.get(id);
  if (f) { filme.delete(id); filme.set(id, f); return f; }
  if (filme.size >= FILME_MAX) filmWeg([...filme.keys()].find((k) => k !== z.videoId));
  f = { el: vorrat.pop() || filmPlatz(), url: URL.createObjectURL(datei) };
  $("#pr-film").append(f.el);
  gefuellt.delete(f.el); f.el.src = f.url; f.el.load();
  filme.set(id, f);
  return f;
}
// Ein Video, das der Browser nicht laden konnte, beim Ansehen noch einmal versuchen: gleich, dann immer seltener
const erneut = new WeakMap(); // <video> → { mal, ab }
function filmErneut(el) {
  const e = erneut.get(el) || { mal: 0, ab: 0 }, jetzt = performance.now();
  if (e.mal >= 5 || jetzt < e.ab) return;
  erneut.set(el, { mal: e.mal + 1, ab: jetzt + 1000 * 2 ** e.mal });
  selbstLaden(el);
}
function filmWeg(id) {
  const f = filme.get(id);
  if (z.videoId === id) videoSetzen(null);
  if (!f) return;
  filme.delete(id);
  f.el.pause(); f.el.removeAttribute("src"); selbstLaden(f.el); f.el.remove();
  URL.revokeObjectURL(f.url);
  erneut.delete(f.el); vorrat.push(f.el);
}
// Das nächste Video schon vorbereiten, an seinem Anfang und einmal stumm angelaufen
let naechstesAb = 0, naechstesHolt = null; // Zeit; Id des Videos, das gerade aus dem Speicher kommt
async function naechstesHolen(t, da) {
  const jetzt = performance.now();
  if (jetzt < naechstesAb || z.zieh !== null || (z.videoId && video.readyState < 2)) return;
  naechstesAb = jetzt + 500;
  const n = (z.tanz.videos || []).filter((v) => v.start > t && v.id !== z.videoId && da.has(v.id)).sort((a, b) => a.start - b.start)[0];
  if (n && filme.has(n.id)) { // schon da, aber vielleicht noch dort, wo es zuletzt lief
    const el = filme.get(n.id).el;
    if (el !== video && el.paused && !el.seeking && el.readyState >= 1 && el.currentTime > 0.1) el.currentTime = 0;
    return;
  }
  if (!n || naechstesHolt || z.unladbar.has(n.id)) return;
  naechstesHolt = n.id;
  try {
    const tanz = z.tanz, b = z.nurHier.get(n.id) || z.dateien.get(n.id) || await S.videoLaden(n.id);
    if (!b || z.tanz !== tanz || !z.offen || z.laedt || filme.has(n.id)) return;
    z.dateien.set(n.id, b);
    const f = filmHolen(n.id, b);
    // Nicht darauf warten: Verdrängt ein Sprung das Video, soll gleich das nächste an die Reihe kommen
    anlaufen(f.el, M.videoZeit(n, n.start), () => filme.get(n.id) === f && video !== f.el && !z.laedt).catch(() => {});
  } catch (e) { /* wird beim Ansehen geladen */ } finally { naechstesHolt = null; }
}
function filmeWeg() { videoSetzen(null); for (const id of [...filme.keys()]) filmWeg(id); }
function nachVorn(el) {
  if (el === video) return;
  if (!video.paused) video.pause();
  stumm(); video.classList.remove("vorn"); video.removeAttribute("id");
  video = el;
  video.id = "pr-video"; video.classList.add("vorn");
}

async function videoSetzen(v) {
  const id = v ? v.id : null;
  if (z.videoId === id) return;
  if (v && filme.has(id) && filme.get(id).el.error) filmWeg(id); // kaputt: neu holen statt schwarz zeigen
  z.videoId = id; z.videoUrl = null;
  if (v && filme.has(id)) { const f = filmHolen(id); nachVorn(f.el); z.videoUrl = f.url; return; }
  nachVorn(leer);
  if (!v) return;
  let blob = z.nurHier.get(v.id) || z.dateien.get(v.id) || null;
  if (!blob) { try { blob = await S.videoLaden(v.id); if (!blob) z.vorhanden.delete(v.id); } catch (e) { blob = null; } }
  if (z.videoId !== id || !blob) return;
  z.dateien.set(v.id, blob);
  const f = filmHolen(id, blob);
  nachVorn(f.el); z.videoUrl = f.url;
}

// Sonst kommt der Ton aus der Musik und das Video bleibt stumm (nicht nur über das HTML-Attribut)
function stumm(el = video) { el.muted = true; el.defaultMuted = true; }

// ---------- Bild und Musik im Gleichlauf ----------
// Seit Version 53 nur noch beim Zuordnen (Fenster „videos“); beim Ansehen kommt der Ton aus dem Video (imVideo). Das Warten auf
// das Bild (halt) gilt für beides.
// Nutzer 23.12.2026: „Lieber kurz laden als asynchron abspielen“. Bis ein Video an eine neue Stelle gesprungen ist, vergehen am
// Handy einige Zehntel; lief die Musik so lange weiter, hinkte das Bild danach sekundenlang hinterher. Deshalb:
// – Startet oder springt man, wartet die Musik (halt), bis das Bild an der Stelle bereitliegt. Dann beginnen beide.
// – Kommt das Bild erst dazu, während die Musik läuft (anderer Reiter, hängen geblieben), wird es ein Stück voraus bereitgelegt
//   und startet, wenn die Musik dort ist. So lange steht „Video wird geladen“ statt eines falschen Bildes.
// – Kleine Abstände gleicht das Tempo aus, denn ein Sprung ließe das Bild stocken.
const HALT_MAX = 6000;     // ms; danach spielt die Musik auch ohne Bild
const DANEBEN = 0.25;      // Sekunden: ab hier neu bereitlegen
const LEGEN_MAL = 3;       // so oft gleich hintereinander, danach höchstens alle LEGEN_PAUSE ms
const LEGEN_PAUSE = 1200;
let halt = null;           // { t, nr, seit }: Musik wartet an der Stelle t auf das Bild
let ohneHalt = false;      // Der Browser lässt die Musik nur direkt im Tippen starten
let lage = null;           // { el, p, seit, fertig, los, bei, gelernt }: wohin das Bild zuletzt gelegt wurde
let legMal = 0, gleicht = false, danebenSeit = 0;
let suchzeit = 0.3, anlauf = 0.05; // Sekunden, am Gerät gelernt: Dauer eines Sprungs; vom Start bis das Bild wirklich läuft

// Ein frisch geladenes Video übergeht am iPhone jeden Sprung, bis es einmal gelaufen ist: erst stumm anlaufen lassen
const gelaufen = new WeakSet();
let laeuftAn = null;
wurzel.addEventListener("playing", (e) => {
  gelaufen.add(e.target);
  // WebKit beginnt nach einem Sprung manchmal trotzdem vorn (gemessen 23.12.2026): sofort noch einmal springen
  if (e.target !== video || z.quelle !== "video" || z.phase !== "spielt" || !soll) return;
  const v = tonVideo();
  if (v && !video.seeking && !angekommen(rohZeit())) { soll.zuletzt = performance.now(); video.currentTime = M.videoZeit(v, soll.t); }
}, true);
wurzel.addEventListener("emptied", (e) => gelaufen.delete(e.target), true);
function ersterAnlauf(p) {
  const el = video;
  laeuftAn = el;
  anlaufen(el, Math.max(0, p), () => video === el && !z.laedt && !!z.offen).catch(() => {}).finally(() => { gelaufen.add(el); if (laeuftAn === el) laeuftAn = null; });
}
function legen(p) {
  lage = { el: video, p, seit: performance.now(), fertig: false, los: 0, bei: 0, gelernt: false };
  legMal++;
  video.currentTime = Math.max(0, p);
}
const bildSichtbar = () => wurzel.dataset.reiter === "vid" && !!$("#pr-film").parentElement.offsetParent;
// Liegt das Bild so bereit, dass es mit der Musik ab t gemeinsam losgehen kann?
function bildLiegt(v, t) {
  if (z.videoId !== v.id || !z.videoUrl || laeuftAn === video || !gelaufen.has(video) || video.seeking || !video.paused || video.readyState < 2) return false;
  if (video.readyState < 3 && lage && lage.el === video && performance.now() - lage.seit < 1000) return false;
  const voraus = video.currentTime - M.videoZeit(v, t) - anlauf * z.tempo / (v.tempo || 1);
  return voraus > -0.06 && voraus < 0.12; // etwas voraus schadet nicht, dann wartet das Bild kurz
}
function aufBildWarten(t) {
  if (!bildSichtbar()) return false;
  const v = M.videoBei(z.tanz, t, verfuegbar(), z.wunsch);
  if (!v || z.unladbar.has(v.id) || t < v.start || t > M.videoEnde(v) - 0.5 || (z.videoId === v.id && video.error)) return false;
  return imVideo() ? !videoMitTon(t) : !ohneHalt && !bildLiegt(v, t);
}
// einmal je Bild: Ist alles bereit, geht es gemeinsam los
function haltPruefen(jetzt) {
  if (!halt) return;
  if (z.phase !== "spielt" || halt.nr !== versuch) { halt = null; return; }
  if (jetzt - halt.seit < HALT_MAX && !videoMitTon(halt.t) && (aufBildWarten(halt.t) || audio.seeking || audio.readyState < 3)) return;
  const { t, nr } = halt;
  halt = null; legMal = 0;
  beginn = jetzt; beginnBei = audio.currentTime;
  musikStarten(t, nr);
}
function videoNachfuehren(t) {
  if (z.laedt) return;
  const da = verfuegbar(), hier = M.videosBei(z.tanz, t, da), v = M.videoBei(z.tanz, t, da, z.wunsch);
  if ((v && v.id) !== z.videoId) videoSetzen(v);
  $("#pr-film").hidden = $("#pr-video-ecke").hidden = !v;
  ohneTonZeigen(v);
  video.classList.toggle("gespiegelt", z.spiegeln);
  $("#pr-video-leer").hidden = !!v;
  const daneben = bildFuehren(v, t), jetzt = performance.now();
  danebenSeit = daneben ? danebenSeit || (daneben > 0.5 ? jetzt - 1000 : jetzt) : 0; // ganz falsches Bild sofort verdecken
  $("#pr-film").classList.toggle("holt", !!v && (!z.videoUrl || video.readyState < 2 || (daneben && jetzt - danebenSeit > 100)));
  videoWahlZeigen(hier, v, da);
  naechstesHolen(t, da);
  if (v && z.videoUrl && video.error) filmErneut(video);
}

// Bild an die Stelle t bringen und dort halten. Ergebnis: so viele Sekunden passt es gerade nicht zur laufenden Musik, sonst 0.
function bildFuehren(v, t) {
  if (!v || !z.videoUrl || video.readyState < 1) return 0;
  // Nicht zu sehen (anderer Reiter): anhalten, das schont den Akku; beim Umschalten wird neu bereitgelegt
  if (!video.offsetParent) { if (!video.paused) video.pause(); return 0; }
  const laeuft = z.phase === "spielt" && z.zieh === null && uhr.laeuft(), jetzt = performance.now(); // erst mit dem Ton los
  const rate = z.tempo / (v.tempo || 1), ziel = M.videoZeit(v, t), ist = video.currentTime, ab = ziel - ist;
  const tempo = (wert) => { if (Math.abs(video.playbackRate - wert) > 0.001) video.playbackRate = wert; };
  if (z.quelle === "video") { tempo(rate); lage = null; return 0; } // hier gibt das Video den Takt an
  if (lage && lage.el !== video) { lage = null; legMal = 0; }
  if (laeuftAn === video) return laeuft ? Math.max(Math.abs(ab), 0.01) : 0;
  if (z.phase === "spielt" && !gelaufen.has(video)) { ersterAnlauf(ziel + (laeuft ? suchzeit + anlauf : anlauf) * rate); return laeuft ? Math.max(Math.abs(ab), 0.01) : 0; }
  if (lage && !lage.fertig && !video.seeking) {
    lage.fertig = true;
    suchzeit = M.klemme(Math.max((jetzt - lage.seit) / 1000 * 1.2 + 0.05, suchzeit * 0.8), 0.15, 2.5);
  }
  if (!laeuft) {
    if (!video.paused) video.pause();
    tempo(rate);
    // Schon so hinlegen, dass Abspielen gleich losgehen kann; beim Ziehen und Zuordnen zählt das genaue Bild
    const p = z.zieh !== null || imVideo() || !halt && z.fenster === "videos" ? ziel : ziel + anlauf * rate;
    if (!video.seeking && Math.abs(p - ist) > (imVideo() && z.zieh === null ? 0.12 : 0.05) && (!lage || Math.abs(lage.p - p) > 0.01 || jetzt - lage.seit > SOLL_ERNEUT)) legen(p);
    return 0;
  }
  // Das Video ist gleich zu Ende, die Musik hat schon übernommen: letztes Bild stehen lassen
  if (imVideo() && t >= M.videoEnde(v) - 0.2) { if (!video.paused) video.pause(); return 0; }
  const weg = Math.max(Math.abs(ab), 0.01), falsch = weg > DANEBEN ? weg : 0;
  if (video.seeking) return weg;
  const darf = legMal < LEGEN_MAL || !lage || jetzt - lage.seit > LEGEN_PAUSE;
  const voraus = () => legen(Math.min(ziel + (suchzeit + anlauf) * rate, Math.max(ziel, v.dauer - 0.1)));
  if (video.paused) {
    if (video.readyState < 3 && lage && jetzt - lage.seit < 1000) return weg;
    const frueh = ist - ziel - anlauf * rate;
    if (frueh > 0.02 && frueh < (suchzeit + 1) * rate) return weg; // liegt bereit, die Musik kommt gleich dorthin
    if ((frueh > 0.02 || frueh < -DANEBEN) && darf) { voraus(); return weg; }
    tempo(rate); stumm();
    lage = { ...(lage || { el: video, p: ist, seit: jetzt, fertig: true }), los: jetzt, bei: ist, gelernt: false };
    video.play().catch(() => {});
    return falsch;
  }
  // Gerade gestartet: Bis das Bild wirklich läuft, vergeht etwas; daraus lernen, wie viel früher es losmuss
  const seitLos = lage && lage.los ? (jetzt - lage.los) / 1000 : Infinity;
  if (lage && lage.los && !lage.gelernt && ab > -DANEBEN && ab < DANEBEN + seitLos * rate) {
    if (ist - lage.bei > 0.12) { lage.gelernt = true; if (Math.abs(ab) < 0.5) anlauf = M.klemme(anlauf + 0.5 * ab / rate, 0, 0.4); }
    else if (seitLos < 0.8) return 0;
  }
  if (Math.abs(ab) > DANEBEN && darf) { video.pause(); voraus(); return weg; }
  if (Math.abs(ab) < 0.1) legMal = 0;
  gleicht = Math.abs(ab) > (gleicht ? 0.03 : 0.07);
  tempo(gleicht ? rate * (1 + Math.sign(ab) * (Math.abs(ab) > 0.15 ? 0.2 : 0.08)) : rate);
  return falsch;
}

// Unter dem Video: Gibt es hier mehrere, eins davon wählen. Ohne Video an dieser Stelle: zu den vorhandenen springen.
let wahlStand = "";
function videoWahlZeigen(hier, v, da) {
  const alle = (z.tanz.videos || []).filter((x) => da.has(x.id) && x.dauer > 0).sort((a, b) => a.start - b.start);
  const stand = JSON.stringify([v && v.id, hier.map((x) => [x.id, x.name]), v ? 0 : alle.map((x) => [x.id, x.name, x.start])]);
  if (stand === wahlStand) return;
  wahlStand = stand;
  const el = $("#pr-video-wahl");
  el.hidden = hier.length < 2;
  el.innerHTML = el.hidden ? "" : hier.map((x) => `<button type="button" class="pr-chip" data-pr="video-nehmen" data-id="${esc(x.id)}" aria-pressed="${x === v}">${esc(x.name)}</button>`).join("");
  setzeText($("#pr-video-text"), alle.length ? "An dieser Stelle gibt es kein Video. Vorhanden:" : "Noch kein Video");
  $("#pr-video-orte").innerHTML = v ? "" : alle.map((x) => `<button type="button" class="pr-chip" data-pr="video-ansehen" data-id="${esc(x.id)}"><b>${zeit(Math.round(x.start))}</b> ${esc(x.name)}</button>`).join("");
}

// ---------- Aufbau (nur bei Änderungen) ----------

function aufbauen() {
  kopfZeigen();
  teileZeigen();
  reglerZeigen();
  fensterZeigen();
  letzteBuehne = ""; planStand = ""; bandGezeichnet = ""; teilImBild = ""; wahlStand = "";
}

// Teile: als Liste im Reiter „Teile“ (dort auch ändern und anlegen) und als Tasten am Pult
function teileZeigen() {
  const liste = sequenzen();
  $("#pr-teile").innerHTML = liste.map((s) => `<div class="pr-kachel-ort"><button type="button" class="pr-kachel" data-pr="teil" data-seq="${esc(s.id)}" aria-label="${esc(s.name)} von vorn abspielen">
      <span class="fuell"></span><span class="pr-band">${esc(s.name)}</span><span class="von-bis">${zeit(s.von)}–${zeit(s.bis)}</span></button>
    ${s.art === "eigen" ? `<button type="button" class="pr-aendern" data-pr="aendern" data-id="${esc(s.id)}" aria-label="${esc(s.name)} ändern">Ändern</button>` : ""}</div>`).join("")
    + `<button type="button" class="pr-neu" data-pr="neu">+ Neuer Teil</button>`;
  $("#pr-pads").innerHTML = liste.map((s) => `<button type="button" class="pr-pad${s.art === "eigen" ? "" : " ganz"}" data-pr="teil" data-seq="${esc(s.id)}" aria-label="${esc(s.name)} ab ${zeit(s.von)} abspielen">
      <span class="fuell"></span><b>${esc(s.name)}</b><small>${zeit(s.von)}</small></button>`).join("");
  teilImBild = "";
  bandNeu();
}
const bandNeu = () => { z.bandStand++; };

function reglerZeigen() {
  $("#pr-wiederholen").setAttribute("aria-pressed", String(z.wiederholen));
  $("#pr-wiederholen b").textContent = !z.wiederholen ? "aus" : z.pause ? `nach ${z.pause} s` : "sofort";
  $("#pr-vorlauf b").textContent = `${z.vorlauf} s`;
  $("#pr-tempo b").textContent = `${Math.round(z.tempo * 100)} %`;
}

// Ein Knopf für beides: Die Pause gibt es nur zwischen zwei Durchgängen. Antippen wählt und schließt.
function wiederholenZeigen() {
  const wahlKnopf = (s, text) => `<button type="button" data-pr="wiederholen-wahl" data-s="${s}" aria-pressed="${s === "aus" ? !z.wiederholen : z.wiederholen && z.pause === s}">${text}</button>`;
  blatt(`<h2>Wiederholen <button type="button" data-pr="blatt-zu">Fertig</button></h2>
    <div class="pr-pausen">${wahlKnopf("aus", "Aus")}
      <p id="pr-pausen-text">An, mit so viel Pause dazwischen:</p>
      <div role="group" aria-labelledby="pr-pausen-text">${WAHL.pause.map((s) => wahlKnopf(s, s ? `${s} s` : "keine")).join("")}</div></div>`);
}
function wiederholenSetzen(wert) {
  z.wiederholen = wert !== "aus";
  if (z.wiederholen) {
    if (z.phase === "pause") z.phaseEnde += (Number(wert) - z.pause) * 1000; // die laufende Pause gilt gleich mit
    z.pause = Number(wert);
  } else if (z.phase === "pause") anhalten();
  einstellungenMerken(); reglerZeigen(); blattZu();
}

// Umschalter Video | Aufstellung | Teile. Ist ein Fenster offen, zeigt die Mitte das, was man dazu sehen will.
function reiterZeigen() {
  const zeigt = z.fenster === "videos" ? "vid" : z.fenster && z.reiter === "teile" ? "auf" : z.reiter;
  wurzel.dataset.reiter = zeigt;
  for (const k of $$("#pr-reiter button")) k.setAttribute("aria-pressed", String(k.dataset.reiter === zeigt));
  const k = $("#pr-film-dazu"), da = verfuegbar();
  k.textContent = z.reiter === "vid" ? "Video schließen" : "Video ansehen";
  k.hidden = z.reiter !== "vid" && !(z.tanz.videos || []).some((v) => da.has(v.id));
}

// Fenster direkt über dem Spieler: Spieler bleibt sichtbar und bedienbar
function fensterZeigen() {
  const el = $("#pr-ueber");
  const html = fensterHtml();
  el.hidden = !html;
  wurzel.classList.toggle("fenster-offen", !!html);
  wurzel.classList.toggle("film-offen", z.fenster === "videos" && !!filmBearbeitet());
  const y = el.scrollTop;
  el.innerHTML = html;
  el.scrollTop = y;
  reiterZeigen();
}

function fensterHtml() {
  if (z.fenster === "videos") return filmBearbeitet() ? filmHtml(filmBearbeitet()) : videosHtml();
  if (z.fenster === "aendern") {
    const s = (z.tanz.sequenzen || []).find((x) => x.id === z.aendern);
    if (!s) return "";
    const fein = (teil, wert) => `<div><button type="button" class="pr-chip" data-pr="fein" data-teil="${teil}" data-d="-1" aria-label="${teil === "von" ? "Anfang" : "Ende"} 1 Sekunde früher">−1 s</button>
      <span><small>${teil === "von" ? "Anfang" : "Ende"}</small>${zeit(wert)}</span><button type="button" class="pr-chip" data-pr="fein" data-teil="${teil}" data-d="1" aria-label="${teil === "von" ? "Anfang" : "Ende"} 1 Sekunde später">+1 s</button></div>`;
    return `<div class="pr-ueber-kopf"><input type="text" value="${esc(s.name)}" data-feld="name" aria-label="Name des Teils" enterkeyhint="done">
        <button type="button" class="pr-knopf" data-pr="aendern-fertig">Fertig</button></div>
      <div class="pr-fein">${fein("von", s.von)}${fein("bis", s.bis)}</div>
      <button type="button" class="pr-weg" data-pr="loeschen">Teil löschen</button>`;
  }
  if (z.fenster !== "neu") return "";
  const kopf = `<h2>Neuer Teil <button type="button" data-pr="fenster-zu">Abbrechen</button></h2>`;
  if (!z.neu) return `${kopf}<p>Musik an den Anfang bringen (abspielen oder die Zeitleiste ziehen), dann:</p>
    <button type="button" class="pr-knopf" data-pr="anfang-hier">Anfang hier</button>`;
  if (z.neu.bis == null) return `${kopf}<p>Anfang bei <b>${zeit(z.neu.von)}</b>. Weiter abspielen oder ziehen bis zum Ende, dann:</p>
    <button type="button" class="pr-knopf" data-pr="ende-hier">Ende hier</button>`;
  return `${kopf}<p>${zeit(z.neu.von)}–${zeit(z.neu.bis)}. Wie soll er heißen?</p>
    <div class="pr-ueber-kopf"><input type="text" value="${esc(z.neu.name)}" data-feld="name" aria-label="Name des neuen Teils" enterkeyhint="done">
      <button type="button" class="pr-knopf" data-pr="neu-speichern">Speichern</button></div>`;
}

const TON = {
  sucht: () => "Sucht die Stelle über den Ton …",
  sicher: () => "✓ Stelle über den Ton gefunden",
  unsicher: (v) => `Nicht sicher: Der Ton passt vielleicht ab ${zeitGenau(v.start)}. Bitte prüfen.`,
  nicht: () => "Der Ton passt nirgends zur Musik. Bitte von Hand zuordnen.",
  fehler: (v) => esc(z.tonGrund.get(v.id) || "Der Ton ließ sich nicht lesen. Bitte von Hand zuordnen."),
  hand: () => "Von Hand gesetzt",
};

// Zustand eines Videos in einem Satz (leer: nichts zu sagen)
function filmStand(v) {
  const ton = z.ton.get(v.id);
  if (!verfuegbar().has(v.id)) return `<span class="pr-ton fehlt">Auf diesem Gerät nicht geladen.</span>`;
  return (ton ? `<span class="pr-ton ${ton}">${TON[ton](v)}</span>` : "")
    + (z.nurHier.has(v.id) && !z.schreibt.has(v.id) ? `<span class="pr-ton fehlt">Nur bis zum Schließen der App: Der Browser wollte das Video nicht speichern.</span>` : "");
}
const filmBearbeitet = () => (z.tanz.videos || []).find((v) => v.id === z.filmId);

// Ein Video: Name, Stelle, alles ohne weiteres Fenster. So niedrig, dass das Bild darüber zu sehen bleibt
// (Nutzer 23.12.2026: „dann werden alle Videos angeboten, das ist unübersichtlich“)
function filmHtml(v) {
  const id = esc(v.id), da = verfuegbar().has(v.id);
  const schub = (d, text) => `<button type="button" class="pr-chip" data-pr="video-schub" data-id="${id}" data-d="${d}" aria-label="${Math.abs(d)} Sekunden ${d < 0 ? "früher" : "später"}">${text}</button>`;
  const taste = (aktion, text, art = "") => `<button type="button" class="pr-taste ${art}" data-pr="${aktion}" data-id="${id}">${text}</button>`;
  return `<div class="pr-ueber-kopf">${z.filmAusListe ? `<button type="button" class="pr-alle" data-pr="videos" aria-label="Alle Videos"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5 8 12l7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></button>` : ""}
      <input type="text" value="${esc(v.name)}" data-feld="film-name" data-id="${id}" maxlength="80" aria-label="Name des Videos" enterkeyhint="done">
      <button type="button" class="pr-knopf" data-pr="fenster-zu">Fertig</button></div>
    <p class="pr-film-stand"><span>Beginnt bei <b>${zeitGenau(v.start)}</b>${(v.tempo || 1) !== 1 ? `, gefilmt bei Tempo ${Math.round(v.tempo * 100)} %` : ""}</span>${filmStand(v)}</p>
    ${da ? `<div class="pr-schub" role="group" aria-label="Video verschieben"><span aria-hidden="true">← früher</span><span aria-hidden="true">Sekunden</span><span aria-hidden="true">später →</span>${schub(-5, "−5")}${schub(-1, "−1")}${schub(-0.1, "−0,1")}${schub(0.1, "+0,1")}${schub(1, "+1")}${schub(5, "+5")}</div>` : ""}
    <div class="pr-tasten">${da ? taste("video-spielen", "▶ Abspielen", "haupt") + (z.ton.get(v.id) === "sucht" ? "" : taste("video-ton", "Ton suchen")) + taste("video-hier", "Ab hier")
      : taste("video-datei", "Datei wählen", "haupt")}${taste("video-entfernen", "Entfernen", "gefahr")}</div>`;
}

// Alle Videos als kurze Liste in der Reihenfolge der Musik; antippen bearbeitet eins
function videosHtml() {
  const liste = [...(z.tanz.videos || [])].sort((a, b) => a.start - b.start).map((v) => `<li><button type="button" class="pr-film-zeile" data-pr="film" data-id="${esc(v.id)}"><b>${esc(v.name)}</b>
      <span>${zeit(v.start)}${v.dauer ? `–${zeit(M.videoEnde(v))}` : ""}</span>${filmStand(v)}</button></li>`).join("");
  return `<h2>Videos <button type="button" data-pr="fenster-zu">Fertig</button></h2>
    ${liste ? `<ul class="pr-filme">${liste}</ul>` : `<p class="pr-hinweis">Noch kein Video. Filmt die Probe mit der normalen Kamera und fügt das Video hier hinzu.</p>`}
    <button type="button" class="pr-knopf zweit" data-pr="hinzu" data-nur="video">Video hinzufügen</button>`;
}

// ---------- Blätter: Fokus, Menü ----------

function blatt(html) {
  namenUebernehmen();
  $("#pr-blatt-inhalt").innerHTML = html;
  $("#pr-blatt").hidden = false;
}
function blattZu() {
  const n = namenUebernehmen();
  $("#pr-blatt").hidden = true; bauAbbrechen();
  if (n) melden(n === 1 ? "1 Person hinzugefügt." : `${n} Personen hinzugefügt.`);
}

// Getippte Namen gehen nie verloren: auch „Fertig“, Wegwischen und Weitergehen übernehmen sie. Ergebnis: wie viele
function namenUebernehmen() {
  const f = $("#pr-blatt").hidden ? null : $("#pr-blatt [data-pr-form=personen]");
  if (!f || !z.tanz || f.dataset.tanz !== z.tanz.id) return 0;
  const namen = M.namenAus(f.namen.value);
  f.namen.value = "";
  if (!namen.length) return 0;
  for (const n of namen) M.neuePerson(z.tanz, n);
  speichern(); kopfZeigen();
  letzteBuehne = ""; planStand = "";
  return namen.length;
}

// Fokus: „Alle“ oder eine Person antippen; rechts in jeder Zeile, wer heute fehlt
function fokusZeigen() {
  const el = $("#pr-blatt-inhalt"), y = $("#pr-blatt").hidden ? 0 : el.scrollTop, n = z.fehlen.size, fehlt = z.wenFehlt;
  blatt(`<h2>${fehlt ? "Wer fehlt heute?" : "Wen willst du sehen?"} <button type="button" data-pr="blatt-zu">Fertig</button></h2>
    <div class="pr-reiter pr-umschalter" role="group" aria-label="Antippen bedeutet">
      <button type="button" data-pr="wen-art" data-art="wen" aria-pressed="${!fehlt}">Ansehen</button><button type="button" data-pr="wen-art" data-art="fehlt" aria-pressed="${fehlt}">Fehlt heute${n ? ` (${n})` : ""}</button></div>
    ${fehlt ? (n ? `<button type="button" class="pr-wen pr-wen-alle" data-pr="alle-da"><span class="name">Alle sind da</span></button>` : `<p class="pr-hinweis pr-wen-hinweis">Antippen, wer heute nicht da ist. Im Plan ist der Platz dann grau.</p>`)
      : `<button type="button" class="pr-wen pr-wen-alle" data-pr="wen" data-id="" aria-pressed="${!z.fokus}"><span class="name">Alle</span></button>`}
    <ul class="pr-wer zwei">${z.tanz.personen.map((p) => {
      const f = z.fehlen.has(p.id);
      return `<li><button type="button" class="pr-wen${f ? " weg" : ""}" data-pr="${fehlt ? "fehlt" : "wen"}" data-id="${esc(p.id)}" aria-pressed="${fehlt ? f : z.fokus === p.id}">${kreisHtml(p, "", false)}<span class="name">${esc(p.name)}${f ? "<small>fehlt</small>" : ""}</span></button></li>`;
    }).join("")}</ul>
    ${z.foto ? `<button type="button" class="pr-textknopf" data-pr="personen">Personen ändern</button>` : ""}`);
  el.scrollTop = y;
}

function fokusSetzen(id) {
  z.fokus = z.tanz.personen.some((p) => p.id === id) ? id : null;
  localStorage.setItem("ich:" + z.tanz.id, z.fokus || "-");
  blattZu();
  kopfZeigen();
  letzteBuehne = ""; planStand = "";
}

// Personen eintragen, umbenennen, entfernen (nur bearbeitbare Tänze); Farben, Kürzel und Porträts im Vorbereiten
function personenZeigen() {
  const p = z.tanz.personen;
  blatt(`<h2>Personen <button type="button" data-pr="blatt-zu">Fertig</button></h2>
    <form data-pr-form="personen" data-tanz="${esc(z.tanz.id)}"><textarea class="pr-feld" name="namen" rows="2" autocomplete="off" aria-label="Neue Namen, einer pro Zeile" placeholder="Ein Name pro Zeile"></textarea>
      <div class="pr-menue pr-abstand"><button type="submit" class="primaer">Hinzufügen</button>${z.vorlage ? `<button type="button" data-pr="aus-gruppe">Aus Gruppe hinzufügen</button>` : ""}</div></form>
    ${p.length ? `<p class="pr-hinweis pr-wen-hinweis">${p.length === 1 ? "1 Person" : p.length + " Personen"}. Name antippen zum Umbenennen.</p>` : ""}
    <ul class="pr-wer">${p.map((q) => `<li><button type="button" class="pr-wen" data-pr="person-umbenennen" data-id="${esc(q.id)}">${kreisHtml(q, "", false)}<span class="name">${esc(q.name)}</span></button>
      <button type="button" class="pr-da" data-pr="person-entfernen" data-id="${esc(q.id)}" aria-label="${esc(q.name)} entfernen">Entfernen</button></li>`).join("")}</ul>`);
  $("#pr-blatt [data-pr-form=personen]").addEventListener("submit", (e) => {
    e.preventDefault();
    if (namenUebernehmen()) personenZeigen();
  });
}
function personenGeaendert() {
  namenUebernehmen(); // vor dem Neuaufbau der Liste
  speichern(); kopfZeigen();
  letzteBuehne = ""; planStand = "";
  personenZeigen();
}

// „+“: an der aktuellen Stelle hinzufügen (Nutzer 22.12.2026). Die Stelle gilt vom Öffnen des Fensters an, auch wenn die
// Musik weiterläuft. nur = "video": nur die beiden Wege für Videos.
function hinzuZeigen(nur = "") {
  const t = z.hinzuBei = M.klemme(M.aufZehntel(position()), 0, dauer());
  const a = lageBei(t).zeige, da = z.tanz.aufstellungen.find((x) => Math.abs(x.zeit - t) < 0.3);
  const kachel = (aktion, text, klein, mehr = "") => `<button type="button" data-pr="${aktion}"${mehr}><b>${text}</b><small>${klein}</small></button>`;
  const foto = !z.foto || nur ? "" : `${da ? "" : kachel("foto-neu", "Neue Aufstellung", "mit Foto, ab hier")}
      ${da || !z.tanz.aufstellungen.length ? "" : kachel("auf-kopieren", "Kopie", "einer Aufstellung, ab hier")}
      ${a ? kachel("foto-aufnehmen", a.foto ? "Neues Foto" : "Foto", `für ${esc(M.aufstellungName(z.tanz, a))}`, ` data-id="${esc(a.id)}"`) : ""}`;
  blatt(`<h2>Hinzufügen bei ${zeit(t)} <button type="button" data-pr="blatt-zu">Abbrechen</button></h2>
    <div class="pr-kacheln">
      ${kachel("video-einsetzen", "Video ab hier", `beginnt bei ${zeit(t)}`)}
      ${kachel("video-suchen", "Video einpassen", "Stelle über den Ton finden")}
      ${foto}
      ${nur ? "" : kachel("teil-ab-hier", "Neuer Teil", `beginnt bei ${zeit(t)}`)}
      ${nur || !z.lieder ? "" : kachel("lieder", "Lied", "hinzufügen oder kürzen")}</div>
    ${foto && da ? `<p class="pr-hinweis">Genau hier beginnt schon ${esc(M.aufstellungName(z.tanz, da))}. Für eine neue Aufstellung die Musik erst weiterbewegen.</p>` : ""}`);
}

// Das ganze Menü ohne Scrollen (Nutzer 23.12.2026: „nicht so sehr verschachteln, scrollen“)
function menueZeigen() {
  const n = (z.tanz.videos || []).length, offen = z.sichern && ungesichert();
  const schalter = (aktion, an, text) => `<button type="button" data-pr="${aktion}" aria-pressed="${an}"><span>${text}</span><b>${an ? "an" : "aus"}</b></button>`;
  const zeile = (aktion, text, rechts = "", art = "") => `<button type="button" class="${art}" data-pr="${aktion}"><span>${text}</span>${rechts}</button>`;
  blatt(`<h2>${esc(z.tanz.name || "Tanz")} <button type="button" data-pr="blatt-zu">Fertig</button></h2>
    <div class="pr-menue">
      ${z.lieder ? zeile("lieder", z.musikBlob ? "Lieder und Schnitt" : "Musik hinzufügen") : ""}
      ${zeile("videos", "Videos", `<em>${n || "keins"}</em>`)}
      ${z.foto ? zeile("personen", "Personen", `<em>${z.tanz.personen.length || "keine"}</em>`) : ""}
      ${z.sichern ? zeile("tanz-sichern", "Sichern und weitergeben", offen ? `<em class="pr-ungesichert">nicht gesichert</em>` : "") : ""}
      ${z.vorbereiten && !HANDY.matches ? zeile("vorbereiten", "Vorbereiten", "<em>Plan, Personen, Musik</em>") : ""}
      ${z.eigen ? zeile("eigen", "Wieder zum eigenen Tanz machen") : ""}
    </div>
    <div class="pr-menue zwei">
      ${schalter("von-hinten", z.vonHinten, "Plan von hinten")}${schalter("spiegeln", z.spiegeln, "Video spiegeln")}
      ${zeile("tanz-umbenennen", "Umbenennen")}${z.vorlage ? zeile("vorlage-speichern", "Als Vorlage") : ""}
      ${z.loeschen ? zeile("tanz-loeschen", "Tanz löschen", "", "gefahr") : ""}${zeile("messwerte", "Messwerte")}</div>`);
}

// Gleiche Regel wie der Hinweis „nicht gesichert“ auf der Startseite (haupt.js)
function ungesichert() {
  const t = z.tanz;
  return M.ungesichert(t);
}

const datumZeit = (ms) => new Date(ms).toLocaleString("de-DE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const groesse = (bytes) => (bytes >= 1e9 ? (bytes / 1e9).toFixed(1).replace(".", ",") + " GB" : Math.max(1, Math.round(bytes / 1e6)) + " MB");

// Sichern und Weitergeben in einem Blatt, auf Wunsch mit den Videos (Nutzer 23.12.2026). Die Datei wird schon gebaut,
// während das Blatt offen ist: Safari erlaubt das Teilen-Fenster nur direkt nach dem Tippen.
function bauAbbrechen() { if (z.bau) { z.bau.halt.abort(); z.bau = null; } }
function sichernZeigen(ueben = false) {
  const t = z.tanz, da = verfuegbar(), videos = (t.videos || []).filter((v) => da.has(v.id)), alle = (t.videos || []).length;
  const auf = t.aufstellungen.some((a) => a.foto), port = t.personen.some((p) => p.foto);
  const haken = (name, an, text) => `<label class="pr-haken"><input type="checkbox" data-feld="${name}" ${an ? "checked" : ""}> <span>${text}</span></label>`;
  const stand = !ungesichert() ? (t.gesichertAm ? `Gesichert: seit der Datei vom ${datumZeit(t.gesichertAm)} nichts geändert.` : "")
    : `Nicht gesichert: geändert am ${datumZeit(t.geaendertAm)}${t.gesichertAm ? `, letzte Datei vom ${datumZeit(t.gesichertAm)}` : ", noch nie als Datei gesichert"}.`;
  blatt(`<h2>${ueben ? "Zum Üben weitergeben" : "Als Datei sichern"} <button type="button" data-pr="blatt-zu">Abbrechen</button></h2>
    <div class="pr-reiter pr-umschalter" role="group" aria-label="Wofür ist die Datei?">
      <button type="button" data-pr="tanz-sichern" aria-pressed="${!ueben}">Für mich</button><button type="button" data-pr="weitergeben" aria-pressed="${ueben}">Für die Gruppe</button></div>
    ${ueben ? `<p class="pr-hinweis">Wer die Datei in der App mit „Tanz öffnen“ öffnet, kann üben, aber nichts ändern.</p>`
      : stand ? `<p class="pr-hinweis${ungesichert() ? " pr-ungesichert" : ""}">${stand}</p>` : ""}
    <div class="pr-haken-liste">
      ${videos.length ? haken("videos", true, `${["", "Das Video", "Beide Videos"][videos.length] || `Alle ${videos.length} Videos`} mitnehmen<small id="pr-video-groesse"></small>`) : ""}
      ${ueben && auf ? haken("aufstellungsFotos", true, "Fotos der Aufstellungen") : ""}${ueben && port ? haken("fotos", false, "Porträtfotos der Personen") : ""}</div>
    ${ueben && (auf || port || videos.length) ? `<p class="pr-hinweis">Fotos und Videos nur, wenn alle Abgebildeten (bei Kindern die Eltern) einverstanden sind.${videos.length ? " Videos verraten oft auch, wo sie aufgenommen wurden." : ""}</p>` : ""}
    <p class="pr-hinweis pr-inhalt" id="pr-inhalt"></p>
    <button type="button" class="pr-knopf pr-los" data-pr="${ueben ? "weitergeben-ja" : "tanz-sichern-ja"}" disabled></button>`);
  const los = $("#pr-blatt .pr-los"), wort = ueben ? "Weitergeben" : "Sichern", an = (name) => { const f = $(`#pr-blatt [data-feld="${name}"]`); return !!(f && f.checked); };
  const bauen = async () => {
    bauAbbrechen();
    const bau = z.bau = { halt: new AbortController(), datei: null, stand: t.geaendertAm }, mit = an("videos"), meins = () => z.bau === bau && !!los.isConnected;
    // Abgewählte Fotos zählen auch in der Beschreibung nicht
    const gezeigt = { ...t, personen: ueben && !an("fotos") ? t.personen.map((p) => ({ ...p, foto: null })) : t.personen, aufstellungen: ueben && !an("aufstellungsFotos") ? t.aufstellungen.map((a) => ({ ...a, foto: null })) : t.aufstellungen };
    const { drin, nichtDrin } = M.sicherungsInhalt(gezeigt, mit ? videos.length : 0);
    $("#pr-inhalt").innerHTML = `<b>Dabei:</b> ${esc(drin.join(", "))}.${alle > videos.length || !mit && alle ? ` <b>Nicht dabei:</b> ${esc(nichtDrin[0])}.` : ""}`;
    los.disabled = true; los.textContent = "Wird vorbereitet …";
    try {
      const dateien = new Map();
      for (const v of videos) {
        const b = z.nurHier.get(v.id) || z.dateien.get(v.id) || await S.videoLaden(v.id);
        if (!meins()) return;
        if (b) { dateien.set(v.id, b); z.dateien.set(v.id, b); }
      }
      const g = $("#pr-video-groesse"); if (g) g.textContent = groesse([...dateien.values()].reduce((x, b) => x + b.size, 0));
      const datei = await z.sichern.datei(t, z.musikBlob, {
        fotos: !ueben || an("fotos"), aufstellungsFotos: !ueben || an("aufstellungsFotos"), zumUeben: ueben, videos: mit ? dateien : null,
        fortschritt: (x) => { if (meins()) los.textContent = `Wird vorbereitet … ${Math.min(99, Math.round(x * 100))} %`; }, abbruch: bau.halt.signal,
      });
      if (!meins()) return;
      bau.datei = datei; los.disabled = false; los.textContent = `${wort} (${groesse(datei.size)})`;
    } catch (e) {
      if (!meins()) return;
      los.textContent = "Das ging nicht";
      melden(`${wort} fehlgeschlagen: ` + (e && e.message ? e.message : e), 8000);
    }
  };
  for (const f of $$("#pr-blatt [data-feld]")) f.addEventListener("change", bauen);
  bauen();
}

// Hat das Sichern geklappt? (Nutzer 23.12.2026: „Gesichert wird trotzdem als nicht gesichert angezeigt“) Safari meldet
// „abgebrochen“, wenn das Ziel die Übergabe nicht bestätigt, oder gar nichts. Dann entscheidet, wer die Datei gespeichert hat.
// Kommt eine klare Antwort, schließt sich das Blatt von selbst. Gemerkt je Tanz: Stand (geaendertAm) der geteilten Datei.
const offeneSicherung = () => Number(localStorage.getItem("sichern:" + z.tanz.id)) || 0;
function sichernFragen() {
  blatt(`<h2>Hat das Sichern geklappt? <button type="button" data-pr="blatt-zu">Später</button></h2>
    <p class="pr-hinweis">Liegt die Datei von „${esc(z.tanz.name)}“ jetzt z. B. in „Dateien“? Das Gerät meldet das der App nicht immer.</p>
    <div class="pr-menue pr-abstand"><button type="button" class="primaer" data-pr="gesichert-ja">Ja, gesichert</button>
      <button type="button" data-pr="gesichert-nein">Nein, noch einmal</button></div>`);
}
// Beim Öffnen: Ist noch eine Antwort offen?
function sichernNachfragen() {
  const stand = z.sichern && offeneSicherung();
  if (!stand) return;
  if (ungesichert() && z.tanz.geaendertAm <= stand) sichernFragen(); else localStorage.removeItem("sichern:" + z.tanz.id);
}
function gesichertSetzen(text) {
  const t = z.tanz, stand = offeneSicherung() || t.geaendertAm;
  localStorage.removeItem("sichern:" + t.id);
  t.gesichertAm = t.geaendertAm <= stand ? Date.now() : stand; // nicht über speichern(): das setzte „geändert“ wieder auf jetzt
  gespeichert = sichern(t);
  blattZu();
  melden(text);
}

// „Ändern“ am Bild: die Aufstellung, die gerade zu sehen ist (auch am Handy, F16; Nutzer 22.12.2026: „muss man auch am
// Smartphone wieder entfernen können“ – im Menü ☰ war es nicht zu finden)
function aufAendernZeigen() {
  const a = z.foto ? lageBei(Math.max(0, position())).zeige : null;
  if (!a) return;
  blatt(`<h2>${esc(M.aufstellungName(z.tanz, a))} <button type="button" data-pr="blatt-zu">Fertig</button></h2>
    <div class="pr-menue">
      <button type="button" data-pr="foto-aufnehmen" data-id="${esc(a.id)}">${a.foto ? "Neues Foto" : "Foto hinzufügen"}</button>
      ${a.foto ? `<button type="button" data-pr="foto-markieren" data-id="${esc(a.id)}">Köpfe im Foto antippen</button>
      <button type="button" class="gefahr" data-pr="foto-loeschen" data-id="${esc(a.id)}">Nur das Foto löschen</button>` : ""}
      <button type="button" data-pr="auf-umbenennen" data-id="${esc(a.id)}">Umbenennen</button>
      <button type="button" class="gefahr" data-pr="auf-loeschen" data-id="${esc(a.id)}">Aufstellung löschen</button>
    </div>`);
}

// Ein Video zum Bearbeiten öffnen; ist es gerade nicht zu sehen, erst an seinen Anfang
function filmZeigen(id, ausListe = false) {
  const v = (z.tanz.videos || []).find((x) => x.id === id);
  if (!v) return;
  blattZu();
  z.fenster = "videos"; z.filmId = id; z.filmAusListe = ausListe; z.wunsch = id;
  const t = position();
  if (verfuegbar().has(id) && (t < v.start - 0.05 || t > M.videoEnde(v))) stelleWaehlen(Math.max(0, v.start), false);
  fensterZeigen();
}

// Blatt mit einem Namensfeld (Tanz, Aufstellung, Video); fertig(name) nur, wenn etwas geändert ist
function umbenennenZeigen(titel, wert, label, hinweis, fertig, leer = false) {
  blatt(`<h2>${titel} <button type="button" data-pr="blatt-zu">Abbrechen</button></h2>
    <form class="pr-umbenennen" data-pr-form="umbenennen"><input class="pr-feld" name="name" value="${esc(wert)}" maxlength="80" ${leer ? "" : "required"} autocomplete="off" aria-label="${label}">
    ${hinweis ? `<p class="pr-hinweis">${hinweis}</p>` : ""}
    <div class="pr-menue pr-abstand"><button type="submit" class="primaer">Speichern</button>
      <button type="button" data-pr="blatt-zu">Abbrechen</button></div></form>`);
  const feld = $("#pr-blatt [name=name]");
  feld.focus(); feld.select();
  $("#pr-blatt [data-pr-form=umbenennen]").addEventListener("submit", (e) => {
    e.preventDefault();
    const n = feld.value.trim();
    blattZu();
    if ((n || leer) && n !== wert) fertig(n);
  });
}

// Rückfrage im Blatt, dann löschen (Foto und Köpfe darin; der Plan bleibt)
function fotoLoeschenFragen(aId) {
  const a = z.tanz.aufstellungen.find((x) => x.id === aId);
  if (!a || !a.foto) return;
  blatt(`<h2>Foto löschen? <button type="button" data-pr="blatt-zu">Abbrechen</button></h2>
    <p class="pr-hinweis">Das Foto von ${esc(M.aufstellungName(z.tanz, a))} und die Köpfe darin werden gelöscht.</p>
    <div class="pr-menue"><button type="button" class="gefahr" data-pr="foto-loeschen-ja" data-id="${esc(a.id)}">Löschen</button>
      <button type="button" data-pr="blatt-zu">Abbrechen</button></div>`);
}

async function fotoUebergeben(aId, datei, neuBei = null) {
  anhalten();
  await gespeichert;
  if (!z.foto) return;
  if (neuBei !== null) { z.reiter = "auf"; reiterZeigen(); } // danach gleich zu sehen
  await z.foto(aId, datei, { zeit: neuBei === null ? Math.max(0, position()) : neuBei, seqId: z.seqId, start: z.start }, neuBei);
}

function fehlenSetzen(fehlen) {
  z.fehlen = fehlen;
  sessionStorage.setItem("fehlen:" + z.tanz.id, JSON.stringify([...fehlen]));
  kopfZeigen();
}

// ---------- Videos hinzufügen und zuordnen ----------

function mediumDauer(datei) {
  return new Promise((ok) => {
    const el = document.createElement("video"), url = URL.createObjectURL(datei);
    let uhr = 0, mal = 0;
    const fertig = (d) => { clearTimeout(uhr); ok(d); el.onerror = null; el.removeAttribute("src"); el.load(); URL.revokeObjectURL(url); };
    uhr = setTimeout(() => fertig(NaN), 20000); // antwortet der Browser nicht, lieber eine Meldung als ewig warten
    el.preload = "metadata"; el.muted = true; el.playsInline = true;
    el.onloadedmetadata = () => {
      if (isFinite(el.duration)) { fertig(el.duration); return; }
      // Manche Aufnahmen nennen ihre Länge erst, wenn man ans Ende springt; ohne Länge wäre das Video nie zu sehen
      el.ondurationchange = () => { if (isFinite(el.duration)) fertig(el.duration); };
      el.currentTime = 1e7;
    };
    el.onerror = () => { if (++mal < LADE_VERSUCHE) el.load(); else fertig(NaN); };
    el.src = url; el.load();
  });
}

async function dateiAblegen(id, datei) {
  z.nurHier.set(id, datei); z.schreibt.add(id); // bis es abgelegt ist, spielt es aus der gewählten Datei
  try { await S.videoSpeichern(id, datei); z.vorhanden.add(id); z.nurHier.delete(id); } catch (e) { /* bleibt in nurHier */ }
  z.schreibt.delete(id);
}

// ueberTon: Stelle über den Ton suchen; sonst beginnen die Videos genau bei `bei` (und bleiben dort)
async function videosHinzufuegen(dateien, bei, ueberTon) {
  const tanz = z.tanz;
  stelleWaehlen(bei, false);
  z.fenster = "videos"; z.filmId = null;
  fensterZeigen();
  melden(dateien.length === 1 ? "Video wird übernommen …" : "Videos werden übernommen …", 60000); // große Dateien dauern
  // Erst alle Längen lesen (kurz, so lange wartet das Verlassen), dann den Eintrag speichern und zuletzt die große Datei
  // ablegen: Wer den Tanz schon beim Ablegen verlässt, verliert nichts (Prüfung 23.12.2026: Das Video fehlte ohne Meldung).
  let fehler = "";
  const lesen = (async () => {
    const l = [];
    for (const datei of dateien) l.push([datei, M.falscheDatei(datei, "video") ? NaN : await mediumDauer(datei)]); // ein Lied hätte auch eine Länge
    return l;
  })();
  z.liest = lesen;
  const gelesen = await lesen;
  if (z.liest === lesen) z.liest = null;
  if (z.tanz !== tanz) return;
  const ablegen = [];
  for (const [datei, d] of gelesen) {
    if (Number.isNaN(d)) { fehler = `„${datei.name}“: ${M.falscheDatei(datei, "video") || "Dieses Video kann der Browser nicht abspielen."}`; continue; }
    const v = { id: M.neueId(), name: datei.name.replace(/\.[^.]+$/, "") || "Video", start: bei, dauer: M.runde(d, 2), tempo: 1 };
    tanz.videos.push(v);
    z.dateien.set(v.id, datei);
    ablegen.push([v.id, datei]);
    z.nurHier.set(v.id, datei); z.schreibt.add(v.id);
    z.wunsch = v.id;
    if (dateien.length === 1) { z.filmId = v.id; z.filmAusListe = false; } // eins: gleich dieses bearbeiten
    z.ton.set(v.id, ueberTon ? "sucht" : "hand");
    if (ueberTon) z.schlange = z.schlange.then(() => tonZuordnen(tanz, v, datei));
  }
  if (ablegen.length) speichern();
  fensterZeigen(); bandNeu();
  for (const [id, datei] of ablegen) await dateiAblegen(id, datei);
  if (z.tanz !== tanz) return;
  if (fehler) melden(fehler, 5000); else $("#pr-meldung").hidden = true;
  fensterZeigen(); bandNeu();
}

function mixHolen() {
  if (!z.mix) {
    const mix = z.mix = T.tonLesen(z.musikBlob).then(T.merkmale).then(T.mixVorbereiten);
    mix.catch(() => { if (z.mix === mix) z.mix = null; }); // beim nächsten Mal neu versuchen
  }
  return z.mix;
}

async function tonZuordnen(tanz, v, datei) {
  if (z.tanz !== tanz) return;
  let fund = null, grund = "";
  try {
    if (!z.musikBlob) grund = "Dieser Tanz hat noch keine Musik. Erst Musik hinzufügen, dann „Ton suchen“.";
    else if (!datei) grund = "Das Video ist auf diesem Gerät nicht geladen.";
    else {
      grund = "Die Musik ließ sich nicht auswerten. Bitte von Hand zuordnen.";
      const mix = await mixHolen();
      grund = "";
      fund = await T.suchen(mix, await T.merkmale(await T.tonLesen(datei, true)));
    }
  } catch (e) {
    fund = null;
    // Der Grund in Klammern hilft beim Nachfragen: Fehler, Art und Größe der Datei
    if (!grund) grund = e && e.ohneTon ? "Das Video hat keinen Ton. Bitte von Hand zuordnen."
      : `Der Ton ließ sich nicht lesen. Bitte von Hand zuordnen. (${(e && e.name) || "Fehler"}, ${datei.type || "unbekannte Art"}, ${Math.max(1, Math.round(datei.size / 1e6))} MB)`;
  }
  if (z.tanz !== tanz || !tanz.videos.includes(v) || z.ton.get(v.id) === "hand") return;
  z.tonGrund.set(v.id, grund);
  z.ton.set(v.id, fund ? fund.urteil : "fehler");
  if (fund) z.funde.set(v.id, fund);
  if (fund && fund.urteil !== "nicht") {
    v.start = M.runde(fund.beginn, 2); v.tempo = fund.tempo; speichern();
    if (z.fenster === "videos" && z.phase === "stopp" && z.zieh === null) stelleWaehlen(Math.max(0, v.start), false); // gleich zu sehen
  }
  if (z.fenster === "videos") fensterZeigen();
  bandNeu();
}

function videoAendern(id, fn) {
  const v = z.tanz.videos.find((x) => x.id === id);
  if (!v) return;
  fn(v);
  z.ton.set(id, "hand"); // eine laufende Tonsuche ändert die Stelle dann nicht mehr
  speichern(); fensterZeigen(); bandNeu();
}

// ---------- Bedienung ----------

const aktionen = {
  zurueck: () => { const zur = z.zurueck; schliessen(); zur && zur(); },
  spielen: () => spielenUmschalten(),
  nochmal: () => nochmal(),
  schritt: (el) => schritt(Number(el.dataset.d)),
  gross: () => grossSetzen(!z.gross),
  reiter: (el) => ansichtWaehlen(el.dataset.reiter),
  "film-dazu": () => ansichtWaehlen(z.reiter === "vid" ? "auf" : "vid"),
  wiederholen: () => wiederholenZeigen(),
  "wiederholen-wahl": (el) => wiederholenSetzen(el.dataset.s),
  vorlauf: () => { z.vorlauf = WAHL.vorlauf[(WAHL.vorlauf.indexOf(z.vorlauf) + 1) % WAHL.vorlauf.length]; einstellungenMerken(); reglerZeigen(); },
  tempo: () => { z.tempo = WAHL.tempo[(WAHL.tempo.indexOf(z.tempo) + 1) % WAHL.tempo.length]; audio.playbackRate = z.tempo; einstellungenMerken(); reglerZeigen(); },
  teil: (el) => teilStarten(el.dataset.seq),
  // Neuer Teil: ganzer Tanz gewählt, damit das Wiederholen nicht am Ende eines anderen Teils dazwischenkommt
  hinzu: (el) => hinzuZeigen(el.dataset.nur),
  "teil-ab-hier": () => { blattZu(); z.seqId = "ganz"; z.fenster = "neu"; z.neu = { von: z.hinzuBei, bis: null }; fensterZeigen(); },
  neu: () => { z.seqId = "ganz"; z.fenster = "neu"; z.neu = null; fensterZeigen(); },
  aendern: (el) => { z.fenster = "aendern"; z.aendern = el.dataset.id; fensterZeigen(); },
  "fenster-zu": () => { z.fenster = null; z.filmId = null; z.neu = null; z.aendern = null; fensterZeigen(); },
  "anfang-hier": () => { z.neu = { von: Math.max(0, position()), bis: null }; fensterZeigen(); },
  "ende-hier": () => {
    const bis = Math.max(0, position());
    z.neu = { von: Math.min(z.neu.von, bis), bis: Math.max(z.neu.von, bis), name: `Teil ${(z.tanz.sequenzen || []).length + 1}` };
    fensterZeigen();
  },
  "neu-speichern": () => {
    const s = M.neueSequenz(z.tanz, z.neu.von, z.neu.bis, $('#pr-ueber [data-feld="name"]').value.trim() || z.neu.name);
    speichern();
    z.seqId = s.id; z.start = s.von; anhalten(); audio.currentTime = s.von; sollSetzen(s.von);
    z.neu = null; z.fenster = "aendern"; z.aendern = s.id;
    teileZeigen(); fensterZeigen();
  },
  fein: (el) => {
    const s = z.tanz.sequenzen.find((x) => x.id === z.aendern), teil = el.dataset.teil;
    M.teilGrenzeSetzen(s, teil, s[teil] + Number(el.dataset.d), dauer());
    if (z.seqId === s.id) z.start = s.von;
    speichern(); teileZeigen(); fensterZeigen();
  },
  "aendern-fertig": () => {
    const s = z.tanz.sequenzen.find((x) => x.id === z.aendern), name = $('#pr-ueber [data-feld="name"]').value.trim();
    if (s && name && name !== s.name) { s.name = name; speichern(); teileZeigen(); }
    aktionen["fenster-zu"]();
  },
  // Teil löschen: erst nachfragen (wie beim Foto), das Fenster „Teil ändern“ bleibt dahinter offen
  loeschen: () => {
    const s = (z.tanz.sequenzen || []).find((x) => x.id === z.aendern);
    if (!s) return;
    blatt(`<h2>Teil löschen? <button type="button" data-pr="blatt-zu">Abbrechen</button></h2>
      <p class="pr-hinweis">Der Teil „${esc(s.name)}“ (${zeit(s.von)}–${zeit(s.bis)}) wird gelöscht. Musik und Aufstellungen bleiben.</p>
      <div class="pr-menue"><button type="button" class="gefahr" data-pr="loeschen-ja" data-id="${esc(s.id)}">Löschen</button>
        <button type="button" data-pr="blatt-zu">Abbrechen</button></div>`);
  },
  "loeschen-ja": (el) => {
    const id = el.dataset.id;
    blattZu();
    if (!(z.tanz.sequenzen || []).some((s) => s.id === id)) return;
    z.tanz.sequenzen = z.tanz.sequenzen.filter((s) => s.id !== id);
    if (z.seqId === id) z.seqId = "ganz";
    speichern(); teileZeigen();
    if (z.aendern === id) aktionen["fenster-zu"]();
    melden("Teil gelöscht.");
  },
  // Umbenennen (Nutzer 22.12.2026): alle Tänze, auch zum Üben bekommene; der Name gilt auf diesem Gerät
  "tanz-umbenennen": () => {
    const hinweis = z.tanz.nurAnsehen ? "Der neue Name gilt nur auf diesem Gerät. Öffnest du später eine neue Datei vom Trainer mit „Ersetzen“, gilt wieder deren Name." : "";
    umbenennenZeigen("Tanz umbenennen", z.tanz.name, "Name des Tanzes", hinweis, (n) => {
      z.tanz.name = n;
      speichern();
      $("#pr-name").textContent = n;
      document.title = `${n} – ${M.NAME}`;
      melden(`Umbenannt in „${n}“.`);
    });
  },
  lieder: () => liederZeigen(),
  messwerte: () => messZeigen(),
  "auf-aendern": () => aufAendernZeigen(),
  "video-aendern": () => filmZeigen(z.videoId),
  film: (el) => filmZeigen(el.dataset.id, true),
  "auf-umbenennen": (el) => {
    const a = z.tanz.aufstellungen.find((x) => x.id === el.dataset.id);
    if (!a) return;
    umbenennenZeigen("Aufstellung umbenennen", a.name, "Name der Aufstellung", "Ohne Namen heißt sie nach ihrer Nummer.", (n) => {
      a.name = n;
      speichern(); bandNeu(); letzteBuehne = "";
      melden(`Heißt jetzt „${M.aufstellungName(z.tanz, a)}“.`);
    }, true);
  },
  "auf-kopieren": () => blatt(`<h2>Welche bei ${zeit(z.hinzuBei)} noch einmal? <button type="button" data-pr="blatt-zu">Abbrechen</button></h2>
    ${B.aufstellungsWahlHtml(z.tanz, z.vonHinten, 'data-pr="auf-kopieren-ja"', zeit)}`),
  "auf-kopieren-ja": (el) => {
    const a = z.tanz.aufstellungen.find((x) => x.id === el.dataset.id), t = z.hinzuBei;
    if (!a) return;
    const name = M.aufstellungName(z.tanz, a);
    M.aufstellungKopieren(z.tanz, a, t);
    speichern(); bandNeu(); letzteBuehne = "";
    blattZu(); ansichtWaehlen("auf");
    if (z.phase !== "spielt") stelleWaehlen(t);
    melden(`„${name}“ steht jetzt auch bei ${zeit(t)}.`);
  },
  "auf-loeschen": (el) => {
    const a = z.tanz.aufstellungen.find((x) => x.id === el.dataset.id);
    if (!a) return;
    blatt(`<h2>Aufstellung löschen? <button type="button" data-pr="blatt-zu">Abbrechen</button></h2>
      <p class="pr-hinweis">„${esc(M.aufstellungName(z.tanz, a))}“ ab ${zeit(a.zeit)} wird gelöscht, samt Foto, Plätzen und Notizen. Musik, Teile und Videos bleiben.</p>
      <div class="pr-menue"><button type="button" class="gefahr" data-pr="auf-loeschen-ja" data-id="${esc(a.id)}">Löschen</button>
        <button type="button" data-pr="blatt-zu">Abbrechen</button></div>`);
  },
  "auf-loeschen-ja": (el) => {
    z.tanz.aufstellungen = z.tanz.aufstellungen.filter((x) => x.id !== el.dataset.id);
    speichern(); bandNeu(); letzteBuehne = "";
    blattZu(); melden("Aufstellung gelöscht.");
  },
  "tanz-sichern": () => sichernZeigen(),
  weitergeben: () => sichernZeigen(true),
  "weitergeben-ja": async () => {
    const tanz = z.tanz, datei = z.bau && z.bau.datei;
    if (!datei) return;
    const ergebnis = await z.sichern.weitergeben(datei);
    if (ergebnis === "unklar") { melden("Das Teilen ging nicht. Bitte noch einmal tippen.", 5000); return; }
    if (ergebnis === "abgebrochen" || z.tanz !== tanz) return;
    blattZu();
    melden(ergebnis === "geteilt" ? "Weitergegeben." : "Datei gespeichert. Du kannst sie jetzt verschicken.", 5000);
  },
  "tanz-sichern-ja": async () => {
    const tanz = z.tanz, datei = z.bau && z.bau.datei, stand = z.bau && z.bau.stand;
    if (!datei) return;
    // Merken, dass geteilt wird: Die Antwort des iPhones ist unzuverlässig (sichernFragen), und es kann die App dabei beenden
    localStorage.setItem("sichern:" + tanz.id, String(stand));
    const antwort = z.sichern.teilen(datei); // zuerst: Safari erlaubt das Teilen nur direkt im Tippen
    sichernFragen();
    const ergebnis = await antwort;
    if (z.tanz !== tanz || !offeneSicherung()) return;
    if (ergebnis === "geteilt" || ergebnis === "geladen") gesichertSetzen(ergebnis === "geteilt" ? "Gesichert." : `Gesichert als „${datei.name}“.`);
  },
  "gesichert-ja": () => gesichertSetzen("Gesichert."),
  "gesichert-nein": () => { localStorage.removeItem("sichern:" + z.tanz.id); sichernZeigen(); },
  // Nur bei Tänzen „zum Üben“ (Nutzer 23.12.2026: eigener Tanz durch die Datei für die Gruppe ersetzt, keine Sicherung da)
  eigen: () => {
    blatt(`<h2>Eigener Tanz? <button type="button" data-pr="blatt-zu">Abbrechen</button></h2>
      <p class="pr-hinweis">„${esc(z.tanz.name)}“ ist hier nur zum Üben. Hast du ihn selbst angelegt? Dann kannst du ihn danach wieder ändern und sichern. Es geht nichts verloren.</p>
      <p class="pr-hinweis">Hast du ihn vom Trainer bekommen, lass es so: Neue Dateien vom Trainer würden ihn sonst nicht mehr ersetzen.</p>
      <div class="pr-menue pr-abstand"><button type="button" class="primaer" data-pr="eigen-ja">Ja, das ist mein Tanz</button></div>`);
  },
  "eigen-ja": async () => {
    const machen = z.eigen, tanz = z.tanz;
    if (!machen) return;
    blattZu();
    await gespeichert;
    schliessen();
    await machen(tanz);
  },
  "tanz-loeschen": () => {
    const folge = M.loeschFolge(z.tanz);
    blatt(`<h2>Tanz löschen? <button type="button" data-pr="blatt-zu">Abbrechen</button></h2>
      <p class="pr-hinweis">„${esc(z.tanz.name)}“ verschwindet von diesem Gerät, samt Musik, Fotos und Videos. </p>
      <p class="pr-hinweis"><b>${esc(folge.text)}</b></p>
      <div class="pr-menue">${folge.sichern && z.sichern ? `<button type="button" class="primaer" data-pr="tanz-sichern">Erst sichern</button>` : ""}<button type="button" class="gefahr" data-pr="tanz-loeschen-ja">Löschen</button>
        <button type="button" data-pr="menue">Abbrechen</button></div>`);
  },
  "tanz-loeschen-ja": async () => {
    const weg = z.loeschen;
    blattZu();
    await gespeichert; // eine laufende Speicherung darf den Tanz nicht wieder anlegen
    schliessen();
    if (weg) await weg();
  },
  fokus: () => { z.wenFehlt = false; fokusZeigen(); },
  wen: (el) => fokusSetzen(el.dataset.id),
  fehlt: (el) => { const f = new Set(z.fehlen); if (f.has(el.dataset.id)) f.delete(el.dataset.id); else f.add(el.dataset.id); fehlenSetzen(f); fokusZeigen(); },
  "wen-art": (el) => { z.wenFehlt = el.dataset.art === "fehlt"; fokusZeigen(); },
  "alle-da": () => { fehlenSetzen(new Set()); fokusZeigen(); },
  "blatt-zu": () => blattZu(),
  vorbereiten: () => { const weiter = z.vorbereiten; schliessen(); weiter && weiter(); },
  "von-hinten": () => { z.vonHinten = !z.vonHinten; einstellungenMerken(); menueZeigen(); },
  spiegeln: () => { z.spiegeln = !z.spiegeln; localStorage.setItem("videoSpiegelnAn", z.spiegeln ? "1" : "0"); menueZeigen(); },
  name: (el) => {
    const p = z.tanz.personen.find((q) => q.id === el.dataset.id);
    if (p) nameZeigen(p);
  },
  menue: () => menueZeigen(),
  "video-einsetzen": () => { z.hinzuTon = false; blattZu(); $("#pr-video-datei").click(); },
  "video-suchen": () => { z.hinzuTon = true; blattZu(); $("#pr-video-datei").click(); },
  "video-nehmen": (el) => { z.wunsch = el.dataset.id; },
  // An den Anfang des Videos springen und es zeigen; „Nochmal“ spielt dann von dort
  "video-ansehen": (el) => {
    const v = z.tanz.videos.find((x) => x.id === el.dataset.id);
    if (!v) return;
    z.wunsch = v.id;
    stelleWaehlen(Math.max(0, v.start), z.phase !== "stopp");
  },
  // Im Fenster „Videos“: Musik und Video ab dem Anfang des Videos
  "video-spielen": async (el) => {
    const v = z.tanz.videos.find((x) => x.id === el.dataset.id);
    if (!v) return;
    if (!z.musikBlob) { ohneMusik(); return; }
    z.wunsch = v.id;
    await entsperren(Math.max(0, v.start));
    stelleWaehlen(Math.max(0, v.start), true);
  },
  "video-ton": async (el) => {
    const tanz = z.tanz, v = tanz.videos.find((x) => x.id === el.dataset.id);
    if (!v) return;
    z.ton.set(v.id, "sucht"); fensterZeigen();
    let datei = z.nurHier.get(v.id) || z.dateien.get(v.id) || null;
    if (!datei) { try { datei = await S.videoLaden(v.id); } catch (e) { datei = null; } }
    z.schlange = z.schlange.then(() => tonZuordnen(tanz, v, datei));
  },
  "foto-neu": () => { const i = $("#pr-foto-datei"); i.dataset.id = ""; i.dataset.neu = String(z.hinzuBei); blattZu(); i.click(); },
  "foto-erste": () => { z.hinzuBei = M.klemme(M.aufZehntel(position()), 0, dauer()); aktionen["foto-neu"](); },
  personen: () => personenZeigen(),
  "aus-gruppe": async () => { const tanz = z.tanz; if (await z.vorlage.gruppe(tanz) && z.tanz === tanz) personenGeaendert(); },
  "vorlage-speichern": async () => { anhalten(); blattZu(); await gespeichert; z.vorlage.speichern(z.tanz); },
  "person-umbenennen": (el) => {
    const p = z.tanz.personen.find((x) => x.id === el.dataset.id);
    if (p) umbenennenZeigen("Person umbenennen", p.name, "Name der Person", "", (n) => {
      if (p.kuerzel === M.kuerzelAus(p.name)) p.kuerzel = M.kuerzelAus(n);
      p.name = n; personenGeaendert();
    });
  },
  "person-entfernen": (el) => {
    const p = z.tanz.personen.find((x) => x.id === el.dataset.id);
    if (p) blatt(`<h2>${esc(p.name)} entfernen? <button type="button" data-pr="personen">Abbrechen</button></h2>
      <p class="pr-hinweis">Auch der Platz in allen Aufstellungen und der Kreis in den Fotos werden gelöscht.</p>
      <div class="pr-menue"><button type="button" class="gefahr" data-pr="person-entfernen-ja" data-id="${esc(p.id)}">Entfernen</button>
        <button type="button" data-pr="personen">Abbrechen</button></div>`);
  },
  "person-entfernen-ja": (el) => {
    M.personEntfernen(z.tanz, el.dataset.id);
    z.fehlen.delete(el.dataset.id);
    if (z.fokus === el.dataset.id) fokusSetzen(null);
    personenGeaendert();
  },
  "foto-aufnehmen": (el) => { const i = $("#pr-foto-datei"); i.dataset.id = el.dataset.id; i.dataset.neu = ""; blattZu(); i.click(); },
  "foto-markieren": (el) => { blattZu(); fotoUebergeben(el.dataset.id, null); },
  "foto-loeschen": (el) => fotoLoeschenFragen(el.dataset.id),
  "foto-loeschen-ja": (el) => {
    const a = z.tanz.aufstellungen.find((x) => x.id === el.dataset.id);
    if (a && a.foto) { a.foto = null; speichern(); letzteBuehne = ""; melden("Foto gelöscht."); }
    blattZu();
  },
  // Aus dem Menü: bei nur einem Video gleich dorthin
  videos: () => {
    const alle = z.tanz.videos || [];
    if (alle.length === 1 && !z.filmId) { filmZeigen(alle[0].id); return; }
    blattZu(); z.fenster = "videos"; z.filmId = null; fensterZeigen();
  },
  "video-schub": (el) => videoAendern(el.dataset.id, (v) => { v.start = M.runde(v.start + Number(el.dataset.d), 2); }),
  "video-hier": (el) => videoAendern(el.dataset.id, (v) => { v.start = M.runde(Math.max(0, position()), 1); }),
  "video-datei": (el) => { const i = $("#pr-video-neu"); i.dataset.id = el.dataset.id; i.click(); },
  "video-entfernen": (el) => {
    const v = z.tanz.videos.find((x) => x.id === el.dataset.id);
    if (!v) return;
    blatt(`<h2>Video entfernen? <button type="button" data-pr="blatt-zu">Abbrechen</button></h2>
      <p class="pr-hinweis">„${esc(v.name)}“ wird aus dem Tanz und aus der App entfernt. In „Fotos“ oder „Dateien“ bleibt es erhalten.</p>
      <div class="pr-menue"><button type="button" class="gefahr" data-pr="video-entfernen-ja" data-id="${esc(v.id)}">Entfernen</button>
        <button type="button" data-pr="blatt-zu">Abbrechen</button></div>`);
  },
  "video-entfernen-ja": async (el) => {
    const id = el.dataset.id;
    blattZu();
    z.tanz.videos = z.tanz.videos.filter((v) => v.id !== id);
    z.nurHier.delete(id); z.ton.delete(id);
    z.dateien.delete(id);
    filmWeg(id);
    if (z.filmId === id) { z.filmId = null; if (!z.filmAusListe) z.fenster = null; }
    fensterZeigen(); bandNeu(); melden("Video entfernt.");
    const tanzId = z.tanz.id;
    await speichern();
    try { if (z.videoWeg) z.videoWeg(id); else await S.videoLoeschen(id, tanzId); z.vorhanden.delete(id); } catch (e) { /* bleibt im Speicher liegen */ }
  },
};

function nameZeigen(p) {
  $("#pr-name-gross-name").textContent = p.name;
  $("#pr-name-gross-fehlt").hidden = !z.fehlen.has(p.id);
  $("#pr-name-gross").hidden = false;
  clearTimeout(nameZeigen.uhr);
  nameZeigen.uhr = setTimeout(() => { $("#pr-name-gross").hidden = true; }, 2200);
}

// Zurück-Taste des Browsers: erst das offene Blatt oder Fenster schließen. false: Es war nichts offen
export function zurueckEbene() {
  if (!z.offen) return false;
  if (!$("#pr-blatt").hidden) blattZu();
  else if (z.fenster) aktionen["fenster-zu"]();
  else if (z.gross) grossSetzen(false);
  else return false;
  return true;
}
export const verlassen = () => nachLesen(aktionen.zurueck);

// Aktionen, die den Tanz schließen, warten, bis neue Videos gelesen sind (höchstens 20 s)
const SCHLIESST = new Set(["zurueck", "vorbereiten", "lieder", "eigen-ja", "tanz-loeschen-ja"]);
async function nachLesen(fn) {
  if (z.liest) {
    const tanz = z.tanz;
    melden("Einen Moment, das Video wird noch gelesen …", 20000);
    await Promise.race([z.liest, new Promise((r) => setTimeout(r, 20000))]);
    await null; // der Eintrag wird im selben Zug gespeichert
    if (z.tanz !== tanz) return;
  }
  return fn();
}

wurzel.addEventListener("click", (e) => {
  const el = e.target.closest("[data-pr]");
  if (el && z.liest && SCHLIESST.has(el.dataset.pr)) { e.preventDefault(); nachLesen(() => aktionen[el.dataset.pr](el)); return; }
  if (el && aktionen[el.dataset.pr]) { e.preventDefault(); aktionen[el.dataset.pr](el); return; }
  if (e.target.id === "pr-blatt") blattZu();
  // Bild antippen (nicht auf einen Kreis): groß und wieder klein. Den Plan prüft der Handler darunter
  else if (e.target !== plan && e.target.closest(".pr-bild.auf") && !e.target.closest(".pr-leer") && !z.fenster) grossSetzen(!z.gross);
});

// Plan: Kreis antippen zeigt den Namen, daneben macht groß oder klein. offsetX/Y stimmen auch im gedrehten Bild
plan.addEventListener("click", (e) => {
  if (!planAbbildung) return;
  const id = B.personBei(z.tanz, planAbbildung, M.stellungBei(z.tanz, Math.max(0, position())), e.offsetX, e.offsetY, 26);
  const p = id && z.tanz.personen.find((q) => q.id === id);
  if (p) nameZeigen(p); else if (!z.fenster) grossSetzen(!z.gross);
});

// Mit der Tabulatortaste gewählt? Dann gehört die Leertaste dem gewählten Knopf, nach einem Mausklick weiter der Musik
let perTab = false;
document.addEventListener("keydown", (e) => { if (e.key === "Tab") perTab = true; }, true);
document.addEventListener("pointerdown", () => { perTab = false; }, true);

document.addEventListener("keydown", (e) => {
  if (!z.offen) return;
  if (e.target.closest("input, textarea, select")) {
    if (e.key === "Enter") { const k = $('#pr-ueber [data-pr="neu-speichern"], #pr-ueber [data-pr="aendern-fertig"]'); if (k) k.click(); }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") { e.preventDefault(); return; } // sonst ist der ganze Seitentext markiert
  if (e.key === " " && e.target.closest("button, a") && (perTab || !$("#pr-blatt").hidden)) return;
  if (e.key === " ") { e.preventDefault(); spielenUmschalten(); }
  else if (e.key === "Enter" && !e.target.closest("button, a")) nochmal();
  else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && z.musikBlob && $("#pr-blatt").hidden) {
    e.preventDefault();
    schritt(e.key === "ArrowLeft" ? -5 : 5);
  }
  else if (e.key === "Escape") {
    if (!$("#pr-blatt").hidden) blattZu();
    else if (z.fenster) aktionen["fenster-zu"]();
    else if (z.gross) grossSetzen(false);
  }
});

wurzel.addEventListener("change", (e) => {
  if (!e.target.matches('[data-feld="film-name"]')) return;
  const v = z.tanz.videos.find((x) => x.id === e.target.dataset.id), n = e.target.value.trim();
  if (v && n && n !== v.name) { v.name = n; speichern(); wahlStand = ""; } else if (v) e.target.value = v.name;
});

// Blatt nach unten wegwischen, am Kopf angefasst
{
  const el = $("#pr-blatt-inhalt");
  let ab = null, weit = 0;
  const los = () => { if (ab === null) return; ab = null; el.style.transition = ""; el.style.transform = ""; if (weit > 90) blattZu(); weit = 0; };
  el.addEventListener("touchstart", (e) => { const t = e.touches[0]; if (el.scrollTop <= 0 && t.clientY - el.getBoundingClientRect().top < 72) { ab = t.clientY; weit = 0; el.style.transition = "none"; } }, { passive: true });
  el.addEventListener("touchmove", (e) => { if (ab === null) return; weit = Math.max(0, e.touches[0].clientY - ab); if (weit > 6) { e.preventDefault(); el.style.transform = `translateY(${weit}px)`; } }, { passive: false });
  el.addEventListener("touchend", los); el.addEventListener("touchcancel", los);
}

document.addEventListener("input", (e) => {
  if (z.neu && e.target.matches('#pr-ueber [data-feld="name"]')) z.neu.name = e.target.value;
});

$("#pr-foto-datei").addEventListener("change", (e) => {
  const datei = e.target.files && e.target.files[0], { id, neu } = e.target.dataset;
  e.target.value = "";
  if (datei && neu) fotoUebergeben(null, datei, Number(neu));
  else if (datei && id) fotoUebergeben(id, datei);
});

$("#pr-video-datei").addEventListener("change", (e) => {
  const dateien = [...e.target.files];
  e.target.value = "";
  if (dateien.length) videosHinzufuegen(dateien, z.hinzuBei, z.hinzuTon);
});

$("#pr-video-neu").addEventListener("change", async (e) => {
  const datei = e.target.files[0], id = e.target.dataset.id, tanz = z.tanz;
  e.target.value = "";
  if (!datei || !tanz.videos.some((v) => v.id === id)) return;
  const falsch = M.falscheDatei(datei, "video");
  if (falsch) { melden(`„${datei.name}“: ${falsch}`, 5000); return; }
  melden("Video wird übernommen …", 60000);
  const lesen = z.liest = mediumDauer(datei), d = await lesen;
  if (z.liest === lesen) z.liest = null;
  const v = tanz.videos.find((x) => x.id === id);
  if (z.tanz !== tanz || !v) return;
  if (Number.isNaN(d)) { melden(`„${datei.name}“ kann der Browser nicht abspielen.`, 5000); return; }
  const vorher = v.dauer;
  if (Math.abs(d - (vorher || 0)) > 0.05) { v.dauer = M.runde(d, 2); speichern(); } // sonst hinge das Abspielen am Ende einer kürzeren Datei
  z.dateien.set(id, datei); z.nurHier.set(id, datei); z.schreibt.add(id);
  filmWeg(id);
  fensterZeigen(); bandNeu();
  await dateiAblegen(id, datei);
  if (z.tanz !== tanz) return;
  if (vorher && Math.abs(d - vorher) >= 1) melden(`Video geladen. Achtung: Es ist ${zeit(d)} lang statt ${zeit(vorher)}. Ist es das richtige?`, 7000);
  else $("#pr-meldung").hidden = true;
  fensterZeigen(); bandNeu();
});

// Größe des Plans folgt seinem Platz
new ResizeObserver(() => { planStand = ""; }).observe(plan);

// Testzugang
export const pruefzugang = {
  z, seq, position, lageBei, verfuegbar, meinText,
  // erfüllt, sobald alles gespeichert ist (für Tests)
  gespeichert: () => gespeichert,
  // offene Zielstelle eines Sprungs oder null
  soll: () => soll && soll.t,
  // fertig geladene Videos (Ids)
  filme: () => [...filme].filter(([, f]) => f.el.readyState >= 2).map(([id]) => id),
  // kleine Kachel: schlichte Fassung des Plans?
  planAbbildung: () => planAbbildung,
  planKompakt: () => !!(planAbbildung && planAbbildung.kompakt),
  // Bildpunkt einer Person im Plan (Bildschirmkoordinaten), für Farbprüfungen
  planPx: (id) => {
    const st = M.stellungBei(z.tanz, Math.max(0, position()))[id];
    if (!st || !planAbbildung) return null;
    const p = planAbbildung.zuPx(st.x, st.y), r = plan.getBoundingClientRect();
    return { x: r.left + p.px, y: r.top + p.py, r: B.radiusPx(planAbbildung) };
  },
};
