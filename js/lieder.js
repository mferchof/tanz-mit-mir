// Schnittplatz: die Musik eines Tanzes aus Liedern zusammenstellen (hinzufügen, kürzen, teilen, sortieren) und den
// fertigen Schnitt einsetzen. Eigenes Fenster über der Tanzansicht und dem Vorbereiten, am Handy wie am Monitor (Nutzer
// 22.12.2026: „für Smartphone auch“). Gearbeitet wird an einer Kopie; erst „Übernehmen“ ändert den Tanz.
import * as M from "./modell.js";
import * as S from "./speicher.js";
import * as St from "./stuecke.js";
import * as T from "./tonsuche.js";
import * as Mix from "./mix.js";
import { spitzenwerte } from "./zeitleiste.js";
import { abgleichen } from "./abgleich.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const zeit = (t) => { const s = Math.round(Math.max(0, t)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
const genau = (t) => { const z = Math.round(Math.max(0, t) * 10); return `${Math.floor(z / 600)}:${String(Math.floor((z % 600) / 10)).padStart(2, "0")},${z % 10}`; };
const MIN = 0.5; // Sekunden: so lang bleibt ein Lied mindestens

const wurzel = $("#lieder"), audio = $("#li-audio"), liste = $("#li-liste");
const z = {
  tanz: null, musik: null, fertig: null, alt: [], stuecke: [], offen: null,
  neu: new Map(),      // hinzugefügte Dateien (Kennung → Blob), noch nicht gespeichert
  formen: new Map(),   // Kennung → { werte, dauer } für die Wellenform
  hoert: null, bis: Infinity, url: null, wartet: false,
};
const kennung = (s) => s.datei || "";
const holen = async (datei) => (!datei ? z.musik : z.neu.get(datei) || S.musikLaden(datei));
const offenes = () => z.stuecke.find((s) => s.id === z.offen) || null;
// Unter dem Namen: Länge, was davon weggeschnitten ist und wie lang das ausgetauschte Lied war
const laengeText = (s) => zeit(St.laenge(s)) + (St.laenge(s) < s.dauer - 0.05 ? ` von ${zeit(s.dauer)}` : "") + (s.tausch ? `, vorher ${zeit(s.tausch.bis - s.tausch.von)}` : "");
const geaendert = () => JSON.stringify(z.alt) !== JSON.stringify(z.stuecke);

// fertig(ersetzt: bool): Der Tanz ist neu gespeichert und muss neu geöffnet werden
// aufheben: Kennung, unter der die bisherige Musik für „Rückgängig“ liegen bleibt (oder null)
export function oeffnen({ tanz, musik, fertig, aufheben = null }) {
  Object.assign(z, { tanz, musik, fertig, aufheben, alt: St.anfangsStuecke(tanz), hoert: null, wartet: false });
  z.stuecke = z.alt.map((s) => ({ ...s }));
  z.offen = z.stuecke.length === 1 ? z.stuecke[0].id : null;
  z.neu.clear(); z.formen.clear();
  frageZu(false);
  wurzel.showModal();
  zeigen();
  formenLaden();
  requestAnimationFrame(takt);
}

function schliessen() {
  still();
  audio.removeAttribute("src"); audio.load();
  if (z.url) URL.revokeObjectURL(z.url);
  z.url = null; z.neu.clear(); z.formen.clear(); z.musik = null;
  wurzel.close();
}

// Zurück-Taste des Browsers: wie „Abbrechen“, mit Nachfrage. false: war gar nicht offen
export function zurueck() {
  if (!wurzel.open) return false;
  if (antwort) frageZu(); else abbrechen();
  return true;
}

async function abbrechen() {
  if (z.wartet) return;
  if (geaendert() && !(await fragen("Änderungen verwerfen?", "<p>Die Lieder bleiben dann, wie sie vorher waren.</p>", [["Weiter bearbeiten", false], ["Verwerfen", true, "gefahr"]]))) return;
  schliessen();
}

// ---------- Fragen und Warten (im selben Fenster) ----------

let antwort = null;
function fragen(titel, html, knoepfe) {
  still();
  $("#li-frage-inhalt").innerHTML = `<h2>${esc(titel)}</h2>${html}<div class="li-antworten">${knoepfe.map(([t, , art], i) => `<button type="button" class="${art || ""}" data-li="antwort" data-i="${i}">${esc(t)}</button>`).join("")}</div>`;
  $("#li-frage").hidden = false;
  $("#li-frage-inhalt button:last-child").focus();
  return new Promise((ok) => { antwort = (i) => { frageZu(false); ok(i === null ? null : knoepfe[i][1]); }; });
}
function frageZu(melden = true) { const a = antwort; antwort = null; $("#li-frage").hidden = true; if (melden && a) a(null); }
function warten(text, anteil = null) {
  z.wartet = true;
  $("#li-frage-inhalt").innerHTML = `<p class="li-wartet" role="status">${esc(text)}</p>${anteil === null ? "" : `<div class="li-balken"><i style="transform:scaleX(${anteil})"></i></div>`}`;
  $("#li-frage").hidden = false;
}
function wartenZu() { z.wartet = false; $("#li-frage").hidden = true; }
const grund = (e) => esc(M.fehlerText(e));

// ---------- Anzeige ----------

function zeigen() {
  const n = z.stuecke.length, P = St.plan(z.stuecke);
  $("#li-summe").textContent = n ? `${zeit(St.gesamt(z.stuecke))} Musik aus ${n === 1 ? "einem Lied" : n + " Liedern"}` : "Noch keine Musik";
  $("#li-uebernehmen").disabled = !geaendert();
  const streifen = $("#li-streifen");
  streifen.hidden = n < 2;
  streifen.innerHTML = P.map((s, i) => `<button type="button" data-li="oeffnen" data-id="${esc(s.id)}" aria-pressed="${s.id === z.offen}" style="flex-grow:${Math.max(1, St.laenge(s))}" aria-label="${i + 1}. ${esc(s.name)}"><b>${esc(s.name)}</b></button>`).join("");
  const mitte = liste.scrollTop;
  liste.innerHTML = P.map((s, i) => {
    const auf = s.id === z.offen;
    return `<li class="li-lied${auf ? " offen" : ""}" data-id="${esc(s.id)}">
      <div class="li-kopfzeile">
        <button type="button" class="li-name" data-li="oeffnen" data-id="${esc(s.id)}" aria-expanded="${auf}"><span class="li-nr">${i + 1}</span><span class="li-titel"><b>${esc(s.name)}</b><small>${laengeText(s)}</small></span></button>
        ${n > 1 ? `<button type="button" class="li-schieb" data-li="hoch" data-id="${esc(s.id)}" aria-label="${esc(s.name)} nach vorn" ${i ? "" : "disabled"}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 15 7-7 7 7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
        <button type="button" class="li-schieb" data-li="runter" data-id="${esc(s.id)}" aria-label="${esc(s.name)} nach hinten" ${i < n - 1 ? "" : "disabled"}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 9 7 7 7-7" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>` : ""}
      </div>
      <canvas class="li-welle" data-id="${esc(s.id)}" ${auf ? `role="img" aria-label="Wellenform von ${esc(s.name)}, rot ist der Ausschnitt"` : `aria-hidden="true"`}></canvas>
      ${auf ? werkzeug(s) : ""}</li>`;
  }).join("");
  liste.scrollTop = mitte;
  $("#li-leer").hidden = n > 0;
  $("#li-schnitt").hidden = !z.tanz.musik;
  wellen();
  vorladen(offenes()).catch(() => {});
}

function werkzeug(s) {
  const rand = (art, name, t) => `<div class="li-rand"><span>${name}<b data-rand="${art}">${genau(t)}</b></span>
      ${[[-1, "−1"], [-0.1, "−0,1"], [0.1, "+0,1"], [1, "+1"]].map(([d, txt]) => `<button type="button" data-li="ruecken" data-rand="${art}" data-d="${d}" aria-label="${name} ${txt} Sekunden">${txt}</button>`).join("")}
      <button type="button" class="li-hoer" data-li="rand-hoeren" data-rand="${art}">Hören</button></div>`;
  return `<div class="li-werkzeug">
    <div class="li-lauf"><button type="button" class="li-spielen" data-li="spielen" aria-label="Lied anhören oder anhalten"><svg class="z-an" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z" fill="currentColor"/></svg><svg class="z-aus" viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 4.5h4v15h-4zM13.5 4.5h4v15h-4z" fill="currentColor"/></svg></button>
      <span class="li-stelle" id="li-stelle">${genau(s.von)}</span>
      <button type="button" data-li="hier" data-rand="von">Anfang hier</button><button type="button" data-li="hier" data-rand="bis">Ende hier</button></div>
    ${rand("von", "Anfang", s.von)}${rand("bis", "Ende", s.bis)}
    <div class="li-mehr"><label>Name<input type="text" id="li-name" value="${esc(s.name)}" maxlength="60" autocomplete="off"></label>
      <button type="button" data-li="teilen">Hier teilen</button><button type="button" data-li="tauschen">Austauschen</button><button type="button" class="gefahr" data-li="entfernen">Entfernen</button></div></div>`;
}

// Wellenform je Lied: im Ausschnitt rot, weggeschnitten dunkel. Zugeklappt nur der Ausschnitt.
const RAND = 12;
function wellen() {
  for (const c of $$("canvas", liste)) {
    const s = z.stuecke.find((x) => x.id === c.dataset.id), form = s && z.formen.get(kennung(s));
    if (!s) continue;
    const auf = s.id === z.offen, d = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
    if (!w) continue;
    if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
    const x = c.getContext("2d");
    x.setTransform(d, 0, 0, d, 0, 0); x.clearRect(0, 0, w, h);
    const rand = auf ? RAND : 0, a = auf ? 0 : s.von, b = auf ? s.dauer : s.bis, px = (t) => rand + ((t - a) / (b - a)) * (w - 2 * rand);
    if (auf) { x.fillStyle = "rgba(255,107,115,0.15)"; x.fillRect(px(s.von), 0, px(s.bis) - px(s.von), h); }
    for (let p = rand; p < w - rand; p += 4) {
      const t0 = a + ((p - rand) / (w - 2 * rand)) * (b - a), t1 = t0 + (4 / (w - 2 * rand)) * (b - a);
      let v = 0;
      if (form) for (let i = Math.floor((t0 / form.dauer) * form.werte.length); i < Math.min(form.werte.length, Math.max((t1 / form.dauer) * form.werte.length, (t0 / form.dauer) * form.werte.length + 1)); i++) v = Math.max(v, form.werte[i] || 0);
      x.fillStyle = t0 >= s.von - 0.01 && t0 < s.bis ? "#ff6b73" : "#59616d";
      const hoehe = Math.max(1, v * (h / 2 - 3));
      x.fillRect(p, h / 2 - hoehe, 3, hoehe * 2);
    }
    if (!auf) continue;
    x.fillStyle = "#eef1f4";
    for (const [t, r] of [[s.von, -1], [s.bis, 1]]) { x.fillRect(px(t) - 1.5, 0, 3, h); x.beginPath(); x.roundRect ? x.roundRect(px(t) - 6 + r * 4, h / 2 - 15, 12, 30, 5) : x.rect(px(t) - 6 + r * 4, h / 2 - 15, 12, 30); x.fill(); }
    x.fillStyle = "#ffffff"; x.fillRect(px(stelle(s)) - 1.5, 0, 3, h);
  }
}

async function formLaden(datei, blob) {
  if (z.formen.has(datei)) return z.formen.get(datei);
  const ton = await T.tonLesen(blob), form = { dauer: ton.length / T.RATE, werte: spitzenwerte({ numberOfChannels: 1, getChannelData: () => ton }, 1500) };
  z.formen.set(datei, form);
  return form;
}
async function formenLaden() {
  const tanz = z.tanz;
  for (const s of [...z.stuecke]) {
    try { const b = await holen(s.datei); if (b) await formLaden(kennung(s), b); } catch (e) { /* ohne Wellenform weiter */ }
    if (z.tanz !== tanz || !wurzel.open) return;
    wellen();
  }
}

// ---------- Anhören ----------

const wo = new Map(); // Abspielstelle je Lied (Sekunden in der Datei)
const stelle = (s) => (z.hoert === s.id && !audio.seeking && audio.readyState ? audio.currentTime : M.klemme(wo.get(s.id) ?? s.von, 0, s.dauer));
function still() { const s = offenes(); if (s && z.hoert === s.id) wo.set(s.id, audio.currentTime); audio.pause(); z.hoert = null; }

// Schon beim Aufklappen laden: Am iPhone darf der Ton nur unmittelbar nach dem Tippen starten
let quelle = null;
async function vorladen(s) {
  if (!s || (quelle === kennung(s) && z.url)) return;
  const b = await holen(s.datei);
  if (!b || !wurzel.open || z.offen !== s.id) return;
  if (z.url) URL.revokeObjectURL(z.url);
  z.url = URL.createObjectURL(b); quelle = kennung(s); audio.src = z.url;
}
async function hoeren(s, ab, bis) {
  z.hoert = null;
  if (quelle !== kennung(s) || !z.url) await vorladen(s);
  audio.currentTime = ab; wo.set(s.id, ab); z.bis = bis;
  try { await audio.play(); z.hoert = s.id; } catch (e) { if (e && e.name !== "AbortError") $("#li-summe").textContent = "Das Lied lässt sich hier nicht abspielen."; }
}

function takt() {
  if (!wurzel.open) return;
  const s = offenes();
  if (s && z.hoert === s.id) {
    if (audio.currentTime >= z.bis || audio.ended) { audio.pause(); wo.set(s.id, Math.min(z.bis, s.dauer)); z.hoert = null; }
    wellen();
    const el = $("#li-stelle"); if (el) el.textContent = genau(stelle(s));
  }
  wurzel.classList.toggle("spielt", !!z.hoert);
  requestAnimationFrame(takt);
}

// ---------- Ändern ----------

// Anfang oder Ende setzen; Knöpfe und Finger bleiben am selben Element, deshalb nur die Zahlen neu
function randSetzen(s, art, t) {
  if (art === "von") s.von = M.runde(M.klemme(t, 0, s.bis - MIN), 2); else s.bis = M.runde(M.klemme(t, s.von + MIN, s.dauer), 2);
  if (art === "bis" && s.dauer - s.bis < 0.02) s.bis = s.dauer;
  $(`.offen b[data-rand="${art}"]`, liste).textContent = genau(s[art]);
  $(".offen .li-titel small", liste).textContent = laengeText(s);
  $("#li-summe").textContent = `${zeit(St.gesamt(z.stuecke))} Musik aus ${z.stuecke.length === 1 ? "einem Lied" : z.stuecke.length + " Liedern"}`;
  $("#li-uebernehmen").disabled = !geaendert();
  wellen();
}

function tauschen(id, d) {
  const i = z.stuecke.findIndex((s) => s.id === id), j = i + d;
  if (j < 0 || j >= z.stuecke.length) return;
  [z.stuecke[i], z.stuecke[j]] = [z.stuecke[j], z.stuecke[i]];
  zeigen();
  insBild(id);
  const k = $(`[data-li="${d < 0 ? "hoch" : "runter"}"][data-id="${CSS.escape(id)}"]`, liste);
  if (k && !k.disabled) k.focus({ preventScroll: true });
}

// Das aufgeklappte (oder verschobene) Lied ganz zeigen; passt es nicht hinein, beginnt es oben
function insBild(id = z.offen) {
  const el = id && $(`.li-lied[data-id="${CSS.escape(id)}"]`, liste);
  if (el) el.scrollIntoView({ block: el.offsetHeight > liste.clientHeight ? "start" : "nearest" });
}

export async function hinzufuegen(dateien) {
  still();
  const nicht = [];
  for (const [i, f] of dateien.entries()) {
    warten(dateien.length > 1 ? `Lied ${i + 1} von ${dateien.length} wird gelesen …` : "Lied wird gelesen …");
    try {
      const n = await einlesen(f), s = { id: M.neueId(), ...n, von: 0, bis: n.dauer, lied: true };
      z.stuecke.push(s); z.offen = s.id;
    } catch (e) { nicht.push(f); }
  }
  wartenZu(); zeigen();
  insBild();
  if (nicht.length) await nichtGelesen(nicht);
}
function nichtGelesen(dateien) {
  const falsch = dateien.map((f) => M.falscheDatei(f, "lied"));
  return fragen("Nicht gelesen", dateien.map((f, i) => `<p>${esc(f.name)}${falsch[i] ? `: ${esc(falsch[i])}` : ""}</p>`).join("")
    + (falsch.every(Boolean) ? "" : "<p>MP3, M4A und WAV funktionieren überall. Lieder aus Streaming-Diensten sind geschützt und lassen sich nicht verwenden.</p>"), [["Verstanden", true, "primaer"]]);
}

async function einlesen(f) {
  const datei = "stueck-" + M.neueId(), form = await formLaden(datei, f);
  if (!(form.dauer > MIN)) throw new Error("zu kurz");
  z.neu.set(datei, f);
  return { datei, name: f.name.replace(/\.[^.]+$/, "").slice(0, 60) || "Lied", dauer: form.dauer };
}

// Anderes Lied an dieselbe Stelle; Aufstellungen, Teile und Videos behalten ihre Zeiten (js/stuecke.js)
export async function austauschen(id, f) {
  still();
  warten("Lied wird gelesen …");
  let ok = true;
  try { z.stuecke = St.austauschen(z.stuecke, id, await einlesen(f)); z.offen = id; wo.delete(id); } catch (e) { ok = false; }
  wartenZu(); zeigen();
  insBild();
  if (!ok) await nichtGelesen([f]);
}

const namen = (l) => l.map((x) => esc(x.name)).join(", ");
const verlustText = (v) => [["Aufstellungen", v.aufstellungen], ["Teile", v.teile], ["Videos", v.videos]].filter(([, l]) => l.length).map(([t, l]) => `<p><b>${t}:</b> ${namen(l)}</p>`).join("");

async function uebernehmen() {
  if (z.wartet || !geaendert()) return;
  still();
  let neu = z.stuecke.map((s) => ({ ...s, name: s.name.trim() || "Lied" })), modus = "rand";
  const probe = M.kopie(z.tanz);
  if (neu.length) {
    const v = St.stueckeAnwenden(probe, z.alt, neu);
    if (St.etwasVerloren(v)) {
      const nurTeile = !v.aufstellungen.length && !v.videos.length;
      modus = await fragen("Dafür fehlt jetzt die Musik", `${verlustText(v)}<p>${nurTeile ? "Diese Teile entfallen." : `Behalten heißt: Sie rücken an die Schnittstelle.${v.teile.length ? " Die Teile entfallen in jedem Fall." : ""}`}</p>`,
        nurTeile ? [["Zurück", null], ["Übernehmen", "rand", "primaer"]] : [["Zurück", null], ["Löschen", "weg", "gefahr"], ["Behalten", "rand", "primaer"]]);
      if (!modus) return;
    }
  } else if (!(await fragen("Musik entfernen?", "<p>Der Tanz hat dann keine Musik mehr. Aufstellungen, Teile und Videos bleiben.</p>", [["Zurück", false], ["Entfernen", true, "gefahr"]]))) return;
  try {
    warten("Musik wird zusammengesetzt …", 0);
    const t = M.kopie(z.tanz), eintraege = [];
    // Die bisherige Musik wird selbst zu einem Lied: unter eigener Kennung aufheben
    if (neu.some((s) => !s.datei)) { const d = "stueck-" + M.neueId(); neu = neu.map((s) => (s.datei ? s : { ...s, datei: d })); z.neu.set(d, z.musik); }
    let mix = null;
    if (neu.length) St.stueckeAnwenden(t, z.alt, neu, modus);
    if (!neu.length) { t.musik = null; t.stuecke = []; }
    else if (St.eineGanzeDatei(neu)) {
      const s = neu[0]; mix = await holen(s.datei);
      t.musik = { name: mix.name || s.name, typ: mix.type, dauer: s.dauer, lied: s.lied !== false }; t.stuecke = [];
    } else {
      const r = await Mix.zusammensetzen(neu, holen, (i, n) => warten(`Lied ${i} von ${n} wird eingesetzt …`, (i - 1) / n));
      if (r.fehlen.length) throw new Error(`Nicht lesbar: ${r.fehlen.join(", ")}. Bitte dieses Lied entfernen und neu hinzufügen.`);
      mix = r.blob;
      t.musik = { name: neu.map((s) => s.name).join(", ").slice(0, 120), typ: mix.type, dauer: r.dauer };
      t.stuecke = neu.map(({ aus, tausch, ...s }) => s);
      for (const d of new Set(neu.map((s) => s.datei))) if (z.neu.has(d)) eintraege.push([d, z.neu.get(d)]);
    }
    warten("Speichern …", 1);
    await ablegen(t, [[t.id, mix], ...eintraege]);
  } catch (e) { wartenZu(); await fragen("Nicht übernommen", `<p>${grund(e)}</p><p>Der Tanz ist unverändert.</p>`, [["Verstanden", true, "primaer"]]); }
}

async function ablegen(t, eintraege) {
  t.geaendertAm = Date.now();
  let aufgehoben = true;
  const alt = z.aufheben && z.musik ? [[z.aufheben, z.musik]] : [];
  try { await S.tanzMitMusikSpeichern(t, [...alt, ...eintraege], { pruefen: true }); } catch (e) {
    if (e.anderswo || !alt.length) throw e;
    aufgehoben = false; // zu wenig Platz für beide: Die neue Musik geht vor
    await S.tanzMitMusikSpeichern(t, eintraege, { pruefen: true });
  }
  S.musikAufraeumen().catch(() => {}); // sonst bleibt nur Platz belegt
  const fertig = z.fertig;
  wartenZu(); schliessen();
  fertig(aufgehoben);
}

// ---------- Fertiger Schnitt ----------

export async function schnittEinsetzen(datei) {
  still();
  if (geaendert()) { await fragen("Erst übernehmen", "<p>Du hast an den Liedern etwas geändert. Tippe zuerst auf „Übernehmen“, dann den fertigen Schnitt einsetzen.</p>", [["Verstanden", true, "primaer"]]); return; }
  let e, neuEnde;
  try {
    warten("Fertiger Schnitt wird gelesen …", 0);
    const alt = await T.tonLesen(z.musik), neu = await T.tonLesen(datei);
    neuEnde = neu.length / T.RATE;
    e = await abgleichen(alt, neu, (a) => warten("Lieder werden im fertigen Schnitt gesucht …", a));
    wartenZu();
  } catch (err) {
    wartenZu();
    await fragen("Nicht gelesen", `<p>${esc(datei.name)}${M.falscheDatei(datei, "lied") ? `: ${esc(M.falscheDatei(datei, "lied"))}` : " lässt sich nicht lesen. MP3, M4A und WAV funktionieren überall."}</p>`, [["Verstanden", true, "primaer"]]);
    return;
  }
  const t = M.kopie(z.tanz), gefunden = Math.max(e.anteil, e.erklaert) >= 0.3;
  let modus = "rand";
  if (gefunden) {
    const v = St.umrechnen(M.kopie(z.tanz), e), verloren = St.etwasVerloren(v);
    modus = await fragen("Fertigen Schnitt einsetzen?", `<p>${Math.round(e.erklaert * 100)} % des neuen Schnitts stammen erkennbar aus der bisherigen Musik. Aufstellungen, Teile und Videos wandern an ihre neue Stelle.</p>
      ${e.fehlt.length ? `<p>Nicht wiedergefunden (bisherige Zeit): ${e.fehlt.map((f) => `${zeit(f.von)}–${zeit(f.bis)}`).join(", ")}</p>` : ""}
      ${verloren ? `<p>Das lag dort:</p>${verlustText(v)}<p>Behalten heißt: Es rückt an die nächste bekannte Stelle.${v.teile.length ? " Die Teile entfallen." : ""}</p>` : ""}${SICHERUNG}`,
    verloren ? [["Abbrechen", null], ["Löschen", "weg", "gefahr"], ["Behalten", "rand", "primaer"]] : [["Abbrechen", null], ["Einsetzen", "rand", "primaer"]]);
  } else {
    modus = await fragen("Kaum etwas wiedergefunden", `<p>Die neue Musik passt nicht erkennbar zur bisherigen, z. B. weil Tempo oder Klang stark geändert sind.</p>
      <p>Du kannst sie trotzdem einsetzen. Dann bleiben Aufstellungen, Teile und Videos bei denselben Sekunden stehen und du rückst sie selbst zurecht.</p>${SICHERUNG}`, [["Abbrechen", null], ["Trotzdem einsetzen", "gleich", "primaer"]]);
  }
  if (!modus) return;
  try {
    warten("Speichern …");
    if (z.sichern) {
      const k = M.tanzAusVorlage(z.tanz, `${z.tanz.name} (vor dem Schnitt)`);
      await S.tanzMitMusikSpeichern(k, [[k.id, z.musik]]);
    }
    if (modus !== "gleich") St.umrechnen(t, e, modus);
    t.stuecke = [];
    t.musik = { name: datei.name, typ: datei.type, dauer: neuEnde };
    await ablegen(t, [[t.id, datei]]);
  } catch (err) { wartenZu(); await fragen("Nicht eingesetzt", `<p>${grund(err)}</p><p>Der Tanz ist unverändert.</p>`, [["Verstanden", true, "primaer"]]); }
}
const SICHERUNG = `<label class="li-haken"><input type="checkbox" id="li-sichern" checked> Den bisherigen Stand als eigenen Tanz behalten</label>`;

// ---------- Bedienung ----------

const aktionen = {
  abbrechen, uebernehmen,
  antwort: (el) => { z.sichern = $("#li-sichern") ? $("#li-sichern").checked : false; antwort && antwort(Number(el.dataset.i)); },
  hinzu: () => $("#li-datei").click(),
  schnitt: () => $("#li-schnitt-datei").click(),
  oeffnen: (el) => {
    still(); z.offen = z.offen === el.dataset.id && !el.closest("#li-streifen") ? null : el.dataset.id; zeigen();
    insBild();
  },
  hoch: (el) => tauschen(el.dataset.id, -1),
  runter: (el) => tauschen(el.dataset.id, 1),
  spielen: () => {
    const s = offenes();
    if (z.hoert) { still(); wellen(); return; }
    const t = stelle(s), innen = t >= s.von - 0.01 && t < s.bis - 0.1;
    hoeren(s, t >= s.dauer - 0.1 ? s.von : t, innen ? s.bis : s.dauer); // im Weggeschnittenen darf man auch hören
  },
  "rand-hoeren": (el) => { const s = offenes(); if (el.dataset.rand === "von") hoeren(s, s.von, Math.min(s.bis, s.von + 4)); else hoeren(s, Math.max(s.von, s.bis - 4), s.bis); },
  ruecken: (el) => { const s = offenes(), art = el.dataset.rand; still(); randSetzen(s, art, s[art] + Number(el.dataset.d)); wo.set(s.id, s[art]); $("#li-stelle").textContent = genau(s[art]); wellen(); },
  hier: (el) => { const s = offenes(); randSetzen(s, el.dataset.rand, stelle(s)); if (el.dataset.rand === "bis") still(); },
  teilen: async () => {
    const s = offenes(), t = M.runde(stelle(s), 2), neu = St.teilen(z.stuecke, s.id, t);
    still();
    if (!neu) { await fragen("Hier nicht teilbar", "<p>Schiebe den weißen Strich in den roten Bereich, mindestens eine halbe Sekunde vom Rand.</p>", [["Verstanden", true, "primaer"]]); return; }
    z.stuecke = neu; z.offen = neu[neu.findIndex((x) => x.id === s.id) + 1].id; zeigen();
  },
  tauschen: () => { still(); z.tauscht = z.offen; $("#li-tausch-datei").click(); },
  entfernen: () => { const i = z.stuecke.findIndex((s) => s.id === z.offen); still(); z.stuecke.splice(i, 1); z.offen = null; zeigen(); },
};

wurzel.addEventListener("click", (e) => {
  const el = e.target.closest("[data-li]");
  if (el && aktionen[el.dataset.li] && (!z.wartet)) aktionen[el.dataset.li](el);
});
wurzel.addEventListener("cancel", (e) => { e.preventDefault(); if (antwort) frageZu(); else abbrechen(); });
wurzel.addEventListener("keydown", (e) => e.stopPropagation()); // die Tasten der Ansicht darunter bleiben aus
wurzel.addEventListener("input", (e) => {
  if (e.target.id !== "li-name") return;
  const s = offenes(); s.name = e.target.value;
  $(".offen .li-titel b", liste).textContent = s.name;
  const b = $('#li-streifen [aria-pressed="true"] b'); if (b) b.textContent = s.name;
  $("#li-uebernehmen").disabled = !geaendert();
});
$("#li-datei").addEventListener("change", (e) => { const f = [...e.target.files]; e.target.value = ""; if (f.length) hinzufuegen(f); });
$("#li-tausch-datei").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f && wurzel.open && z.stuecke.some((s) => s.id === z.tauscht)) austauschen(z.tauscht, f); });
$("#li-schnitt-datei").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) schnittEinsetzen(f); });
new ResizeObserver(() => wurzel.open && wellen()).observe(liste);

// Ziehen in der Wellenform: nahe an einem Rand den Rand, sonst die Abspielstelle
let griff = null;
liste.addEventListener("pointerdown", (e) => {
  const c = e.target.closest(".offen canvas"), s = offenes();
  if (!c || !s || e.button > 0) return;
  const r = c.getBoundingClientRect(), t = (x) => M.klemme(((x - r.left - RAND) / (r.width - 2 * RAND)) * s.dauer, 0, s.dauer), px = (q) => r.left + RAND + (q / s.dauer) * (r.width - 2 * RAND);
  const dv = Math.abs(e.clientX - px(s.von)), db = Math.abs(e.clientX - px(s.bis)), nah = Math.min(dv, db) < 20;
  griff = { id: e.pointerId, s, t, x0: e.clientX, rand: nah ? (dv < db ? "von" : "bis") : null, bewegt: false };
  griff.ab = griff.rand ? px(s[griff.rand]) - e.clientX : 0;
  try { c.setPointerCapture(e.pointerId); } catch (err) { /* egal */ }
  if (!griff.rand) stelleSetzen(s, t(e.clientX));
});
liste.addEventListener("pointermove", (e) => {
  if (!griff || e.pointerId !== griff.id) return;
  if (!griff.bewegt && Math.abs(e.clientX - griff.x0) < 4) return;
  griff.bewegt = true;
  if (griff.rand) { still(); randSetzen(griff.s, griff.rand, griff.t(e.clientX + griff.ab)); stelleSetzen(griff.s, griff.s[griff.rand]); } else stelleSetzen(griff.s, griff.t(e.clientX));
});
liste.addEventListener("pointerup", (e) => { if (griff && e.pointerId === griff.id) { if (!griff.bewegt && griff.rand) stelleSetzen(griff.s, griff.t(e.clientX)); griff = null; } });
liste.addEventListener("pointercancel", () => { griff = null; });
function stelleSetzen(s, t) {
  wo.set(s.id, t);
  if (z.hoert === s.id) { audio.currentTime = t; z.bis = t < s.bis ? s.bis : s.dauer; }
  $("#li-stelle").textContent = genau(t);
  wellen();
}

export const pruefzugang = { z, stelle: () => stelle(offenes()) };
