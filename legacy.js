// Old Word files (.doc, Word 97-2003): the text only, read inside the browser.
// A .doc is a compound file (a small file system of streams). The text sits in the "WordDocument"
// stream, in pieces; the list of pieces (the piece table) sits in the "0Table" or "1Table" stream.
// Formats: [MS-CFB] and [MS-DOC].

const bad = text => new Error(text);
const BROKEN = 'לא ניתן לקרוא את קובץ ה-Word הישן. יש לפתוח אותו ב-Word, לבחור "שמירה בשם", לשמור בתור docx ולנסות שוב.';
const END = 0xfffffffe, FREE = 0xffffffff;

/** The streams of a compound file, by name -> function returning the stream's bytes. */
function compound(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const u16 = at => view.getUint16(at, true), u32 = at => view.getUint32(at, true);
  const size = 1 << u16(0x1e), miniSize = 1 << u16(0x20), cutoff = u32(0x38);
  if (size !== 512 && size !== 4096 || miniSize !== 64) throw bad(BROKEN);
  const sector = n => {
    const at = (n + 1) * size;
    if (at >= data.length) throw bad(BROKEN);  // the last sector may be cut short
    return data.subarray(at, Math.min(at + size, data.length));
  };
  // The FAT: which sector follows which. Its own sectors are listed in the header and in DIFAT sectors.
  const fatSectors = [];
  for (let i = 0; i < 109; i++) fatSectors.push(u32(0x4c + i * 4));
  for (let next = u32(0x44), guard = 0; next !== END && next !== FREE && guard < 10000; guard++) {
    const s = sector(next), v = new DataView(s.buffer, s.byteOffset, s.length);
    for (let i = 0; i < size / 4 - 1; i++) fatSectors.push(v.getUint32(i * 4, true));
    next = v.getUint32(size - 4, true);
  }
  const fat = [];
  for (const n of fatSectors.slice(0, u32(0x2c))) {
    const s = sector(n), v = new DataView(s.buffer, s.byteOffset, s.length);
    for (let i = 0; i < s.length / 4; i++) fat.push(v.getUint32(i * 4, true));
  }
  const chain = (start, table) => {
    const out = [];
    for (let n = start; n !== END && n !== FREE; n = table[n]) {
      if (n >= table.length || out.length > table.length) throw bad(BROKEN);
      out.push(n);
    }
    return out;
  };
  const join = (parts, length) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out.subarray(0, length);
  };
  const big = (start, length) => join(chain(start, fat).map(sector), length);

  // The directory: 128 bytes for each entry.
  const dir = big(u32(0x30)), entries = [];
  const dv = new DataView(dir.buffer, dir.byteOffset, dir.length);
  for (let at = 0; at + 128 <= dir.length; at += 128) {
    const nameLength = Math.min(dv.getUint16(at + 0x40, true), 64);
    let name = "";
    for (let i = 0; i + 2 < nameLength; i += 2) name += String.fromCharCode(dv.getUint16(at + i, true));
    entries.push({ name, type: dir[at + 0x42], start: dv.getUint32(at + 0x74, true), size: dv.getUint32(at + 0x78, true) });
  }
  const root = entries[0];
  if (!root || root.type !== 5) throw bad(BROKEN);
  // Small streams live in the mini stream, in 64-byte sectors with their own FAT.
  let mini = null, miniFat = null;
  const small = (start, length) => {
    mini ||= big(root.start, root.size);
    miniFat ||= (() => {
      const bytes = big(u32(0x3c)), v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), out = [];
      for (let i = 0; i < bytes.length / 4; i++) out.push(v.getUint32(i * 4, true));
      return out;
    })();
    return join(chain(start, miniFat).map(n => mini.subarray(n * miniSize, (n + 1) * miniSize)), length);
  };
  const streams = {};
  for (const e of entries) if (e.type === 2) streams[e.name] = () => e.size < cutoff ? small(e.start, e.size) : big(e.start, e.size);
  return streams;
}

const decode1252 = new TextDecoder("windows-1252"), decode16 = new TextDecoder("utf-16le");


const LOCKED = 'קובץ ה-Word מוגן בסיסמה. יש לפתוח אותו ב-Word, להסיר את הסיסמה, לשמור בתור docx ולנסות שוב.';
// Number formats of lists (MSONFC), named as in docx.
const FORMATS = { 0: "decimal", 3: "upperLetter", 4: "lowerLetter", 0x17: "bullet", 0x2d: "hebrew1", 0x2f: "hebrew2", 0xff: "none" };

/** The list and level a run of paragraph properties (sprms) gives: {ilfo, ilvl}, only those found. */
function listOf(bytes, at, end, into = {}) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  while (at + 2 <= end) {
    const sprm = v.getUint16(at, true), op = at + 2, kind = sprm >> 13;
    if (sprm === 0x260a) into.ilvl = bytes[op];
    else if (sprm === 0x460b) into.ilfo = v.getUint16(op, true);
    if (sprm === 0xd608 || sprm === 0xc615) break;  // their sizes are special, and the list comes before them
    at = op + (kind === 6 ? bytes[op] + 1 : [1, 1, 2, 4, 2, 2, 0, 3][kind]);
  }
  return into;
}

/** The FIB's table of (offset, size) pairs in the table stream. */
function fib(doc) {
  const v = new DataView(doc.buffer, doc.byteOffset, doc.length);
  if (doc.length < 0x200 || v.getUint16(0, true) !== 0xa5ec) throw bad(BROKEN);
  if (v.getUint16(2, true) < 0xc1) throw bad(BROKEN);  // Word 95 or older: another layout
  const flags = v.getUint16(0x0a, true);
  const csw = v.getUint16(32, true), lw = 34 + csw * 2 + 2, cslw = v.getUint16(lw - 2, true);
  const fcLcb = lw + cslw * 4 + 2, count = v.getUint16(fcLcb - 2, true);
  const pair = i => i < count ? [v.getUint32(fcLcb + i * 8, true), v.getUint32(fcLcb + i * 8 + 4, true)] : [0, 0];
  // character counts of the parts: main text, footnotes, headers, macros, comments, endnotes, text boxes
  const [ccpText, ccpFtn, ccpHdd, ccpMcr, ccpAtn, ccpEdn, ccpTxbx] = [3, 4, 5, 6, 7, 8, 9].map(i => Math.max(v.getInt32(lw + i * 4, true), 0));
  return { flags, ccpText, boxStart: ccpText + ccpFtn + ccpHdd + ccpMcr + ccpAtn + ccpEdn, ccpTxbx, pair };
}

/** Text boxes: [{at, from, to}] - the character of the shape that holds each one in the main text (or -1 when
 *  it is not found, as in a group of shapes), and where its text lies, counted from the start of the file's text. */
function textBoxes(table, [fcSpa, lcbSpa], [fcTxbx, lcbTxbx], boxStart) {
  if (!lcbTxbx || fcTxbx + lcbTxbx > table.length) return [];
  const v = new DataView(table.buffer, table.byteOffset, table.length), anchors = new Map();
  if (lcbSpa && fcSpa + lcbSpa <= table.length) {
    const n = (lcbSpa - 4) / 30;  // CPs (4 bytes) and FSPA (26 bytes, the shape id first)
    for (let i = 0; i < n; i++) anchors.set(v.getInt32(fcSpa + (n + 1) * 4 + i * 26, true), v.getUint32(fcSpa + i * 4, true));
  }
  const n = (lcbTxbx - 4) / 26, out = [];  // CPs (4 bytes) and FTXBXS (22 bytes)
  for (let i = 0; i < n; i++) {
    const info = fcTxbx + (n + 1) * 4 + i * 22;
    if (v.getUint16(info + 8, true)) continue;  // a reusable slot, not a text box
    const from = v.getUint32(fcTxbx + i * 4, true), to = v.getUint32(fcTxbx + (i + 1) * 4, true);
    if (to > from) out.push({ at: anchors.get(v.getInt32(info + 14, true)) ?? -1, from: boxStart + from, to: boxStart + to });
  }
  return out;
}

/** Lists: ilfo (1, 2, ...) -> for each level [format, start]. */
function lists(table, [fcLst, lcbLst], [fcLfo, lcbLfo]) {
  if (!lcbLst || !lcbLfo || fcLst + lcbLst > table.length || fcLfo + lcbLfo > table.length) return [];
  const v = new DataView(table.buffer, table.byteOffset, table.length);
  const count = v.getInt16(fcLst, true), byId = {};
  let at = fcLst + 2 + count * 28;  // the levels come after all the list headers
  for (let i = 0; i < count; i++) {
    const head = fcLst + 2 + i * 28, id = v.getInt32(head, true), simple = table[head + 26] & 1, levels = [];
    for (let k = 0; k < (simple ? 1 : 9); k++) {
      levels.push([FORMATS[table[at + 4]] || "decimal", v.getInt32(at, true)]);
      const papx = table[at + 25], chpx = table[at + 24];
      at += 28 + papx + chpx;
      at += 2 + v.getUint16(at, true) * 2;  // the level's text, like "שאלה %1."
    }
    byId[id] = levels;
  }
  const lfoCount = v.getInt32(fcLfo, true), out = [];
  for (let i = 0; i < lfoCount; i++) out[i + 1] = byId[v.getInt32(fcLfo + 4 + i * 16, true)] || null;
  return out;
}

/** Paragraph styles: istd -> {ilfo, ilvl}, with what each style takes from the style it is based on. */
function styles(table, [fc, lcb]) {
  if (!lcb || fc + lcb > table.length) return [];
  const v = new DataView(table.buffer, table.byteOffset, table.length);
  const cbStshi = v.getUint16(fc, true), cstd = v.getUint16(fc + 2, true), cbBase = v.getUint16(fc + 4, true);
  const own = [], base = [];
  let at = fc + 2 + cbStshi;
  for (let i = 0; i < cstd && at + 2 <= fc + lcb; i++) {
    const cb = v.getUint16(at, true), std = at + 2;
    at = std + cb;
    if (!cb || table[std + 2] % 16 !== 1) continue;  // empty, or not a paragraph style
    base[i] = v.getUint16(std + 2, true) >> 4;
    let x = std + cbBase;
    x += 2 + v.getUint16(x, true) * 2 + 2;  // the name, and its ending zero
    const size = v.getUint16(x, true);       // the first UPX: the paragraph properties
    if (size >= 2 && x + 2 + size <= at) own[i] = listOf(table, x + 4, x + 2 + size);
  }
  const done = [];
  const of = (i, depth = 0) => {
    if (done[i] || depth > 20 || i === 0xfff || i >= cstd) return done[i] || {};
    return done[i] = { ...(base[i] !== undefined && base[i] !== i ? of(base[i], depth + 1) : {}), ...own[i] };
  };
  for (let i = 0; i < cstd; i++) of(i);
  return done;
}

/** File position of a character -> {istd, ilfo, ilvl} of the paragraph whose mark is there. */
function paragraphs(doc, table, [fc, lcb]) {
  const runs = [];
  if (lcb && fc + lcb <= table.length) {
    const v = new DataView(table.buffer, table.byteOffset, table.length), n = (lcb - 4) / 8;
    for (let i = 0; i < n; i++) {
      const pn = v.getUint32(fc + (n + 1) * 4 + i * 4, true) & 0x3fffff, page = doc.subarray(pn * 512, pn * 512 + 512);
      if (page.length < 512) continue;
      const p = new DataView(page.buffer, page.byteOffset, 512), crun = page[511];
      for (let k = 0; k < crun; k++) {
        const offset = page[4 * (crun + 1) + 13 * k] * 2;
        let props = {};
        if (offset) {
          let cb = page[offset], start = offset + 1, size = cb * 2 - 1;
          if (!cb) { cb = page[offset + 1]; start = offset + 2; size = cb * 2; }
          props = listOf(page, start + 2, Math.min(start + size, 511), { istd: p.getUint16(start, true) });
        }
        runs.push([p.getUint32(k * 4, true), p.getUint32(k * 4 + 4, true), props]);
      }
    }
  }
  runs.sort((a, b) => a[0] - b[0]);
  return at => {
    let lo = 0, hi = runs.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1, [from, to, props] = runs[mid];
      if (at < from) hi = mid - 1; else if (at >= to) lo = mid + 1; else return props;
    }
    return {};
  };
}

/** The main text of a .doc file, and for each character its position in the file. */
function wordText(streams) {
  const doc = streams.WordDocument(), { flags, ccpText, boxStart, ccpTxbx, pair } = fib(doc);
  const total = ccpTxbx ? boxStart + ccpTxbx : ccpText;  // the text boxes come after the other parts
  if (flags & 0x0100) throw bad(LOCKED);
  const table = streams[flags & 0x0200 ? "1Table" : "0Table"]?.();
  if (!table) throw bad(BROKEN);
  const [fcClx, lcbClx] = pair(33);
  if (!lcbClx || fcClx + lcbClx > table.length) throw bad(BROKEN);
  const t = new DataView(table.buffer, table.byteOffset, table.length);
  // The Clx: formatting entries (type 1), then the piece table (type 2).
  let at = fcClx;
  while (table[at] === 1) at += 3 + t.getInt16(at + 1, true);
  if (table[at] !== 2) throw bad(BROKEN);
  const lcb = t.getUint32(at + 1, true), plc = at + 5, n = (lcb - 4) / 12;
  if (!Number.isInteger(n) || plc + lcb > table.length) throw bad(BROKEN);
  let text = "";
  const pieces = [];  // [first character, file position, bytes for each character]
  for (let i = 0; i < n && text.length < total; i++) {
    const cp = t.getUint32(plc + i * 4, true), next = t.getUint32(plc + (i + 1) * 4, true);
    const count = Math.min(next - cp, total - text.length);
    const fc = t.getUint32(plc + (n + 1) * 4 + i * 8 + 2, true);
    if (fc & 0x40000000) {  // 8-bit characters
      const start = (fc & 0x3fffffff) / 2;
      pieces.push([text.length, start, 1]);
      text += decode1252.decode(doc.subarray(start, start + count));
    } else {
      pieces.push([text.length, fc, 2]);
      text += decode16.decode(doc.subarray(fc, fc + count * 2));
    }
  }
  const position = cp => {
    let piece = pieces[0];
    for (const p of pieces) if (p[0] <= cp) piece = p; else break;
    return piece[1] + (cp - piece[0]) * piece[2];
  };
  let props = () => ({}), byStyle = [], numbering = [];
  try {  // numbering is a bonus: a file whose lists cannot be read still gives its text
    props = paragraphs(doc, table, pair(13));
    byStyle = styles(table, pair(1));
    numbering = lists(table, pair(73), pair(74));
  } catch { props = () => ({}); }
  /** The list of the paragraph that ends at character cp: [list levels, level] or null. */
  const listAt = cp => {
    const p = props(position(cp)), style = byStyle[p.istd] || {};
    const ilfo = p.ilfo ?? style.ilfo, ilvl = Math.min(p.ilvl ?? style.ilvl ?? 0, 8);
    const levels = ilfo && numbering[ilfo];
    return levels ? [ilfo, ilvl, levels[Math.min(ilvl, levels.length - 1)]] : null;
  };
  let boxes = [];
  try { if (ccpTxbx) boxes = textBoxes(table, pair(40), pair(56), boxStart).filter(b => b.to <= text.length); } catch { boxes = []; }
  return { text, ccpText, boxes, listAt };
}

/** .doc bytes -> [paragraphs, images]. A paragraph is {text, gap, list}: gap when empty lines came before it,
 *  list [list id, level, [format, start]] when Word numbers it by itself. */
export function readDoc(data) {
  let streams;
  try { streams = compound(data); } catch { throw bad(BROKEN); }
  if (streams.EncryptedPackage) throw bad(LOCKED);
  if (!streams.WordDocument) throw bad("זה אינו קובץ Word. אפשר לבחור קובץ Word או PDF.");
  let raw, ccpText, boxes, listAt;
  try { ({ text: raw, ccpText, boxes, listAt } = wordText(streams)); } catch (e) { throw e.message === LOCKED ? e : bad(BROKEN); }
  const out = [];
  let gap = false, images = 0, line = "", lines = [], depth = 0, shown = [];
  const clean = s => s.replace(/\x1e/g, "-").replace(/[\x00-\x08\x0e-\x1f\u200e\u200f]/g, "").replace(/[\t\xa0 ]+/g, " ").trim();
  const held = new Map();  // the main text's character of a shape -> its text boxes
  for (const b of boxes) if (b.at >= 0 && b.at < ccpText) held.set(b.at, [...held.get(b.at) || [], b]);
  const paragraph = cp => {
    lines.push(line);
    const list = cp < 0 ? null : listAt(cp);
    let first = true;
    for (const l of lines.map(clean)) {
      if (!l) { gap = true; continue; }
      out.push({ text: l, gap, list: first ? list : null });
      gap = first = false;
    }
    if (first) gap = true;
    lines = []; line = "";
  };
  /** Reads the characters from..to; returns the text boxes whose shapes it passed. */
  const read = (from, to) => {
    const passed = [];
    for (let cp = from; cp < to; cp++) {
      const ch = raw[cp];
      // Fields: keep what they show (after \x14), drop their codes (from \x13 to \x14). They can nest.
      if (ch === "\x13") { depth++; shown.push(false); continue; }
      if (ch === "\x14" && depth) { shown[depth - 1] = true; continue; }
      if (ch === "\x15" && depth) { depth--; shown.pop(); continue; }
      if (depth && !shown[depth - 1]) continue;
      if (ch === "\x08" && held.has(cp)) passed.push(...held.get(cp));
      else if (ch === "\x01" || ch === "\x08") images++;
      if (ch === "\x0b" || ch === "\x0c") { lines.push(line); line = ""; continue; }  // a line or page break inside a paragraph
      if (ch !== "\r" && ch !== "\x07") { line += ch; continue; }
      paragraph(cp);
      for (const b of passed.splice(0)) box(b);
    }
    return passed;
  };
  // A text box is read after the paragraph that holds it, like in a docx file.
  const box = b => {
    const [d, s] = [depth, shown];
    depth = 0; shown = [];
    read(b.from, b.to);
    if (clean(line) || lines.length) paragraph(-1);
    [depth, shown] = [d, s];
  };
  const left = read(0, ccpText);
  if (clean(line)) paragraph(-1);
  for (const b of left) box(b);
  for (const b of boxes) if (!(b.at >= 0 && b.at < ccpText)) box(b);  // shapes not found: their text at the end
  return [out, images];
}