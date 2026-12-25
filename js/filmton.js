// Tonspur aus einem Video holen (MOV vom iPhone, MP4), ohne sie zu entpacken. Reine Rechnung auf Blobs, in Node testbar.
// Grund (Nutzer 22.12.2026: „Der Ton ließ sich nicht lesen“): Die iPhone-Kamera schreibt MOV. Safaris decodeAudioData lehnt
// die Tonbeschreibung darin ab (Fassung 1 statt 0, „esds“ steckt in „wave“; Quelle: transcriptsnap.com/guides/mov-decode-ios-safari,
// 31.08.2026). Der Ton selbst ist gewöhnliches AAC. Deshalb: dieselben Tonpakete in eine schlichte M4A-Datei umpacken.
// Nebenbei wird statt des ganzen Films (schnell mehrere Hundert MB) nur der Ton in den Arbeitsspeicher geholt.

const text = (v, o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
const ansicht = async (blob) => new DataView(await blob.arrayBuffer());

// Kästen zwischen a und b: [{ art, a: Inhalt ab, b: Ende, start }]
function kaesten(v, a, b) {
  const liste = [];
  while (a + 8 <= b) {
    let n = v.getUint32(a), kopf = 8;
    if (n === 1 && a + 16 <= b) { n = Number(v.getBigUint64(a + 8)); kopf = 16; } else if (n === 0) n = b - a;
    if (n < kopf || a + n > b) break;
    liste.push({ art: text(v, a + 4), start: a, a: a + kopf, b: a + n });
    a += n;
  }
  return liste;
}
const kind = (v, k, ...weg) => weg.reduce((x, art) => x && kaesten(v, x.a, x.b).find((y) => y.art === art), k);

// Den Kasten „moov“ (Inhaltsverzeichnis) suchen, ohne den Film zu lesen
async function verzeichnis(datei) {
  for (let o = 0, nr = 0; o + 8 <= datei.size && nr < 1000; nr++) {
    const v = await ansicht(datei.slice(o, o + 16)), art = text(v, 4);
    if (nr === 0 && !["ftyp", "moov", "mdat", "wide", "free", "skip"].includes(art)) return null; // kein MOV/MP4
    let n = v.getUint32(0);
    if (n === 1 && v.byteLength === 16) n = Number(v.getBigUint64(8)); else if (n === 0) n = datei.size - o;
    if (n < 8) return null;
    if (art === "moov") return ansicht(datei.slice(o, o + n));
    o += n;
  }
  return null;
}

// Tonbeschreibung: AAC-Einstellungen (esds), Kanäle und Abtastrate; null, wenn es kein AAC ist
function beschreibung(v, stbl) {
  const stsd = kind(v, stbl, "stsd");
  const e = stsd && kaesten(v, stsd.a + 8, stsd.b)[0];
  if (!e || e.art !== "mp4a") return null;
  const fassung = v.getUint16(e.a + 8);
  const innen = { a: e.a + 28 + (fassung === 1 ? 16 : fassung === 2 ? 36 : 0), b: e.b };
  const esds = kind(v, innen, "esds") || kind(v, innen, "wave", "esds");
  if (!esds) return null;
  return { esds: v.buffer.slice(esds.start, esds.b), kanaele: fassung === 2 ? v.getUint32(e.a + 40) : v.getUint16(e.a + 16),
    rate: fassung === 2 ? v.getFloat64(e.a + 32) : v.getUint32(e.a + 24) / 65536 };
}

// Wo liegen die Tonpakete in der Datei? { groessen, stuecke: [[von, bis]] }
function pakete(v, stbl) {
  const stsz = kind(v, stbl, "stsz"), stsc = kind(v, stbl, "stsc"), co = kind(v, stbl, "stco") || kind(v, stbl, "co64");
  if (!stsz || !stsc || !co) return null;
  const fest = v.getUint32(stsz.a + 4), n = v.getUint32(stsz.a + 8), groessen = new Uint32Array(n);
  for (let i = 0; i < n; i++) groessen[i] = fest || v.getUint32(stsz.a + 12 + 4 * i);
  const bloecke = v.getUint32(co.a + 4), regeln = v.getUint32(stsc.a + 4), stuecke = [];
  for (let b = 0, r = 0, i = 0; b < bloecke && i < n; b++) {
    while (r + 1 < regeln && v.getUint32(stsc.a + 8 + 12 * (r + 1)) <= b + 1) r++;
    const von = co.art === "co64" ? Number(v.getBigUint64(co.a + 8 + 8 * b)) : v.getUint32(co.a + 8 + 4 * b);
    let bis = von;
    for (let k = v.getUint32(stsc.a + 12 + 12 * r); k > 0 && i < n; k--) bis += groessen[i++];
    const vor = stuecke[stuecke.length - 1];
    if (vor && vor[1] === von) vor[1] = bis; else stuecke.push([von, bis]);
  }
  return n ? { groessen, stuecke } : null;
}

// Schnittliste: wie viel Stille davor (Sekunden) und ab welcher Stelle der Ton gilt (in Tonschritten, übergeht die Anlaufpakete)
function schnittliste(v, spur, filmTakt) {
  const elst = kind(v, spur, "edts", "elst");
  let stille = 0;
  if (!elst) return { stille, ab: 0 };
  const lang = v.getUint8(elst.a) === 1, n = v.getUint32(elst.a + 4);
  for (let i = 0, o = elst.a + 8; i < n; i++, o += lang ? 20 : 12) {
    const dauer = lang ? Number(v.getBigUint64(o)) : v.getUint32(o), ab = lang ? Number(v.getBigInt64(o + 8)) : v.getInt32(o + 4);
    if (ab >= 0) return { stille, ab };
    stille += dauer / filmTakt;
  }
  return { stille, ab: 0 };
}

// ---------- Schreiben ----------

const u32 = (...z) => { const v = new DataView(new ArrayBuffer(4 * z.length)); z.forEach((x, i) => v.setUint32(4 * i, x)); return new Uint8Array(v.buffer); };
const u16 = (...z) => { const v = new DataView(new ArrayBuffer(2 * z.length)); z.forEach((x, i) => v.setUint16(2 * i, x)); return new Uint8Array(v.buffer); };
const zeichen = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
function zusammen(teile) {
  const aus = new Uint8Array(teile.reduce((n, t) => n + t.byteLength, 0));
  let o = 0;
  for (const t of teile) { aus.set(t instanceof ArrayBuffer ? new Uint8Array(t) : t, o); o += t.byteLength; }
  return aus;
}
const kasten = (art, ...teile) => { const i = zusammen(teile); return zusammen([u32(i.byteLength + 8), zeichen(art), i]); };
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
const JE_BLOCK = 40;

function m4aKopf({ takt, schritte, ab, groessen, stts, ton }) {
  const n = groessen.length, voll = Math.floor(n / JE_BLOCK), rest = n % JE_BLOCK, dauer = Math.max(1, schritte - ab);
  const regeln = [...(voll ? [1, JE_BLOCK, 1] : []), ...(rest ? [voll + 1, rest, 1] : [])];
  const mp4a = kasten("mp4a", u32(0), u16(0, 1), u32(0, 0), u16(ton.kanaele, 16, 0, 0), u32(Math.round(ton.rate) * 65536), ton.esds);
  const ftyp = kasten("ftyp", zeichen("M4A "), u32(0), zeichen("M4A mp42isom"));
  const bauen = (anfang) => {
    const orte = [];
    for (let i = 0, o = anfang; i < n; i++) { if (i % JE_BLOCK === 0) orte.push(o); o += groessen[i]; }
    return zusammen([ftyp, kasten("moov",
      kasten("mvhd", u32(0, 0, 0, takt, dauer, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, u32(0, 0, 0, 0, 0, 0, 2)),
      kasten("trak", kasten("tkhd", u32(7, 0, 0, 1, 0, dauer, 0, 0), u16(0, 0, 0x100, 0), MATRIX, u32(0, 0)),
        ...(ab ? [kasten("edts", kasten("elst", u32(0, 1, dauer, ab, 0x10000)))] : []),
        kasten("mdia", kasten("mdhd", u32(0, 0, 0, takt, schritte), u16(0x55c4, 0)),
          kasten("hdlr", u32(0, 0), zeichen("soun"), u32(0, 0, 0), new Uint8Array(1)),
          kasten("minf", kasten("smhd", u32(0, 0)), kasten("dinf", kasten("dref", u32(0, 1), kasten("url ", u32(1)))),
            kasten("stbl", kasten("stsd", u32(0, 1), mp4a), stts, kasten("stsc", u32(0, regeln.length / 3, ...regeln)),
              kasten("stsz", u32(0, 0, n), zusammen([...groessen].map((g) => u32(g)))), kasten("stco", u32(0, orte.length), zusammen(orte.map((o) => u32(o))))))))),
    ]);
  };
  return bauen(bauen(0).byteLength + 8); // die Länge des Kopfes hängt nicht von den Orten ab
}

// Ergebnis: { blob: M4A, stille: Sekunden davor } | null (kein MOV/MP4 oder kein AAC: dann hilft nur die ganze Datei).
// Hat der Film gar keine Tonspur, gibt es einen Fehler mit ohneTon = true.
export async function tonspur(datei) {
  const v = await verzeichnis(datei);
  if (!v) return null;
  const moov = kaesten(v, 0, v.byteLength)[0], alle = kaesten(v, moov.a, moov.b), mvhd = alle.find((k) => k.art === "mvhd");
  if (!mvhd || alle.some((k) => k.art === "mvex")) return null; // in Häppchen geschrieben: Pakete stehen nicht im Verzeichnis
  const spuren = alle.filter((k) => k.art === "trak").filter((k) => { const h = kind(v, k, "mdia", "hdlr"); return h && text(v, h.a + 8) === "soun"; });
  if (!spuren.length) throw Object.assign(new Error("Das Video hat keine Tonspur."), { ohneTon: true });
  const takte = (k) => (v.getUint8(k.a) === 1 ? [v.getUint32(k.a + 20), Number(v.getBigUint64(k.a + 24))] : [v.getUint32(k.a + 12), v.getUint32(k.a + 16)]);
  for (const spur of spuren) { // neuere iPhones schreiben neben AAC eine zweite Spur mit Raumklang
    const mdhd = kind(v, spur, "mdia", "mdhd"), stbl = kind(v, spur, "mdia", "minf", "stbl"), stts = stbl && kind(v, stbl, "stts");
    const ton = stbl && beschreibung(v, stbl), p = ton && pakete(v, stbl);
    if (!mdhd || !stts || !p) continue;
    const [takt, schritte] = takte(mdhd), { stille, ab } = schnittliste(v, spur, takte(mvhd)[0]);
    const kopf = m4aKopf({ takt, schritte, ab, groessen: p.groessen, stts: v.buffer.slice(stts.start, stts.b), ton });
    const laenge = p.groessen.reduce((a, b) => a + b, 0);
    return { stille, blob: new Blob([kopf, u32(laenge + 8), zeichen("mdat"), ...p.stuecke.map(([a, b]) => datei.slice(a, b))], { type: "audio/mp4" }) };
  }
  return null;
}
