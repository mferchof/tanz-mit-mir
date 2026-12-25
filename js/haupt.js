// Oberfläche und Zustand von Tanz mit mir
import * as M from "./modell.js";
import * as S from "./speicher.js";
import * as D from "./datei.js";
import * as B from "./buehne.js";
import * as Z from "./zeitleiste.js";
import * as P from "./probe.js";
import * as L from "./lieder.js";
import * as Mix from "./mix.js";
import * as St from "./stuecke.js";
import * as Ton from "./tonsuche.js";
import { abgleichen } from "./abgleich.js";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const audio = $("#audio");
const video = $("#video");
const buehne = $("#buehne");
const zeitleiste = $("#zeitleiste");

const z = {
  tanz: null, musikBlob: null, musikUrl: null, spitzen: null,
  // Immer „bearbeiten“: Proben und Üben ist eine eigene Ansicht (js/probe.js). Die Abfragen darauf bleiben bis zum
  // Umbau des Vorbereitens stehen.
  modus: "bearbeiten", reiter: "aufstellungen",
  zeit: 0, spielt: false, uhr: null, startAb: null,
  auswahl: new Set(), hervor: null, bearbeitet: null, mehrfach: false,
  tempo: 1, vorlauf: 2, schleife: false, bereich: null, tanzerSicht: false,
  // Teile (Monitor-Umbau 22.12.2026): gewählter Teil ("ganz" = ganzer Tanz) und angefangener Teil (Anfang gesetzt)
  teilId: null, teilAnfang: null,
  groesse: localStorage.getItem("groesse") || (window.matchMedia("(pointer: coarse)").matches ? "mittel" : "klein"),
  vollbild: false, optionenOffen: false,
  videoId: null, videoUrl: null, videoUrlId: null, videoFehlt: false, videoAbgleich: false,
  // Video nur gespiegelt, wenn man es einschaltet (je Gerät, gilt auch in der Tanzansicht; Nutzer 22.12.2026)
  videoSpiegeln: localStorage.getItem("videoSpiegelnAn") === "1", videoVorhanden: new Set(),
  videoTemp: new Map(), // Videos, die der Browser nicht speichern wollte: nur bis zum Schließen

  ansicht: { von: 0, bis: 60, folgen: true },
  undo: [], redo: [], fotos: new Map(),
  fotoEdit: null,        // { aId, person }: Personen im Foto einer Aufstellung markieren
  fotoZurueck: null,     // { stelle }: Markier-Seite kam aus der Tanzansicht, „Fertig“ führt an dieselbe Stelle zurück
  vorlagen: [], // Säle und Gruppen auf diesem Gerät
  ab: null, zl: null, letzteAnzeige: "",
};

// Testzugang
const api = { bereit: false, bilder: 0, fehler: null, z, M, probe: P.pruefzugang, lieder: L.pruefzugang };
window.tanzapp = api;

// ---------- Hilfen ----------

// Fehler als lesbarer Text, auch wenn der Browser null oder etwas ohne message liefert
const fehlerText = M.fehlerText;

// Gleiche Zahl wie VERSION in sw.js (ein Test vergleicht beide): zeigt, welcher Stand wirklich läuft
const STAND = "tanz-mit-mir-1.0";
// Browserleiste: auf der Startseite rot wie ihr Kopf, im Tanz dunkel wie die Ansicht
const leisteFaerben = () => { document.querySelector('meta[name="theme-color"]').content = document.getElementById("start").hidden ? "#22262c" : "#c8202b"; };
new MutationObserver(leisteFaerben).observe(document.getElementById("start"), { attributes: true, attributeFilter: ["hidden"] });
const mb = (bytes) => (bytes < 104858 ? "unter 0,1" : M.zahl(M.runde(bytes / 1048576, bytes < 10485760 ? 1 : 0))) + " MB";

// „1 Person“, „3 Personen“
const anzahl = (n, eins, mehr) => `${n} ${n === 1 ? eins : mehr}`;

function melden(text, dauer = 3200) {
  // Die Tanzansicht liegt über allem: dort in ihrer eigenen Meldungszeile, sonst verdeckt die Meldung die Ansicht
  if (!$("#probe").hidden) { P.melden(text, dauer); return; }
  const el = $("#meldung");
  el.textContent = text;
  el.hidden = false;
  clearTimeout(melden.t);
  melden.t = setTimeout(() => { el.hidden = true; }, dauer);
}

function dialog({ titel, inhalt = "", knoepfe = [{ text: "OK", wert: true, art: "primaer" }], breit = false, beimOeffnen }) {
  const d = $("#dialog");
  d.classList.toggle("breit", breit);
  d.innerHTML = `<form method="dialog" class="dialog-form">
      <h2>${esc(titel)}</h2>
      <div class="dialog-inhalt">${inhalt}</div>
      <div class="dialog-knoepfe">${knoepfe.map((k, i) =>
        `<button type="submit" class="knopf ${k.art || ""}" value="${i}" ${k.art === "primaer" ? "autofocus" : "formnovalidate"}>${esc(k.text)}</button>`).join("")}</div>
    </form>`;
  return new Promise((ok) => {
    const fertig = () => {
      d.removeEventListener("close", fertig);
      const i = d.returnValue === "" ? -1 : Number(d.returnValue);
      ok({ wert: i >= 0 ? knoepfe[i].wert : null, form: d.querySelector("form") });
    };
    d.addEventListener("close", fertig);
    // Eingabetaste im Textfeld = hervorgehobener Knopf; der Browser nähme den ersten, und das ist meist „Abbrechen“
    d.querySelector("form").addEventListener("keydown", (e) => {
      const haupt = d.querySelector(".dialog-knoepfe .primaer");
      if (e.key !== "Enter" || e.isComposing || e.target.tagName !== "INPUT" || !haupt) return;
      e.preventDefault(); haupt.click();
    });
    d.returnValue = "";
    d.showModal();
    if (beimOeffnen) beimOeffnen(d);
  });
}

const istAufBuehne = (pl) => M.aufBuehne(z.tanz, pl);
const darfBearbeiten = () => z.tanz && !z.tanz.nurAnsehen && !z.holtMusik;
const istIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const istStandalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const grobZeiger = () => window.matchMedia("(pointer: coarse)").matches;

// ---------- Startseite ----------

async function listeZeigen() {
  z.listeFertig = false; // Merker für Tests: Liste und Vorlagen sind aufgebaut
  $("#start").hidden = false;
  $("#tanz").hidden = true;
  document.title = M.NAME;
  verlaufVergessen();
  const taenze = (await S.alleTaenze()).sort((a, b) => b.geaendertAm - a.geaendertAm);
  const ul = $("#tanzliste");
  ul.innerHTML = taenze.map((t) => {
    const ungesichert = M.ungesichert(t);
    const datum = new Date(t.geaendertAm).toLocaleDateString("de-DE", { day: "numeric", month: "short", year: "numeric" });
    const name = esc(t.name || "Ohne Namen");
    // Die Karte selbst öffnet nichts, nur die Knöpfe (Nutzer 22.12.2026: Tippen auf die Kachel öffnete ungewollt den Tanz)
    return `<li class="tanz-karte"><div class="tanz-eintrag">
        <span class="tanz-titel">${name}</span>
        <span class="tanz-info">${t.personen.length} Personen, ${t.aufstellungen.length} Aufstellungen, ${anzahl((t.sequenzen || []).length + (t.lieder || []).length, "Teil", "Teile")}</span>
        <span class="tanz-stand">${t.nurAnsehen ? "zum Üben" : "geändert am " + datum}${ungesichert ? ' <em class="ungesichert">nicht gesichert</em>' : ""}</span>
      </div>
      <div class="bereiche">
        ${t.nurAnsehen ? "" : `<button type="button" class="knopf klein nur-gross" data-aktion="tanz-oeffnen" data-id="${esc(t.id)}" data-modus="bearbeiten" aria-label="${name} vorbereiten">Vorbereiten</button>`}
        <button type="button" class="knopf klein" data-aktion="tanz-oeffnen" data-id="${esc(t.id)}" data-modus="ansicht" data-videos="${(t.videos || []).length}" aria-label="${name} öffnen">Öffnen</button>
      </div></li>`;
  }).join("");
  $("#liste-leer").hidden = taenze.length > 0;
  $("#app-version").textContent = "Version " + STAND.split("-").pop();
  await vorlagenLaden();
  vorlagenZeigen();
  z.listeFertig = true;
  $("#ios-hinweis").hidden = !(istIOS() && !istStandalone() && localStorage.getItem("ios-hinweis") !== "weg");
  hilfeEinrichten();
}

// Hilfe: das eigene Gerät hervorheben, bei installierter App „schon als App“ zeigen
function geraetArt() {
  if (istIOS()) return "ios";
  if (/Android/i.test(navigator.userAgent)) return "android";
  if (/Macintosh/.test(navigator.userAgent) && /Safari\//.test(navigator.userAgent) && !/Chrome|Chromium|Edg\//.test(navigator.userAgent)) return "mac";
  return "pc";
}
function hilfeEinrichten() {
  const art = geraetArt();
  $$(".hilfe-geraet").forEach((el) => el.classList.toggle("deins", el.dataset.geraet === art));
  $("#hilfe-schon-app").hidden = !istStandalone();
}

// vorlageId: Tanz, der schon als Vorlage gewählt ist („Datei“ → „Als Vorlage speichern …“ → „Neuen Tanz daraus anlegen“)
async function neuerTanz(vorlageId = null) {
  await vorlagenLaden();
  const saele = z.vorlagen.filter((v) => v.art === "saal");
  const gruppen = z.vorlagen.filter((v) => v.art === "gruppe");
  const taenze = (await S.alleTaenze()).filter((t) => !t.nurAnsehen).sort((a, b) => b.geaendertAm - a.geaendertAm);
  const option = (wert, text) => `<option value="${esc(wert)}">${esc(text)}</option>`;
  const { wert, form } = await dialog({
    titel: "Neuer Tanz",
    inhalt: `<label class="feld">Name<input name="name" required maxlength="80" placeholder="z. B. Showtanz 2027" autocomplete="off"></label>
      <label class="feld">Saal<select name="saal">${Object.entries(M.VORLAGEN).map(([k, v]) => option("vorgabe:" + k, v.name)).join("")}
        ${saele.map((v) => option("eigen:" + v.id, v.name)).join("")}</select></label>
      <label class="feld" ${gruppen.length ? "" : "hidden"}>Gruppe<select name="gruppe">${option("", "keine")}${gruppen.map((g) => option(g.id, `${g.name} (${g.personen.length})`)).join("")}</select></label>
      <div class="gruppe-auswahl" id="gruppe-auswahl"></div>
      <label class="feld">${gruppen.length ? "Weitere Personen" : "Wer tanzt mit?"} (ein Name pro Zeile, geht auch später)<textarea name="namen" rows="3" autocomplete="off"></textarea></label>
      ${taenze.length ? `<label class="feld">Oder einen Tanz als Vorlage nehmen<select name="kopie">${option("", "nein, neu anfangen")}${taenze.map((t) => option(t.id, t.name)).join("")}</select></label>
      <p class="klein-text">Als Vorlage übernimmt der neue Tanz alles: Saal, Personen, Musik, Teile, Aufstellungen und Videos.</p>` : ""}`,
    knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Anlegen", wert: true, art: "primaer" }],
    beimOeffnen: (d) => {
      const auswahl = d.querySelector("#gruppe-auswahl");
      const zeigen = () => {
        const g = gruppen.find((x) => x.id === d.querySelector("[name=gruppe]").value);
        auswahl.innerHTML = g ? `<p class="klein-text">Wer tanzt mit?</p>${g.personen.map((p) =>
          `<label class="wahl"><input type="checkbox" name="mit" value="${esc(p.name)}" checked> ${esc(p.name)}</label>`).join("")}` : "";
      };
      d.querySelector("[name=gruppe]").addEventListener("change", zeigen);
      const kopie = d.querySelector("[name=kopie]");
      if (kopie) kopie.addEventListener("change", () => {
        for (const n of ["saal", "gruppe", "namen"]) d.querySelector(`[name=${n}]`).disabled = !!kopie.value;
        auswahl.hidden = !!kopie.value;
      });
      if (kopie && vorlageId && taenze.some((t) => t.id === vorlageId)) { kopie.value = vorlageId; kopie.dispatchEvent(new Event("change")); }
    },
  });
  if (!wert) return;
  const name = form.name.value.trim() || "Neuer Tanz";
  let t;
  if (form.kopie && form.kopie.value) {
    const vorlage = await S.tanzLaden(form.kopie.value);
    t = M.tanzAusVorlage(M.tanzPruefen(vorlage), name);
    await S.tanzSpeichern(t);
    const musik = await S.musikLaden(vorlage.id);
    if (musik) await S.musikSpeichern(t.id, musik);
  } else {
    t = M.neuerTanz(name);
    const [art, id] = form.saal.value.split(":");
    if (art === "eigen") { const v = saele.find((x) => x.id === id); if (v) M.saalAnwenden(t, v); }
    else if (M.VORLAGEN[id]) M.saalAnwenden(t, { buehne: M.VORLAGEN[id].buehne });
    const g = gruppen.find((x) => x.id === form.gruppe.value);
    if (g) M.personenAusGruppe(t, g, [...form.querySelectorAll("[name=mit]:checked")].map((x) => x.value));
    for (const n of M.namenAus(form.namen.value)) M.neuePerson(t, n);
    await S.tanzSpeichern(t);
  }
  await tanzOeffnen(t.id, "bearbeiten");
}

// ---------- Vorlagen: Säle und Gruppen ----------

async function vorlagenLaden() {
  try { z.vorlagen = (await S.alleVorlagen()).sort((a, b) => a.name.localeCompare(b.name, "de")); } catch (e) { z.vorlagen = []; }
}

function saalKurz(b) {
  const wo = (art) => M.SEITEN.filter((s) => b.seiten[s] === art).join("/");
  const teile = [`${M.zahl(b.breite)} × ${M.zahl(b.tiefe)} m`];
  if (wo("publikum")) teile.push("Publikum " + wo("publikum"));
  if (wo("elferrat")) teile.push("Elferrat " + wo("elferrat"));
  return teile.join(", ");
}

function vorlagenZeigen() {
  const el = $("#vorlagen");
  const saele = z.vorlagen.filter((v) => v.art === "saal");
  const gruppen = z.vorlagen.filter((v) => v.art === "gruppe");
  const zeile = (v, info, extra = "") => `<li class="vorlage-zeile"><span class="v-text"><strong>${esc(v.name)}</strong><span class="v-info">${esc(info)}</span></span>
    <span class="v-knoepfe">${extra}<button type="button" class="knopf leise klein" data-aktion="vorlage-umbenennen" data-id="${esc(v.id)}">Umbenennen</button>
    <button type="button" class="knopf leise klein gefahr" data-aktion="vorlage-loeschen" data-id="${esc(v.id)}">Löschen</button></span></li>`;
  // Am Handy zugeklappt: Die Tänze sind wichtiger, und alles darunter kostet nur Weg
  const klapp = P.HANDY.matches, offen = !!el.querySelector("details[open]");
  el.innerHTML = `${klapp ? `<details${offen ? " open" : ""}><summary>Vorlagen${z.vorlagen.length ? ` (${z.vorlagen.length})` : ""}</summary>` : "<h2>Vorlagen</h2>"}
    <p class="klein-text">Säle und Gruppen für neue Tänze. Hier neu anlegen oder aus einem Tanz übernehmen: im offenen Tanz ☰ → „Als Vorlage“. Jeder Tanz ist selbst eine Vorlage: bei „Neuer Tanz“ auswählbar.</p>
    <h3>Säle</h3>${saele.length ? `<ul class="vorlagen-liste">${saele.map((v) => zeile(v, saalKurz(v.buehne),
      `<button type="button" class="knopf klein" data-aktion="saal-bearbeiten" data-id="${esc(v.id)}">Bearbeiten</button>`)).join("")}</ul>` : `<p class="leer">Noch kein eigener Saal.</p>`}
    <h3>Gruppen</h3>${gruppen.length ? `<ul class="vorlagen-liste">${gruppen.map((v) => zeile(v, anzahl(v.personen.length, "Person", "Personen"),
      `<button type="button" class="knopf klein" data-aktion="gruppe-bearbeiten" data-id="${esc(v.id)}">Bearbeiten</button>`)).join("")}</ul>` : `<p class="leer">Noch keine Gruppe.</p>`}
    <div class="knopfreihe"><button type="button" class="knopf klein" data-aktion="saal-bearbeiten">Neuer Saal</button>
      <button type="button" class="knopf klein" data-aktion="gruppe-bearbeiten">Neue Gruppe</button>
      ${z.vorlagen.length ? `<button type="button" class="knopf klein" data-aktion="vorlagen-sichern">Vorlagen als Datei sichern</button>` : ""}
      <label class="knopf klein">Vorlagen aus Datei laden<input type="file" id="vorlagen-laden" accept=".json,application/json" class="datei-feld"></label></div>
    <p class="klein-text">Die Datei brauchst du nur, um Vorlagen auf ein anderes Gerät zu bringen (z. B. vom Mac aufs iPhone): hier sichern, dort „Vorlagen aus Datei laden“.</p>${klapp ? "</details>" : ""}`;
}

async function nameAbfragen(titel, vorgabe, hinweis = "") {
  const { wert, form } = await dialog({
    titel,
    inhalt: `<label class="feld">Name<input name="name" required maxlength="80" value="${esc(vorgabe)}" autocomplete="off"></label>${hinweis}`,
    knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Speichern", wert: true, art: "primaer" }],
  });
  return wert ? form.name.value.trim() || null : null;
}

// Gleichnamige Vorlage derselben Art wird ersetzt. Ergebnis: true, wenn etwas ersetzt wurde.
// fragen: vorher nachfragen (Umbenennen und Bearbeiten; dort rechnet niemand damit, dass eine andere Vorlage verschwindet)
async function vorlageAblegen(v, { neuEingelesen = false, fragen = false } = {}) {
  let gleich = z.vorlagen.find((x) => x.art === v.art && x.name === v.name && x.id !== v.id);
  if (gleich && fragen) {
    const frei = (n) => (z.vorlagen.some((x) => x.art === v.art && x.id !== v.id && x.name === `${v.name} (${n})`) ? frei(n + 1) : `${v.name} (${n})`), neu = frei(2);
    const { wert } = await dialog({
      titel: "Diesen Namen gibt es schon",
      inhalt: `<p>„${esc(v.name)}“ heißt schon ${v.art === "saal" ? "ein anderer Saal" : "eine andere Gruppe"}. Beide behalten? Diese hier heißt dann „${esc(neu)}“.</p>`,
      knoepfe: [{ text: "Die andere ersetzen", wert: "ersetzen", art: "gefahr" }, { text: "Beide behalten", wert: "beide", art: "primaer" }],
    });
    if (wert !== "ersetzen") { v.name = neu; gleich = null; }
  }
  if (gleich) await S.vorlageLoeschen(gleich.id);
  // Aus einer Datei: eine Vorlage mit derselben Id (schon einmal geladen) wird ebenfalls ersetzt
  const ersetzt = !!gleich || (neuEingelesen && z.vorlagen.some((x) => x.id === v.id));
  await S.vorlageSpeichern(v);
  await vorlagenLaden();
  return ersetzt;
}

const SEITEN_NAME = { vorne: "Vorne", hinten: "Hinten", links: "Links", rechts: "Rechts" };
const seitenWahl = (b, merkmal) => M.SEITEN.map((s) => `<label class="feld">${SEITEN_NAME[s]}<select ${merkmal(s)}>${Object.entries(M.SEITEN_ARTEN).map(([k, v]) =>
  `<option value="${k}" ${b.seiten[s] === k ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></label>`).join("");

// Saal als Vorlage anlegen oder ändern (Startseite, auch am Handy); Tänze, die ihn schon benutzen, bleiben, wie sie sind
async function saalBearbeiten(id) {
  await vorlagenLaden();
  const alt = z.vorlagen.find((v) => v.id === id);
  const b = M.buehneVervollstaendigen(M.kopie(alt ? alt.buehne : M.VORLAGEN.saal.buehne));
  const { wert, form } = await dialog({
    titel: alt ? "Saal bearbeiten" : "Neuer Saal",
    inhalt: `<label class="feld">Name des Saals<input name="saalname" required maxlength="80" value="${esc(alt ? alt.name : "")}" placeholder="z. B. Bürgerhaus" autocomplete="off"></label>
      <div class="zwei"><label class="feld">Breite (m)<input type="number" name="breite" required value="${esc(b.breite)}" min="3" max="40" step="0.5" inputmode="decimal"></label>
      <label class="feld">Tiefe (m)<input type="number" name="tiefe" required value="${esc(b.tiefe)}" min="2" max="30" step="0.5" inputmode="decimal"></label></div>
      <p class="klein-text">Maße der Tanzfläche. Vorne ist die Seite gegenüber dem Elferrat.</p>
      <div class="zwei">${seitenWahl(b, (s) => `name="seite-${s}"`)}</div>`,
    knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Speichern", wert: true, art: "primaer" }],
  });
  if (!wert) return;
  b.breite = M.klemme(+form.breite.value, 3, 40); b.tiefe = M.klemme(+form.tiefe.value, 2, 30);
  for (const s of M.SEITEN) b.seiten[s] = form[`seite-${s}`].value;
  const v = M.vorlagePruefen({ id: alt ? alt.id : M.neueId(), art: "saal", name: form.saalname.value.trim(), buehne: b });
  const ersetzt = await vorlageAblegen(v, { fragen: true });
  melden(ersetzt ? `Saal „${v.name}“ ersetzt.` : `Saal „${v.name}“ gespeichert.`);
  vorlagenZeigen();
}

async function gruppeBearbeiten(id) {
  await vorlagenLaden();
  const alt = z.vorlagen.find((v) => v.id === id);
  const personen = alt ? M.kopie(alt.personen) : [];
  const zeilen = () => personen.map((p, i) => `<li class="gruppe-zeile" data-i="${i}">
      <span class="scheibe" style="--farbe:${esc(p.farbe)}">${p.foto ? `<img src="${esc(p.foto)}" alt="">` : esc(p.kuerzel)}</span>
      <input data-g="name" value="${esc(p.name)}" maxlength="60" placeholder="Name" aria-label="Name">
      <input data-g="kuerzel" value="${esc(p.kuerzel)}" maxlength="3" aria-label="Kürzel" class="kurz">
      <input type="color" data-g="farbe" value="${esc(p.farbe)}" aria-label="Farbe">
      <label class="knopf leise klein">Foto<input type="file" accept="image/*" data-g="foto" class="datei-feld"></label>
      <button type="button" class="knopf leise klein gefahr" data-g="weg" aria-label="${esc(p.name || "Person")} entfernen">✕</button></li>`).join("");
  const { wert, form } = await dialog({
    titel: alt ? "Gruppe bearbeiten" : "Neue Gruppe",
    breit: true,
    inhalt: `<label class="feld">Name der Gruppe<input name="gruppenname" required maxlength="80" value="${esc(alt ? alt.name : "")}" placeholder="z. B. Garde" autocomplete="off"></label>
      <ul class="gruppe-zeilen" id="gruppe-zeilen">${zeilen()}</ul>
      <button type="button" class="knopf klein" id="gruppe-plus">Person hinzufügen</button>`,
    knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Speichern", wert: true, art: "primaer" }],
    beimOeffnen: (d) => {
      const ul = d.querySelector("#gruppe-zeilen");
      const neuZeichnen = () => { ul.innerHTML = zeilen(); };
      d.querySelector("#gruppe-plus").addEventListener("click", () => {
        const name = "";
        personen.push({ name, kuerzel: "", farbe: M.FARBEN[personen.length % M.FARBEN.length], foto: null });
        neuZeichnen();
        ul.querySelector("li:last-child [data-g=name]").focus();
      });
      ul.addEventListener("input", (e) => {
        const li = e.target.closest("[data-i]"); if (!li) return;
        const p = personen[+li.dataset.i], feld = e.target.dataset.g;
        if (feld === "name") { const vorher = M.kuerzelAus(p.name); p.name = e.target.value; if (!p.kuerzel || p.kuerzel === vorher) { p.kuerzel = M.kuerzelAus(p.name); li.querySelector("[data-g=kuerzel]").value = p.kuerzel; } }
        if (feld === "kuerzel") p.kuerzel = e.target.value;
        if (!p.foto) li.querySelector(".scheibe").textContent = p.kuerzel;
        if (feld === "farbe") { p.farbe = e.target.value; li.querySelector(".scheibe").style.setProperty("--farbe", p.farbe); }
      });
      ul.addEventListener("change", async (e) => {
        if (e.target.dataset.g !== "foto") return;
        const li = e.target.closest("[data-i]"); const p = personen[+li.dataset.i];
        const f = e.target.files[0];
        try { p.foto = await fotoVerkleinern(f); neuZeichnen(); } catch (err) { melden((f && M.falscheDatei(f, "foto")) || "Das Foto lässt sich nicht lesen."); }
      });
      ul.addEventListener("click", (e) => {
        if (e.target.dataset.g !== "weg") return;
        personen.splice(+e.target.closest("[data-i]").dataset.i, 1);
        neuZeichnen();
      });
    },
  });
  if (!wert) return;
  const v = M.vorlagePruefen({ id: alt ? alt.id : M.neueId(), art: "gruppe", name: form.gruppenname.value.trim(), personen: personen.filter((p) => p.name.trim()) });
  const ersetzt = await vorlageAblegen(v, { fragen: true });
  melden(ersetzt ? `Gruppe „${v.name}“ ersetzt.` : `Gruppe „${v.name}“ gespeichert.`);
  if (!$("#start").hidden) vorlagenZeigen();
}

async function vorlagenSichern() {
  await vorlagenLaden();
  if (!z.vorlagen.length) { melden("Noch keine Vorlagen."); return; }
  let fotos = false;
  if (z.vorlagen.some((v) => (v.personen || []).some((p) => p.foto))) {
    const { wert } = await dialog({
      titel: "Porträtfotos mitnehmen?",
      inhalt: "<p>In deinen Gruppen sind Fotos von Personen. Für dein eigenes anderes Gerät: <strong>mit Fotos</strong>. Gibst du die Datei jemand anderem: <strong>ohne Fotos</strong>, außer alle Abgebildeten (bei Kindern die Eltern) sind einverstanden.</p>",
      knoepfe: [{ text: "Ohne Fotos", wert: "ohne" }, { text: "Mit Fotos", wert: "mit", art: "primaer" }],
    });
    if (!wert) return;
    fotos = wert === "mit";
  }
  const ergebnis = await D.weitergeben(D.vorlagenZuDatei(z.vorlagen, { fotos }));
  if (ergebnis !== "abgebrochen") melden("Vorlagen als Datei gesichert. Auf dem anderen Gerät mit „Vorlagen laden“ öffnen.", 4000);
}

async function vorlagenEinlesen(liste) {
  await vorlagenLaden();
  let neu = 0, ersetzt = 0;
  for (const v of liste) { if (await vorlageAblegen(v, { neuEingelesen: true })) ersetzt++; else neu++; }
  melden(`${anzahl(neu, "Vorlage", "Vorlagen")} geladen${ersetzt ? `, ${ersetzt} ersetzt` : ""}.`, 4000);
  if (!$("#start").hidden) vorlagenZeigen();
}

let liestDatei = false; // solange lädt eine neue Version die Startseite nicht neu: Videos könnten fehlen
async function dateiOeffnen(datei) {
  if (!datei) return;
  liestDatei = true;
  try { await dateiOeffnenJetzt(datei); } finally { liestDatei = false; }
}
async function dateiOeffnenJetzt(datei) {
  let inhalt;
  await ladeZeigen("Datei");
  try {
    inhalt = await D.dateiZuTanz(datei);
    ladeWeg();
  } catch (e) {
    ladeWeg();
    await dialog({ titel: "Datei nicht geöffnet", inhalt: `<p>${esc(fehlerText(e))}</p>` });
    return;
  }
  if (inhalt.vorlagen) { await vorlagenEinlesen(inhalt.vorlagen); return; }
  const { tanz, stuecke, videos } = inhalt;
  let { musik } = inhalt, alt = null, hinweis = ""; // alt: der Tanz, der ersetzt wird
  const vorhanden = await mitFrist(S.tanzLaden(tanz.id), "Tanz suchen");
  if (vorhanden && tanz.nurAnsehen && !vorhanden.nurAnsehen) {
    // Die eigene Datei „Für die Gruppe“: Ersetzen machte aus dem eigenen Tanz einen zum Üben, ohne Ändern und Sichern
    const { wert } = await dialog({
      titel: "Das ist dein eigener Tanz",
      inhalt: `<p>Die Datei ist die Fassung für die Gruppe, nur zum Üben. „${esc(vorhanden.name)}“ bleibt auf diesem Gerät, wie er ist. Du kannst dir die Fassung für die Gruppe daneben ansehen.</p>`,
      knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Daneben ansehen", wert: true, art: "primaer" }],
    });
    if (!wert) return;
    tanz.id = M.neueId(); tanz.name += " (zum Üben)";
  } else if (vorhanden) {
    const folge = M.ersetzenFolge(vorhanden, tanz), wann = (ms) => new Date(ms).toLocaleString("de-DE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const vorsicht = folge.ungesichert || folge.geaendert;
    const { wert } = await dialog({
      titel: "Diesen Tanz gibt es schon",
      inhalt: `<p>„${esc(vorhanden.name)}“ ist schon auf diesem Gerät. Soll die Datei ihn ersetzen oder als Kopie dazukommen?</p>
        <p>${vorsicht ? `Hier geändert: <strong>${wann(vorhanden.geaendertAm)}</strong>${folge.ungesichert ? ", noch nicht gesichert" : ""}` : `Hier: seit <strong>${wann(vorhanden.geaendertAm)}</strong> nichts geändert`}${tanz.geaendertAm ? `<br>Stand der Datei: <strong>${wann(tanz.geaendertAm)}</strong>${folge.aelter ? ", also älter" : ""}` : ""}</p>
        ${vorsicht ? `<p><strong>Achtung:</strong> Beim Ersetzen gehen deine Änderungen an Aufstellungen, Personen und Notizen verloren, wenn sie nicht in der Datei stehen.</p>` : ""}`,
      knoepfe: [{ text: "Abbrechen", wert: null }, ...(vorsicht ? [{ text: "Ersetzen", wert: "ersetzen", art: "gefahr" }, { text: "Als Kopie", wert: "kopie", art: "primaer" }]
        : [{ text: "Als Kopie", wert: "kopie" }, { text: "Ersetzen", wert: "ersetzen", art: "primaer" }])],
    });
    if (!wert) return;
    if (wert === "kopie") { tanz.id = M.neueId(); tanz.name += " (Kopie)"; }
    else {
      // Ersetzen: eigene Sequenzen und hier hinzugefügte Videos bleiben
      alt = M.tanzPruefen(vorhanden);
    }
  }
  tanz.gesichertAm = Date.now();
  tanz.geaendertAm = tanz.gesichertAm;
  let fehlen = [];
  if (tanz.stuecke.length) {
    const r = await Mix.zusammensetzen(tanz.stuecke, (d) => stuecke.get(d) || null, (i, n) => melden(`Musik wird zusammengesetzt: Lied ${i} von ${n} …`, 60000));
    melden("", 1);
    musik = r.blob; fehlen = r.fehlen;
    tanz.musik = { ...(tanz.musik || { name: "Musik" }), typ: musik.type, dauer: r.dauer };
  }
  if (alt) {
    const vorher = tanz.sequenzen.length + tanz.videos.length;
    hinweis = await eigenesMitnehmen(alt, tanz, musik);
    // Das Eigene steht in keiner Datei: Der Tanz gilt dann nicht als gesichert
    if (tanz.sequenzen.length + tanz.videos.length > vorher) tanz.gesichertAm = Math.min(alt.gesichertAm || 0, tanz.geaendertAm - 1);
  }
  tanz.uebernommenAm = tanz.geaendertAm; // ab hier zählt jede Änderung als eigene (siehe M.ersetzenFolge)
  // Wer nur üben darf, braucht die einzelnen Lieder nicht: Die zusammengesetzte Musik genügt
  const lieder = tanz.nurAnsehen ? [] : [...M.liederNeuBenennen(tanz, stuecke)];
  if (musik) await mitFrist(S.tanzMitMusikSpeichern(tanz, [[tanz.id, musik], ...lieder]), "Tanz speichern", 60000);
  else await mitFrist(S.tanzSpeichern(tanz), "Tanz speichern");
  S.musikAufraeumen().catch(() => {});
  verlaufVergessen();
  const nichtGespeichert = await videosEinlesen(tanz, videos);
  await tanzOeffnen(tanz.id);
  if (nichtGespeichert.length) await dialog({ titel: "Nicht alle Videos übernommen", inhalt: `<p>${esc(nichtGespeichert.join(", "))}: Der Browser wollte das nicht speichern, meist fehlt Platz. Alles andere ist da. Schaff Platz auf dem Gerät und öffne die Datei noch einmal mit „Ersetzen“.</p>` });
  if (hinweis) await dialog({ titel: "Bitte kurz prüfen", inhalt: hinweis });
  if (fehlen.length) await dialog({ titel: "Ein Lied fehlt", inhalt: `<p>${esc(fehlen.join(", "))} lässt sich auf diesem Gerät nicht lesen. An dieser Stelle ist es still, alles andere stimmt.</p>` });
  // Die Tanzansicht zeigt den Namen ohnehin; dort keine Meldung
  if ($("#probe").hidden) melden(`„${tanz.name}“ geöffnet.`);
}

// „Ersetzen“: eigene Teile und hier hinzugefügte Videos kommen in den Tanz aus der Datei. Ist dessen Musik eine andere (z. B.
// ein Lied davor), wandern sie mit: bei einzelnen Liedern nach deren Lage, sonst nach dem Ton. Ergebnis: Hinweis oder "".
async function eigenesMitnehmen(alt, tanz, musik) {
  const teile = M.sequenzenZusammenfuehren(alt.sequenzen, tanz.sequenzen).slice(tanz.sequenzen.length).map((s) => s.id);
  const videos = M.videosZusammenfuehren(alt.videos, tanz.videos).slice(tanz.videos.length).map((v) => v.id);
  let verloren = { teile: [], videos: [] }, unklar = false;
  if (teile.length || videos.length) {
    if (alt.stuecke.length && tanz.stuecke.length) verloren = St.stueckeAnwenden(alt, alt.stuecke, tanz.stuecke);
    else {
      const bisher = musik ? await S.musikLaden(alt.id).catch(() => null) : null;
      if (bisher && !(await gleicheDatei(bisher, musik))) {
        const text = "Deine Videos und Teile werden an die neue Musik angepasst …";
        melden(text, 120000);
        try {
          const a = await Ton.tonLesen(bisher), b = await Ton.tonLesen(musik);
          const e = await abgleichen(a, b, (x) => melden(`${text} ${Math.round(x * 100)} %`, 120000));
          if (Math.max(e.anteil, e.erklaert) >= 0.3) verloren = St.umrechnen(alt, e); else unklar = true;
        } catch (e) { console.warn(e); unklar = true; }
        melden("", 1);
      }
    }
  }
  // Nur das Eigene: Was die Datei mitbringt, gilt so, wie es dort steht
  tanz.sequenzen = M.sequenzenZusammenfuehren(alt.sequenzen.filter((s) => teile.includes(s.id)), tanz.sequenzen);
  tanz.videos = M.videosZusammenfuehren(alt.videos, tanz.videos);
  const weg = [...verloren.teile.filter((s) => teile.includes(s.id)).map((s) => s.name), ...M.teileKuerzen(tanz)];
  const lose = verloren.videos.filter((v) => videos.includes(v.id)).map((v) => v.name);
  const liste = (n) => esc(n.map((x) => `„${x}“`).join(", "));
  return [unklar ? "<p>Die Musik in der Datei ist eine andere als bisher. Deine eigenen Videos und Teile stehen noch bei denselben Sekunden, sie passen vielleicht nicht mehr.</p>" : "",
    weg.length ? `<p>Diese eigenen Teile gibt es in der neuen Musik nicht mehr, sie sind entfernt: ${liste(weg)}.</p>` : "",
    lose.length ? `<p>Zu diesen eigenen Videos fehlt die Stelle in der neuen Musik: ${liste(lose)}. Sie sind noch da, bitte neu zuordnen.</p>` : ""].join("");
}
async function gleicheDatei(a, b) {
  if (a.size !== b.size) return false;
  const [x, y] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]), p = new Uint8Array(x), q = new Uint8Array(y);
  return p.every((w, i) => w === q[i]);
}

// Videos aus der Datei ablegen; Ergebnis: Namen derer, die nicht gespeichert wurden
async function videosEinlesen(tanz, videos) {
  const schon = new Set(await S.videoIds().catch(() => [])), offen = tanz.videos.filter((v) => videos.has(v.id) && !schon.has(v.id)), nicht = [];
  for (const [i, v] of offen.entries()) {
    melden(offen.length === 1 ? "Das Video wird übernommen …" : `Video ${i + 1} von ${offen.length} wird übernommen …`, 600000);
    try { await S.videoSpeichern(v.id, await S.eigenstaendig(videos.get(v.id))); } catch (e) { nicht.push(v.name); }
  }
  if (offen.length) melden("", 1);
  return nicht;
}

// ---------- Tanz öffnen und schließen ----------

// Wartet höchstens ms auf einen Schritt; sonst Fehler mit dem Namen des Schritts (statt still zu hängen)
function mitFrist(versprechen, schritt, ms = 15000) {
  let uhr;
  const frist = new Promise((_, nein) => {
    uhr = setTimeout(() => nein(new Error(`Der Browser antwortet nicht (${schritt}). Bitte die Seite neu laden.`)), ms);
  });
  return Promise.race([versprechen, frist]).finally(() => clearTimeout(uhr));
}

// „Wird geladen“ über allem. Muss zu sehen sein, bevor die Arbeit beginnt: Beim Lesen großer Dateien steht das iPhone
// sekundenlang (Nutzer 23.12.2026: „sieht zu Beginn alles aus, als würde es nicht funktionieren“)
async function ladeZeigen(text = "") {
  $("#lade-text").textContent = text;
  const el = $("#lade");
  if (!el.hidden) return;
  el.hidden = false;
  await new Promise((r) => { const uhr = setTimeout(r, 120); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(uhr); r(); })); });
}
const ladeWeg = () => { $("#lade").hidden = true; };

// ---------- Adresse und Zurück-Taste ----------
// Prüfung 23.12.2026: Beim ersten Zurück änderte sich nur die Adresse, beim zweiten war man aus der App, ohne Nachfrage.
// Jetzt liegt über dem Eintrag der Startseite höchstens einer: der offene Tanz, nach dem Schließen { oben } (wieder die Startseite).
function adresseTanz(id, modus) {
  const s = history.state, adresse = "#tanz=" + encodeURIComponent(id) + "&modus=" + modus;
  if (s && (s.tanz || s.oben)) { history.replaceState({ tanz: id, modus }, "", adresse); return; }
  if (location.hash) history.replaceState(null, "", location.pathname); // direkt mit der Adresse eines Tanzes geöffnet
  history.pushState({ tanz: id, modus }, "", adresse);
}
function adresseListe() {
  if (history.state && history.state.tanz) history.replaceState({ oben: true }, "", location.pathname);
  else if (location.hash) history.replaceState(null, "", location.pathname);
}
// Das Oberste schließen; false: Nur der Tanz selbst ist offen
function ebeneZurueck() {
  if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur(); // Eingabe übernehmen
  if (!$("#lade").hidden) return true;
  if ($("#dialog").open) { $("#dialog").close(); return true; }
  if (L.zurueck()) return true;
  if (!$("#foto-ansicht").hidden) { fotoAnsichtSchliessen(); return true; }
  if (P.zurueckEbene()) return true;
  if (z.vollbild && $("#probe").hidden) { vollbildSetzen(false); return true; }
  return false;
}
window.addEventListener("popstate", () => {
  const s = history.state, liste = !$("#start").hidden;
  if (s && s.tanz) { // Vorwärts-Taste, oder die eigene Rückkehr weiter unten
    if (liste && $("#lade").hidden && !$("#dialog").open) tanzOeffnen(s.tanz, s.modus).catch(fehlerZeigen);
    return;
  }
  if ((s && s.oben) || location.hash) return;
  if (liste && !$("#dialog").open && $("#lade").hidden) history.back(); // derselbe Bildschirm noch einmal: gleich weiter zurück
  else if (ebeneZurueck()) history.forward(); // im Tanz bleiben
  else if (!$("#probe").hidden) P.verlassen();
  else zurListe();
});

async function tanzOeffnen(id, modus, bei = null) {
  await ladeZeigen("Tanz");
  try { return await tanzOeffnenJetzt(id, modus, bei); } finally { ladeWeg(); }
}
async function tanzOeffnenJetzt(id, modus, bei) {
  const t = await mitFrist(S.tanzLaden(id), "Tanz laden");
  if (!t) { melden("Tanz nicht gefunden."); adresseListe(); return listeZeigen(); }
  S.standMerken(t);
  verlaufAufnehmen(t);
  // Proben und Üben: die Tanzansicht (js/probe.js); hier bleibt nur das Vorbereiten. Ohne Angabe öffnet ein Tanz ohne
  // Aufstellungen im Vorbereiten; am Handy und bei Tänzen „zum Üben“ gibt es das nicht (F16/F23)
  const vorbereiten = modus ? modus === "bearbeiten" : !(t.aufstellungen || []).length;
  if (!vorbereiten || t.nurAnsehen || P.HANDY.matches) return ansichtOeffnen(M.tanzPruefen(t), bei);
  anhalten();
  if (!$("#probe").hidden) P.schliessen();
  z.tanz = M.tanzPruefen(t);
  z.undo = verlauf ? verlauf.undo : []; z.redo = verlauf ? verlauf.redo : [];
  z.auswahl.clear(); z.hervor = null; z.bearbeitet = null; z.bereich = null; z.startAb = null;
  z.teilId = null; z.teilAnfang = null;
  z.modus = "bearbeiten";
  z.reiter = "aufstellungen";
  fotosLaden();
  // Musik holen; Wellenform und Video kommen im Hintergrund nach, damit das Öffnen nie daran hängt
  let musik = null;
  try { musik = await mitFrist(S.musikLaden(id), "Musik laden"); } catch (e) { fehlerZeigen(e); }
  const wellenform = musikEinrichten(musik);
  const gemerkt = localStorage.getItem("video:" + id);
  z.videoId = z.tanz.videos.some((v) => v.id === gemerkt) ? gemerkt : null;
  z.videoAbgleich = false;
  const videoFertig = videoVorhandenLaden().then(videoEinrichten);
  setzeZeit(0);
  const dauer = M.gesamtdauer(z.tanz);
  z.ansicht = { von: 0, bis: dauer, folgen: true };
  const erste = M.sortierteAufstellungen(z.tanz)[0];
  if (erste) zuAufstellung(erste, { still: true });
  $("#start").hidden = true;
  $("#tanz").hidden = false;
  document.title = `${z.tanz.name} – ${M.NAME}`;
  adresseTanz(id, "bearbeiten");
  allesAktualisieren();
  groesseAnpassen();
  // Hintergrundschritte: Fehler melden, aber das Öffnen nicht aufhalten
  wellenform.catch(() => {});
  videoFertig.then(() => { kopfAktualisieren(); if (z.reiter === "musik") tafelZeigen(); }).catch(fehlerZeigen);
}

// Ein Tanz „zum Üben“ wird wieder der eigene: ändern, sichern, weitergeben. Gleiche Kennung, nichts wird gelöscht.
async function eigenMachen(t) {
  await ladeZeigen("Tanz");
  try {
    // Die einzelnen Lieder sind nur noch brauchbar, wenn sie alle da sind; sonst bleibt die fertige Musik
    for (const s of t.stuecke || []) if (!(await S.musikLaden(s.datei))) { t.stuecke = []; break; }
    // Die Datei für die Gruppe hat meist keine Porträts: aus eigenen Gruppen und Tänzen zurückholen, wenn der Name gleich ist
    await vorlagenLaden();
    const quellen = [...z.vorlagen.filter((v) => v.art === "gruppe"), ...(await S.alleTaenze()).filter((x) => x.id !== t.id)].flatMap((x) => x.personen || []);
    for (const p of t.personen) if (!p.foto) p.foto = (quellen.find((q) => q.name === p.name && q.foto) || {}).foto || null;
    t.nurAnsehen = false; t.gesichertAm = 0; t.geaendertAm = Date.now();
    await S.tanzSpeichern(t);
  } finally { ladeWeg(); }
  await tanzOeffnen(t.id, "ansicht");
  P.melden("Der Tanz ist wieder deiner. Bitte gleich sichern.", 6000);
}

// Die Tanzansicht (js/probe.js); Musik wie beim Öffnen mit Frist
async function ansichtOeffnen(tanz, bei = null) {
  anhalten();
  let musik = null;
  try { musik = await mitFrist(S.musikLaden(tanz.id), "Musik laden"); } catch (e) { fehlerZeigen(e); }
  $("#start").hidden = true;
  $("#tanz").hidden = true;
  document.title = `${tanz.name} – ${M.NAME}`;
  adresseTanz(tanz.id, "ansicht");
  await P.oeffnen({
    tanz, musik, sichtbar: ladeWeg, // ab hier zeigt die Ansicht selbst, wie weit sie ist
    zurueck: () => { adresseListe(); listeZeigen(); },
    vorbereiten: tanz.nurAnsehen ? null : () => tanzOeffnen(tanz.id, "bearbeiten").catch(fehlerZeigen),
    lieder: tanz.nurAnsehen ? null : (t, m) => { verlaufAufnehmen(t); L.oeffnen({ tanz: t, musik: m, aufheben: verlauf && verlauf.musik, fertig: (aufgehoben) => musikGewechselt(aufgehoben) || tanzOeffnen(t.id, "ansicht").then(() => P.melden("Musik übernommen.")).catch(fehlerZeigen) }); },
    videoWeg: verlauf ? (id) => videosWeg.add(id) : null, // „Rückgängig“ im Vorbereiten braucht die Datei noch
    vorlage: tanz.nurAnsehen ? null : {
      speichern: (t) => vorlageMenue(t).catch(fehlerZeigen),
      gruppe: async (t) => { const w = await ausGruppeWaehlen(t); return w && gruppeMelden(M.personenAusGruppe(t, w.g, w.namen)); },
    },
    foto: tanz.nurAnsehen ? null : (aId, datei, stelle, neuBei) => fotoAusAnsicht(tanz.id, aId, datei, stelle, neuBei).catch(fehlerZeigen),
    sichern: tanz.nurAnsehen ? null : {
      datei: (t, m, o) => D.tanzZuDatei(t, m, o),
      weitergeben: async (datei) => { api.letzteDatei = datei; return D.weitergeben(datei); },
      teilen: async (datei) => { api.letzteDatei = datei; return grobZeiger() ? D.weitergeben(datei) : (D.herunterladen(datei), "geladen"); },
    },
    eigen: tanz.nurAnsehen ? (t) => eigenMachen(t).catch((e) => { fehlerZeigen(e); adresseListe(); listeZeigen(); }) : null,
    loeschen: async () => {
      try { await S.tanzLoeschen(tanz.id); melden("Tanz gelöscht."); } catch (e) { fehlerZeigen(e); }
      adresseListe();
      listeZeigen();
    },
    bei,
  });
}

// Aufstellungsfoto aus der Tanzansicht (am Handy, F16): Die Markier-Seite des Vorbereitens liegt über der Ansicht,
// das Vorbereiten selbst bleibt unsichtbar. „Fertig“ speichert und öffnet die Tanzansicht neu.
// neuBei: Stelle in der Musik, an der das Foto eine neue Aufstellung wird (dann ist aId null)
async function fotoAusAnsicht(id, aId, datei, stelle = null, neuBei = null) {
  const t = await mitFrist(S.tanzLaden(id), "Tanz laden");
  if (!t) return;
  tanzSchliessen();
  S.standMerken(t);
  z.tanz = M.tanzPruefen(t);
  z.undo = []; z.redo = [];
  z.auswahl.clear(); z.hervor = null; z.bearbeitet = aId; z.modus = "bearbeiten";
  fotosLaden();
  z.fotoZurueck = { stelle };
  if (datei) await aufstellungsFotoWaehlen(aId, datei, neuBei); else fotoAnsichtOeffnen(aId);
  if ($("#foto-ansicht").hidden) z.fotoZurueck = null; // Bild nicht lesbar: Die Ansicht bleibt einfach offen
}

// Vorbereiten verlassen: Musik und Video freigeben
function tanzSchliessen() {
  anhalten();
  verlaufStand();
  z.tanz = null;
  if (z.musikUrl) URL.revokeObjectURL(z.musikUrl);
  z.musikUrl = null; z.musikBlob = null; z.spitzen = null;
  audio.removeAttribute("src");
  z.videoId = null;
  videoEinrichten();
}

// ---------- Verlauf für „Rückgängig“ ----------
// Gilt, solange ein Tanz offen ist, auch über „Ansehen“ und Änderungen an der Musik hinweg; am Handy (kein Vorbereiten) nicht.
// stand = zuletzt bekannter Tanz; musik = Kennung, unter der dessen Musik liegt, sobald eine andere ihren Platz einnimmt
let verlauf = null;
const videosWeg = new Set(); // entfernte Videos: Die Dateien bleiben, solange „Rückgängig“ sie noch zurückholen kann
const musikKennung = () => `alt-${Date.now()}-${M.neueId()}`;
const standOhneZeiten = (json) => {
  const t = M.tanzPruefen(JSON.parse(json));
  delete t.geaendertAm; delete t.gesichertAm;
  if (t.musik) delete t.musik.dauer; // trägt die App beim Laden selbst nach
  return JSON.stringify(t);
};

// Beim Verlassen des Vorbereitens: Dessen Änderungen stehen schon einzeln im Verlauf
function verlaufStand() {
  if (verlauf && !$("#tanz").hidden && z.tanz && z.tanz.id === verlauf.id) verlauf.stand = JSON.stringify(z.tanz);
}

// Was seit dem letzten Stand außerhalb des Vorbereitens dazukam („Ansehen“, Musik), wird ein Schritt für „Rückgängig“
function verlaufAufnehmen(t) {
  if (t.nurAnsehen || P.HANDY.matches) return verlaufVergessen();
  if (verlauf && verlauf.id !== t.id) verlaufVergessen();
  const jetzt = JSON.stringify(t);
  if (!verlauf) { verlauf = { id: t.id, stand: jetzt, musik: musikKennung(), neueMusik: null, abgelegt: new Set(), undo: [], redo: [] }; return; }
  verlaufStand();
  if (verlauf.neueMusik || standOhneZeiten(verlauf.stand) !== standOhneZeiten(jetzt)) {
    verlauf.undo.push({ tanz: verlauf.stand, musik: verlauf.musik, was: verlauf.neueMusik ? "Änderung an der Musik" : "Änderungen aus „Ansehen“" });
    if (verlauf.undo.length > 200) verlauf.undo.shift();
    verlauf.redo.length = 0;
  }
  if (verlauf.neueMusik) { verlauf.musik = verlauf.neueMusik; verlauf.neueMusik = null; }
  verlauf.stand = jetzt;
}

// Nach „Übernehmen“ in „Musik“. aufgehoben = false: Für die bisherige Musik war kein Platz, dann beginnt der Verlauf neu
function musikGewechselt(aufgehoben) {
  if (!verlauf) return;
  if (!aufgehoben) return void verlaufVergessen();
  verlauf.abgelegt.add(verlauf.musik);
  verlauf.neueMusik = musikKennung();
}

// Tanz verlassen: aufgehobene Musik und entfernte Videos freigeben. tanz = der gerade offene Stand, falls er noch nicht gespeichert ist
function verlaufVergessen(tanz = null) {
  const da = new Set(((tanz && tanz.videos) || []).map((v) => v.id)), weg = [...videosWeg].filter((id) => !da.has(id)), alt = verlauf ? [...verlauf.abgelegt] : [];
  videosWeg.clear();
  verlauf = null;
  for (const id of weg) { z.videoTemp.delete(id); S.videoLoeschen(id, tanz && tanz.id).catch(() => {}); }
  if (alt.length) S.musikFreigeben(alt).then(() => S.musikAufraeumen()).catch(() => {});
}

// Lieder und Musik, die „Rückgängig“ noch braucht, räumt der Speicher nicht weg
S.musikBehalten(() => (!verlauf ? [] : [...verlauf.abgelegt, ...[verlauf.stand, ...[...verlauf.undo, ...verlauf.redo].map((e) => e.tanz)].flatMap((j) => j.match(/stueck-[^"\\]+/g) || [])]));

// Solange die Länge eines neuen Videos gelesen wird, bleibt der Tanz offen, sonst fehlte es danach
let videoLiest = null;
async function videoDauerLesen(datei) {
  if (M.falscheDatei(datei, "video")) return NaN; // ein Lied hätte auch eine Länge
  const lesen = videoLiest = mediumDauer(datei, "video");
  try { return await lesen; } finally { if (videoLiest === lesen) videoLiest = null; }
}
async function nachVideoLesen() {
  if (!videoLiest) return;
  melden("Einen Moment, das Video wird noch gelesen …", 20000);
  await Promise.race([videoLiest, new Promise((r) => setTimeout(r, 20000))]);
  await new Promise((r) => setTimeout(r)); // Eintrag speichern lassen
}

async function zurListe() {
  await nachVideoLesen();
  if (!z.tanz) return;
  verlaufVergessen(z.tanz);
  tanzSchliessen();
  adresseListe();
  listeZeigen();
}

async function musikEinrichten(blob) {
  if (z.musikUrl) URL.revokeObjectURL(z.musikUrl);
  z.musikBlob = blob || null;
  z.musikUrl = null;
  z.spitzen = null;
  if (!blob) { audio.removeAttribute("src"); audio.load(); return; }
  z.musikUrl = URL.createObjectURL(blob);
  audio.src = z.musikUrl;
  audio.preservesPitch = true;
  audio.webkitPreservesPitch = true;
  // Wellenform im Hintergrund berechnen
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const daten = await blob.arrayBuffer();
    // ältere Safari-Versionen kennen nur die Rückruf-Form
    const buffer = await new Promise((ok, nein) => {
      const r = ctx.decodeAudioData(daten, ok, nein);
      if (r && r.then) r.then(ok, nein);
    });
    ctx.close && ctx.close();
    if (z.musikBlob !== blob) return; // inzwischen anderer Tanz oder andere Musik
    z.spitzen = Z.spitzenwerte(buffer, 3000);
    if (z.tanz && z.tanz.musik && Math.abs((z.tanz.musik.dauer || 0) - buffer.duration) > 0.05) {
      z.tanz.musik.dauer = buffer.duration;
      sofortSpeichern();
    }
  } catch (e) {
    // Wellenform ist Zierde: ohne sie geht es auch
  }
  zeichnenAnfordern();
}

function fotosLaden() {
  z.fotos.clear();
  for (const p of z.tanz.personen) {
    if (!p.foto) continue;
    const img = new Image();
    img.onload = zeichnenAnfordern;
    img.src = p.foto;
    z.fotos.set(p.id, img);
  }
}

// ---------- Ändern, Rückgängig, Speichern ----------

function vorAenderung() {
  z.undo.push({ tanz: JSON.stringify(z.tanz), musik: verlauf && verlauf.musik });
  if (z.undo.length > 200) z.undo.shift();
  z.redo.length = 0;
}

function nachAenderung({ tafel = true } = {}) {
  z.tanz.geaendertAm = Date.now();
  if (z.fotoEdit) fotoAnsichtZeigen();
  sofortSpeichern();
  if (tafel) tafelZeigen(); else teileZeigen();
  kopfAktualisieren();
  zeichnenAnfordern();
}

function aendern(fn, optionen) {
  if (!darfBearbeiten()) return;
  vorAenderung();
  fn();
  nachAenderung(optionen);
}

async function rueckgaengig(richtung = 1) {
  const von = richtung > 0 ? z.undo : z.redo;
  const nach = richtung > 0 ? z.redo : z.undo;
  if (!von.length || !darfBearbeiten()) return;
  const schritt = von[von.length - 1], neu = JSON.parse(schritt.tanz), jetzt = { tanz: JSON.stringify(z.tanz), musik: schritt.musik, was: schritt.was };
  neu.gesichertAm = z.tanz.gesichertAm; // die gesicherte Datei gibt es ja weiter
  if (verlauf && schritt.musik !== verlauf.musik) {
    jetzt.musik = verlauf.musik;
    if (!(await musikZurueck(neu, schritt.musik))) return;
  }
  von.pop(); nach.push(jetzt);
  z.tanz = neu;
  for (const id of [...z.auswahl]) if (!z.tanz.personen.some((p) => p.id === id)) z.auswahl.delete(id);
  if (z.bearbeitet && !z.tanz.aufstellungen.some((a) => a.id === z.bearbeitet)) z.bearbeitet = null;
  if (z.teilId && z.teilId !== "ganz" && !teilFinden(z.teilId)) { z.teilId = null; z.bereich = null; }
  fotosLaden();
  if (z.videoId && !z.tanz.videos.some((v) => v.id === z.videoId)) { z.videoId = null; videoEinrichten(); }
  nachAenderung();
  melden((richtung > 0 ? "Rückgängig gemacht" : "Wiederholt") + (schritt.was ? `: ${schritt.was}.` : "."), schritt.was ? 4000 : 1500);
}

// Die Musik dieses Schritts wieder einsetzen, die jetzige dafür aufheben; Tanz und Musik in einem Schritt gespeichert
async function musikZurueck(neu, kennung) {
  z.holtMusik = true;
  anhalten();
  await ladeZeigen("Musik");
  try {
    await tanzSichern(z.tanz); // laufendes Speichern abwarten, sonst käme der alte Stand danach
    const musik = neu.musik ? await S.musikLaden(kennung) : null;
    if (neu.musik && !musik) { melden("Die frühere Musik ist nicht mehr da. Der Tanz bleibt, wie er ist.", 6000); return false; }
    // Fehlt ein einzelnes Lied (anderes Fenster hat aufgeräumt), bleibt die fertige Musik
    for (const s of neu.stuecke || []) if (!(await S.musikLaden(s.datei))) { neu.stuecke = []; break; }
    const aufheben = z.musikBlob && !verlauf.abgelegt.has(verlauf.musik) ? [[verlauf.musik, z.musikBlob]] : [];
    neu.geaendertAm = Date.now();
    await S.tanzMitMusikSpeichern(neu, [...aufheben, [neu.id, musik]], { pruefen: true });
    if (aufheben.length) verlauf.abgelegt.add(verlauf.musik);
    verlauf.musik = kennung;
    z.tanz = neu;
    musikEinrichten(musik);
    z.bereich = null; z.startAb = null; z.teilAnfang = null;
    const ende = M.gesamtdauer(neu);
    z.ansicht = { von: 0, bis: ende, folgen: true };
    setzeZeit(Math.min(z.zeit, ende));
    return true;
  } catch (e) {
    if (e.anderswo) anderswoZeigen(e, z.tanz); else melden("Das ging nicht: " + fehlerText(e), 6000);
    return false;
  } finally { z.holtMusik = false; ladeWeg(); }
}

// Jede Änderung sofort speichern (Entscheidung 21.12.2026; vorher 250 ms später, dann konnte sie beim Schließen fehlen)
const tanzSichern = S.sofortSpeicher(M.kopie, (e) => e.anderswo ? anderswoZeigen(e, z.tanz) : melden("Speichern fehlgeschlagen: " + fehlerText(e), 6000));
function sofortSpeichern() { if (z.tanz) tanzSichern(z.tanz); }

// Ein anderes Fenster hat denselben Tanz geändert oder gelöscht: nichts überschreiben, entscheiden lassen
let anderswoOffen = false;
async function anderswoZeigen(e, tanz) {
  if (anderswoOffen || !tanz) return;
  anderswoOffen = true;
  try {
    const weg = e.anderswo === "geloescht", modus = $("#probe").hidden ? "bearbeiten" : "ansicht";
    const { wert } = await dialog({
      titel: weg ? "In einem anderen Fenster gelöscht" : "In einem anderen Fenster geändert",
      inhalt: `<p>„${esc(tanz.name)}“ ist noch in einem anderen Fenster offen und wurde dort ${weg ? "gelöscht" : "geändert"}. Deine letzte Änderung hier ist deshalb nicht gespeichert.</p>
        <p>${weg ? "Behalte deinen Stand von hier als Kopie, oder verwirf ihn." : "Lade den Stand aus dem anderen Fenster, oder behalte deinen von hier als Kopie. Der andere bleibt in jedem Fall erhalten."}</p>`,
      knoepfe: [{ text: weg ? "Verwerfen" : "Anderen Stand laden", wert: "laden" }, { text: "Als Kopie behalten", wert: "kopie", art: "primaer" }],
    });
    if (wert === "laden") {
      verlaufVergessen(); // „Rückgängig“ soll die Änderungen aus dem anderen Fenster nicht zurücknehmen
      if (!weg) { await tanzOeffnen(tanz.id, modus); return; }
      adresseListe(); location.reload(); return;
    }
    const k = M.tanzAusVorlage(M.kopie(tanz), tanz.name + " (Kopie)"), musik = (await S.musikLaden(tanz.id)) || (modus === "ansicht" ? P.pruefzugang.z : z).musikBlob;
    if (tanz.nurAnsehen) k.nurAnsehen = true;
    await S.tanzMitMusikSpeichern(k, musik ? [[k.id, musik]] : []);
    await tanzOeffnen(k.id, modus);
  } catch (err) { fehlerZeigen(err); } finally { anderswoOffen = false; }
}
P.beiAnderswo(anderswoZeigen);

async function jetztSpeichern() {
  if (z.tanz) await tanzSichern(z.tanz);
}

// ---------- Zeit und Abspielen ----------

function dauer() {
  return z.tanz ? M.gesamtdauer(z.tanz) : 60;
}

function quelleZeit() {
  if (z.musikBlob) return audio.currentTime || 0;
  if (z.uhr) return z.uhr.zeit + ((performance.now() - z.uhr.start) / 1000) * z.tempo;
  return z.zeit;
}

function setzeZeit(t) {
  z.zeit = M.klemme(t, 0, dauer());
  if (z.musikBlob) {
    try { audio.currentTime = z.zeit; } catch (e) { /* noch nicht geladen */ }
  }
  if (z.uhr) z.uhr = { zeit: z.zeit, start: performance.now() };
  zeichnenAnfordern();
}

async function spielen() {
  if (!z.tanz) return;
  if (z.startAb != null) { setzeZeit(z.startAb); z.startAb = null; }
  if (z.zeit >= dauer() - 0.05) setzeZeit(z.bereich ? z.bereich.von : 0);
  z.bearbeitet = null;
  z.spielt = true;
  if (z.musikBlob) {
    audio.playbackRate = z.tempo;
    try {
      const ziel = z.zeit;
      await audio.play();
      // Safari (iPhone) übergeht das Spulen, solange die Musik nicht geladen ist: nach dem Start nachholen
      if (Math.abs(audio.currentTime - ziel) > 0.25) audio.currentTime = ziel;
    } catch (e) {
      z.spielt = false;
      melden("Die Musik lässt sich nicht abspielen: " + fehlerText(e));
    }
  } else {
    z.uhr = { zeit: z.zeit, start: performance.now() };
  }
  kopfAktualisieren();
  zeichnenAnfordern();
}

function anhalten() {
  z.spielt = false;
  if (!audio.paused) audio.pause();
  if (z.uhr) { z.zeit = quelleZeit(); z.uhr = null; }
  if (document.body) kopfAktualisieren();
}

function spielenUmschalten() {
  if (z.spielt) anhalten(); else spielen();
}

function zuAufstellung(a, { still = false, abspielen = false } = {}) {
  anhalten();
  setzeZeit(a.zeit);
  z.bereich = M.bereichFuerAufstellung(z.tanz, a, z.vorlauf);
  z.startAb = z.bereich.von;
  z.teilId = null;
  z.bearbeitet = z.modus === "bearbeiten" ? a.id : null;
  if (z.modus === "bearbeiten") {
    for (const id of [...z.auswahl]) if (!a.plaetze[id]) z.auswahl.delete(id);
  }
  ansichtZeigen(a.zeit);
  if (!still) { tafelZeigen(); kopfAktualisieren(); }
  if (abspielen) spielen();
}

function nachbarAufstellung(richtung) {
  const liste = M.sortierteAufstellungen(z.tanz);
  if (!liste.length) return;
  let ziel;
  if (richtung > 0) ziel = liste.find((a) => a.zeit > z.zeit + 0.01) || liste[liste.length - 1];
  else ziel = [...liste].reverse().find((a) => a.zeit < z.zeit - 0.01) || liste[0];
  zuAufstellung(ziel);
}

function ansichtZeigen(t) {
  const { von, bis } = z.ansicht;
  if (t < von || t > bis) {
    const spanne = bis - von;
    z.ansicht.von = M.klemme(t - spanne * 0.3, 0, Math.max(0, dauer() - spanne));
    z.ansicht.bis = z.ansicht.von + spanne;
  }
  z.ansicht.folgen = true;
}

// Aufstellung, die gerade bearbeitet wird (Abspielkopf genau auf ihr)
function bearbeitung() {
  if (z.modus !== "bearbeiten" || !z.bearbeitet || z.spielt) return null;
  const a = z.tanz.aufstellungen.find((x) => x.id === z.bearbeitet);
  if (!a || Math.abs(a.zeit - z.zeit) > 0.002) return null;
  return a;
}

// ---------- Zeichnen ----------

let rahmenAngefordert = false;
function zeichnenAnfordern() {
  if (rahmenAngefordert) return;
  rahmenAngefordert = true;
  requestAnimationFrame(rahmen);
}

function rahmen() {
  rahmenAngefordert = false;
  if (!z.tanz) return;
  if (z.spielt) {
    z.zeit = quelleZeit();
    if (z.schleife && z.bereich && z.zeit >= z.bereich.bis) {
      setzeZeit(z.bereich.von);
    } else if (z.zeit >= dauer()) {
      z.zeit = dauer();
      anhalten();
    } else if (z.musikBlob && audio.paused && !audio.seeking) {
      anhalten();
    }
    if (z.ansicht.folgen) {
      const { von, bis } = z.ansicht;
      const spanne = bis - von;
      if (z.zeit > von + spanne * 0.85 || z.zeit < von) {
        z.ansicht.von = M.klemme(z.zeit - spanne * 0.15, 0, Math.max(0, dauer() - spanne));
        z.ansicht.bis = z.ansicht.von + spanne;
      }
    }
  }
  zeichneAlles();
  videoNachfuehren();
  api.bilder++;
  if (z.spielt) zeichnenAnfordern();
}

// ---------- Video neben der Fläche ----------
// Läuft stumm mit der Musik mit. Die Datei liegt auf diesem Gerät (IndexedDB); in die Tanzdatei kommt sie nur auf Wunsch (ZIP).

function aktuellesVideo() {
  if (!z.tanz) return null;
  return z.videoId ? z.tanz.videos.find((v) => v.id === z.videoId) || null : null;
}

async function videoVorhandenLaden() {
  try { z.videoVorhanden = new Set(await S.videoIds()); } catch (e) { z.videoVorhanden = new Set(); }
}

async function videoZeigen(id) {
  z.videoId = id || null;
  z.videoAbgleich = false;
  if (z.tanz) localStorage.setItem("video:" + z.tanz.id, z.videoId || "");
  if (z.videoId) z.letztesVideo = z.videoId;
  await videoEinrichten();
  kopfAktualisieren();
  if (z.reiter === "musik") tafelZeigen();
}

async function videoEinrichten() {
  const v = aktuellesVideo();
  if (z.videoUrl && z.videoUrlId !== (v && v.id)) {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(z.videoUrl);
    z.videoUrl = null; z.videoUrlId = null;
  }
  z.videoFehlt = false;
  if (v && !z.videoUrl) {
    let blob = null;
    try { blob = await S.videoLaden(v.id); } catch (e) { /* fehlt */ }
    if (!blob) blob = z.videoTemp.get(v.id) || null;
    if (aktuellesVideo() !== v) return;
    if (blob) {
      z.videoUrl = URL.createObjectURL(blob);
      z.videoUrlId = v.id;
      video.src = z.videoUrl;
    } else z.videoFehlt = true;
  }
  videoAnzeigen();
  zeichnenAnfordern();
}

function videoAnzeigen() {
  const v = aktuellesVideo();
  const rahmen = $("#video-rahmen");
  const vorher = rahmen.hidden;
  rahmen.hidden = !v;
  document.body.classList.toggle("mit-video", !!v);
  video.classList.toggle("gespiegelt", z.videoSpiegeln && !z.videoAbgleich);
  video.controls = !!(v && z.videoAbgleich);
  video.hidden = !v || z.videoFehlt;
  $("#video-abgleich").hidden = !(v && z.videoAbgleich && !z.videoFehlt);
  const hinweis = $("#video-hinweis");
  if (v && z.videoFehlt) {
    hinweis.className = "video-hinweis";
    hinweis.innerHTML = `<span>Das Video „${esc(v.name)}“ ist auf diesem Gerät noch nicht geladen.</span>
      <label class="knopf klein primaer">Videodatei wählen<input type="file" data-video-datei="${esc(v.id)}" accept="video/*,.mp4,.mov,.m4v,.webm" class="datei-feld"></label>`;
    hinweis.hidden = false;
  } else if (v && video.error) {
    hinweis.className = "video-hinweis";
    hinweis.textContent = "Dieses Video kann der Browser nicht abspielen. MP4 (H.264) funktioniert überall.";
    hinweis.hidden = false;
  } else if (!v) hinweis.hidden = true;
  if (vorher !== rahmen.hidden) requestAnimationFrame(groesseAnpassen);
}

const videoSprung = { seit: 0, ende: 0, dauer: 0.05 }; // wie lange ein Sprung auf diesem Gerät dauert
function videoNachfuehren() {
  const v = aktuellesVideo();
  if (!v || !z.videoUrl || z.videoAbgleich || video.readyState < 1 || video.error) return;
  const dauerVideo = v.dauer || (isFinite(video.duration) ? video.duration : 0);
  const { zeit, lage } = M.videoLage({ ...v, dauer: dauerVideo }, z.zeit);
  if (z.spielt && lage === "laeuft") {
    const rate = z.tempo / (v.tempo || 1), jetzt = performance.now(), ab = zeit - video.currentTime;
    // Kleine Abstände über das Tempo ausgleichen; bei großen so weit voraus springen, wie ein Sprung hier dauert
    const nach = Math.abs(ab) > 0.07 && !video.seeking ? rate * (1 + Math.sign(ab) * (Math.abs(ab) > 0.15 ? 0.2 : 0.08)) : rate;
    if (Math.abs(video.playbackRate - nach) > 0.001) video.playbackRate = nach;
    if (videoSprung.seit && !video.seeking) { videoSprung.dauer = M.klemme((jetzt - videoSprung.seit) / 1000, 0.02, 2); videoSprung.seit = 0; videoSprung.ende = jetzt; }
    if (!video.seeking && (Math.abs(ab) > 0.25 || (video.paused && Math.abs(ab) > 0.05)) && jetzt - videoSprung.ende > 400) {
      videoSprung.seit = jetzt; video.currentTime = Math.min(zeit + videoSprung.dauer * rate, Math.max(zeit, dauerVideo - 0.1));
    }
    if (video.paused) video.play().catch(() => {});
  } else {
    if (!video.paused) video.pause();
    if (!video.seeking && Math.abs(video.currentTime - zeit) > 0.04) video.currentTime = zeit;
  }
  const hinweis = $("#video-hinweis");
  const text = lage === "vorher" ? `Video beginnt bei ${M.formatZeit(v.start)}` : lage === "danach" ? "Video ist zu Ende" : "";
  if (text) {
    if (hinweis.textContent !== text) { hinweis.className = "video-hinweis leise"; hinweis.textContent = text; }
    hinweis.hidden = false;
  } else if (!hinweis.hidden) hinweis.hidden = true;
}

video.addEventListener("seeked", () => { if (!z.spielt) videoNachfuehren(); });
video.addEventListener("loadedmetadata", () => zeichnenAnfordern());
video.addEventListener("error", () => videoAnzeigen());

// Dauer einer Musik- oder Videodatei (NaN: kann der Browser nicht abspielen; Infinity möglich bei manchen WebM)
function mediumDauer(blob, art = "audio") {
  return new Promise((ok) => {
    const el = document.createElement(art);
    const url = URL.createObjectURL(blob);
    const fertig = (d) => { ok(d); URL.revokeObjectURL(url); el.removeAttribute("src"); };
    el.preload = "metadata";
    el.muted = true;
    el.onloadedmetadata = () => fertig(el.duration);
    el.onerror = () => fertig(NaN);
    el.src = url;
  });
}

async function videoHinzufuegen(datei) {
  if (!datei || !darfBearbeiten()) return;
  const tanzId = z.tanz.id, d = await videoDauerLesen(datei);
  if (!z.tanz || z.tanz.id !== tanzId) return;
  if (Number.isNaN(d)) {
    await dialog({ titel: "Video nicht geladen", inhalt: `<p>${M.falscheDatei(datei, "video") || "Dieses Video kann der Browser nicht abspielen. MP4 (H.264) funktioniert überall; Aufnahmen vom iPhone spielt Safari immer ab."}</p>` });
    return;
  }
  const id = M.neueId();
  // Erst der Eintrag, dann die große Datei: Wer dabei den Tanz verlässt, verliert nichts
  z.videoTemp.set(id, datei);
  aendern(() => {
    z.tanz.videos.push({ id, name: datei.name.replace(/\.[^.]+$/, "") || "Video", start: 0, dauer: isFinite(d) ? M.runde(d, 2) : 0 });
  });
  await jetztSpeichern();
  await videoAblegen(id, datei);
  if (!z.tanz || !z.tanz.videos.some((v) => v.id === id)) return;
  await videoZeigen(id);
  videoAbgleichStarten();
  melden("Video geladen. Jetzt Musik und Video abgleichen.", 4000);
}

async function videoDateiZuordnen(id, datei) {
  const v = z.tanz && z.tanz.videos.find((x) => x.id === id);
  if (!v || !datei) return;
  const tanzId = z.tanz.id, d = await videoDauerLesen(datei);
  if (!z.tanz || z.tanz.id !== tanzId) return;
  if (Number.isNaN(d)) {
    await dialog({ titel: "Video nicht geladen", inhalt: `<p>${M.falscheDatei(datei, "video") || "Dieses Video kann der Browser nicht abspielen. MP4 (H.264) funktioniert überall."}</p>` });
    return;
  }
  // Die Länge der neuen Datei gilt, sonst hinge das Abspielen am Ende einer kürzeren
  const vorher = v.dauer, eintrag = z.tanz.videos.find((x) => x.id === id);
  if (eintrag && isFinite(d) && Math.abs(d - (vorher || 0)) > 0.05) { eintrag.dauer = M.runde(d, 2); await jetztSpeichern(); }
  await videoAblegen(id, datei);
  if (!z.tanz || !z.tanz.videos.some((x) => x.id === id)) return;
  if (z.videoUrlId === id) { z.videoId = null; await videoEinrichten(); }
  await videoZeigen(id);
  const passt = !vorher || !isFinite(d) || Math.abs(d - vorher) < 1;
  melden(passt ? `Video „${v.name}“ geladen.` : `Video geladen. Achtung: Es ist ${M.zahl(M.runde(d, 1))} s lang statt ${M.zahl(M.runde(vorher, 1))} s. Ist es das richtige?`, passt ? 3000 : 7000);
}

// Video auf dem Gerät ablegen. Lehnt der Browser ab, bleibt es bis zum Schließen der App im Arbeitsspeicher.
async function videoAblegen(id, datei) {
  try {
    await S.videoSpeichern(id, datei);
    z.videoTemp.delete(id);
    z.videoVorhanden.add(id);
    return true;
  } catch (e) {
    z.videoTemp.set(id, datei);
    z.videoVorhanden.delete(id);
    const p = await S.platz();
    await dialog({
      titel: "Video nicht dauerhaft gespeichert",
      inhalt: `<p>Der Browser hat das Speichern abgelehnt. Grund laut Browser: <em>${esc(fehlerText(e))}</em></p>
        <p>Video: ${mb(datei.size)}${p ? `, frei laut Browser: ${mb(p.frei)}` : ""}.</p>
        <p>Das Video wird trotzdem gezeigt, bis du die App schließt. Danach musst du es neu wählen; der Abgleich bleibt erhalten.</p>
        <p class="klein-text">Beim privaten Surfen speichert Safari keine großen Dateien. Dann ein normales Fenster benutzen.</p>`,
    });
    return false;
  }
}

function videoAbgleichStarten() {
  anhalten();
  z.videoAbgleich = true;
  videoAnzeigen();
  kopfAktualisieren();
}

function videoAbgleichEnde() {
  z.videoAbgleich = false;
  videoAnzeigen();
  kopfAktualisieren();
  zeichnenAnfordern();
}

function zeichneAlles() {
  const t = z.tanz;
  const dpr = window.devicePixelRatio || 1;
  const bearb = bearbeitung();
  const stellung = bearb ? Object.fromEntries(Object.entries(bearb.plaetze).map(([id, p]) => [id, { ...p }])) : M.stellungBei(t, z.zeit);
  z.stellung = stellung;
  const lage = M.aufstellungBei(t, z.zeit);
  const cb = buehne.getContext("2d");
  cb.setTransform(dpr, 0, 0, dpr, 0, 0);
  z.ab = B.zeichnen(cb, {
    tanz: t, stellung, w: buehne.clientWidth, h: buehne.clientHeight, tanzerSicht: z.tanzerSicht,
    bearbeiten: bearb, auswahl: z.auswahl, hervor: z.hervor, fotos: z.fotos,
    zielAufstellung: lage.ziel, stehtAufstellung: lage.steht, groesse: B.GROESSEN[z.groesse] || 1,
  });
  if (z.gummiband) {
    const g = z.gummiband;
    cb.strokeStyle = "#ffffff"; cb.setLineDash([4, 3]); cb.lineWidth = 1.5;
    cb.strokeRect(Math.min(g.x0, g.x1), Math.min(g.y0, g.y1), Math.abs(g.x1 - g.x0), Math.abs(g.y1 - g.y0));
    cb.setLineDash([]);
  }

  const cz = zeitleiste.getContext("2d");
  cz.setTransform(dpr, 0, 0, dpr, 0, 0);
  const aktiv = bearb ? bearb.id : (lage.steht && Math.abs(lage.steht.zeit - z.zeit) < 0.05 ? lage.steht.id : null);
  z.zl = Z.zeichnen(cz, {
    tanz: t, w: zeitleiste.clientWidth, h: zeitleiste.clientHeight, von: z.ansicht.von, bis: z.ansicht.bis,
    zeit: z.zeit, dauer: dauer(), spitzen: z.spitzen, aktivAufstellung: aktiv,
    schleife: z.schleife ? z.bereich : null, teilGewaehlt: z.teilId,
    teilNeu: zlZug && zlZug.neu ? zlZug.neu : z.teilAnfang != null ? { von: z.teilAnfang, bis: z.zeit } : null,
    hinweis: darfBearbeiten() ? "Teil anlegen: hier mit der Maus ziehen – oder Taste A (Anfang) und E (Ende)" : "",
  });

  anzeigenAktualisieren(lage, bearb);
}

function anzeigenAktualisieren(lage, bearb) {
  const t = z.tanz;
  $("#zeit").textContent = M.formatZeit(z.zeit);
  const aName = (a) => M.aufstellungName(t, a);
  let ort = "";
  if (lage.ziel && !lage.steht) ort = `laufen zu ${aName(lage.ziel)}`;
  else if (lage.steht) ort = aName(lage.steht);
  $("#ort").textContent = ort;

  // Hinweis auf der Bühne (Bearbeiten)
  const hinweis = $("#buehne-hinweis");
  let text = "";
  if (z.modus === "bearbeiten" && !z.spielt) {
    if (!t.personen.length) text = "Leg unter „Personen“ die Tänzerinnen und Tänzer an.";
    else if (!t.aufstellungen.length) text = "Noch keine Aufstellung. Unter „Ablauf“ die erste anlegen.";
    else if (!bearb) text = "Hier liegt keine Aufstellung. Wähle eine aus der Liste oder leg hier eine neue an.";
  }
  hinweis.textContent = text;
  hinweis.hidden = !text;

  // Aktive Zeile in der Liste markieren (ohne Neuaufbau)
  const aktivId = bearb ? bearb.id : lage.steht ? lage.steht.id : lage.ziel ? lage.ziel.id : null;
  if (aktivId !== z.letzteAnzeige) {
    z.letzteAnzeige = aktivId;
    $$("[data-aufstellung-zeile]").forEach((el) => el.classList.toggle("aktiv", el.dataset.id === aktivId));
  }
}

function groesseAnpassen() {
  const dpr = window.devicePixelRatio || 1;
  for (const c of [buehne, zeitleiste]) {
    const w = Math.max(1, Math.round(c.clientWidth * dpr));
    const h = Math.max(1, Math.round(c.clientHeight * dpr));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  }
  zeichnenAnfordern();
}

// ---------- Kopfzeile und Schalter ----------

function kopfAktualisieren() {
  if (!z.tanz) return;
  const t = z.tanz;
  $("#tanzname").textContent = t.name;
  $("#nur-ansehen").hidden = !t.nurAnsehen;
  $("#modus").hidden = !!t.nurAnsehen;
  $$("#modus button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.modus === z.modus)));
  $("#rueckgaengig").hidden = $("#wiederholen").hidden = z.modus !== "bearbeiten";
  $("#rueckgaengig").disabled = !z.undo.length;
  $("#wiederholen").disabled = !z.redo.length;
  const ungesichert = M.ungesichert(t);
  $("#sicher-hinweis").hidden = !ungesichert;
  $("#spielen").classList.toggle("spielt", z.spielt);
  $("#spielen").setAttribute("aria-label", z.spielt ? "Anhalten" : "Abspielen");
  $("#schleife").setAttribute("aria-pressed", String(z.schleife));
  $("#ansicht").value = z.tanzerSicht ? "hinten" : "vorne";
  const videos = t.videos || [];
  const vid = aktuellesVideo();
  $("#video-knopf").hidden = !videos.length;
  $("#video-knopf").setAttribute("aria-pressed", String(!!z.videoId));
  $("#video-knopf").setAttribute("aria-label", z.videoId ? "Video ausblenden" : "Video zeigen");
  $("#video-wahl-feld").hidden = videos.length < 2;
  const wahlHtml = `<option value="">aus</option>` + videos.map((v) => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join("");
  if ($("#video-wahl").innerHTML !== wahlHtml) $("#video-wahl").innerHTML = wahlHtml;
  $("#video-wahl").value = z.videoId || "";
  $("#video-spiegeln").hidden = !vid;
  $("#video-spiegeln").setAttribute("aria-pressed", String(z.videoSpiegeln));
  $("#groesse").value = z.groesse;
  $("#vollbild").setAttribute("aria-pressed", String(z.vollbild));
  $("#vollbild").setAttribute("aria-label", z.vollbild ? "Vollbild beenden" : "Vollbild");
  document.body.classList.toggle("vollbild", z.vollbild);
  $("#optionen-knopf").setAttribute("aria-expanded", String(z.optionenOffen));
  document.body.classList.toggle("optionen-offen", z.optionenOffen);
  const gewTeil = z.teilId && teilFinden(z.teilId);
  $("#schleife-text").textContent = z.schleife && z.bereich ? `${gewTeil ? gewTeil.name + ": " : ""}${M.formatZeit(z.bereich.von)} bis ${M.formatZeit(z.bereich.bis)}` : "";
  document.body.dataset.modus = z.modus;
  $$(".reiter button").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.reiter === z.reiter)));
}

function allesAktualisieren() {
  kopfAktualisieren();
  tafelZeigen();
  zeichnenAnfordern();
}

// ---------- Tafel: Aufstellungen ----------

function tafelZeigen() {
  if (!z.tanz) return;
  const el = $("#tafel-inhalt");
  // Ein Feld mit Fokus erst verlassen: Sein „change“ darf nicht mitten im Neuaufbau eine zweite Änderung auslösen
  if (el.contains(document.activeElement)) document.activeElement.blur();
  const scroll = el.scrollTop;
  if (z.reiter === "personen") el.innerHTML = personenHtml();
  else if (z.reiter === "musik") el.innerHTML = musikHtml();
  else if (z.reiter === "videos") el.innerHTML = videosHtml();
  else if (z.reiter === "saal") el.innerHTML = saalHtml();
  else el.innerHTML = aufstellungenHtml();
  el.scrollTop = scroll;
  z.letzteAnzeige = "";
  teileZeigen();
  kopfAktualisieren();
}

function aufstellungenHtml() {
  const t = z.tanz;
  const liste = M.sortierteAufstellungen(t);
  const bearb = bearbeitung();
  let html = "";

  if (z.modus === "bearbeiten") {
    html += `<div class="abschnitt knopfreihe oben-fest">
      <button type="button" class="knopf primaer" data-aktion="aufstellung-neu" ${t.personen.length ? "" : "disabled"} title="Taste N">Neue Aufstellung an der Abspielstelle</button>
      ${liste.length ? `<button type="button" class="knopf klein" data-aktion="aufstellung-kopieren">Kopie einer Aufstellung …</button>` : ""}</div>`;
    if (bearb && z.auswahl.size) html += auswahlHtml(bearb);
  }

  html += `<div class="abschnitt"><h3>Ablauf</h3>`;
  if (!liste.length) {
    html += `<p class="leer">${z.modus === "bearbeiten" ? "Spul an die Stelle in der Musik, an der die erste Aufstellung stehen soll, und leg sie an." : "Dieser Tanz hat noch keine Aufstellungen."}</p>`;
  }
  html += `<ol class="ablauf">`;
  liste.forEach((a, i) => {
    const aufB = t.personen.filter((p) => a.plaetze[p.id] && istAufBuehne(a.plaetze[p.id])).length;
    html += `<li class="ablauf-zeile" data-aufstellung-zeile data-id="${esc(a.id)}">
      <button type="button" class="ablauf-knopf" data-aktion="aufstellung-waehlen" data-id="${esc(a.id)}">
        <span class="band">${i + 1}</span>
        <span class="ablauf-text"><span class="ablauf-name">${esc(M.aufstellungName(t, a))}</span>
        <span class="ablauf-info">${M.formatZeit(a.zeit)}</span>
        <span class="ablauf-info">${aufB} auf der Bühne${a.foto ? " · mit Foto" : ""}</span></span>
      </button>
      <button type="button" class="knopf leise symbol klein" data-aktion="aufstellung-spielen" data-id="${esc(a.id)}" aria-label="Ab ${esc(M.aufstellungName(t, a))} abspielen" title="Ab hier abspielen">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z" fill="currentColor"/></svg></button>
    </li>`;
  });
  html += `</ol></div>`;

  if (z.modus === "bearbeiten" && bearb) html += aufstellungDetailHtml(bearb);
  return html;
}

function auswahlHtml(a) {
  const t = z.tanz;
  const ids = [...z.auswahl];
  const personen = ids.map((id) => t.personen.find((p) => p.id === id)).filter(Boolean);
  const eine = personen.length === 1 ? personen[0] : null;
  const pl = eine ? a.plaetze[eine.id] : null;
  let html = `<div class="abschnitt auswahl"><h3>${eine ? esc(eine.name) : `${personen.length} ausgewählt`}</h3>`;
  if (pl) html += `<p class="ort-text">${esc(M.platzText(t, pl))}</p>`;
  html += `<div class="knopfreihe">`;
  html += `<button type="button" class="knopf klein" data-aktion="zur-seite">In den Wartebereich</button>`;
  html += `</div>`;
  if (eine) {
    html += `<label class="feld">Notiz für ${esc(eine.kuerzel)} in dieser Aufstellung
      <textarea data-feld="platz-notiz" rows="2" placeholder="z. B. 8 Takte Kick, dann Drehung">${esc(pl.notiz)}</textarea></label>`;
  }
  html += `</div>`;
  return html;
}

function aufstellungsFotoHtml(a) {
  const t = z.tanz;
  const eingabe = (text, art = "") => `<label class="knopf klein ${art}">${text}<input type="file" accept="image/*" data-aufstellung-foto="${esc(a.id)}" class="datei-feld"></label>`;
  if (!a.foto) {
    return `<div class="feld foto-abschnitt"><span>Foto aus der Probe</span>
      <p class="klein-text">Ein Foto, auf dem alle in dieser Aufstellung stehen. Danach tippst du jede Person im Foto an.</p>
      <div class="knopfreihe">${eingabe("Foto hinzufügen", "primaer")}</div></div>`;
  }
  const n = t.personen.filter((p) => a.foto.marken[p.id]).length;
  return `<div class="feld foto-abschnitt"><span>Foto aus der Probe</span>
    <button type="button" class="foto-vorschau" data-aktion="foto-markieren" aria-label="Personen im Foto markieren">
      <span class="foto-rahmen"><img src="${esc(a.foto.bild)}" alt=""><span class="marken">${t.personen.filter((p) => a.foto.marken[p.id]).map((p) => markeHtml(p, a.foto.marken[p.id])).join("")}</span></span>
    </button>
    <p class="klein-text">${n} von ${t.personen.length} Personen markiert.</p>
    <div class="knopfreihe"><button type="button" class="knopf klein ${n < t.personen.length ? "primaer" : ""}" data-aktion="foto-markieren">Personen markieren</button>
      ${eingabe("Anderes Foto", "leise")}
      <button type="button" class="knopf leise klein gefahr" data-aktion="foto-entfernen">Foto entfernen</button></div></div>`;
}

function aufstellungDetailHtml(a) {
  const t = z.tanz;
  const istErste = M.sortierteAufstellungen(t)[0] === a;
  let html = `<div class="abschnitt detail"><h3>${esc(M.aufstellungName(t, a))}</h3>
    <label class="feld">Name<input data-feld="aufstellung-name" value="${esc(a.name)}" placeholder="Aufstellung ${M.aufstellungNummer(t, a)}" maxlength="60"></label>
    <div class="feld"><span>Stelle in der Musik</span><span class="wert">${M.formatZeit(a.zeit)}</span>
      <div class="knopfreihe">
        <button type="button" class="knopf klein" data-aktion="aufstellung-schieben" data-schritt="-1" aria-label="1 Sekunde früher">−1 s</button>
        <button type="button" class="knopf klein" data-aktion="aufstellung-schieben" data-schritt="-0.1" aria-label="0,1 Sekunden früher">−0,1 s</button>
        <button type="button" class="knopf klein" data-aktion="aufstellung-schieben" data-schritt="0.1" aria-label="0,1 Sekunden später">+0,1 s</button>
        <button type="button" class="knopf klein" data-aktion="aufstellung-schieben" data-schritt="1" aria-label="1 Sekunde später">+1 s</button>
      </div></div>`;
  if (!istErste) {
    html += `<label class="feld">Übergang (Sekunden zum Hinlaufen)
      <input type="text" data-feld="uebergang" value="${String(a.uebergangSek).replace(".", ",")}" inputmode="decimal" pattern="[0-9]+([,.][0-9])?" maxlength="4"></label>`;
  }
  html += `<label class="feld">Notiz zur Aufstellung<textarea data-feld="aufstellung-notiz" rows="2">${esc(a.notiz)}</textarea></label>`;
  html += aufstellungsFotoHtml(a);
  html += `<div class="knopfreihe"><button type="button" class="knopf klein" data-aktion="teil-ab-aufstellung">Teil ab dieser Aufstellung</button>
    <button type="button" class="knopf gefahr klein" data-aktion="aufstellung-loeschen">Aufstellung löschen</button></div></div>`;
  return html;
}

// Im Vorbereiten „Datei“ → „Als Vorlage speichern …“, in der Tanzansicht ☰ (auch am Handy, Nutzer 22.12.2026): Saal, Gruppe oder ein neuer Tanz mit diesem als Vorlage (Nutzer 22.12.2026)
async function vorlageMenue(t) {
  const knoepfe = [{ text: "Abbrechen", wert: null }, { text: "Saal", wert: "saal", art: "primaer" }];
  if (t.personen.length) knoepfe.push({ text: "Gruppe", wert: "gruppe", art: "primaer" });
  knoepfe.push({ text: "Neuen Tanz daraus anlegen", wert: "tanz" });
  const { wert } = await dialog({
    titel: "Als Vorlage speichern",
    inhalt: `<p><strong>Saal:</strong> Maße, Seiten und Wartebereiche dieses Tanzes. Steht danach bei jedem Tanz unter „Saal“ und bei „Neuer Tanz“ zur Wahl.</p>
      ${t.personen.length ? `<p><strong>Gruppe:</strong> alle ${t.personen.length} Personen mit Kürzel, Farbe und Foto. Steht danach unter „Personen“ → „Aus Gruppe hinzufügen“ und bei „Neuer Tanz“.</p>` : ""}
      <p><strong>Ganzer Tanz:</strong> Jeder Tanz ist schon eine Vorlage. „Neuen Tanz daraus anlegen“ übernimmt alles: Saal, Personen, Musik, Teile, Aufstellungen und Videos.</p>
      <p class="klein-text">Vorlagen bleiben auf diesem Gerät. Für ein anderes Gerät: auf der Startseite „Vorlagen als Datei sichern“.</p>`,
    knoepfe,
  });
  if (wert === "saal") await saalAlsVorlage(t);
  if (wert === "gruppe") await alsGruppe(t);
  if (wert === "tanz") { if (t === z.tanz) await jetztSpeichern(); await neuerTanz(t.id); }
}

async function saalAlsVorlage(t) {
  const name = await nameAbfragen("Saal als Vorlage speichern", "", `<p class="klein-text">Maße, Seiten und Wartebereiche dieses Tanzes. Gibt es schon einen Saal mit diesem Namen, wird er ersetzt.</p>`);
  if (!name) return;
  await vorlagenLaden();
  const ersetzt = await vorlageAblegen(M.saalVorlageAus(t, name));
  melden(ersetzt ? `Saal „${name}“ ersetzt.` : `Saal „${name}“ gespeichert.`);
  if (!$("#tanz").hidden) tafelZeigen();
}

async function alsGruppe(t) {
  const name = await nameAbfragen("Personen als Gruppe speichern", "", `<p class="klein-text">Alle ${t.personen.length} Personen mit Kürzel, Farbe und Foto. Gibt es schon eine Gruppe mit diesem Namen, wird sie ersetzt.</p>`);
  if (!name) return;
  await vorlagenLaden();
  const ersetzt = await vorlageAblegen(M.gruppeAus(t, name));
  melden(ersetzt ? `Gruppe „${name}“ ersetzt.` : `Gruppe „${name}“ gespeichert.`);
  if (!$("#tanz").hidden) tafelZeigen();
}

// Personen einer Gruppe auswählen: { g, namen } oder null
async function ausGruppeWaehlen(t) {
  await vorlagenLaden();
  const gruppen = z.vorlagen.filter((v) => v.art === "gruppe");
  if (!gruppen.length) { melden("Noch keine Gruppe. Leg eine auf der Startseite unter „Vorlagen“ an.", 5000); return null; }
  const liste = (g) => g.personen.map((p) => {
    const da = t.personen.some((q) => q.name === p.name);
    return `<label class="wahl"><input type="checkbox" name="mit" value="${esc(p.name)}" ${da ? "disabled" : "checked"}> ${esc(p.name)}${da ? " (schon dabei)" : ""}</label>`;
  }).join("");
  const { wert, form } = await dialog({
    titel: "Aus Gruppe hinzufügen",
    inhalt: `<label class="feld">Gruppe<select name="gruppe">${gruppen.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join("")}</select></label>
      <div id="gruppe-auswahl" class="gruppe-auswahl">${liste(gruppen[0])}</div>`,
    knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Hinzufügen", wert: true, art: "primaer" }],
    beimOeffnen: (d) => d.querySelector("[name=gruppe]").addEventListener("change", (e) => {
      d.querySelector("#gruppe-auswahl").innerHTML = liste(gruppen.find((g) => g.id === e.target.value));
    }),
  });
  if (!wert) return null;
  return { g: gruppen.find((x) => x.id === form.gruppe.value), namen: [...form.querySelectorAll("[name=mit]:checked")].map((x) => x.value) };
}
function gruppeMelden(neu) { melden(neu ? `${anzahl(neu, "Person", "Personen")} hinzugefügt.` : "Niemand hinzugefügt."); return neu; }

// ---------- Tafel: Personen ----------

function personenHtml() {
  const t = z.tanz;
  const bearbeiten = z.modus === "bearbeiten";
  let html = `<div class="abschnitt">`;
  if (bearbeiten) {
    html += `<div class="knopfreihe"><button type="button" class="knopf primaer" data-aktion="person-neu">Person hinzufügen</button>
      <button type="button" class="knopf" data-aktion="aus-gruppe">Aus Gruppe hinzufügen</button>
      <button type="button" class="knopf" data-aktion="personen-uebernehmen">Aus anderem Tanz übernehmen</button>
      ${t.personen.length ? `<button type="button" class="knopf" data-aktion="als-gruppe">Als Gruppe speichern</button>` : ""}</div>`;
  }
  if (!t.personen.length) html += `<p class="leer">Noch keine Personen. ${bearbeiten ? "Füg die Tänzerinnen und Tänzer hinzu; sie warten zuerst neben der Bühne." : ""}</p>`;
  html += `<ul class="personen">${t.personen.map((p) => `<li>
      <button type="button" class="person-zeile" data-aktion="${bearbeiten ? "person-bearbeiten" : "hervorheben"}" data-id="${esc(p.id)}" aria-pressed="${z.hervor === p.id}">
        <span class="scheibe" style="--farbe:${esc(p.farbe)}">${p.foto ? `<img src="${esc(p.foto)}" alt="">` : esc(p.kuerzel)}</span>
        <span class="person-name">${esc(p.name)}</span>
        <span class="person-aktion">${bearbeiten ? "Ändern" : z.hervor === p.id ? "hervorgehoben" : "hervorheben"}</span>
      </button></li>`).join("")}</ul></div>`;
  return html;
}

async function personBearbeiten(id) {
  const t = z.tanz;
  const p = t.personen.find((q) => q.id === id);
  if (!p) return;
  let foto = p.foto;
  const { wert, form } = await dialog({
    titel: "Person ändern",
    inhalt: `<label class="feld">Name<input name="name" value="${esc(p.name)}" maxlength="60" required></label>
      <label class="feld">Kürzel (2–3 Zeichen)<input name="kuerzel" value="${esc(p.kuerzel)}" maxlength="3" required></label>
      <fieldset class="feld farben"><legend>Farbe</legend>${M.FARBEN.map((f) =>
        `<label class="farbwahl" style="--farbe:${f}"><input type="radio" name="farbe" value="${f}" ${f === p.farbe ? "checked" : ""}><span class="sr">${f}</span></label>`).join("")}</fieldset>
      <div class="feld foto-feld"><span>Foto (optional)</span>
        <div class="foto-reihe"><span class="scheibe gross" id="foto-vorschau" style="--farbe:${esc(p.farbe)}">${p.foto ? `<img src="${esc(p.foto)}" alt="">` : esc(p.kuerzel)}</span>
        <label class="knopf klein">Foto wählen<input type="file" accept="image/*" id="foto-datei" class="datei-feld"></label>
        <button type="button" class="knopf leise klein" id="foto-weg">Foto entfernen</button></div>
        <p class="klein-text">Fotos bleiben auf diesem Gerät. Beim Weitergeben werden sie nur auf Wunsch mitgeschickt.</p></div>`,
    knoepfe: [{ text: "Person entfernen", wert: "entfernen", art: "gefahr" }, { text: "Abbrechen", wert: null }, { text: "Übernehmen", wert: "ok", art: "primaer" }],
    beimOeffnen: (d) => {
      const vorschau = d.querySelector("#foto-vorschau");
      d.querySelector("#foto-datei").addEventListener("change", async (e) => {
        const datei = e.target.files[0];
        if (!datei) return;
        try {
          foto = await fotoVerkleinern(datei);
          vorschau.innerHTML = `<img src="${foto}" alt="">`;
        } catch (err) { melden(M.falscheDatei(datei, "foto") || "Das Foto lässt sich nicht lesen."); }
      });
      d.querySelector("#foto-weg").addEventListener("click", () => { foto = null; vorschau.textContent = p.kuerzel; });
    },
  });
  if (wert === "entfernen") {
    const { wert: sicher } = await dialog({ titel: `${p.name} entfernen?`, inhalt: "<p>Die Person verschwindet aus allen Aufstellungen dieses Tanzes.</p>",
      knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Entfernen", wert: true, art: "gefahr" }] });
    if (sicher) aendern(() => { M.personEntfernen(t, id); z.auswahl.delete(id); if (z.hervor === id) z.hervor = null; fotosLaden(); });
    return;
  }
  if (wert !== "ok") return;
  aendern(() => {
    p.name = form.name.value.trim() || p.name;
    p.kuerzel = (form.kuerzel.value.trim() || M.kuerzelAus(p.name)).slice(0, 3);
    p.farbe = form.farbe.value || p.farbe;
    p.foto = foto;
    fotosLaden();
  });
}

function fotoVerkleinern(datei) {
  return new Promise((ok, fehler) => {
    const img = new Image();
    const url = URL.createObjectURL(datei);
    img.onload = () => {
      const g = 192;
      const c = document.createElement("canvas");
      c.width = c.height = g;
      const s = Math.min(img.naturalWidth, img.naturalHeight);
      c.getContext("2d").drawImage(img, (img.naturalWidth - s) / 2, (img.naturalHeight - s) / 2, s, s, 0, 0, g, g);
      URL.revokeObjectURL(url);
      ok(c.toDataURL("image/jpeg", 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); fehler(new Error("Bild")); };
    img.src = url;
  });
}

// Foto einer Aufstellung: Seitenverhältnis bleibt, längste Seite höchstens max Bildpunkte (JPEG, ca. 150–300 KB)
function bildVerkleinern(datei, max = 1600, qualitaet = 0.8) {
  return new Promise((ok, fehler) => {
    const img = new Image();
    const url = URL.createObjectURL(datei);
    img.onload = () => {
      const f = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * f));
      c.height = Math.max(1, Math.round(img.naturalHeight * f));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      ok(c.toDataURL("image/jpeg", qualitaet));
    };
    img.onerror = () => { URL.revokeObjectURL(url); fehler(new Error("Das Bild lässt sich nicht lesen.")); };
    img.src = url;
  });
}

// ---------- Fotos der Aufstellungen ----------

// Bild samt Markierungs-Ebene so groß wie möglich ins Feld setzen (Seitenverhältnis bleibt). Die Markierungen
// liegen in Prozent auf dem Rahmen und passen so bei jeder Größe.
// Zoom der Markier-Seite: s = Faktor (1 = ganzes Foto), x/y = linke obere Ecke des Fotos im Feld (px).
// Das Foto wird wirklich größer gezeichnet (nicht per transform), so bleiben die Kreise gleich groß.
const fotoZoom = { s: 1, x: 0, y: 0, b: 0, h: 0, feld: null, rect: null, zeiger: new Map(), pinch: null };

function fotoEinpassen(feld, rahmen, img) {
  // Platz ohne den Innenabstand des Felds (clientWidth zählt ihn mit; sonst ragt das Foto am Handy rechts hinaus)
  const st = getComputedStyle(feld);
  const l = parseFloat(st.paddingLeft), o = parseFloat(st.paddingTop);
  const breite = feld.clientWidth - l - parseFloat(st.paddingRight);
  const hoehe = feld.clientHeight - o - parseFloat(st.paddingBottom);
  if (!img.naturalWidth || breite <= 0 || hoehe <= 0) return;
  const s = Math.min(breite / img.naturalWidth, hoehe / img.naturalHeight);
  const Z = fotoZoom, rect = feld.getBoundingClientRect();
  // Vergrößert und der Platz ändert sich (Kopfzeile, Drehen): Bildpunkt in der Mitte und Größe auf dem Schirm halten
  let halt = null;
  if (Z.feld && Z.rect && Z.b && Z.s > 1.02) {
    halt = { sx: Z.rect.left + Z.feld.l + Z.feld.b / 2, sy: Z.rect.top + Z.feld.o + Z.feld.h / 2, breite: Z.b * Z.s,
      u: (Z.feld.b / 2 - Z.x) / (Z.b * Z.s), v: (Z.feld.h / 2 - Z.y) / (Z.h * Z.s) };
  }
  Z.b = Math.floor(img.naturalWidth * s);
  Z.h = Math.floor(img.naturalHeight * s);
  Z.feld = { l, o, b: breite, h: hoehe };
  Z.rect = { left: rect.left, top: rect.top };
  if (!halt) { fotoZoomSetzen(Z.s, Z.x, Z.y); return; }
  const neu = halt.breite / Z.b, px = halt.sx - rect.left - l, py = halt.sy - rect.top - o;
  fotoZoomSetzen(neu, px - halt.u * Z.b * neu, py - halt.v * Z.h * neu);
}

function fotoZoomSetzen(s, x, y) {
  const Z = fotoZoom, f = Z.feld;
  if (!f) return;
  s = M.klemme(s, 1, 8);
  const w = Z.b * s, h = Z.h * s;
  // Kleiner als das Feld: mittig; größer: keine leeren Ränder
  x = w <= f.b ? (f.b - w) / 2 : M.klemme(x, f.b - w, 0);
  y = h <= f.h ? (f.h - h) / 2 : M.klemme(y, f.h - h, 0);
  Object.assign(Z, { s, x, y });
  const r = $("#foto-rahmen");
  r.style.width = w + "px"; r.style.height = h + "px";
  r.style.left = f.l + x + "px"; r.style.top = f.o + y + "px";
  $("#foto-zoom-weg").hidden = s < 1.02;
}

// Stelle im Feld (px, ab der linken oberen Ecke des Platzes) zu einer Bildschirm-Stelle
function fotoFeldPunkt(x, y) {
  const r = $("#foto-feld").getBoundingClientRect(), f = fotoZoom.feld;
  return { x: x - r.left - f.l, y: y - r.top - f.o };
}

// Um eine Stelle zoomen: der Punkt im Foto unter (mx, my) bleibt dort
function fotoZoomUm(mx, my, s) {
  const Z = fotoZoom, u = (mx - Z.x) / (Z.b * Z.s), v = (my - Z.y) / (Z.h * Z.s);
  s = M.klemme(s, 1, 8);
  fotoZoomSetzen(s, mx - u * Z.b * s, my - v * Z.h * s);
}

// Rufname für die Auswahl: Vorname, bei gleichen Vornamen der ganze Name
function rufname(t, p) {
  const vor = (n) => String(n || "").trim().split(/\s+/)[0];
  const v = vor(p.name) || p.kuerzel;
  return t.personen.some((q) => q !== p && vor(q.name) === v) ? p.name : v;
}

// Kreis am Kopf: Porträtfoto der Person, sonst ihr Kürzel (wie in der Tanzansicht)
function markeHtml(p, m, { aktiv = false, gedimmt = false } = {}) {
  const bild = p.foto ? `;background-image:url('${esc(p.foto)}')` : "";
  const stil = `left:${(m.u * 100).toFixed(2)}%;top:${(m.v * 100).toFixed(2)}%;--farbe:${esc(p.farbe)}${bild}`;
  const klasse = `marke${p.foto ? " mit-foto" : ""}${aktiv ? " aktiv" : ""}${gedimmt ? " gedimmt" : ""}`;
  return `<span class="${klasse}" style="${stil}" data-marke="${esc(p.id)}" title="${esc(p.name)}">${p.foto ? "" : esc(p.kuerzel)}</span>`;
}

function fotoAufstellung() {
  return z.fotoEdit ? z.tanz.aufstellungen.find((a) => a.id === z.fotoEdit.aId) || null : null;
}

// neu: gerade erst mit diesem Foto angelegt; dann nimmt „Abbrechen“ sie wieder weg
function fotoAnsichtOeffnen(aId, neu = false) {
  const a = z.tanz.aufstellungen.find((x) => x.id === aId);
  if (!a || !a.foto) return;
  anhalten();
  z.fotoEdit = {
    aId, person: M.naechsteOhneMarke(z.tanz, a, null, !!a.foto.boden) || (z.tanz.personen[0] || {}).id || null,
    // Zuerst die Köpfe (genügt, F25/F29); der Plan aus dem Foto (Ecken, Kopf-Fuß-Linie) ist freiwillig
    schritt: "personen", ecken: [], zug: null, tipp: null, wahl: null, neu,
  };
  Object.assign(fotoZoom, { s: 1, x: 0, y: 0, pinch: null });
  fotoZoom.zeiger.clear();
  const img = $("#foto-bild");
  img.onload = () => fotoEinpassen($("#foto-feld"), $("#foto-rahmen"), img);
  img.src = a.foto.bild;
  $("#foto-ansicht").hidden = false;
  fotoAnsichtZeigen();
  fotoEinpassen($("#foto-feld"), $("#foto-rahmen"), img);
}

function fotoAnsichtSchliessen() {
  z.fotoEdit = null;
  $("#foto-ansicht").hidden = true;
  if (z.fotoZurueck) {
    const { stelle } = z.fotoZurueck, id = z.tanz.id;
    z.fotoZurueck = null;
    jetztSpeichern().then(() => { tanzSchliessen(); return tanzOeffnen(id, "ansicht", stelle); }).catch(fehlerZeigen);
    return;
  }
  tafelZeigen();
  zeichnenAnfordern();
}

// Linien über dem Foto (SVG, Koordinaten 0–100): Kopf–Füße je Person, wahlweise Umriss und 1-m-Raster der Fläche
function fotoLinienHtml(foto, { zug = null, raster = false, ecken = null, hervor = null } = {}) {
  const t = z.tanz, P = (x) => (x * 100).toFixed(2);
  const linie = (a, b, art, farbe = "") => `<line x1="${P(a.u)}" y1="${P(a.v)}" x2="${P(b.u)}" y2="${P(b.v)}" class="${art}"${farbe ? ` style="--farbe:${esc(farbe)}"` : ""} vector-effect="non-scaling-stroke"/>`;
  let html = "";
  if (raster && foto.boden) {
    const { breite: B, tiefe: T } = t.buehne;
    const zu = (x, y) => M.flaecheZuFoto(t, foto, x, y);
    for (let x = 1; x < B; x++) { const a = zu(x, 0), b = zu(x, T); if (a && b) html += linie(a, b, "raster"); }
    for (let y = 1; y < T; y++) { const a = zu(0, y), b = zu(B, y); if (a && b) html += linie(a, b, "raster"); }
    const e = foto.boden.bild;
    for (let i = 0; i < 4; i++) html += linie(e[i], e[(i + 1) % 4], i === 0 ? "umriss vorne" : "umriss");
  }
  if (ecken) for (let i = 1; i < ecken.length; i++) html += linie(ecken[i - 1], ecken[i], "umriss");
  for (const p of t.personen) {
    const m = zug && zug.pid === p.id ? zug : foto.marken[p.id];
    if (!m || m.fu == null) continue;
    html += linie({ u: m.u, v: m.v }, { u: m.fu, v: m.fv }, `bein${hervor && hervor !== p.id ? " gedimmt" : ""}`, p.farbe);
  }
  return html;
}

function fussHtml(p, m, gedimmt = false) {
  return m.fu == null ? "" : `<span class="fusspunkt${gedimmt ? " gedimmt" : ""}" style="left:${(m.fu * 100).toFixed(2)}%;top:${(m.fv * 100).toFixed(2)}%;--farbe:${esc(p.farbe)}"></span>`;
}

function fotoAnsichtZeigen() {
  const a = fotoAufstellung();
  if (!a || !a.foto) { if (!$("#foto-ansicht").hidden) fotoAnsichtSchliessen(); return; }
  const t = z.tanz, fe = z.fotoEdit, marken = a.foto.marken, wer = fe.person;
  const ecken = fe.schritt === "ecken";
  const p = t.personen.find((x) => x.id === wer);
  const anzahl = t.personen.filter((x) => marken[x.id]).length;
  $("#foto-titel").textContent = `${M.aufstellungName(t, a)}: ${ecken ? "Plan aus dem Foto" : "Wer steht wo?"}`;
  if (ecken) {
    const e = M.ECKEN[fe.ecken.length];
    $("#foto-anleitung").innerHTML = `Ecke ${fe.ecken.length + 1} von 4 der Tanzfläche antippen: <strong>${e.name}</strong>.
      <span class="klein">Vorne ist das Publikum. Von vorne fotografiert liegt „vorne links“ unten links im Bild.</span>`;
  } else {
    const n = t.personen.length;
    const alleFertig = !M.naechsteOhneMarke(t, a, null, !!a.foto.boden);
    $("#foto-anleitung").innerHTML = !p ? "Noch keine Personen im Tanz. Leg sie unter „Personen“ an."
      : alleFertig ? `Alle ${n} markiert. Korrigieren: Kreis antippen, dann die neue Stelle. Dran ist <strong>${esc(rufname(t, p))}</strong>.`
      : `<strong>${esc(p.name)}</strong>: Kopf antippen. ${anzahl} von ${n} markiert.${a.foto.boden
        ? ` <span class="klein">Für den Platz auf dem Plan vom Kopf bis zu den Füßen ziehen.</span>`
        : ` <span class="klein">${grobZeiger() ? "Mit zwei Fingern vergrößern." : "Vergrößern: Strg und Mausrad."}</span>`}`;
  }
  const zug = fe.zug;
  $("#foto-linien").innerHTML = fotoLinienHtml(a.foto, { zug, raster: !ecken, ecken: ecken ? fe.ecken : null });
  let mHtml = "";
  if (ecken) {
    mHtml = fe.ecken.map((q, i) => `<span class="ecke" style="left:${(q.u * 100).toFixed(2)}%;top:${(q.v * 100).toFixed(2)}%">${i + 1}</span>`).join("");
  } else {
    for (const x of t.personen) {
      const m = zug && zug.pid === x.id ? zug : marken[x.id];
      if (!m) continue;
      mHtml += fussHtml(x, m) + markeHtml(x, m, { aktiv: x.id === wer });
    }
  }
  $("#foto-marken").innerHTML = mHtml;
  $("#foto-chips").hidden = ecken;
  $("#foto-chips").innerHTML = t.personen.map((x) => `<button type="button" class="chip${marken[x.id] ? " gesetzt" : ""}" style="--farbe:${esc(x.farbe)}"
      data-aktion="marke-person" data-id="${esc(x.id)}" aria-pressed="${x.id === wer}" title="${esc(x.name)}">${esc(rufname(t, x))}<span class="sr">${marken[x.id] ? " (markiert)" : ""}</span></button>`).join("");
  const gewaehlt = $("#foto-chips [aria-pressed=true]");
  if (gewaehlt) { // ohne scrollIntoView, das würde auch die Seite verschieben
    const leiste = $("#foto-chips"), l = gewaehlt.offsetLeft - leiste.offsetLeft, r = l + gewaehlt.offsetWidth;
    if (l < leiste.scrollLeft + 8) leiste.scrollLeft = Math.max(0, l - 8);
    else if (r > leiste.scrollLeft + leiste.clientWidth - 8) leiste.scrollLeft = r - leiste.clientWidth + 8;
  }
  $("#marke-entfernen").hidden = ecken || !(wer && marken[wer]);
  $("#ecken-neu").hidden = ecken;
  $("#ecken-neu").textContent = a.foto.boden ? "Ecken neu antippen" : "Plan aus dem Foto";
  $("#ecken-ueberspringen").hidden = !ecken;
  $("#foto-loeschen").hidden = ecken || fe.neu; // bei einer neuen Aufstellung steht oben „Abbrechen“
  $("#foto-abbrechen").hidden = ecken || !fe.neu;
}

async function aufstellungsFotoWaehlen(aId, datei, neuBei = null) {
  let a = z.tanz.aufstellungen.find((x) => x.id === aId);
  if ((!a && neuBei === null) || !datei) return;
  let bild;
  try { bild = await bildVerkleinern(datei); } catch (e) { melden(M.falscheDatei(datei, "foto") || "Das Bild lässt sich nicht lesen."); return; }
  const neu = !a;
  // Neue Aufstellung erst anlegen, wenn das Bild lesbar ist
  aendern(() => { a = a || M.neueAufstellung(z.tanz, neuBei); a.foto = { bild, marken: {}, boden: null }; });
  z.bearbeitet = a.id;
  fotoAnsichtOeffnen(a.id, neu);
}

async function personenUebernehmen() {
  const andere = (await S.alleTaenze()).filter((t) => t.id !== z.tanz.id && t.personen.length);
  if (!andere.length) { melden("Es gibt keinen anderen Tanz mit Personen."); return; }
  const { wert, form } = await dialog({
    titel: "Personen übernehmen",
    inhalt: `<p>Aus welchem Tanz? Personen mit gleichem Namen werden übersprungen.</p>${andere.map((t, i) =>
      `<label class="wahl"><input type="radio" name="quelle" value="${esc(t.id)}" ${i ? "" : "checked"}> ${esc(t.name)} (${t.personen.length} Personen)</label>`).join("")}`,
    knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Übernehmen", wert: true, art: "primaer" }],
  });
  if (!wert) return;
  const quelle = andere.find((t) => t.id === form.quelle.value);
  let neu = 0;
  aendern(() => {
    for (const q of quelle.personen) {
      if (z.tanz.personen.some((p) => p.name === q.name)) continue;
      const p = M.neuePerson(z.tanz, q.name);
      Object.assign(p, { kuerzel: q.kuerzel, farbe: q.farbe, foto: q.foto || null });
      neu++;
    }
    fotosLaden();
  });
  melden(`${neu} Personen übernommen.`);
}

// ---------- Tafel: Musik & Bühne ----------

function musikHtml() {
  const t = z.tanz;
  const bearbeiten = z.modus === "bearbeiten";
  let html = `<div class="abschnitt"><h3>Musik</h3>`;
  html += t.musik ? `<p class="wert">${esc(t.musik.name)} (${M.formatZeit(t.musik.dauer || 0)})</p>` : `<p class="leer">Noch keine Musik. Ohne Musik läuft eine stille Uhr.</p>`;
  if (t.stuecke.length) html += `<ol class="klein-text">${St.plan(t.stuecke).map((s) => `<li>${esc(s.name)} (${M.formatZeit(s.ab)} bis ${M.formatZeit(s.ende)})</li>`).join("")}</ol>`;
  if (bearbeiten) html += `<button type="button" class="knopf" data-aktion="lieder">${t.musik ? "Lieder und Schnitt ändern" : "Musik hinzufügen"}</button>`;
  html += `<p class="klein-text">Abschnitte der Musik (z. B. ein Lied oder die Hebung) legst du links unter „Teile“ an. Unter „Ansehen“ springt man damit direkt hin.</p></div>`;
  return html;
}

// ---------- Teile (links, am Monitor immer sichtbar) ----------
// Ein Teil ist ein benannter Abschnitt der Musik (tanz.sequenzen). Anlegen: „Teil-Anfang“ (A) an der Abspielstelle,
// dann „Teil-Ende“ (E), oder in der Spur der Teile oben in der Zeitleiste ziehen. Klick wählt ihn als Bereich.

function teilFinden(id) {
  if (id === "ganz") return { id: "ganz", name: "Ganzer Tanz", von: 0, bis: dauer() };
  return (z.tanz.sequenzen || []).find((x) => x.id === id) || null;
}

function teileZeigen() {
  const el = $("#teile-spalte");
  if (!el || !z.tanz) return;
  const fokus = document.activeElement && el.contains(document.activeElement) ? document.activeElement : null;
  if (fokus && fokus.matches("input")) return; // beim Tippen des Namens nicht neu aufbauen
  el.innerHTML = teileSpalteHtml();
}

function teileSpalteHtml() {
  const t = z.tanz;
  const bearbeiten = darfBearbeiten();
  const teile = M.sortierteTeile(t);
  let html = `<div class="ts-kopf"><h2>Teile</h2>`;
  if (bearbeiten) {
    html += `<div class="ts-anlegen">
      <button type="button" class="ts-knopf${z.teilAnfang != null ? " an" : ""}" data-aktion="teil-anfang" title="Anfang an der Abspielstelle setzen (Taste A)">Teil-Anfang <kbd>A</kbd></button>
      <button type="button" class="ts-knopf" data-aktion="teil-ende" ${z.teilAnfang == null ? "disabled" : ""} title="Ende an der Abspielstelle setzen und den Teil anlegen (Taste E)">Teil-Ende <kbd>E</kbd></button></div>`;
    if (z.teilAnfang != null) {
      html += `<p class="ts-status an">Anfang bei <b>${M.formatZeit(z.teilAnfang)}</b>. Musik laufen lassen oder in die Zeitleiste klicken, dann „Teil-Ende“.
        <button type="button" class="ts-leise" data-aktion="teil-abbrechen">Abbrechen</button></p>`;
    } else if (!teile.length) {
      html += `<p class="ts-status">Noch keine Teile. „Teil-Anfang“ an der Abspielstelle, Musik laufen lassen, dann „Teil-Ende“. Oder oben in der Zeitleiste mit der Maus ziehen.</p>`;
    }
  }
  html += `</div><ol class="ts-liste">`;
  html += teilZeileHtml(teilFinden("ganz"), false);
  for (const s of teile) html += teilZeileHtml(s, bearbeiten);
  html += `</ol>`;
  return html;
}

function teilZeileHtml(s, bearbeiten) {
  const gewaehlt = z.teilId === s.id;
  const id = esc(s.id);
  let html = `<li class="ts-teil${gewaehlt ? " gewaehlt" : ""}${s.id === "ganz" ? " ganz" : ""}" data-teil="${id}">
    <div class="ts-zeile">
      <button type="button" class="ts-wahl" data-aktion="teil-waehlen" data-id="${id}" aria-current="${gewaehlt}">
        <span class="ts-band">${esc(s.name)}</span><span class="ts-zeit">${M.formatZeit(s.von)} – ${M.formatZeit(s.bis)}</span></button>
      <button type="button" class="ts-spielen" data-aktion="teil-abspielen" data-id="${id}" aria-label="${esc(s.name)} abspielen" title="Abspielen">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l13-7.5z" fill="currentColor"/></svg></button>
    </div>`;
  if (gewaehlt && bearbeiten) {
    const grenze = (teil, name) => `<div class="ts-grenze"><span>${name} <b>${M.formatZeit(s[teil])}</b></span>
      <button type="button" data-aktion="teil-fein" data-id="${id}" data-teil="${teil}" data-d="-0.1" aria-label="${name} 0,1 Sekunden früher">−0,1</button>
      <button type="button" data-aktion="teil-fein" data-id="${id}" data-teil="${teil}" data-d="0.1" aria-label="${name} 0,1 Sekunden später">+0,1</button>
      <button type="button" data-aktion="teil-hier" data-id="${id}" data-teil="${teil}" aria-label="${name} an die Abspielstelle">hier</button></div>`;
    html += `<div class="ts-bearbeiten">
      <input data-feld="teil-name" data-id="${id}" value="${esc(s.name)}" aria-label="Name des Teils" maxlength="40">
      ${grenze("von", "Anfang")}${grenze("bis", "Ende")}
      <button type="button" class="ts-leise gefahr" data-aktion="teil-loeschen" data-id="${id}">Teil löschen</button></div>`;
  }
  return html + `</li>`;
}

// Teil als Bereich wählen und an seinen Anfang springen (Wiederholen an, wie in der Tanzansicht)
function teilWaehlen(s) {
  z.teilId = s.id;
  z.bereich = { von: s.von, bis: s.bis };
  z.schleife = true; z.startAb = null;
  z.bearbeitet = null;
  setzeZeit(s.von);
  ansichtZeigen(s.von);
  teileZeigen(); tafelZeigen(); kopfAktualisieren(); zeichnenAnfordern();
}

// Bereich folgt dem gewählten Teil, wenn sich seine Grenzen ändern
function bereichNachziehen() {
  const s = z.teilId && teilFinden(z.teilId);
  if (s) z.bereich = { von: s.von, bis: s.bis };
}

// Neuer Teil: wählen und den Namen gleich zum Ändern anbieten
function teilAngelegt(s, text) {
  z.teilAnfang = null;
  z.teilId = s.id;
  z.bereich = { von: s.von, bis: s.bis };
  z.schleife = true;
  teileZeigen(); kopfAktualisieren(); zeichnenAnfordern();
  const feld = $(`#teile-spalte [data-feld="teil-name"][data-id="${CSS.escape(s.id)}"]`);
  if (feld) { feld.scrollIntoView({ block: "nearest" }); if (!grobZeiger()) { feld.focus(); feld.select(); } }
  melden(text, 4000);
}

function teilAnlegen(von, bis) {
  if (!darfBearbeiten()) return;
  const a = M.aufZehntel(Math.min(von, bis)), b = M.aufZehntel(Math.max(von, bis));
  if (b - a < 0.5) { melden("Der Teil ist zu kurz. Anfang und Ende müssen mindestens eine halbe Sekunde auseinander liegen."); return; }
  const da = M.teilAnStelle(z.tanz, a, b);
  if (da) { z.teilAnfang = null; teilWaehlen(da); melden(`Diesen Teil gibt es schon: „${da.name}“.`); return; }
  let s = null;
  aendern(() => { s = M.neueSequenz(z.tanz, a, b); }, { tafel: false });
  teilAngelegt(s, `„${s.name}“ angelegt (${M.formatZeit(s.von)} bis ${M.formatZeit(s.bis)}). Tipp gleich einen Namen ein.`);
}

function videosHtml() {
  const t = z.tanz;
  const bearbeiten = z.modus === "bearbeiten";
  let html = `<div class="abschnitt"><h3>Videos</h3>`;
  if (!t.videos.length) {
    html += `<p class="leer">${bearbeiten
      ? "Ein Video (z. B. die Aufnahme einer Probe) läuft stumm neben der Fläche mit, im Takt der Musik. So sieht man, wer sich wohin bewegt."
      : "Zu diesem Tanz gibt es kein Video."}</p>`;
  }
  html += `<ul class="video-liste">${t.videos.map((v) => {
    const temp = !z.videoVorhanden.has(v.id) && z.videoTemp.has(v.id);
    const da = z.videoVorhanden.has(v.id) || temp;
    const lage = v.start >= 0 ? `Videoanfang bei Musik ${M.formatZeit(v.start)}` : `Video beginnt ${M.zahl(M.runde(-v.start, 1))} s vor der Musik`;
    const gezeigt = z.videoId === v.id;
    return `<li class="video-eintrag">
      ${bearbeiten ? `<input data-feld="video-name" data-id="${esc(v.id)}" value="${esc(v.name)}" aria-label="Name des Videos" maxlength="60">` : `<strong>${esc(v.name)}</strong>`}
      <span class="lied-info">${lage}${v.dauer ? `, ${M.formatZeit(v.dauer)} lang` : ""} · ${temp ? "<b>nur bis zum Schließen der App</b>" : da ? "auf diesem Gerät" : "<b>fehlt auf diesem Gerät</b>"}</span>
      <div class="knopfreihe">
        ${da ? `<button type="button" class="knopf klein" data-aktion="video-zeigen" data-id="${esc(v.id)}" aria-pressed="${gezeigt}">${gezeigt ? "Ausblenden" : "Zeigen"}</button>` : ""}
        <label class="knopf klein ${da ? "leise" : "primaer"}">${da ? "Andere Datei" : "Videodatei wählen"}<input type="file" data-video-datei="${esc(v.id)}" accept="video/*,.mp4,.mov,.m4v,.webm" class="datei-feld"></label>
        ${bearbeiten && da ? `<button type="button" class="knopf klein" data-aktion="video-abgleich" data-id="${esc(v.id)}">Abgleichen</button>
        <button type="button" class="knopf leise klein" data-aktion="video-schieben" data-id="${esc(v.id)}" data-schritt="-0.1" aria-label="Video 0,1 Sekunden früher">0,1 s früher</button>
        <button type="button" class="knopf leise klein" data-aktion="video-schieben" data-id="${esc(v.id)}" data-schritt="0.1" aria-label="Video 0,1 Sekunden später">0,1 s später</button>` : ""}
        ${bearbeiten ? `<button type="button" class="knopf leise klein gefahr" data-aktion="video-loeschen" data-id="${esc(v.id)}">Entfernen</button>` : ""}
      </div></li>`;
  }).join("")}</ul>`;
  if (bearbeiten) {
    html += `<label class="knopf">Video hinzufügen<input type="file" id="video-neu" accept="video/*,.mp4,.mov,.m4v,.webm" class="datei-feld"></label>
      <p class="klein-text">Das Video liegt auf diesem Gerät. Beim Sichern und Weitergeben kannst du es mitnehmen.</p>`;
  }
  html += `</div>`;
  return html;
}

// ---------- Tafel: Saal ----------

function saalHtml() {
  const t = z.tanz;
  const b = t.buehne;
  const bearbeiten = z.modus === "bearbeiten";
  let html = `<div class="abschnitt"><h3>Tanzfläche</h3>`;
  if (bearbeiten) {
    html += `<label class="feld">Name des Tanzes<input data-feld="tanz-name" value="${esc(t.name)}" maxlength="80"></label>
      <div class="zwei"><label class="feld">Breite (m)<input type="number" data-feld="breite" value="${esc(b.breite)}" min="3" max="40" step="0.5" inputmode="decimal"></label>
      <label class="feld">Tiefe (m)<input type="number" data-feld="tiefe" value="${esc(b.tiefe)}" min="2" max="30" step="0.5" inputmode="decimal"></label></div>
      <p class="klein-text">Breite von links nach rechts, Tiefe von vorne nach hinten. Vorne ist die Seite gegenüber dem Elferrat.</p>`;
  } else {
    html += `<p class="wert">${M.zahl(b.breite)} m breit, ${M.zahl(b.tiefe)} m tief</p>`;
  }
  html += `</div><div class="abschnitt"><h3>Was ist an den Seiten?</h3>`;
  if (bearbeiten) {
    const eigene = z.vorlagen.filter((v) => v.art === "saal");
    html += `<div class="knopfreihe">${Object.entries(M.VORLAGEN).map(([k, v]) =>
      `<button type="button" class="knopf klein" data-aktion="vorlage" data-vorlage="${k}">${esc(v.name)}</button>`).join("")}
      ${eigene.map((v) => `<button type="button" class="knopf klein" data-aktion="saal-vorlage" data-id="${esc(v.id)}">${esc(v.name)}</button>`).join("")}
      <button type="button" class="knopf klein" data-aktion="saal-als-vorlage">Als Saal-Vorlage speichern</button></div>
      <div class="zwei">${seitenWahl(b, (s) => `data-feld="seite" data-seite="${s}"`)}</div>`;
  } else {
    html += `<p class="wert">${M.SEITEN.map((s) => `${SEITEN_NAME[s]}: ${esc(M.SEITEN_ARTEN[b.seiten[s]])}`).join(", ")}</p>`;
  }
  html += `</div><div class="abschnitt"><h3>Wo wird gewartet?</h3>`;
  if (bearbeiten) {
    html += `<p class="klein-text">Wer gerade nicht tanzt, steht hier. Beim Ändern rücken alle Wartenden in die neuen Bereiche.</p>
      <div class="warte-wahl">${Object.entries(M.WARTEZONEN).map(([k, v]) =>
        `<label class="wahl"><input type="checkbox" data-feld="warten" value="${k}" ${b.warten.includes(k) ? "checked" : ""}> ${esc(v)}</label>`).join("")}</div>`;
  } else {
    html += `<p class="wert">${b.warten.map((w) => esc(M.WARTEZONEN[w])).join(", ")}</p>`;
  }
  html += `</div>`;
  return html;
}

// Schnittplatz (js/lieder.js) aus dem Vorbereiten; danach öffnet der Tanz neu, weil sich alle Stellen verschieben können
async function liederAusVorbereiten() {
  anhalten();
  await jetztSpeichern();
  verlaufStand(); // auch die Lieder dieses Stands aufheben
  const id = z.tanz.id;
  L.oeffnen({ tanz: z.tanz, musik: z.musikBlob, aufheben: verlauf && verlauf.musik, fertig: (aufgehoben) => musikGewechselt(aufgehoben) || tanzOeffnen(id, "bearbeiten").then(() => { z.reiter = "musik"; allesAktualisieren(); melden("Musik übernommen."); }).catch(fehlerZeigen) });
}

// ---------- Datei-Menü ----------

async function dateiMenue() {
  const t = z.tanz;
  const knoepfe = [];
  if (darfBearbeiten()) {
    knoepfe.push({ text: "Als Vorlage speichern …", wert: "vorlage" });
    knoepfe.push({ text: "Als Datei sichern", wert: "sichern" });
    knoepfe.push({ text: "Zum Üben weitergeben", wert: "weitergeben", art: "primaer" });
  }
  knoepfe.push({ text: "Umbenennen", wert: "umbenennen" });
  knoepfe.push({ text: "Tanz löschen", wert: "loeschen", art: "gefahr" });
  knoepfe.push({ text: "Schließen", wert: null });
  const videos = await videosHier(t), inhalt = M.sicherungsInhalt(t, videos.size);
  const { wert, form } = await dialog({
    titel: t.name,
    inhalt: darfBearbeiten()
      ? `<p><strong>Sichern</strong> speichert den Tanz als Datei, z. B. in „Dateien“ oder auf dem Laptop. Die Datei ist deine Sicherung.</p>
         <p class="klein-text">In der Datei: ${esc(inhalt.drin.join(" · "))}.<br>Nicht in der Datei: ${esc(inhalt.nichtDrin.join(" · "))}.</p>
         ${videoHaken(videos)}
         <p><strong>Zum Üben weitergeben</strong> erzeugt eine Datei für die Tänzerinnen und Tänzer. Sie können damit üben, aber nichts ändern.</p>
         <p><strong>Als Vorlage speichern</strong> merkt sich den Saal oder die Personen dieses Tanzes für neue Tänze.</p>`
      : `<p>Diesen Tanz hast du zum Üben bekommen. Ändern kann ihn nur, wer ihn angelegt hat.</p>`,
    knoepfe,
  });
  if (wert === "umbenennen") await tanzUmbenennen();
  if (wert === "vorlage") await vorlageMenue(z.tanz);
  if (wert === "sichern") await sichern(form && form.videos && form.videos.checked ? videos : null);
  if (wert === "weitergeben") await weitergeben();
  if (wert === "loeschen") await tanzLoeschen();
}

// Videos dieses Tanzes, die auf dem Gerät liegen: Map(Id → Blob)
async function videosHier(t) {
  const da = new Map();
  for (const v of t.videos || []) { try { const b = await S.videoLaden(v.id); if (b) da.set(v.id, b); } catch (e) { /* fehlt */ } }
  return da;
}
const videoHaken = (videos) => (videos.size ? `<label class="wahl"><input type="checkbox" name="videos" checked> ${["", "Das Video", "Beide Videos"][videos.size] || `Alle ${videos.size} Videos`} mitnehmen (${mb([...videos.values()].reduce((s, b) => s + b.size, 0))})</label>` : "");

// Datei bauen; mit großen Videos dauert das. Danach darf Safari das Teilen-Fenster nur nach neuem Tippen öffnen.
async function dateiBauen(optionen) {
  const melde = (x) => melden(`Datei wird vorbereitet … ${Math.min(99, Math.round(x * 100))} %`, 600000);
  const datei = await D.tanzZuDatei(z.tanz, z.musikBlob, { ...optionen, fortschritt: melde });
  if (optionen.videos) melden("", 1);
  if (grobZeiger() && navigator.userActivation && !navigator.userActivation.isActive) {
    const { wert } = await dialog({ titel: "Die Datei ist fertig", inhalt: `<p>„${esc(datei.name)}“, ${mb(datei.size)}</p>`, knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Weiter", wert: true, art: "primaer" }] });
    if (!wert) return null;
  }
  return datei;
}

async function sichern(videos = null) {
  await jetztSpeichern();
  const datei = await dateiBauen({ fotos: true, aufstellungsFotos: true, zumUeben: false, videos });
  if (!datei) return;
  const ergebnis = grobZeiger() ? await D.weitergeben(datei) : (D.herunterladen(datei), "geladen");
  if (ergebnis !== "geteilt" && ergebnis !== "geladen") {
    // Das iPhone und iPad melden „abgebrochen“ manchmal auch nach dem Speichern
    const { wert } = await dialog({ titel: "Hat das Sichern geklappt?", inhalt: `<p>Liegt „${esc(datei.name)}“ jetzt z. B. in „Dateien“?</p>`, knoepfe: [{ text: "Nein", wert: false }, { text: "Ja, gesichert", wert: true, art: "primaer" }] });
    if (!wert) return;
  }
  z.tanz.gesichertAm = Date.now();
  await jetztSpeichern();
  kopfAktualisieren();
  melden(ergebnis === "geteilt" ? "Gesichert." : `Gesichert als „${datei.name}“.`);
  api.letzteDatei = datei;
}

async function weitergeben() {
  const mitFotos = z.tanz.personen.some((p) => p.foto);
  const mitAufstellungsFotos = z.tanz.aufstellungen.some((a) => a.foto), videos = await videosHier(z.tanz);
  const { wert, form } = await dialog({
    titel: "Zum Üben weitergeben",
    inhalt: `<p>Die Datei enthält Aufstellungen und Musik. Wer sie öffnet, kann üben, aber nichts ändern.</p>
      ${mitAufstellungsFotos ? `<label class="wahl"><input type="checkbox" name="aufstellungsFotos" checked> Fotos der Aufstellungen mitgeben</label>` : ""}
      ${mitFotos ? `<label class="wahl"><input type="checkbox" name="fotos"> Porträtfotos der Personen mitgeben</label>` : ""}
      ${videoHaken(videos)}
      ${mitFotos || mitAufstellungsFotos || videos.size ? `<p class="klein-text">Fotos und Videos nur, wenn alle Abgebildeten (bei Kindern die Eltern) einverstanden sind.${videos.size ? " Videos verraten oft auch, wo sie aufgenommen wurden." : ""}</p>` : ""}`,
    knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Weitergeben", wert: true, art: "primaer" }],
  });
  if (!wert) return;
  const fotos = !!(form.fotos && form.fotos.checked);
  const aufstellungsFotos = !!(form.aufstellungsFotos && form.aufstellungsFotos.checked);
  await jetztSpeichern();
  const datei = await dateiBauen({ fotos, aufstellungsFotos, zumUeben: true, videos: form.videos && form.videos.checked ? videos : null });
  if (!datei) return;
  api.letzteDatei = datei;
  const ergebnis = await D.weitergeben(datei);
  if (ergebnis === "unklar") melden("Das Teilen ging nicht. Bitte noch einmal versuchen.", 5000);
  else if (ergebnis !== "abgebrochen") melden(ergebnis === "geteilt" ? "Weitergegeben." : "Datei gespeichert. Du kannst sie jetzt verschicken.");
}

// „Datei“ → „Umbenennen“ (Nutzer 22.12.2026, alle Tänze; der Name gilt nur auf diesem Gerät, bis man ihn weitergibt)
async function tanzUmbenennen() {
  const n = await nameAbfragen("Tanz umbenennen", z.tanz.name);
  if (!n || n === z.tanz.name) return;
  const setzen = () => { z.tanz.name = n; document.title = `${n} – ${M.NAME}`; };
  if (darfBearbeiten()) aendern(setzen);
  else { setzen(); await jetztSpeichern(); }
  kopfAktualisieren();
  if (z.reiter === "saal") tafelZeigen();
  melden(`Umbenannt in „${n}“.`);
}

async function tanzLoeschen() {
  const folge = M.loeschFolge(z.tanz);
  const { wert } = await dialog({
    titel: `„${z.tanz.name}“ löschen?`,
    inhalt: "<p>Der Tanz verschwindet von diesem Gerät, samt Musik, Fotos und Videos.</p><p><strong>" + esc(folge.text) + "</strong></p>",
    knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Löschen", wert: true, art: "gefahr" }, ...(folge.sichern ? [{ text: "Erst sichern", wert: "sichern", art: "primaer" }] : [])],
  });
  if (wert === "sichern") return aktionen.sichern();
  if (!wert) return;
  await S.tanzLoeschen(z.tanz.id);
  melden("Tanz gelöscht.");
  zurListe();
}

// ---------- Aktionen (Knöpfe) ----------

function vollbildSetzen(an) {
  z.vollbild = an;
  z.leisteAus = false;
  document.body.classList.remove("leiste-aus");
  const el = document.documentElement;
  try {
    if (an && el.requestFullscreen && !document.fullscreenElement) el.requestFullscreen().catch(() => {});
    if (!an && document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  } catch (e) { /* iPhone: kein Vollbild für Seiten, die Ansicht reicht */ }
  kopfAktualisieren();
  groesseAnpassen();
}
document.addEventListener("fullscreenchange", () => { if (!document.fullscreenElement && z.vollbild) { z.vollbild = false; kopfAktualisieren(); groesseAnpassen(); } });

const aktionen = {
  "zur-liste": zurListe,
  "tanz-oeffnen": (el) => { P.wecken(Number(el.dataset.videos) || 0); return tanzOeffnen(el.dataset.id, el.dataset.modus); },
  "hilfe-zeigen": () => { $("#hilfe").scrollIntoView({ behavior: "smooth", block: "start" }); $("#hilfe summary").focus({ preventScroll: true }); },
  "ios-verstanden": () => { localStorage.setItem("ios-hinweis", "weg"); $("#ios-hinweis").hidden = true; },
  rueckgaengig: () => rueckgaengig(1),
  wiederholen: () => rueckgaengig(-1),
  "datei-menue": dateiMenue,
  sichern: async () => { const v = z.tanz.videos.length ? await videosHier(z.tanz) : null; return sichern(v && v.size ? v : null); },
  spielen: spielenUmschalten,
  vorige: () => nachbarAufstellung(-1),
  naechste: () => nachbarAufstellung(1),
  schleife: () => { z.schleife = !z.schleife; if (z.schleife && !z.bereich) bereichAusZeit(); kopfAktualisieren(); zeichnenAnfordern(); },
  optionen: () => { z.optionenOffen = !z.optionenOffen; kopfAktualisieren(); groesseAnpassen(); },
  "video-zeigen": (el) => {
    const id = el.dataset.id || (z.videoId ? null : (z.tanz.videos.some((v) => v.id === z.letztesVideo) ? z.letztesVideo : z.tanz.videos[0]?.id));
    videoZeigen(el.dataset.id && z.videoId === el.dataset.id ? null : id);
  },
  "video-spiegeln": () => {
    z.videoSpiegeln = !z.videoSpiegeln;
    localStorage.setItem("videoSpiegelnAn", z.videoSpiegeln ? "1" : "0");
    videoAnzeigen(); kopfAktualisieren();
  },
  "video-abgleich": async (el) => {
    if (z.videoId !== el.dataset.id) await videoZeigen(el.dataset.id);
    if (z.videoFehlt) { melden("Erst die Videodatei auf diesem Gerät laden."); return; }
    videoAbgleichStarten();
  },
  "video-gleich": () => {
    const v = aktuellesVideo();
    if (!v) return;
    const start = M.videoStart(z.zeit, video.currentTime || 0, v.tempo);
    aendern(() => { v.start = start; });
    melden(`Abgeglichen: Video ${M.formatZeit(video.currentTime || 0)} gehört zu Musik ${M.formatZeit(z.zeit)}.`, 4000);
    videoAbgleichEnde();
  },
  "video-abgleich-ende": () => videoAbgleichEnde(),
  "video-schieben": (el) => {
    const v = z.tanz.videos.find((x) => x.id === el.dataset.id);
    if (v) aendern(() => { v.start = M.runde(v.start + Number(el.dataset.schritt), 3); });
  },
  "video-loeschen": async (el) => {
    const v = z.tanz.videos.find((x) => x.id === el.dataset.id);
    if (!v) return;
    const { wert } = await dialog({ titel: "Video entfernen?", inhalt: `<p>„${esc(v.name)}“ verschwindet aus diesem Tanz und von diesem Gerät. Die Originaldatei (z. B. in Fotos oder Dateien) bleibt erhalten.</p>`,
      knoepfe: [{ text: "Abbrechen", wert: null }, { text: "Entfernen", wert: true, art: "gefahr" }] });
    if (!wert) return;
    if (z.videoId === v.id) await videoZeigen(null);
    aendern(() => { z.tanz.videos = z.tanz.videos.filter((x) => x.id !== v.id); });
    videosWeg.add(v.id); // die Datei geht erst beim Verlassen, sonst holte „Rückgängig“ nur den Eintrag zurück
    await jetztSpeichern();
    tafelZeigen();
  },
  vollbild: () => vollbildSetzen(!z.vollbild),
  lieder: () => liederAusVorbereiten().catch(fehlerZeigen),
  vorlage: (el) => aendern(() => {
    danebenMelden(M.buehneAendern(z.tanz, (b) => Object.assign(b, M.kopie(M.VORLAGEN[el.dataset.vorlage].buehne))));
  }),
  "zoom-ein": () => zoomen(0.5, z.zeit),
  "zoom-aus": () => zoomen(2, z.zeit),
  hervorheben: (el) => { z.hervor = z.hervor === el.dataset.id ? null : el.dataset.id; tafelZeigen(); zeichnenAnfordern(); },
  "aufstellung-waehlen": (el) => { const a = z.tanz.aufstellungen.find((x) => x.id === el.dataset.id); if (a) zuAufstellung(a); },
  "aufstellung-spielen": (el) => { const a = z.tanz.aufstellungen.find((x) => x.id === el.dataset.id); if (a) zuAufstellung(a, { abspielen: true }); },
  "aufstellung-neu": () => {
    const t = z.tanz;
    let zeit = M.aufZehntel(z.zeit);
    if (t.aufstellungen.some((a) => Math.abs(a.zeit - zeit) < 0.05)) { melden("An dieser Stelle steht schon eine Aufstellung."); return; }
    let neu;
    aendern(() => { neu = M.neueAufstellung(t, zeit); });
    zuAufstellung(neu);
    melden(`${M.aufstellungName(t, neu)} angelegt. Zieh die Personen auf ihre Plätze.`);
  },
  "aufstellung-kopieren": async () => {
    const t = z.tanz, zeit = M.aufZehntel(z.zeit);
    if (t.aufstellungen.some((a) => Math.abs(a.zeit - zeit) < 0.05)) { melden("Hier steht schon eine Aufstellung. Geh in der Musik erst an die Stelle, an der die Kopie stehen soll.", 5000); return; }
    let id = null;
    await dialog({ titel: `Welche Aufstellung bei ${M.formatZeit(zeit)} noch einmal?`, breit: true,
      inhalt: B.aufstellungsWahlHtml(t, false, "data-kopie", M.formatZeit), knoepfe: [{ text: "Abbrechen", wert: null }],
      beimOeffnen: (d) => d.querySelectorAll("[data-kopie]").forEach((k) => k.addEventListener("click", () => { id = k.dataset.id; d.close(); })) });
    const a = z.tanz === t && t.aufstellungen.find((x) => x.id === id);
    if (!a || !darfBearbeiten()) return;
    const name = M.aufstellungName(t, a);
    let neu;
    aendern(() => { neu = M.aufstellungKopieren(t, a, zeit); });
    zuAufstellung(neu);
    melden(`„${name}“ steht jetzt auch bei ${M.formatZeit(zeit)}.`, 4000);
  },
  "aufstellung-loeschen": async () => {
    const a = bearbeitung();
    if (!a) return;
    const { wert } = await dialog({ titel: `${M.aufstellungName(z.tanz, a)} löschen?`, inhalt: "<p>Plätze, Wege und Notizen dieser Aufstellung gehen verloren.</p>",
      knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Löschen", wert: true, art: "gefahr" }] });
    if (wert) aendern(() => { z.tanz.aufstellungen = z.tanz.aufstellungen.filter((x) => x !== a); z.bearbeitet = null; z.auswahl.clear(); });
  },
  "aufstellung-schieben": (el) => {
    const a = bearbeitung();
    if (!a) return;
    const neu = M.klemme(M.runde(a.zeit + Number(el.dataset.schritt), 3), 0, dauer());
    if (z.tanz.aufstellungen.some((x) => x !== a && Math.abs(x.zeit - neu) < 0.05)) { melden("Dort steht schon eine Aufstellung."); return; }
    aendern(() => { a.zeit = neu; });
    setzeZeit(a.zeit);
    tafelZeigen();
  },
  "zur-seite": () => {
    const a = bearbeitung();
    if (!a) return;
    aendern(() => {
      let i = 0;
      for (const id of z.auswahl) {
        const idx = z.tanz.personen.findIndex((p) => p.id === id);
        // freien Platz neben der Bühne suchen
        let pl, n = idx;
        do { pl = M.seitenPlatz(z.tanz, n); n += z.tanz.personen.length; i++; }
        while (Object.entries(a.plaetze).some(([pid, q]) => pid !== id && Math.hypot(q.x - pl.x, q.y - pl.y) < 0.3) && i < 200);
        delete a.plaetze[id].tanzt;
        Object.assign(a.plaetze[id], { x: pl.x, y: pl.y, r: pl.r, wege: [] });
      }
    });
  },
  "person-neu": async () => {
    const { wert, form } = await dialog({ titel: "Person hinzufügen",
      inhalt: `<label class="feld">Name<input name="name" required maxlength="60" autocomplete="off" placeholder="Vorname oder Spitzname"></label>
        <p class="klein-text">Neue Personen warten neben der Bühne. Du kannst gleich mehrere anlegen: einen Namen pro Zeile.</p>
        <label class="feld">Weitere Namen (optional)<textarea name="mehr" rows="3"></textarea></label>`,
      knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Hinzufügen", wert: true, art: "primaer" }] });
    if (!wert) return;
    const namen = [form.name.value, ...form.mehr.value.split("\n")].map((s) => s.trim()).filter(Boolean);
    aendern(() => { for (const n of namen) M.neuePerson(z.tanz, n); });
    melden(namen.length === 1 ? `${namen[0]} hinzugefügt.` : `${namen.length} Personen hinzugefügt.`);
  },
  "person-bearbeiten": (el) => personBearbeiten(el.dataset.id),
  "personen-uebernehmen": personenUebernehmen,
  "gruppe-bearbeiten": (el) => gruppeBearbeiten(el.dataset.id),
  "foto-markieren": () => { const a = bearbeitung(); if (a) fotoAnsichtOeffnen(a.id); },
  "foto-fertig": () => fotoAnsichtSchliessen(),
  "foto-abbrechen": async () => {
    const a = fotoAufstellung(), fe = z.fotoEdit;
    if (!a || !fe || !fe.neu) return;
    if (Object.keys(a.foto.marken).length) {
      const { wert } = await dialog({ titel: "Neue Aufstellung verwerfen?", inhalt: "<p>Das Foto und die angetippten Köpfe werden nicht behalten. Das Bild in deiner Fotos-App bleibt.</p>",
        knoepfe: [{ text: "Weiter antippen", wert: false }, { text: "Verwerfen", wert: true, art: "gefahr" }] });
      if (!wert || z.fotoEdit !== fe) return;
    }
    aendern(() => { z.tanz.aufstellungen = z.tanz.aufstellungen.filter((x) => x.id !== a.id); z.bearbeitet = null; }, { tafel: false });
    melden("Nichts angelegt.");
    if (z.fotoEdit) fotoAnsichtSchliessen();
  },
  "neu-laden": () => location.reload(),
  "foto-entfernen": async () => {
    const a = bearbeitung();
    if (!a) return;
    const { wert } = await dialog({ titel: "Foto entfernen?", inhalt: "<p>Das Foto und die Markierungen dieser Aufstellung werden gelöscht.</p>",
      knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Entfernen", wert: true, art: "gefahr" }] });
    if (wert) aendern(() => { a.foto = null; });
  },
  "foto-loeschen": async () => {
    const a = fotoAufstellung();
    if (!a || !a.foto) return;
    const { wert } = await dialog({ titel: "Foto löschen?", inhalt: `<p>Das Foto von ${esc(M.aufstellungName(z.tanz, a))} und die Köpfe darin werden gelöscht.</p>`,
      knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Löschen", wert: true, art: "gefahr" }] });
    if (!wert) return;
    aendern(() => { a.foto = null; }, { tafel: false });
    melden("Foto gelöscht.");
    fotoAnsichtZeigen(); // schließt die Seite (ohne Foto gibt es nichts zu markieren)
  },
  "foto-zoom-weg": () => { fotoZoomSetzen(1, 0, 0); fotoAnsichtZeigen(); },
  "ecken-neu": () => { if (z.fotoEdit) { Object.assign(z.fotoEdit, { schritt: "ecken", ecken: [] }); fotoAnsichtZeigen(); } },
  "ecken-ueberspringen": () => { if (z.fotoEdit) { z.fotoEdit.schritt = "personen"; fotoAnsichtZeigen(); } },
  "marke-person": (el) => { if (z.fotoEdit) { z.fotoEdit.person = el.dataset.id; fotoAnsichtZeigen(); } },
  "marke-entfernen": () => {
    const a = fotoAufstellung(), id = z.fotoEdit && z.fotoEdit.person;
    if (a && a.foto && id) aendern(() => { delete a.foto.marken[id]; }, { tafel: false });
  },
  "vorlagen-sichern": () => vorlagenSichern(),
  "vorlage-umbenennen": async (el) => {
    const v = z.vorlagen.find((x) => x.id === el.dataset.id);
    if (!v) return;
    const name = await nameAbfragen("Vorlage umbenennen", v.name);
    if (!name) return;
    await vorlageAblegen({ ...v, name }, { fragen: true });
    vorlagenZeigen();
  },
  "vorlage-loeschen": async (el) => {
    const v = z.vorlagen.find((x) => x.id === el.dataset.id);
    if (!v) return;
    const { wert } = await dialog({ titel: `„${v.name}“ löschen?`, inhalt: "<p>Tänze, die mit dieser Vorlage angelegt wurden, bleiben unverändert.</p>",
      knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Löschen", wert: true, art: "gefahr" }] });
    if (!wert) return;
    await S.vorlageLoeschen(v.id);
    await vorlagenLaden();
    vorlagenZeigen();
  },
  "saal-vorlage": (el) => {
    const v = z.vorlagen.find((x) => x.id === el.dataset.id);
    if (v) { let daneben = []; aendern(() => { daneben = M.saalAnwenden(z.tanz, v); }); melden(`Saal „${v.name}“ übernommen.`); danebenMelden(daneben); }
  },
  "saal-als-vorlage": () => saalAlsVorlage(z.tanz),
  "saal-bearbeiten": (el) => saalBearbeiten(el.dataset.id),
  "als-gruppe": () => alsGruppe(z.tanz),
  "aus-gruppe": async () => {
    const w = await ausGruppeWaehlen(z.tanz);
    if (!w) return;
    let neu = 0;
    aendern(() => { neu = M.personenAusGruppe(z.tanz, w.g, w.namen); fotosLaden(); });
    gruppeMelden(neu);
  },
  "teil-anfang": () => {
    if (!darfBearbeiten()) return;
    z.teilAnfang = M.aufZehntel(z.zeit);
    teileZeigen(); zeichnenAnfordern();
    melden(`Teil-Anfang bei ${M.formatZeit(z.teilAnfang)}. Jetzt Musik laufen lassen oder in die Zeitleiste klicken, dann „Teil-Ende“ (E).`, 4000);
  },
  "teil-ende": () => {
    if (!darfBearbeiten()) return;
    if (z.teilAnfang == null) { melden("Erst den Anfang setzen: „Teil-Anfang“ (Taste A)."); return; }
    teilAnlegen(z.teilAnfang, z.zeit);
  },
  "teil-abbrechen": () => { z.teilAnfang = null; teileZeigen(); zeichnenAnfordern(); },
  "teil-waehlen": (el) => { const s = teilFinden(el.dataset.id); if (s) teilWaehlen(s); },
  "teil-ab-aufstellung": () => {
    const a = bearbeitung();
    if (!a) return;
    let erg = null;
    aendern(() => { erg = M.teilAbAufstellung(z.tanz, a); });
    if (!erg.neu) { melden(`Diesen Teil gibt es schon: „${erg.teil.name}“.`); return; }
    teilAngelegt(erg.teil, `Teil „${erg.teil.name}“ angelegt (${M.formatZeit(erg.teil.von)} bis ${M.formatZeit(erg.teil.bis)}). Er steht links unter „Teile“.`);
  },
  "teil-fein": (el) => {
    const s = (z.tanz.sequenzen || []).find((x) => x.id === el.dataset.id);
    if (s) aendern(() => { teilGrenze(s, el.dataset.teil, s[el.dataset.teil] + Number(el.dataset.d)); bereichNachziehen(); });
  },
  "teil-hier": (el) => {
    const s = (z.tanz.sequenzen || []).find((x) => x.id === el.dataset.id);
    if (s) aendern(() => { teilGrenze(s, el.dataset.teil, M.aufZehntel(z.zeit)); bereichNachziehen(); });
  },
  "teil-abspielen": (el) => {
    const s = teilFinden(el.dataset.id);
    if (!s) return;
    teilWaehlen(s);
    if (!z.spielt) spielen();
  },
  "teil-loeschen": async (el) => {
    const s = (z.tanz.sequenzen || []).find((x) => x.id === el.dataset.id);
    if (!s) return;
    const { wert } = await dialog({ titel: "Teil löschen?", inhalt: `<p>Der Teil „${esc(s.name)}“ (${M.formatZeit(s.von)} bis ${M.formatZeit(s.bis)}) wird gelöscht. Musik und Aufstellungen bleiben.</p>`,
      knoepfe: [{ text: "Abbrechen", wert: false }, { text: "Löschen", wert: true, art: "gefahr" }] });
    if (!wert) return;
    if (z.teilId === s.id) { z.teilId = null; z.bereich = null; }
    aendern(() => { z.tanz.sequenzen = z.tanz.sequenzen.filter((x) => x.id !== s.id); });
  },
};

// Anfang oder Ende eines Teils setzen: auf 0,1 s, innerhalb der Musik, mindestens 1 s lang
const teilGrenze = (s, teil, wert) => M.teilGrenzeSetzen(s, teil, wert, dauer());

function bereichAusZeit() {
  const lage = M.aufstellungBei(z.tanz, z.zeit);
  const a = lage.ziel && !lage.steht ? lage.ziel : lage.steht;
  if (a) z.bereich = M.bereichFuerAufstellung(z.tanz, a, z.vorlauf);
}

// Fläche kleiner gemacht: sagen, wer jetzt daneben steht. Die Plätze bleiben, beim Vergrößern passt alles wieder.
function danebenMelden(ids) {
  if (!ids.length) return;
  const namen = z.tanz.personen.filter((p) => ids.includes(p.id)).map((p) => p.name.trim().split(/\s+/)[0]);
  melden(`${namen.slice(0, 3).join(", ")}${namen.length > 3 ? ` und ${namen.length - 3} weitere` : ""}: ${namen.length === 1 ? "steht" : "stehen"} jetzt teils neben der Tanzfläche. Die Plätze sind nicht verändert.`, 8000);
}

// Felder in der Tafel (Änderung erst beim Verlassen bzw. Enter)
// Maß der Tanzfläche; geht es nicht, sagen, was geht, und das bisherige wieder zeigen
function massAendern(el, feld, name, min, max) {
  const wert = Number(el.value), bisher = z.tanz.buehne[feld];
  if (wert >= min && wert <= max) { aendern(() => danebenMelden(M.buehneAendern(z.tanz, (b) => { b[feld] = wert; }))); return; }
  el.value = bisher;
  melden(`Die ${name} kann ${min} bis ${max} m sein. Es bleibt bei ${M.zahl(bisher)} m.`, 5000);
}

const felder = {
  "platz-notiz": (el) => { const a = bearbeitung(); const id = [...z.auswahl][0]; if (a && id) aendern(() => { a.plaetze[id].notiz = el.value; }, { tafel: false }); },
  "aufstellung-name": (el) => { const a = bearbeitung(); if (a) aendern(() => { a.name = el.value.trim(); }); },
  "aufstellung-notiz": (el) => { const a = bearbeitung(); if (a) aendern(() => { a.notiz = el.value; }, { tafel: false }); },
  uebergang: (el) => {
    const a = bearbeitung();
    if (!a) return;
    const text = String(el.value).trim().replace(",", "."), n = M.runde(Number(text), 1);
    if (text !== "" && n >= 0 && n <= 30) { aendern(() => { a.uebergangSek = n; }); return; }
    // Ungültig: alten Wert zeigen, damit nicht der Eindruck entsteht, die Eingabe gelte
    el.value = String(a.uebergangSek).replace(".", ",");
    melden("Übergang: 0 bis 30 Sekunden, z. B. 2,5.");
  },
  "video-name": (el) => { const v = z.tanz.videos.find((x) => x.id === el.dataset.id); const n = el.value.trim(); if (v && n) aendern(() => { v.name = n; }); },
  "teil-name": (el) => {
    const s = (z.tanz.sequenzen || []).find((x) => x.id === el.dataset.id), n = el.value.trim();
    if (s && n && n !== s.name) aendern(() => { s.name = n; });
    else if (s && !n) el.value = s.name;
  },
  "tanz-name": (el) => { const n = el.value.trim(); if (n) aendern(() => { z.tanz.name = n; document.title = `${n} – ${M.NAME}`; }); },
  breite: (el) => massAendern(el, "breite", "Breite", 3, 40),
  tiefe: (el) => massAendern(el, "tiefe", "Tiefe", 2, 30),
  seite: (el) => aendern(() => { z.tanz.buehne.seiten[el.dataset.seite] = el.value; }),
  warten: () => {
    const gewaehlt = $$("[data-feld=warten]").filter((x) => x.checked).map((x) => x.value);
    if (!gewaehlt.length) { melden("Mindestens ein Wartebereich muss bleiben."); tafelZeigen(); return; }
    aendern(() => { M.buehneAendern(z.tanz, (b) => { b.warten = gewaehlt; }); });
  },
};

// ---------- Bühne: Zeiger ----------

let zug = null; // laufende Geste auf der Bühne

function zeigerPunkt(e) {
  const r = buehne.getBoundingClientRect();
  return { px: e.clientX - r.left, py: e.clientY - r.top };
}

function raster(v, aus) {
  return aus ? M.runde(v, 2) : Math.round(v * 4) / 4;
}

buehne.addEventListener("pointerdown", (e) => {
  if (!z.tanz || !z.ab) return;
  const { px, py } = zeigerPunkt(e);
  const a = bearbeitung();
  const getroffen = B.personBei(z.tanz, z.ab, z.stellung || {}, px, py, e.pointerType === "touch" ? 26 : 16, z.auswahl);
  if (z.modus !== "bearbeiten" || !a) {
    if (getroffen && z.modus !== "bearbeiten") {
      z.hervor = z.hervor === getroffen ? null : getroffen;
      tafelZeigen();
      zeichnenAnfordern();
    } else if (getroffen && z.modus === "bearbeiten" && !z.spielt) {
      melden("Wähle eine Aufstellung, um Plätze zu ändern.");
    } else if (!getroffen && z.vollbild) {
      // Vollbild: Tippen auf eine freie Stelle blendet Zählleiste und Abspielen aus und wieder ein
      z.leisteAus = !z.leisteAus;
      document.body.classList.toggle("leiste-aus", z.leisteAus);
      groesseAnpassen();
    }
    return;
  }
  buehne.setPointerCapture(e.pointerId);
  if (getroffen) {
    const umschalten = e.shiftKey || e.metaKey || e.ctrlKey || z.mehrfach;
    if (umschalten) {
      if (z.auswahl.has(getroffen)) z.auswahl.delete(getroffen); else z.auswahl.add(getroffen);
    } else if (!z.auswahl.has(getroffen)) {
      z.auswahl = new Set([getroffen]);
    }
    const startPlaetze = {};
    for (const id of z.auswahl) if (a.plaetze[id]) startPlaetze[id] = { x: a.plaetze[id].x, y: a.plaetze[id].y };
    zug = { art: "personen", a, start: { px, py }, startM: z.ab.zuMeter(px, py), startPlaetze, bewegt: false, getroffen, umschalten };
    tafelZeigen();
  } else {
    zug = { art: "gummiband", start: { px, py }, bewegt: false, vorher: new Set(e.shiftKey ? z.auswahl : []) };
  }
  zeichnenAnfordern();
});

buehne.addEventListener("pointermove", (e) => {
  if (!zug) return;
  const { px, py } = zeigerPunkt(e);
  if (!zug.bewegt && Math.hypot(px - zug.start.px, py - zug.start.py) < 4) return;
  if (!zug.bewegt && zug.art !== "gummiband") vorAenderung();
  zug.bewegt = true;
  const m = z.ab.zuMeter(px, py);
  if (zug.art === "personen") {
    const dx = m.x - zug.startM.x, dy = m.y - zug.startM.y;
    for (const [id, s] of Object.entries(zug.startPlaetze)) {
      const g = M.begrenzen(z.tanz, raster(s.x + dx, e.altKey), raster(s.y + dy, e.altKey));
      delete zug.a.plaetze[id].tanzt; // von Hand gesetzt: Jetzt zählt wieder, wo jemand steht
      zug.a.plaetze[id].x = M.runde(g.x);
      zug.a.plaetze[id].y = M.runde(g.y);
    }
  } else if (zug.art === "gummiband") {
    z.gummiband = { x0: zug.start.px, y0: zug.start.py, x1: px, y1: py };
    const a = bearbeitung();
    const neu = new Set(zug.vorher);
    for (const p of z.tanz.personen) {
      const pl = a && a.plaetze[p.id];
      if (!pl) continue;
      const q = z.ab.zuPx(pl.x, pl.y);
      if (q.px >= Math.min(px, zug.start.px) && q.px <= Math.max(px, zug.start.px) && q.py >= Math.min(py, zug.start.py) && q.py <= Math.max(py, zug.start.py)) neu.add(p.id);
    }
    z.auswahl = neu;
  }
  zeichnenAnfordern();
});

function zugEnde() {
  if (!zug) return;
  const g = zug;
  zug = null;
  z.gummiband = null;
  if (g.art === "gummiband") {
    if (!g.bewegt) z.auswahl.clear();
    tafelZeigen();
  } else if (g.bewegt) {
    nachAenderung();
  } else if (g.art === "personen" && !g.umschalten && z.auswahl.size > 1) {
    z.auswahl = new Set([g.getroffen]);
    tafelZeigen();
  }
  zeichnenAnfordern();
}
buehne.addEventListener("pointerup", zugEnde);
buehne.addEventListener("pointercancel", zugEnde);

// ---------- Foto: Personen antippen ----------

function fotoPunkt(e) {
  const r = $("#foto-rahmen").getBoundingClientRect();
  return { u: M.runde(M.klemme((e.clientX - r.left) / r.width, 0, 1), 4), v: M.runde(M.klemme((e.clientY - r.top) / r.height, 0, 1), 4), px: e.clientX, py: e.clientY };
}

// Ein Finger: Kopf antippen (setzt immer die Person, die dran ist) oder Kopf bis zu den Füßen ziehen.
// Zwei Finger: zoomen und verschieben; ein angefangenes Antippen wird dann verworfen.
const fotoFeld = $("#foto-feld");

function pinchStart() {
  const [p1, p2] = [...fotoZoom.zeiger.values()];
  const m = fotoFeldPunkt((p1.x + p2.x) / 2, (p1.y + p2.y) / 2), Z = fotoZoom;
  return { d: Math.hypot(p1.x - p2.x, p1.y - p2.y) || 1, s: Z.s, u: (m.x - Z.x) / (Z.b * Z.s), v: (m.y - Z.y) / (Z.h * Z.s) };
}

function eckeSetzen(q) {
  const a = fotoAufstellung(), fe = z.fotoEdit;
  if (!a || !a.foto || !fe) return;
  fe.ecken.push({ u: q.u, v: q.v });
  if (fe.ecken.length === 4) {
    const ecken = fe.ecken;
    fe.ecken = [];
    if (M.punkteUngeeignet(ecken.map((p) => [p.u, p.v]))) { melden("Drei Ecken liegen fast auf einer Linie. Bitte noch einmal, der Reihe nach.", 5000); fotoAnsichtZeigen(); return; }
    fe.schritt = "personen";
    aendern(() => { a.foto.boden = { bild: ecken }; M.plaetzeAusFoto(z.tanz, a); }, { tafel: false });
    fe.person = M.naechsteOhneMarke(z.tanz, a, null, true) || fe.person;
    melden("Tanzfläche eingemessen. Das Raster sollte auf dem Boden liegen. Jetzt je Person vom Kopf zu den Füßen ziehen.", 5000);
  }
  fotoAnsichtZeigen();
}

// Sind alle markiert, wählt der Tipp auf einen anderen Kreis diese Person (Nutzer 24.12.2026). Vorher setzt jedes Tippen
// die Person, die dran ist, auch wenn dort schon ein Kreis liegt.
function fremderKreis(a, q) {
  if (M.naechsteOhneMarke(z.tanz, a, null, !!a.foto.boden)) return null;
  let id = null, nah = Infinity;
  for (const el of $$("#foto-marken [data-marke]")) {
    const r = el.getBoundingClientRect(), d = Math.hypot(r.left + r.width / 2 - q.px, r.top + r.height / 2 - q.py);
    if (d <= Math.max(22, r.width / 2) && d < nah) { nah = d; id = el.dataset.marke; }
  }
  return id && id !== z.fotoEdit.person ? id : null;
}

fotoFeld.addEventListener("pointerdown", (e) => {
  const a = fotoAufstellung(), fe = z.fotoEdit, Z = fotoZoom;
  if (!a || !a.foto || !fe || e.target.closest("#foto-zoom-weg")) return;
  e.preventDefault();
  Z.zeiger.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { fotoFeld.setPointerCapture(e.pointerId); } catch (err) { /* Zeiger schon weg */ }
  if (Z.zeiger.size >= 2) {
    fe.zug = null; fe.tipp = null; fe.wahl = null;
    Z.pinch = pinchStart();
    fotoAnsichtZeigen();
    return;
  }
  if (Z.pinch || !e.target.closest("#foto-rahmen")) return; // letzter Finger vom Zoomen oder neben dem Foto
  const q = fotoPunkt(e);
  if (fe.schritt === "ecken") { fe.tipp = q; return; } // Ecke erst beim Loslassen (könnte noch ein Zoom werden)
  if (!fe.person) return;
  fe.wahl = fremderKreis(a, q);
  if (fe.wahl) return; // gewählt wird erst beim Loslassen (könnte noch ein Zoom werden)
  fe.zug = { pid: fe.person, u: q.u, v: q.v, fu: q.u, fv: q.v, px: q.px, py: q.py, bewegt: false };
  fotoAnsichtZeigen();
});

fotoFeld.addEventListener("pointermove", (e) => {
  const Z = fotoZoom;
  if (!Z.zeiger.has(e.pointerId)) return;
  Z.zeiger.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (Z.pinch) {
    if (Z.zeiger.size < 2) return;
    const [p1, p2] = [...Z.zeiger.values()], P = Z.pinch;
    const m = fotoFeldPunkt((p1.x + p2.x) / 2, (p1.y + p2.y) / 2);
    const s = M.klemme(P.s * Math.hypot(p1.x - p2.x, p1.y - p2.y) / P.d, 1, 8);
    fotoZoomSetzen(s, m.x - P.u * Z.b * s, m.y - P.v * Z.h * s);
    return;
  }
  const zug = z.fotoEdit && z.fotoEdit.zug;
  if (!zug) return;
  const q = fotoPunkt(e);
  zug.fu = q.u; zug.fv = q.v;
  if (Math.hypot(q.px - zug.px, q.py - zug.py) > 10) zug.bewegt = true;
  fotoAnsichtZeigen();
});

function fotoZeigerLos(e, abbrechen) {
  const Z = fotoZoom;
  if (!Z.zeiger.delete(e.pointerId)) return;
  if (Z.pinch) {
    if (!Z.zeiger.size) { Z.pinch = null; if (z.fotoEdit) fotoAnsichtZeigen(); }
    else if (Z.zeiger.size >= 2) Z.pinch = pinchStart();
    return;
  }
  const fe = z.fotoEdit;
  if (fe && fe.tipp) { const q = fe.tipp; fe.tipp = null; if (!abbrechen) eckeSetzen(q); return; }
  if (fe && fe.wahl) { if (!abbrechen) fe.person = fe.wahl; fe.wahl = null; fotoAnsichtZeigen(); return; }
  fotoZugEnde(abbrechen);
}

function fotoZugEnde(abbrechen) {
  const fe = z.fotoEdit, zug = fe && fe.zug, a = fotoAufstellung();
  if (!zug) return;
  fe.zug = null;
  if (abbrechen || !a) { fotoAnsichtZeigen(); return; }
  const marke = zug.bewegt ? { u: zug.u, v: zug.v, fu: zug.fu, fv: zug.fv } : { u: zug.u, v: zug.v };
  aendern(() => { a.foto.marken[zug.pid] = marke; M.plaetzeAusFoto(z.tanz, a); }, { tafel: false });
  // Kopf genügt: weiter mit der nächsten Person (mit Plan aus dem Foto: der nächsten ohne Füße)
  fe.person = M.naechsteOhneMarke(z.tanz, a, zug.pid, !!a.foto.boden) || zug.pid;
  fotoAnsichtZeigen();
}
fotoFeld.addEventListener("pointerup", (e) => fotoZeigerLos(e, false));
fotoFeld.addEventListener("pointercancel", (e) => fotoZeigerLos(e, true));

// Am Rechner: Strg + Mausrad (bzw. Zwei-Finger-Zoom auf dem Trackpad) vergrößert, sonst verschiebt das Rad
fotoFeld.addEventListener("wheel", (e) => {
  if (!z.fotoEdit || !fotoZoom.feld) return;
  e.preventDefault();
  const Z = fotoZoom, m = fotoFeldPunkt(e.clientX, e.clientY), war = Z.s;
  if (e.ctrlKey || e.metaKey) fotoZoomUm(m.x, m.y, Z.s * Math.exp(-e.deltaY * 0.01));
  else fotoZoomSetzen(Z.s, Z.x - e.deltaX, Z.y - e.deltaY);
  if ((war < 1.02) !== (Z.s < 1.02)) fotoAnsichtZeigen();
}, { passive: false });
new ResizeObserver(() => fotoEinpassen($("#foto-feld"), $("#foto-rahmen"), $("#foto-bild"))).observe($("#foto-feld"));

// ---------- Zeitleiste: Zeiger ----------

let zlZug = null;

// Was unter dem Zeiger liegt: Rand eines Teils (ziehen), leere Spur der Teile (neuen Teil ziehen), Teil (wählen),
// Aufstellungsmarke (ziehen/wählen) oder nichts (Ansicht schieben, Tippen spult)
function zlTreffer(px, py) {
  const h = zeitleiste.clientHeight;
  const teileAendern = z.modus === "bearbeiten" && darfBearbeiten();
  const inSpur = Z.inTeilSpur(z.tanz, py, h);
  const treffer = inSpur ? Z.teilBei(z.tanz, z.zl, px, py, h) : null;
  const marke = inSpur ? null : Z.markeBei(z.tanz, z.zl, px, py, h);
  let art = "schieben";
  if (treffer && treffer.rand && teileAendern) art = "rand";
  else if (inSpur && !treffer && teileAendern) art = "neu";
  else if (marke && z.modus === "bearbeiten" && darfBearbeiten() && !z.spielt) art = "marke";
  return { art, marke, teil: treffer ? treffer.s : null, rand: treffer ? treffer.rand : null };
}

zeitleiste.addEventListener("pointerdown", (e) => {
  if (!z.tanz || !z.zl) return;
  const r = zeitleiste.getBoundingClientRect();
  const px = e.clientX - r.left, py = e.clientY - r.top;
  zeitleiste.setPointerCapture(e.pointerId);
  zlZug = { px, py, startVon: z.ansicht.von, startBis: z.ansicht.bis, bewegt: false, neu: null, ...zlTreffer(px, py) };
});

zeitleiste.addEventListener("pointermove", (e) => {
  const r = zeitleiste.getBoundingClientRect();
  const px = e.clientX - r.left;
  if (!zlZug) {
    // Maus: zeigen, was ein Klick hier tut
    if (e.pointerType === "mouse" && z.tanz && z.zl) {
      const { art, teil } = zlTreffer(px, e.clientY - r.top);
      zeitleiste.style.cursor = art === "rand" ? "ew-resize" : art === "neu" ? "crosshair" : art === "marke" ? "grab" : teil ? "pointer" : "";
    }
    return;
  }
  if (!zlZug.bewegt && Math.abs(px - zlZug.px) < 5) return;
  const t = M.klemme(z.zl.zuZeit(px), 0, dauer());
  if (zlZug.art === "marke") {
    if (!zlZug.bewegt) vorAenderung();
    zlZug.bewegt = true;
    zlZug.marke.zeit = M.aufZehntel(t);
    z.bearbeitet = zlZug.marke.id;
    setzeZeit(zlZug.marke.zeit);
  } else if (zlZug.art === "rand") {
    if (!zlZug.bewegt) vorAenderung();
    zlZug.bewegt = true;
    teilGrenze(zlZug.teil, zlZug.rand, M.aufZehntel(t));
    if (z.teilId === zlZug.teil.id) bereichNachziehen();
  } else if (zlZug.art === "neu") {
    zlZug.bewegt = true;
    zlZug.neu = { von: M.klemme(z.zl.zuZeit(zlZug.px), 0, dauer()), bis: t };
  } else {
    zlZug.bewegt = true;
    const spanne = zlZug.startBis - zlZug.startVon;
    const zeitJePx = spanne / zeitleiste.clientWidth;
    const von = M.klemme(zlZug.startVon - (px - zlZug.px) * zeitJePx, 0, Math.max(0, dauer() - spanne));
    z.ansicht = { von, bis: von + spanne, folgen: false };
  }
  zeichnenAnfordern();
});

function zlEnde(e) {
  if (!zlZug) return;
  const g = zlZug;
  zlZug = null;
  if (g.bewegt) {
    if (g.art === "marke" || g.art === "rand") nachAenderung({ tafel: g.art === "marke" });
    if (g.art === "neu") teilAnlegen(g.neu.von, g.neu.bis);
    zeichnenAnfordern();
    return;
  }
  // Tippen: Teil wählen, zu einer Marke springen oder an die Stelle spulen
  if (g.teil) { teilWaehlen(g.teil); return; }
  if (g.marke) { zuAufstellung(g.marke); return; }
  const t = z.zl.zuZeit(g.px);
  setzeZeit(t);
  z.bearbeitet = null;
  z.startAb = null;
  // Außerhalb des gewählten Teils: Teil abwählen, Schleife wie bisher über die Aufstellung
  if (z.teilId && z.bereich && (t < z.bereich.von || t > z.bereich.bis)) { z.teilId = null; z.bereich = null; }
  if (z.schleife && !z.teilId) bereichAusZeit();
  z.ansicht.folgen = true;
  tafelZeigen();
  void e;
}
zeitleiste.addEventListener("pointerup", zlEnde);
zeitleiste.addEventListener("pointercancel", () => { zlZug = null; zeichnenAnfordern(); });
zeitleiste.addEventListener("pointerleave", () => { if (!zlZug) zeitleiste.style.cursor = ""; });

zeitleiste.addEventListener("wheel", (e) => {
  if (!z.zl) return;
  e.preventDefault();
  const r = zeitleiste.getBoundingClientRect();
  if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) > Math.abs(e.deltaX) * 1.5) {
    zoomen(e.deltaY > 0 ? 1.25 : 0.8, z.zl.zuZeit(e.clientX - r.left));
  } else {
    const spanne = z.ansicht.bis - z.ansicht.von;
    const von = M.klemme(z.ansicht.von + (e.deltaX / zeitleiste.clientWidth) * spanne, 0, Math.max(0, dauer() - spanne));
    z.ansicht = { von, bis: von + spanne, folgen: false };
  }
  zeichnenAnfordern();
}, { passive: false });

function zoomen(faktor, um) {
  const d = dauer();
  const spanne = M.klemme((z.ansicht.bis - z.ansicht.von) * faktor, 4, d);
  const anteil = (um - z.ansicht.von) / (z.ansicht.bis - z.ansicht.von || 1);
  const von = M.klemme(um - anteil * spanne, 0, Math.max(0, d - spanne));
  z.ansicht = { von, bis: von + spanne, folgen: z.ansicht.folgen };
  zeichnenAnfordern();
}

// ---------- Ereignisse ----------

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-aktion]");
  if (el && aktionen[el.dataset.aktion] && !el.disabled) {
    e.preventDefault();
    Promise.resolve(aktionen[el.dataset.aktion](el)).catch(fehlerZeigen);
    return;
  }
  // „Ansehen“ im Kopf des Vorbereitens: speichern und in die Tanzansicht wechseln
  if (e.target.closest('#modus button[data-modus="ansicht"]') && z.tanz) {
    const id = z.tanz.id;
    nachVideoLesen().then(jetztSpeichern).then(() => { tanzSchliessen(); return tanzOeffnen(id, "ansicht"); }).catch(fehlerZeigen);
    return;
  }
  const reiter = e.target.closest("[data-reiter]");
  if (reiter) { z.reiter = reiter.dataset.reiter; tafelZeigen(); }
});

document.addEventListener("change", (e) => {
  const el = e.target;
  if (el.id === "tanz-oeffnen" || el.id === "vorlagen-laden") { dateiOeffnen(el.files[0]).catch(fehlerZeigen); el.value = ""; return; }
  if (el.id === "video-neu") { videoHinzufuegen(el.files[0]).catch(fehlerZeigen); el.value = ""; return; }
  if (el.dataset.aufstellungFoto) { aufstellungsFotoWaehlen(el.dataset.aufstellungFoto, el.files[0]).catch(fehlerZeigen); el.value = ""; return; }
  if (el.dataset.videoDatei) { videoDateiZuordnen(el.dataset.videoDatei, el.files[0]).catch(fehlerZeigen); el.value = ""; return; }
  if (el.id === "video-wahl") { videoZeigen(el.value); return; }
  if (el.id === "tempo") { z.tempo = Number(el.value); audio.playbackRate = z.tempo; if (z.uhr) z.uhr = { zeit: quelleZeit(), start: performance.now() }; return; }
  if (el.id === "vorlauf") {
    z.vorlauf = Number(el.value);
    const a = z.tanz && M.sortierteAufstellungen(z.tanz).find((x) => Math.abs(x.zeit - z.zeit) < 0.01);
    if (a && z.startAb != null) { z.bereich = M.bereichFuerAufstellung(z.tanz, a, z.vorlauf); z.startAb = z.bereich.von; }
    return;
  }
  if (el.id === "ansicht") { z.tanzerSicht = el.value === "hinten"; tafelZeigen(); zeichnenAnfordern(); return; }
  if (el.id === "groesse") { z.groesse = el.value; localStorage.setItem("groesse", el.value); zeichnenAnfordern(); return; }
  if (el.dataset.feld && felder[el.dataset.feld]) felder[el.dataset.feld](el);
});

document.addEventListener("keydown", (e) => {
  if (!z.tanz || $("#tanz").hidden || $("#dialog").open) return;
  if (z.fotoEdit) {
    const strg = e.ctrlKey || e.metaKey;
    if (e.key === "Escape") fotoAnsichtSchliessen();
    else if (strg && e.key.toLowerCase() === "z") { e.preventDefault(); rueckgaengig(e.shiftKey ? -1 : 1); }
    return;
  }
  const ziel = e.target;
  if (ziel.closest("input, textarea, select")) {
    if (e.key === "Enter" && ziel.tagName === "INPUT" && ziel.type !== "file") ziel.blur();
    return;
  }
  const strg = e.ctrlKey || e.metaKey;
  if (strg && e.key.toLowerCase() === "z") { e.preventDefault(); rueckgaengig(e.shiftKey ? -1 : 1); return; }
  if (strg && e.key.toLowerCase() === "y") { e.preventDefault(); rueckgaengig(-1); return; }
  if (strg && e.key.toLowerCase() === "a") { e.preventDefault(); return; } // sonst ist der Seitentext markiert und Ziehen geht nicht mehr
  if (e.key === " " && !ziel.closest("button")) { e.preventDefault(); spielenUmschalten(); return; }
  if (!strg && !e.altKey && darfBearbeiten()) {
    const taste = e.key.toLowerCase();
    if (taste === "a") { e.preventDefault(); aktionen["teil-anfang"](); return; }
    if (taste === "e") { e.preventDefault(); aktionen["teil-ende"](); return; }
    if (taste === "n" && z.tanz.personen.length) { e.preventDefault(); Promise.resolve(aktionen["aufstellung-neu"]()).catch(fehlerZeigen); return; }
  }
  if (e.key === "Escape" && z.teilAnfang != null) { aktionen["teil-abbrechen"](); return; }
  const a = bearbeitung();
  if (a && z.auswahl.size && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) {
    e.preventDefault();
    const s = e.shiftKey ? 1 : 0.25;
    const richtung = z.tanzerSicht ? -1 : 1;
    const dx = { ArrowLeft: -s, ArrowRight: s }[e.key] || 0;
    const dy = { ArrowUp: s, ArrowDown: -s }[e.key] || 0;
    aendern(() => {
      for (const id of z.auswahl) {
        const pl = a.plaetze[id];
        const g = M.begrenzen(z.tanz, pl.x + dx * richtung, pl.y + dy * richtung);
        delete pl.tanzt; pl.x = M.runde(g.x); pl.y = M.runde(g.y);
      }
    });
    return;
  }
  if (a && z.auswahl.size && (e.key === "Delete" || e.key === "Backspace")) { e.preventDefault(); aktionen["zur-seite"](); return; }
  if (e.key === "Escape") { if (z.vollbild) vollbildSetzen(false); z.auswahl.clear(); tafelZeigen(); zeichnenAnfordern(); return; }
  if (e.key === "ArrowLeft") { e.preventDefault(); nachbarAufstellung(-1); }
  if (e.key === "ArrowRight") { e.preventDefault(); nachbarAufstellung(1); }
});

audio.addEventListener("ended", () => {
  if (z.schleife && z.bereich) { setzeZeit(z.bereich.von); spielen(); } else { anhalten(); zeichnenAnfordern(); }
});
audio.addEventListener("loadedmetadata", () => zeichnenAnfordern());

new ResizeObserver(groesseAnpassen).observe(buehne);
new ResizeObserver(groesseAnpassen).observe(zeitleiste);
document.fonts && document.fonts.ready.then(zeichnenAnfordern);

function fehlerZeigen(e) {
  console.error(e);
  melden("Fehler: " + fehlerText(e), 6000);
}

$("#neuer-tanz").addEventListener("click", () => neuerTanz().catch(fehlerZeigen));

// ---------- Start ----------

// Speicher blockiert: Hinweis zeigen, solange ein anderer Tab die alte Version festhält
let blockadeHinweis = false;
S.beiBlockade((an) => {
  if (an && !blockadeHinweis) {
    blockadeHinweis = true;
    dialog({
      titel: "Die App ist noch woanders offen",
      inhalt: `<p>Ein anderer Tab oder ein anderes Fenster hat die App noch geöffnet, vielleicht unter der alten Adresse
        <strong>…/narren-navi/</strong>. Solange kann diese Version deine Tänze nicht öffnen.</p>
        <p><strong>Bitte die anderen Tabs mit „Tanz mit mir“ schließen.</strong> Danach geht es hier von selbst weiter.</p>`,
      knoepfe: [{ text: "Seite neu laden", wert: "neu", art: "primaer" }],
    }).then(({ wert }) => { blockadeHinweis = false; if (wert === "neu") location.reload(); });
  } else if (!an && blockadeHinweis) {
    $("#dialog").close();
    melden("Speicher wieder frei.");
  }
});

// Vor 1.0 lag die App unter …/narren-navi/ und …/wostehich/. Deren Offline-Kopie läuft sonst in Safari weiter und hält den
// Speicher mit der alten Version fest: abmelden und ihren Zwischenspeicher löschen.
async function alteAdresseAufraeumen() {
  try {
    for (const r of await navigator.serviceWorker.getRegistrations()) {
      if (/\/(narren-navi|wostehich)\/$/.test(new URL(r.scope).pathname) && r.scope !== new URL("./", location.href).href) await r.unregister();
    }
    if (window.caches && !/\/(narren-navi|wostehich)\//.test(location.pathname)) {
      for (const n of await caches.keys()) if (/^(narren-navi|wostehich)-\d+$/.test(n)) await caches.delete(n);
    }
  } catch (e) { /* nicht unterstützt */ }
}

async function starten() {
  try {
    if ("serviceWorker" in navigator && location.protocol !== "file:") {
      // Neue Version: Der Offline-Speicher liefert erst den alten Stand; sobald der neue übernommen hat, Bescheid geben
      const hatteSteuerung = !!navigator.serviceWorker.controller;
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (!hatteSteuerung) return;
        // Auf der Startseite gleich wechseln, sonst arbeitet man unbemerkt mit dem alten Stand weiter; im Tanz fragen
        const frei = !liestDatei && !$("#start").hidden && $("#lade").hidden && !document.querySelector("dialog[open]") && !(Date.now() - Number(sessionStorage.getItem("neu-geladen") || 0) < 60000);
        if (frei) { sessionStorage.setItem("neu-geladen", String(Date.now())); location.reload(); } else $("#neue-version").hidden = false;
      });
      navigator.serviceWorker.register("sw.js").then((r) => {
        // Als App bleibt die Seite tagelang offen: beim Zurückkommen nach einer neuen Version sehen
        let zuletzt = Date.now();
        document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - zuletzt > 600000) { zuletzt = Date.now(); r.update().catch(() => {}); } });
      }).catch(() => {});
      alteAdresseAufraeumen();
    }
    S.dauerhaftBitten();
    await vorlagenLaden();
    const m = location.hash.match(/^#tanz=([^&]+)(?:&modus=(\w+))?$/);
    if (m && (await S.tanzLaden(decodeURIComponent(m[1])))) await tanzOeffnen(decodeURIComponent(m[1]), m[2]); // ältere Adressen mit modus=probe oder modus=ueben öffnen die Tanzansicht
    else await listeZeigen();
    api.bereit = true;
    S.musikAufraeumen().catch(() => {}); // Reste, wenn die App mitten im Vorbereiten geschlossen wurde
    try { localStorage.setItem("videosUebrig", JSON.stringify(await S.videosAufraeumen(JSON.parse(localStorage.getItem("videosUebrig") || "{}")))); } catch (e) { /* nächstes Mal */ }
  } catch (e) {
    api.fehler = String(e && e.message ? e.message : e);
    fehlerZeigen(e);
  } finally { ladeWeg(); }
}

// Testzugang: einige Abläufe direkt aufrufbar
Object.assign(api, {
  stellung: () => z.stellung,
  personPx: (id) => { const s = z.stellung && z.stellung[id]; if (!s || !z.ab) return null; const p = z.ab.zuPx(s.x, s.y); const r = buehne.getBoundingClientRect(); return { x: r.left + p.px, y: r.top + p.py }; },
  meterZuPx: (x, y) => { const p = z.ab.zuPx(x, y); const r = buehne.getBoundingClientRect(); return { x: r.left + p.px, y: r.top + p.py }; },
  zeitZuPx: (t) => { const r = zeitleiste.getBoundingClientRect(); return { x: r.left + z.zl.zuPx(t), y: r.top + r.height / 2 }; },
  radius: () => (z.ab ? B.radiusPx(z.ab) : 0),
  setzeZeit, zuAufstellung, jetztSpeichern,
  dateiOeffnen,
});

starten();
