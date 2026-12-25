// ZIP-Datei ohne Kompression: ein Tanz samt Videos in einer Datei (Nutzer 23.12.2026: „alles mit Video sichern und
// weitergeben“). Die Videos werden nicht in den Arbeitsspeicher geladen: Ein Blob verweist nur auf seine Teile, gelesen
// wird stückweise für die Prüfsumme. ZIP statt eigener Form, damit sich die Videos auch ohne die App herausholen lassen.
const STUECK = 4 * 1024 * 1024;
export const GRENZE = 4e9; // darüber bräuchte es ZIP64

const TAFEL = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; }
  return t;
})();

// gelesen(bytes) nach jedem Stück; abbruch: AbortSignal
export async function pruefsumme(blob, gelesen = () => {}, abbruch = null) {
  let c = 0xffffffff;
  for (let i = 0; i < blob.size; i += STUECK) {
    if (abbruch && abbruch.aborted) throw new DOMException("abgebrochen", "AbortError");
    const b = new Uint8Array(await blob.slice(i, i + STUECK).arrayBuffer());
    for (let j = 0; j < b.length; j++) c = TAFEL[(c ^ b[j]) & 255] ^ (c >>> 8);
    gelesen(b.length);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function kopf(laenge, felder) {
  const d = new DataView(new ArrayBuffer(laenge));
  let o = 0;
  for (const [bytes, wert] of felder) { if (bytes === 4) d.setUint32(o, wert, true); else d.setUint16(o, wert, true); o += bytes; }
  return d.buffer;
}

// eintraege = [{ name, blob, summe }]
export function packen(eintraege) {
  if (eintraege.reduce((s, e) => s + e.blob.size, 0) > GRENZE) throw new Error("Zusammen sind es mehr als 4 GB, das passt nicht in eine Datei. Bitte ohne Videos sichern oder Videos entfernen.");
  const teile = [], verzeichnis = [], tag = ((2026 - 1980) << 9) | (1 << 5) | 1; // festes Datum: Die Datei trägt ihr eigenes
  let ort = 0, laenge = 0;
  for (const e of eintraege) {
    const name = new TextEncoder().encode(e.name), n = e.blob.size;
    const gemeinsam = [[2, 20], [2, 0x0800], [2, 0], [2, 0], [2, tag], [4, e.summe], [4, n], [4, n], [2, name.length], [2, 0]]; // 0x0800: Namen in UTF-8
    teile.push(kopf(30, [[4, 0x04034b50], ...gemeinsam]), name, e.blob);
    verzeichnis.push(kopf(46, [[4, 0x02014b50], [2, 20], ...gemeinsam, [2, 0], [2, 0], [2, 0], [4, 0], [4, ort]]), name);
    ort += 30 + name.length + n; laenge += 46 + name.length;
  }
  const z = eintraege.length;
  return new Blob([...teile, ...verzeichnis, kopf(22, [[4, 0x06054b50], [2, 0], [2, 0], [2, z], [2, z], [4, laenge], [4, ort], [2, 0]])], { type: "application/zip" });
}

export async function istPaket(blob) {
  if (blob.size < 22) return false;
  return new DataView(await blob.slice(0, 4).arrayBuffer()).getUint32(0, true) === 0x04034b50;
}

// Ergebnis: Map(Name → Blob). Die Blobs verweisen in die Datei, nichts wird kopiert.
export async function auspacken(blob) {
  const kaputt = () => new Error("Die Datei ist unvollständig. Bitte noch einmal übertragen.");
  const rand = Math.max(0, blob.size - 65557), ende = new DataView(await blob.slice(rand).arrayBuffer());
  let e = ende.byteLength - 22;
  while (e >= 0 && ende.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw kaputt();
  const zahl = ende.getUint16(e + 10, true), laenge = ende.getUint32(e + 12, true), ort = ende.getUint32(e + 16, true);
  if (ort + laenge > blob.size) throw kaputt();
  const d = new DataView(await blob.slice(ort, ort + laenge).arrayBuffer()), raus = new Map();
  for (let i = 0, o = 0; i < zahl; i++) {
    if (o + 46 > d.byteLength || d.getUint32(o, true) !== 0x02014b50) throw kaputt();
    const art = d.getUint16(o + 10, true), n = d.getUint32(o + 20, true), nameL = d.getUint16(o + 28, true), start = d.getUint32(o + 42, true);
    const name = new TextDecoder().decode(new Uint8Array(d.buffer, o + 46, nameL));
    o += 46 + nameL + d.getUint16(o + 30, true) + d.getUint16(o + 32, true);
    if (name.endsWith("/")) continue;
    const k = new DataView(await blob.slice(start, start + 30).arrayBuffer());
    if (k.byteLength < 30 || k.getUint32(0, true) !== 0x04034b50) throw kaputt();
    const ab = start + 30 + k.getUint16(26, true) + k.getUint16(28, true);
    if (ab + n > blob.size) throw kaputt();
    const roh = blob.slice(ab, ab + n);
    // Am Rechner ausgepackt und neu gepackt: meist komprimiert
    if (art === 8) raus.set(name, await new Response(roh.stream().pipeThrough(new DecompressionStream("deflate-raw"))).blob());
    else if (art === 0) raus.set(name, roh);
  }
  return raus;
}

// Die Tanzdatei im ausgepackten Paket. Neu gepackt liegt oft alles in einem Ordner, der Mac legt außerdem „__MACOSX“ dazu
export const tanzdateiIn = (paket) => [...paket].filter(([n]) => n.endsWith(".json") && !n.startsWith("__MACOSX")).map(([, b]) => b)[0];

// Das Video zu einem Eintrag { datei, typ } der Tanzdatei oder null
export function videoIn(paket, x) {
  const letzter = (n) => n.split("/").pop().normalize("NFC");
  const treffer = x && x.datei && [...paket].find(([n]) => !n.startsWith("__MACOSX") && letzter(n) === letzter(x.datei));
  return treffer ? new File([treffer[1]], letzter(x.datei), { type: x.typ || "" }) : null;
}
