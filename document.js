// Reads a Word or PDF questionnaire inside the browser. Same rules as server/questionnaire.py and server/pdf_text.py.
import { unzipSync, strFromU8 } from "./lib/fflate.js";
import { readDoc } from "./legacy.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const MC = "http://schemas.openxmlformats.org/markup-compatibility/2006";
const MATH = "http://schemas.openxmlformats.org/officeDocument/2006/math";
const MAX_XML = 60 * 2 ** 20;
const LETTERS = ["א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט", "י", "יא", "יב", "יג", "יד", "טו", "טז", "יז", "יח", "יט", "כ"];
const bad = text => new Error(text);

/* Word */
const is = (el, name) => el.namespaceURI === W && el.localName === name;
const isFallback = el => el.namespaceURI === MC && el.localName === "Fallback";
const child = (el, ...path) => path.reduce((at, name) => at && [...at.children].find(c => is(c, name)), el);
const childrenOf = (el, name) => [...el.children].filter(c => is(c, name));
const attr = (el, name) => el ? el.getAttributeNS(W, name) : null;

function xml(files, name) {
  if (!files[name]) return null;
  const raw = strFromU8(files[name]);
  if (/<!DOCTYPE|<!ENTITY/.test(raw)) throw bad("מבנה הקובץ אינו נתמך.");
  const doc = new DOMParser().parseFromString(raw, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) throw bad(UNREADABLE);
  return doc.documentElement;
}

const UNREADABLE = "לא ניתן לקרוא את הקובץ. יש לשמור אותו ב-Word בפורמט docx, ללא סיסמה, ולנסות שוב.";

/** numId -> level -> [format, first number] */
function numbering(root) {
  const out = {}, abstract = {};
  if (!root) return out;
  for (const a of childrenOf(root, "abstractNum")) {
    const levels = abstract[attr(a, "abstractNumId")] = {};
    for (const lv of childrenOf(a, "lvl"))
      levels[+attr(lv, "ilvl")] = [attr(child(lv, "numFmt"), "val") || "decimal", +(attr(child(lv, "start"), "val") || 1)];
  }
  for (const n of childrenOf(root, "num")) {
    const levels = { ...abstract[attr(child(n, "abstractNumId"), "val")] };
    for (const o of childrenOf(n, "lvlOverride")) {
      const start = child(o, "startOverride"), level = +attr(o, "ilvl");
      if (start) levels[level] = [(levels[level] || ["decimal"])[0], +attr(start, "val")];
    }
    out[attr(n, "numId")] = levels;
  }
  return out;
}

function* blocks(node, tables = false) {
  for (const c of node.children) {
    if (isFallback(c)) continue;
    if (tables && is(c, "tbl")) { yield c; continue; }
    if (is(c, "p")) yield c;
    yield* blocks(c, tables);
  }
}

/* Tables: a real one (2 rows and 2 columns at least, mostly filled) goes in as one block, its cells one to a line,
 * row after row. The teacher then picks how it is read (tableText). A table used only for layout is read as before. */
/** {rows, header}: the cells' text without rows or columns that are empty throughout (room for answers),
 * and whether the first row looks like headings: marked as a header row, all bold, or words over a body of numbers. */
function gridOf(tbl) {
  const trs = childrenOf(tbl, "tr");
  let rows = trs.map(tr => childrenOf(tr, "tc").map(tc => tidy([...blocks(tc)].map(textOf).filter(Boolean).join(" "))));
  const width = Math.max(0, ...rows.map(r => r.length));
  rows = rows.map(r => [...r, ...Array(width - r.length).fill("")]);
  const keepRow = rows.map(r => r.some(Boolean)), keepCol = [...Array(width).keys()].map(j => rows.some(r => r[j]));
  const firstKept = keepRow.indexOf(true);
  rows = rows.filter((_, i) => keepRow[i]).map(r => r.filter((_, j) => keepCol[j]));
  if (!rows.length) return { rows, header: false };
  const tr = trs[firstKept], runs = [...tr.getElementsByTagNameNS(W, "r")].filter(r => (r.textContent || "").trim());
  const bold = runs.length > 0 && runs.every(r => {
    const b = child(r, "rPr", "b");
    return b && !["0", "false"].includes(attr(b, "val"));
  });
  const marked = Boolean(child(tr, "trPr", "tblHeader"));
  const digits = s => /\d/.test(s), numbersBelow = rows.slice(1).flat().some(digits) && !rows[0].some(digits);
  return { rows, header: marked || bold || numbersBelow };
}
const isRealTable = rows => rows.length >= 2 && Math.max(...rows.map(r => r.length)) >= 2
  && rows.flat().filter(Boolean).length >= Math.max(4, rows.flat().length * .6);
/** The table read in one order: "asis" (cell after cell), "rows" or "columns". With header, the first row names
 * the columns ("שנה 2000, אוכלוסייה: 5 מיליון"); without, rows and columns are counted ("שורה 1: אבא, משה"). */
export function tableText(rows, order, header = true) {
  const end = s => s.replace(/[.:,;]+$/, "");
  const head = header ? rows[0] : rows[0].map(() => ""), body = header ? rows.slice(1) : rows;
  if (order === "rows") return body.map((r, i) => {
    if (!header) return r.some(Boolean) ? `שורה ${i + 1}: ${r.filter(Boolean).map(end).join(", ")}.` : "";
    const first = r[0] ? (head[0] ? `${end(head[0])} ${end(r[0])}` : end(r[0])) : "";
    const rest = r.slice(1).map((v, k) => v && (head[k + 1] ? `${end(head[k + 1])}: ${end(v)}` : end(v))).filter(Boolean).join(", ");
    return first && rest ? `${first}, ${rest}.` : (first || rest) && `${first || rest}.`;
  }).filter(Boolean).join("\n");
  if (order === "columns") return head.map((h, j) => {
    const values = body.map(r => r[j]).filter(Boolean).map(end);
    return values.length ? `${header ? (h ? end(h) + ": " : "") : `עמודה ${j + 1}: `}${values.join(", ")}.` : "";
  }).filter(Boolean).join("\n");
  return rows.flat().filter(Boolean).join("\n");
}

/** Drop invisible direction marks and collapse spaces. */
export const tidy = text => text.replace(/[‎‏‪-‮⁦-⁩­﻿]/g, "").replace(/\s+/g, " ").trim();

function textOf(p) {
  let out = "";
  (function walk(node) {
    for (const c of node.children) {
      if (isFallback(c) || is(c, "p")) continue;  // nested paragraphs (text boxes) are read on their own
      if (is(c, "t")) out += c.textContent;
      else if (is(c, "tab") || is(c, "br") || is(c, "cr")) out += " ";
      else if (is(c, "noBreakHyphen")) out += "-";
      walk(c);
    }
  })(p);
  return tidy(out);
}

// a text box is a drawing too, but its text is read, so it is not counted
const countImages = node => [...node.children].reduce((n, c) => isFallback(c) ? n
  : n + ((is(c, "drawing") || is(c, "pict")) && !c.getElementsByTagNameNS(W, "txbxContent").length) + countImages(c), 0);

/** A number, letter or bullet typed at the start of a line: [marker, the rest of the line]. */
export function typedMarker(text) {
  const q = text.match(/^שאלה\s+(?:מס(?:פר|')\s*)?(\d{1,2})\s*[-–:.)]?\s*$/);
  if (q) return [["number", +q[1]], ""];
  const m = text.match(/^(?:שאלה\s+(?:מס(?:פר|')\s*)?)?(\d{1,2})\s*[.):](?!\d)\s*/);
  if (m && m[0].length < text.length) return [["number", +m[1]], text.slice(m[0].length)];
  const letter = text.match(/^\(?([א-ת])\s?[.)]\s*(?=\S)/);
  if (letter) return [["letter", letter[1]], text.slice(letter[0].length)];
  if (/^[-–•*]\s*\S/.test(text)) return [["bullet", null], text.replace(/^[-–•*]\s*/, "")];
  return [null, text];
}

/** The marker Word shows before a numbered paragraph. counts: what each list reached so far, at each level. */
function listMarker(counts, id, level, [format, start]) {
  const count = counts[id] ||= [];
  const n = count[level] = (count[level] ?? start - 1) + 1;
  count.length = level + 1;  // deeper levels start again
  return format === "bullet" || format === "none" ? ["bullet", null]
    : format.startsWith("hebrew") || format.includes("Letter") ? ["letter", LETTERS[(n - 1) % LETTERS.length]] : ["number", n];
}

function readDocx(data) {
  let files;
  try {
    files = unzipSync(data, { filter: f => {
      if (!["word/document.xml", "word/numbering.xml", "word/styles.xml"].includes(f.name)) return false;
      if (f.originalSize > MAX_XML) throw bad("big");
      return true;
    } });
  } catch (e) { throw bad(e.message === "big" ? "הקובץ גדול מדי." : UNREADABLE); }
  const root = xml(files, "word/document.xml"), styles = xml(files, "word/styles.xml");
  if (!root) throw bad("זה אינו קובץ Word מסוג docx.");
  const formats = numbering(xml(files, "word/numbering.xml")), byStyle = {};
  for (const s of styles ? childrenOf(styles, "style") : []) byStyle[attr(s, "styleId")] = child(s, "pPr", "numPr");

  const counts = {}, out = [], tables = [];
  // Paragraphs in order; a real table comes as one item, a layout table as the paragraphs inside it.
  function* items() {
    for (const p of blocks(root, true)) {
      if (!is(p, "tbl")) { yield p; continue; }
      const grid = gridOf(p);
      if (isRealTable(grid.rows)) yield grid;
      else yield* blocks(p);
    }
  }
  let gap = false;
  for (const p of items()) {
    if (p.rows) {
      const text = tableText(p.rows, "asis");
      tables.push({ ...p, text });
      out.push({ text, marker: null, gap: false });
      gap = false;
      continue;
    }
    let text = textOf(p), marker = null;
    if (!text) { gap = true; continue; }
    const num = child(p, "pPr", "numPr") || byStyle[attr(child(p, "pPr", "pStyle"), "val")];
    const id = num && attr(child(num, "numId"), "val");
    if (id && id !== "0") {
      const level = +(attr(child(num, "ilvl"), "val") || 0);
      marker = listMarker(counts, id, level, formats[id]?.[level] || ["decimal", 1]);
    } else [marker, text] = typedMarker(text);
    out.push({ text, marker, gap });
    gap = false;
  }
  if (!out.length) throw bad("לא נמצא טקסט בקובץ. ייתכן שהשאלון הוא תמונה סרוקה.");
  const warnings = [], images = countImages(root);
  if (images) warnings.push(`נמצאו בקובץ תמונות או ציורים (${images}). הם לא יוקראו. אם הם נחוצים לשאלות, כדאי להוסיף להם תיאור.`);
  if (root.getElementsByTagNameNS(MATH, "oMath").length) warnings.push("נמצאו בקובץ נוסחאות. הן לא יוקראו, ויש לכתוב אותן במילים.");
  return [out, warnings, tables];
}

/* PDF */
const HEBREW = /[֐-׿]/;

/** Rebuild the lines of a page from its positioned pieces of text. */
export function linesOf(items) {
  const rows = [];
  for (const it of items) {
    if (!it.str.trim()) continue;
    const x = it.transform[4], y = it.transform[5], size = Math.hypot(it.transform[2], it.transform[3]) || 10;
    let row = rows.find(r => Math.abs(r.y - y) < Math.min(r.size, size) * .5);
    if (!row) rows.push(row = { y, size, items: [] });
    row.items.push({ str: it.str, x, end: x + it.width, size });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map(({ items: row }) => {
    const rtl = row.some(i => HEBREW.test(i.str));
    row.sort((a, b) => rtl ? b.x - a.x : a.x - b.x);
    if (rtl) {  // English or numbers inside a Hebrew line run left to right
      for (let i = 0; i < row.length; i++) {
        let j = i;
        while (j < row.length && /[A-Za-z0-9]/.test(row[j].str) && !HEBREW.test(row[j].str)) j++;
        if (j > i + 1) row.splice(i, j - i, ...row.slice(i, j).reverse());
        i = Math.max(i, j - 1);
      }
    }
    const line = tidy(row.map((it, i) => {
      const last = row[i - 1], space = last && Math.max(it.x - last.end, last.x - it.end) > it.size * .12;
      // "?2024" inside a Hebrew line is "2024?" as it looks on the page
      return (space ? " " : "") + (rtl && !HEBREW.test(it.str) ? it.str.replace(/^([?!.,:;]+)(?=[A-Za-z0-9])(.*)$/, "$2$1") : it.str);
    }).join(""));
    const mirrored = rtl && /(^|\s)\)\S/.test(line) && /\S\((?=[\s.,:;?!]|$)/.test(line) && !/(^|\s)\(\S/.test(line);
    return mirrored ? line.replace(/[()]/g, c => MIRROR[c]) : line;
  }).filter(Boolean);
}

async function pagesOf(data) {
  const pdfjs = await import("./lib/pdf.js");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("./lib/pdf.worker.js", import.meta.url).href;
  const task = pdfjs.getDocument({ data, isEvalSupported: false, verbosity: 0 });
  try {
    const pdf = await task.promise, pages = [];
    for (let i = 1; i <= pdf.numPages; i++) pages.push(linesOf((await (await pdf.getPage(i)).getTextContent()).items));
    return pages;
  } catch { throw bad("לא ניתן לפתוח את קובץ ה-PDF. ייתכן שהוא פגום או מוגן בסיסמה."); }
  finally { task.destroy(); }
}

/** Some PDFs store Hebrew backwards. Final letters (ם ן ץ ף ך) then open words instead of closing them. */
export function isReversed(lines) {
  const text = lines.join(" "), count = re => (text.match(re) || []).length;
  return count(/(?<![א-ת])[םןץףך][א-ת]/g) > count(/[א-ת][םןץףך](?![א-ת])/g);
}

const back = text => [...text].reverse().join("");
const MIRROR = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<" };
export const flip = line => back(line).replace(/[()[\]{}<>]/g, c => MIRROR[c])
  .replace(/[A-Za-z0-9](?:[A-Za-z0-9 .,:/%'-]*[A-Za-z0-9])?/g, back);

/** Remove page numbers, and the header or footer that repeats on every page. */
export function dropHeaders(pages) {
  pages = pages.map(p => [...p]);
  const same = line => line.replace(/\d+/g, "#");
  for (const end of [0, -1]) for (let i = 0; i < 2; i++) {
    const filled = pages.filter(p => p.length);
    const repeated = filled.length >= 3 && new Set(filled.map(p => same(p.at(end)))).size === 1;
    for (const p of filled)
      if (repeated || /^[-–\s]*(?:עמוד\s*)?\d{1,3}(?:\s*(?:מתוך|\/)\s*\d{1,3})?[-–\s]*$/.test(p.at(end))) end ? p.pop() : p.shift();
  }
  return pages;
}

/** Join lines that were wrapped by the page width; a marker or a short line ends a paragraph. */
export function paragraphs(lines) {
  const width = lines.map(x => x.length).sort((a, b) => a - b)[Math.floor(lines.length * .9)] || 0, out = [];
  let wrapped = false;
  for (let line of lines) {
    line = line.replace(/^\.(\d{1,2}|[א-י])(?=\s)/, "$1.");  // ".1" is "1." in right-to-left order
    line = line.replace(/(?<=\S)\)\s([^()]*\S)\(/g, " ($1)");  // mirrored brackets: "word) inside( word"
    const [marker, text] = typedMarker(line);
    if (wrapped && !marker) out.at(-1).text += " " + text;
    else out.push({ text, marker, gap: false });
    wrapped = line.length >= .72 * width && !/[.?!:]$/.test(line);
  }
  return out;
}

async function readPdf(data) {
  const pages = await pagesOf(data), empty = pages.filter(p => !p.length).length;
  if (empty === pages.length) throw bad("לא נמצא טקסט בקובץ ה-PDF. כנראה שהוא סרוק כתמונה. יש להשתמש בקובץ Word של השאלון.");
  let lines = dropHeaders(pages).flat();
  if (isReversed(lines)) lines = lines.map(flip);
  const warnings = ["בקובץ PDF החלוקה לשורות ולשאלות פחות מדויקת. אם יש קובץ Word של השאלון, עדיף להשתמש בו. תמונות ונוסחאות לא יוקראו."];
  if (empty) warnings.push(`ב-${empty} עמודים לא נמצא טקסט. ייתכן שהם סרוקים, והם לא יוקראו.`);
  return [paragraphs(lines), warnings];
}

/* Questions, answers and the parts of the exam */
const HEADING = /^(טקסט|תמונה|משימה|חלק|פרק|קטע|נספח|מקור)\s+(?:מס(?:פר|')\s*)?([א-ת]'?|\d+)\s*[:.]?$/;
const PART = /^(?:חלק|פרק)\s+(?:מס(?:פר|')\s*)?(?:ה?(?:ראשון|שני|שלישי|רביעי|חמישי)|[א-י]'?|\d{1,2})(?![\p{L}\p{N}_])/u;
const words = text => text.split(/\s+/).filter(Boolean);

function groups(list) {
  const parts = [];
  let now = null;
  const start = (kind, title, line) => parts.push(now = { kind, title, lines: [line], answers: 0 });
  for (const { text, marker, gap } of list) {
    const [kind, value] = marker || [];
    if (kind === "number") start("question", `שאלה ${value}`, `שאלה ${value}. ${text}`.trim());
    else if (kind === "letter") {
      // א, ב, ג directly after a question are its answers; any other lettered line opens a section.
      if (now && now.kind === "question" && value === LETTERS[now.answers] && !now.closed) {
        now.answers++;
        now.lines.push(`תשובה ${value}'. ${text}`);
      } else start("section", `סעיף ${value}`, `סעיף ${value}'. ${text}`);
    } else if (kind === "bullet" && now) {
      now.closed = true;
      now.lines.push(text);
    } else if (HEADING.test(text) || PART.test(text) && words(text).length <= 12) start("passage", text, text);
    else if (now && (now.kind === "passage" || !gap && !now.answers)) {
      now.closed = true;
      now.lines.push(text);
    } else start("passage", text, text);
  }
  return parts;
}

/** The whole text, with an empty line between questions; more than one piece only for the exam's own parts. */
export function split(list) {
  const found = groups(list), parts = [];
  let heads = found.flatMap((g, i) => g.kind === "passage" && PART.test(g.lines[0]) && words(g.lines[0]).length <= 12 ? [i] : []);
  // A part of the exam has questions in it. A list of the parts, as in the instructions, does not divide the text.
  heads = heads.filter((i, k) => found.slice(i, heads[k + 1]).some(g => g.kind !== "passage"));
  found.forEach((group, i) => {
    const head = heads.includes(i);
    if (head || !parts.length)
      parts.push({ title: head ? group.lines[0].replace(/[:. ]+$/, "") : heads.length ? "פתיחה" : "השאלון", text: "" });
    parts.at(-1).text = (parts.at(-1).text + "\n\n" + group.lines.join("\n")).trim();
  });
  return parts;
}

export async function parse(buffer) {
  const data = new Uint8Array(buffer);
  if (data.length > 40 * 2 ** 20) throw bad("הקובץ גדול מדי (עד 40MB).");
  if ([0xd0, 0xcf, 0x11, 0xe0].every((b, i) => data[i] === b)) {  // an old Word file (.doc), or a docx locked with a password
    const [paragraphs, images] = readDoc(data);
    const counts = {}, list = paragraphs.map(({ text, gap, list }) => {
      if (list) return { text, marker: listMarker(counts, list[0], list[1], list[2]), gap };
      const [marker, rest] = typedMarker(text);
      return { text: rest, marker, gap };
    });
    const numbered = paragraphs.some(p => p.list);
    if (!list.length) throw bad("לא נמצא טקסט בקובץ. ייתכן שהשאלון הוא תמונה סרוקה.");
    const warnings = [numbered ? "זה קובץ Word ישן (doc). טבלאות מופיעות בו תא אחרי תא, וכדאי לבדוק שמספור השאלות והסעיפים נכון."
      : "זה קובץ Word ישן (doc). טבלאות מופיעות בו תא אחרי תא. כדאי לעבור על הטקסט."];
    if (images) warnings.push(`נמצאו בקובץ תמונות או ציורים (${images}). הם לא יוקראו. אם הם נחוצים לשאלות, כדאי להוסיף להם תיאור.`);
    return { parts: split(list), warnings, tables: [], legacy: true };
  }
  const isPdf = String.fromCharCode(...data.subarray(0, 1024)).includes("%PDF-");
  const [list, warnings, tables = []] = isPdf ? await readPdf(data) : readDocx(data);
  return { parts: split(list), warnings, tables };
}
