import { parse, tableText } from "./document.js";
import * as drive from "./drive.js";
import * as google from "./google.js";
import { log, logging, since } from "./log.js";
import { zipSync } from "./lib/fflate.js";
import { narrowQuery } from "./a11y.js";
import { hasWords } from "./hebrew.js";

const $ = id => document.getElementById(id);
const PRIVACY = "הקובץ נקרא בדפדפן שלך ולא נשמר באתר. טקסט השאלון נשלח ל-Google. בשימוש חינמי Google רשאית להשתמש בו לשיפור מוצריה, ובודקים אנושיים עשויים לקרוא אותו. אין להעלות מבחן חסוי או פרטים אישיים של תלמידים."
  + (logging ? " האתר שומר רישום של השימוש ושל התקלות, כדי לתקן אותן, בלי תוכן השאלון, בלי שם הקובץ ובלי פרטים מזהים." : "");
const letterCount = texts => texts.join("").replace(/\s/g, "").length;
const state = { hasKey: Boolean(google.load("key")), parts: [], nextId: 1, name: "שאלון", review: [], recording: null, busy: null,
  missed: { ids: [], why: "" } };  // parts the last improvement did not reach, because Google was busy
const player = new Audio();  // one part
const full = new Audio();    // the whole text
let previewButton = null;

function say(el, text, isError = false) {
  el.textContent = text;
  el.classList.toggle("error", isError);
}

/* Steps: key (once) -> file -> text and recording */
function show(changeKey = false) {
  stopPreview();
  const ready = state.hasKey && !changeKey;
  $("keySection").hidden = ready;
  $("back").hidden = !(state.hasKey && changeKey);
  $("modeBar").hidden = !state.hasKey;
  $("replaceKey").hidden = $("deleteKey").hidden = !ready;
  $("fileSection").hidden = $("usage").hidden = !ready;
  for (const id of ["voiceSection", "partsSection", "dock"]) $(id).hidden = !(ready && state.parts.length);
  full.pause();
  if (!ready) return;
  if (drive.enabled) drive.prepare().catch(() => {});  // explained when the button is pressed
  if (state.parts.length) drawParts();  // text areas can only be sized while visible
  drawUsage();
}

const settings = () => ({ voice: $("voice").value, gender: $("gender").value, speed: +$("speed").value });

/* Parts */
function stopPreview() {
  player.pause();
  if (previewButton) previewButton.textContent = previewButton.dataset.label;
  previewButton = null;
  drawPick();
}
player.onended = stopPreview;
let lastPreview = { key: "", url: "" };
const forget = button => { delete button.dataset.ready; button.textContent = button.dataset.label; };

/** Reads text aloud with the button that asked for it; the button then stops it. event: the log line. */
async function preview(button, text, status, event) {
  button.dataset.label ||= button.textContent;
  const same = previewButton === button;
  stopPreview();
  if (same) return;
  full.pause();
  if (button.dataset.ready) {  // made already, but the browser would not start it by itself: this click may
    delete button.dataset.ready;
    try { await player.play(); previewButton = button; button.textContent = "עצירה"; say(status, ""); }
    catch (err) { say(status, err.message, true); }
    return;
  }
  button.disabled = true;
  const started = Date.now(), key = JSON.stringify([text, settings()]);
  try {
    if (lastPreview.key !== key) {  // the same text again is played from memory, without using the quota
      say(status, "מכין הקראה…");
      const { blob, seconds } = await google.record([text], settings(), new AbortController().signal);
      log(event, { details: `${seconds} שניות הקלטה, ${letterCount([text])} אותיות`, seconds: since(started) });
      URL.revokeObjectURL(lastPreview.url);
      lastPreview = { key, url: URL.createObjectURL(blob) };
    }
    stopPreview();
    player.src = lastPreview.url;
    document.querySelectorAll("[data-ready]").forEach(forget);
    try { await player.play(); }
    catch (err) {
      if (err.name !== "NotAllowedError") throw err;
      // iPhone: after a long wait the browser does not start sound without a new tap
      button.dataset.ready = "1";
      button.textContent = "▶ השמעה";
      say(status, "ההקראה מוכנה. לחיצה על \"▶ השמעה\" תתחיל אותה.");
      return;
    }
    previewButton = button;
    button.textContent = "עצירה";
    say(status, "");
  } catch (err) {
    say(status, err.message, true);
    log(event + " נכשלה", { error: err.message, seconds: since(started) });
  } finally {
    button.disabled = false;
    drawUsage();
    drawPick();
  }
}

/* Text not to be read: kept in the text between ⟦ ⟧, so that it moves with every edit, and painted grey behind it */
const titleFrom = text => text.trim().split("\n")[0].split(/\s+/).slice(0, 5).join(" ").slice(0, 40);
const SKIP = /⟦[^⟦⟧]*⟧/g;
/** [from, to) of each passage not to be read, the signs included. */
const skipped = text => [...text.matchAll(SKIP)].map(m => [m.index, m.index + m[0].length]);
/** What is read aloud: without the passages not to be read, and without a sign left alone. */
const spoken = text => text.replace(SKIP, " ").replace(/[⟦⟧]/g, "").replace(/[ \t]{2,}/g, " ").replace(/[ \t]+$/gm, "");
function paint(back, text) {
  const out = [];
  let at = 0;
  for (const [from, to] of skipped(text)) {
    out.push(text.slice(at, from), Object.assign(document.createElement("mark"), { textContent: text.slice(from, to) }));
    at = to;
  }
  out.push(text.slice(at) + "\n\u200b");  // a last empty line has height in the text box too
  back.replaceChildren(...out);
}

/* A passage selected in one part: listen to it, or keep it out of the reading */
let picked = null;  // {i, from, to, off: true when it is all inside passages not read} in state.parts[i].text
function watchPick(area, i) {
  const check = () => requestAnimationFrame(() => {
    if (document.activeElement !== area) return;
    const from = area.selectionStart, to = area.selectionEnd, inside = skipped(area.value).find(([a, b]) => a < to && b > from || a < from && from < b);
    if (to > from && hasWords(area.value.slice(from, to))) picked = { i, from, to, off: Boolean(inside) && !hasWords(spoken(area.value.slice(from, to))) };
    else if (inside) picked = { i, from: inside[0], to: inside[1], off: true };  // the cursor in a passage not read: offer to bring it back
    else if (picked?.i === i || !picked) picked = null;
    drawPick();
  });
  for (const name of ["select", "mouseup", "keyup", "touchend", "focus", "input"]) area.addEventListener(name, check);
  area.addEventListener("selectionchange", check);  // where supported: the handles dragged on a phone
}
document.addEventListener("selectionchange", () => {
  const area = document.activeElement;
  if (area?.matches?.(".part textarea")) area.dispatchEvent(new Event("selectionchange"));
});
/** Where the picked text is on the screen, measured on the layer behind its text box, which holds the same text. */
function pickedBox() {
  const back = picked && document.querySelectorAll(".part .text-back")[picked.i];
  if (!back) return null;
  const range = document.createRange(), walker = document.createTreeWalker(back, NodeFilter.SHOW_TEXT);
  let at = 0, start = false, node;
  while ((node = walker.nextNode())) {
    const end = at + node.length;
    if (!start && picked.from <= end) { range.setStart(node, picked.from - at); start = true; }
    if (start && picked.to <= end) { range.setEnd(node, picked.to - at); return range.getBoundingClientRect(); }
    at = end;
  }
  return null;
}
/** Just above the phone's keyboard when it is open, otherwise just above the bar at the bottom;
 * at the top of the screen instead when that would cover the picked text. */
function placePick() {
  const bar = $("pick");
  if (bar.hidden) return;
  const view = window.visualViewport, under = view ? Math.max(0, innerHeight - view.height - view.offsetTop) : 0;
  const keyboard = under > 100, dock = $("dock").hidden || keyboard ? 0 : $("dock").getBoundingClientRect().height;
  const bottom = under + dock + 8, top = (view ? view.offsetTop : 0) + 8, high = bar.offsetHeight;
  const box = pickedBox(), low = innerHeight - bottom - high;  // where the bar's top edge is at the bottom
  const up = box && box.height && box.bottom > low - 8 && box.top < low + high && box.top > top + high + 8;
  bar.style.top = up ? top + "px" : "auto";
  bar.style.bottom = up ? "auto" : bottom + "px";
}
window.visualViewport?.addEventListener("resize", placePick);
window.visualViewport?.addEventListener("scroll", placePick);
addEventListener("scroll", placePick, { passive: true });
new ResizeObserver(placePick).observe($("dock"));
function drawPick() {
  const bar = $("pick"), busy = previewButton === $("pickListen") || $("pickListen").disabled || $("pickListen").dataset.ready;
  if (!picked && !busy) { bar.hidden = true; return; }
  bar.hidden = false;
  if (picked) {
    const text = state.parts[picked.i].text.slice(picked.from, picked.to).replace(/[⟦⟧]/g, "");
    $("pickWhat").textContent = picked.off ? "הקטע הזה לא יוקרא." : `הקטע המסומן (${letterCount([text]).toLocaleString("he")} אותיות):`;
    $("pickSkip").textContent = picked.off ? "↩ להחזיר להקראה" : "🚫 לא להקריא";
  }
  const u = google.usage().speech, left = Math.max(0, u.limit - u.used);
  $("pickCost").textContent = `האזנה לקטע משתמשת בבקשה אחת מהמכסה היומית, כמו הקלטה. נשארו היום כ-${left}.`;
  $("pickCost").classList.toggle("error", left <= 2);
  $("pickSkip").disabled = !picked;
  $("pickListen").hidden = Boolean(picked?.off) && previewButton !== $("pickListen");
  placePick();
}
document.addEventListener("pointerdown", e => {  // a click elsewhere puts the bar away, unless it is reading
  if (!picked || e.target.closest("#pick, .part textarea")) return;
  picked = null; drawPick();
});
$("pickClose").onclick = () => { picked = null; if (previewButton === $("pickListen")) stopPreview(); forget($("pickListen")); say($("pickStatus"), ""); drawPick(); };
$("pickListen").onclick = () => {
  if (!picked && !$("pickListen").dataset.ready && previewButton !== $("pickListen")) return;
  const text = picked ? spoken(state.parts[picked.i].text.slice(picked.from, picked.to)) : "";
  preview($("pickListen"), text, $("pickStatus"), "האזנה לקטע");
};
/** Marks the picked passage as not to be read, or brings it back; passages it touches join it. */
$("pickSkip").onclick = () => {
  if (!picked) return;
  const { i, off } = picked, part = state.parts[i], text = part.text;
  let { from, to } = picked;
  for (const [a, b] of skipped(text)) if (a < to && b > from) { from = Math.min(from, a); to = Math.max(to, b); }
  while (from < to && /\s/.test(text[from])) from++;
  while (to > from && /\s/.test(text[to - 1])) to--;
  const inner = text.slice(from, to).replace(/[⟦⟧]/g, "");
  part.text = text.slice(0, from) + (off ? inner : `⟦${inner}⟧`) + text.slice(to);
  const el = $("parts").children[i], area = el.querySelector("textarea");
  area.value = part.text;
  area.dispatchEvent(new Event("input"));  // sizes the box, paints the marks, and drops a sound made of the old text
  say(el.querySelector(".status"), off ? "הקטע יוקרא שוב." : "הקטע המסומן באפור לא יוקרא. כדי להחזיר אותו, לוחצים עליו ובוחרים \"להחזיר להקראה\".");
  picked = null;
  area.blur();  // the keyboard goes away, and the marked text can be seen
  drawPick();
};

function drawParts() {
  picked = null;
  stopPreview();
  $("parts").replaceChildren(...state.parts.map((part, i) => {
    const el = $("partTemplate").content.cloneNode(true).firstElementChild;
    const get = s => el.querySelector(s), area = get("textarea"), status = get(".status");
    get(".title").value = part.title;
    get(".title").oninput = e => { part.title = e.target.value; };
    get(".include").checked = part.include;
    el.classList.toggle("off", !part.include);
    get(".include").onchange = e => { part.include = e.target.checked; el.classList.toggle("off", !part.include); };
    area.value = part.text;
    const back = get(".text-back");
    const fit = () => { area.style.height = "auto"; area.style.height = area.scrollHeight + 4 + "px"; paint(back, area.value); };
    area.oninput = () => {
      part.text = area.value; fit();
      const listen = get(".listen");
      if (listen.dataset.ready) forget(listen);  // the sound made is of the old text
    };
    requestAnimationFrame(fit);
    watchPick(area, i);

    get(".listen").onclick = e => preview(e.currentTarget, spoken(part.text), status, "האזנה לחלק");
    get(".listen").hidden = state.parts.length === 1;  // the bar at the bottom plays the whole text
    get(".split").onclick = () => {
      const at = area.selectionStart, cut = skipped(part.text).some(([a, b]) => a < at && at < b);
      // inside a passage not read: each side keeps it closed, so that neither side starts reading it
      const first = part.text.slice(0, at).trim() + (cut ? "⟧" : ""), rest = (cut ? "⟦" : "") + part.text.slice(at).trim();
      if (!part.text.slice(0, at).trim() || !part.text.slice(at).trim()) return say(status, "יש להציב את הסמן באמצע הטקסט, במקום הפיצול.");
      part.text = first;
      state.parts.splice(i + 1, 0, newPart({ title: titleFrom(spoken(rest)) || titleFrom(rest.replace(/[⟦⟧]/g, "")), text: rest, include: part.include }));
      drawParts();
    };
    get(".merge").hidden = i === state.parts.length - 1;
    get(".merge").onclick = () => {
      part.text += "\n" + state.parts[i + 1].text;
      state.parts.splice(i + 1, 1);
      drawParts();
    };
    return el;
  }));
}

const newPart = p => ({ id: state.nextId++, title: p.title, text: p.text, include: p.include ?? true });

async function load(text, read, source) {
  if (state.parts.length && !confirm("לפתוח שאלון חדש? השינויים בטקסט הנוכחי יימחקו.")) return;
  say($("fileStatus"), text);
  $("warnings").hidden = true;
  try {
    const data = await read();
    log("קובץ נפתח", { details: `${source}, ${/\.pdf$/i.test(data.name) ? "PDF" : data.legacy ? "Word ישן (doc)" : "Word"}, ${Math.ceil(data.bytes / 1024)} KB, `
      + `${data.parts.length} חלקים, ${letterCount(data.parts.map(p => p.text))} אותיות` + (data.warnings.length ? `, ${data.warnings.length} אזהרות` : "") });
    state.name = data.name.replace(/\.(docx?|pdf)$/i, "");
    state.parts = data.parts.map(newPart);
    say($("fileStatus"), `${data.name}: הקובץ נפתח${state.parts.length > 1 ? ` ונמצאו בו ${state.parts.length} חלקים` : ""}. כדאי לעבור על הטקסט לפני ההאזנה.`);
    $("warnings").replaceChildren(...data.warnings.map(w => Object.assign(document.createElement("li"), { textContent: w })));
    $("warnings").hidden = !data.warnings.length;
    say($("refineStatus"), "");
    news("");
    closeReview();
    show();
    if (data.tables?.length) await askTables(data.tables);
  } catch (err) {
    say($("fileStatus"), err.message, true);
    log("קובץ לא נפתח", { details: source, error: err.message });
  }
}

/* Tables: the teacher picks how each is read. The site arranges the text itself: no AI, no quota. */
const short = (text, n = 110) => text.length > n ? text.slice(0, n).replace(/\s+\S*$/, "") + "…" : text;
function askTable(table, k, all) {
  const box = $("tableAsk"), rows = table.rows;
  $("tableAskTitle").textContent = all > 1 ? `נמצאה טבלה בשאלון (${k + 1} מתוך ${all})` : "נמצאה טבלה בשאלון";
  $("tableAskWhich").textContent = `${rows.length} שורות ו-${Math.max(...rows.map(r => r.length))} עמודות. כך היא מתחילה:`;
  const header = $("tableHeader");
  header.checked = table.header;
  const draw = () => {  // the preview and the examples follow the headings box
    const preview = document.createElement("table");
    for (const [i, r] of rows.slice(0, 3).entries()) {
      const tr = preview.insertRow();
      for (const v of r) tr.append(Object.assign(document.createElement(i || !header.checked ? "td" : "th"), { textContent: short(v, 40) }));
    }
    $("tablePreview").replaceChildren(preview);
    for (const b of box.querySelectorAll("[data-order]")) {
      const example = b.querySelector(".example");
      const lines = tableText(rows, b.dataset.order, header.checked).split("\n");
      if (example) example.textContent = "לדוגמה: " + short(b.dataset.order === "asis" ? lines.slice(0, 5).join(", ") + "…" : lines[0]);
    }
  };
  header.onchange = draw;
  draw();
  return new Promise(done => {
    const pick = order => { box.close(); table.header = header.checked; done(order); };
    for (const b of box.querySelectorAll("[data-order]")) b.onclick = () => pick(b.dataset.order);
    box.oncancel = e => { e.preventDefault(); pick("asis"); };  // Esc: leave the table as it is
    box.showModal();
  });
}
async function askTables(tables) {
  const chosen = [], other = [];
  for (const [k, table] of tables.entries()) {
    const order = await askTable(table, k, tables.length);
    chosen.push(order);
    if (order === "other") { other.push(table); continue; }
    if (order === "asis") continue;
    const part = state.parts.find(p => p.text.includes(table.text));
    if (part) part.text = part.text.replace(table.text, () => tableText(table.rows, order, table.header));
  }
  log("טבלה בשאלון", { details: `${tables.length} טבלאות: ${chosen.map(o => ({ rows: "לפי שורות", columns: "לפי עמודות", asis: "כמו שהיא", other: "משהו אחר" })[o]).join(", ")}` });
  drawParts();
  const arranged = chosen.filter(o => o === "rows" || o === "columns").length;
  if (other.length) {
    const wishes = $("wishes"), lines = other.map(t => `את הטבלה שמתחילה ב"${short(t.rows[0].filter(Boolean).join(", "), 60)}" להקריא כך: `);
    wishes.value = (wishes.value.trim() ? wishes.value.trim() + "\n" : "") + lines.join("\n");
    google.store("wishes", wishes.value);
    $("refineBox").scrollIntoView({ block: "center" });
    wishes.focus();
    wishes.setSelectionRange(wishes.value.length, wishes.value.length);
    $("refineBox").classList.add("flash");
    setTimeout(() => $("refineBox").classList.remove("flash"), 2600);
    news("כתבו בתיבה \"הנחיות מיוחדות לשיפור\" איך להקריא את הטבלה, ואחר כך לחצו על \"שיפור הטקסט להקראה בעזרת AI\"." + (arranged ? " שאר הטבלאות כבר סודרו בטקסט." : ""));
  } else if (arranged) news(arranged > 1 ? "✓ הטבלאות סודרו בטקסט לפי הבחירה. כדאי לעבור עליהן בעורך לפני ההקלטה." : "✓ הטבלה סודרה בטקסט לפי הבחירה. כדאי לעבור עליה בעורך לפני ההקלטה.");
}

const opened = async (name, buffer) => ({ name, bytes: buffer.byteLength, ...await parse(buffer) });
const openFile = file => file && load("קורא את הקובץ…", async () => {
  if (!/\.(docx?|pdf)$/i.test(file.name)) throw new Error("אפשר לבחור קובץ Word או PDF.");
  let buffer;
  try { buffer = await file.arrayBuffer(); }
  catch {  // the browser's own message is in English: the file changed, moved or is still syncing after it was picked
    throw new Error("הדפדפן לא הצליח לקרוא את הקובץ. זה קורה כשהקובץ השתנה או הועבר אחרי שנבחר, או כשהוא בתיקיית OneDrive ועדיין לא ירד למחשב. כדאי לסגור אותו ב-Word ולבחור אותו שוב.");
  }
  return opened(file.name, buffer);
}, "מהמחשב");

$("drive").hidden = !drive.enabled;
$("drive").onclick = async () => {
  $("drive").disabled = true;
  say($("fileStatus"), "");
  try {
    const picked = await drive.pick();
    if (picked) await load("מביא את הקובץ מ-Drive…", async () => opened(picked.name, await picked.read()), "מ-Drive");
  } catch (err) {
    say($("fileStatus"), err.message, true);
    log("Drive נכשל", { error: err.message });
  }
  $("drive").disabled = false;
};

/* Bottom bar: what is happening now, seen from anywhere in the page */
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const TITLE = document.title;

/* Something to read while waiting, a new one every few seconds */
const TIPS = {
  record: [
    "☕ זה זמן טוב לכוס קפה. אנחנו ממשיכים לעבוד.",
    "🎧 לפני שמעבירים לתלמיד, כדאי להאזין להקלטה עד הסוף.",
    "🗂 אחרי ההקלטה אפשר להוריד גם קובץ נפרד לכל שאלה.",
    "🔁 ההאזנה וההורדה משתמשות באותה הקלטה, כך שהמכסה לא נספרת פעמיים.",
    "♿ בכפתור \"נגישות\" אפשר להגדיל את הטקסט באתר.",
    "💬 יש רעיון לשיפור? אפשר לכתוב לנו בתחתית העמוד.",
    "🌱 כל הקלטה כזו עוזרת לתלמיד לגשת למבחן בביטחון.",
  ],
  refine: [
    "✨ השינויים יוצגו לאישור. שום דבר לא משתנה בלי האישור שלך.",
    "☕ רגע של שקט. ה-AI עובר על הטקסט שורה אחרי שורה.",
    "📝 אפשר לבחור לכל שינוי בנפרד אם לקבל אותו.",
    "🔢 מספרים, קיצורים וסימנים מסודרים כך שיוקראו נכון.",
    "💬 יש רעיון לשיפור? אפשר לכתוב לנו בתחתית העמוד.",
  ],
};

function busy(kind, text) {
  clearInterval(busy.timer);
  state.busy = kind;
  awake(Boolean(kind));
  $("work").hidden = $("stay").hidden = !kind;
  $("cancel").hidden = !kind;
  document.body.classList.toggle("refining", kind === "refine");
  $("editor").inert = kind === "refine";  // an edit made now would be lost when the suggestions arrive
  document.title = kind ? "⏳ " + text : TITLE;
  if (kind) {
    const tips = kind === "refine" ? TIPS.refine : TIPS.record, first = Math.floor(Math.random() * tips.length);
    const started = Date.now(), tick = () => {
      const seconds = (Date.now() - started) / 1000;
      $("workTime").textContent = "עברו " + clock(seconds) + (seconds > 90 ? ". עדיין עובד, שאלון ארוך או עומס אצל Google לוקחים יותר זמן." : "");
      $("workTip").textContent = tips[(first + Math.floor(seconds / 8)) % tips.length];
    };
    $("workText").textContent = busy.text = text;
    $("progress").removeAttribute("value");
    news("");
    tick();
    busy.timer = setInterval(tick, 1000);
  }
  drawDock();
}

google.live.status = text => { if (state.busy) $("workText").textContent = text || busy.text; };

/* A phone that turns its screen off may cut the connection in the middle of a recording */
let lock = null;
async function awake(on) {
  try {
    if (on) lock = await navigator.wakeLock?.request("screen");
    if (lock && !state.busy) { lock.release(); lock = null; }
  } catch { /* not offered here */ }
}
// the browser lets go of the lock whenever the page leaves the screen; take it again on return
document.addEventListener("visibilitychange", () => { if (!document.hidden && state.busy && (!lock || lock.released)) awake(true); });

function news(text, isError = false, go = false, saving = null) {
  $("news").hidden = !text;
  $("news").classList.toggle("bad", isError);
  $("newsText").textContent = text;
  $("newsGo").hidden = !go;
  $("newsSave").hidden = !saving;
  $("newsSave").onclick = saving;
}
$("newsClose").onclick = () => news("");
$("newsGo").onclick = () => { news(""); $("partsSection").scrollIntoView(); };

/* Today's use of the free Google quota */
function drawUsage() {
  const u = google.usage();
  for (const [id, data, label] of [["speechMeter", u.speech, "הקלטות והאזנות"], ["textMeter", u.text, "שיפורי טקסט"]]) {
    const [span, meter] = $(id).children, part = data.used / data.limit;
    span.textContent = `${label} היום: ${data.used} מתוך כ-${data.limit} (${data.tokens.toLocaleString("he")} טוקנים)`;
    Object.assign(meter, { max: data.limit, low: data.limit * .6, high: data.limit * .9, optimum: 0, value: data.used });
    $(id).classList.toggle("near", part >= .7);
  }
  const left = Math.max(0, u.speech.limit - u.speech.used), textLeft = Math.max(0, u.text.limit - u.text.used);
  const reset = new Date(u.reset).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
  const warn = [];
  if (left <= 3) warn.push(left ? `נשארו רק כ-${left} הקלטות להיום.` : "מכסת ההקלטות להיום כנראה נגמרה.");
  if (textLeft <= 4) warn.push(textLeft ? `נשארו רק כ-${textLeft} שיפורי טקסט להיום.` : "מכסת שיפורי הטקסט להיום כנראה נגמרה.");
  $("usageNote").textContent = `${warn.join(" ")} המכסה מתחדשת בשעה ${reset}.`.trim();
  $("usageNote").classList.toggle("error", warn.length > 0);
  state.left = { count: left, reset };
  drawDock();
}

/* AI changes: approve everything at once, or only the marked ones; the text around them can be typed over */
function closeReview() {
  state.review = [];
  $("review").hidden = true;
  $("editor").hidden = false;
  drawDock();
}

const changesOf = review => review.flatMap(r => r.pieces.filter(p => typeof p !== "string"));

/* Text between, before and after the changes, so there is a place to type everywhere */
function spaced(pieces) {
  const out = [""];
  for (const p of pieces) {
    if (typeof p === "string") out[out.length - 1] += p;
    else out.push(p, "");
  }
  return out;
}

function drawReview() {
  const all = changesOf(state.review), marks = new Map();
  const buttons = () => {
    const n = all.filter(c => c.on).length;
    $("accept").textContent = n === all.length ? `אישור כל ${n} השינויים` : `אישור ${n} מתוך ${all.length} השינויים`;
    $("accept").disabled = !n;
    $("markAll").disabled = n === all.length;
    $("markNone").disabled = !n;
  };
  const mark = (change, on) => { change.on = on; marks.get(change).setAttribute("aria-pressed", on); };
  $("markAll").onclick = () => { all.forEach(c => mark(c, true)); buttons(); };
  $("markNone").onclick = () => { all.forEach(c => mark(c, false)); buttons(); };
  $("reviewText").replaceChildren(...state.review.flatMap(r => {
    const title = document.createElement("h3"), text = document.createElement("div");
    title.textContent = state.parts.find(p => p.id === r.id).title;
    text.className = "prose";
    text.append(...r.pieces.map((piece, i) => {
      if (typeof piece === "string") {
        const span = document.createElement("span");
        span.textContent = piece;
        span.contentEditable = "plaintext-only";
        span.spellcheck = false;
        span.setAttribute("role", "textbox");
        span.setAttribute("aria-label", "טקסט לעריכה");
        span.oninput = () => { r.pieces[i] = span.textContent; r.edited = true; span.classList.add("edited"); };
        return span;
      }
      const b = document.createElement("button");
      b.type = "button";
      b.className = "change" + (piece.safe ? "" : " wording");
      b.title = piece.safe ? "ניקוד, פיסוק או קיצור" : "שימו לב: כאן השתנו מילים";
      marks.set(piece, b);
      mark(piece, true);
      if (piece.old.trim()) b.append(Object.assign(document.createElement("del"), { textContent: piece.old }), " ");
      b.append(piece.new.trim() ? Object.assign(document.createElement("ins"), { textContent: piece.new }) : "(מחיקה)");
      b.onclick = () => { mark(piece, !piece.on); buttons(); };
      return b;
    }));
    const out = [title, text];
    if (r.note) {
      const note = document.createElement("p");
      note.className = "notice";
      note.textContent = "הערות:\n" + r.note;
      out.push(note);
    }
    return out;
  }));
  const wording = all.filter(c => !c.safe).length;
  $("reviewCount").textContent = all.length ? `${all.length} שינויים מוצעים.` + (wording ? ` ב-${wording} מהם, במסגרת אדומה, השתנו גם מילים.` : "")
    : "אין שינויים, יש רק הערות.";
  for (const id of ["accept", "markAll", "markNone"]) $(id).hidden = !all.length;
  $("rejectAll").textContent = all.length ? "דחיית השינויים" : "סיום";
  buttons();
  $("editor").hidden = true;
  $("review").hidden = false;
  drawDock();
}

function applyReview(chosen) {
  for (const r of state.review)
    state.parts.find(p => p.id === r.id).text = r.pieces.map(p => typeof p === "string" ? p : chosen(p) ? p.new : p.old).join("").trim();
  const n = changesOf(state.review).filter(chosen).length, typed = state.review.some(r => r.edited);
  log(n ? "שינויים אושרו" : "שינויים נדחו", { details: `${n} מתוך ${changesOf(state.review).length}` + (typed ? ", עם תיקון ידני" : "") });
  closeReview();
  drawParts();
  say($("refineStatus"), (n ? `הוכנסו ${n} שינויים.` : "שינויי ה-AI לא הוכנסו.") + (typed ? " התיקונים שהקלדת נשמרו." : ""));
  news("");
  $("partsSection").scrollIntoView();
}
$("accept").onclick = () => {
  const wording = changesOf(state.review).filter(c => c.on && !c.safe).length;
  if (!wording || confirm(`ב-${wording} מהשינויים המסומנים השתנו גם מילים, ולא רק ניקוד ופיסוק. לאשר?`)) applyReview(c => c.on);
};
$("rejectAll").onclick = () => applyReview(() => false);

/* Parts the last improvement did not reach: named, with a button that tries only them */
function stillMissed() { return state.parts.filter(p => state.missed.ids.includes(p.id) && p.include && p.text.trim()); }
function drawMissed() {
  const left = stillMissed();
  $("missed").hidden = !left.length || state.review.length > 0;
  if (!left.length) return;
  const names = left.map(p => `"${p.title}"`).join(", ");
  $("missedText").textContent = (left.length === 1 ? `החלק ${names} עדיין לא שופר. ` : `החלקים ${names} עדיין לא שופרו. `) + state.missed.why;
  $("refineMissed").disabled = Boolean(state.busy);
}

let working = null;
async function improve(parts) {
  if (!parts.length || state.busy) return;
  if (state.review.length) return news("יש קודם לאשר או לדחות את השינויים הקיימים.", true, true);
  stopPreview();
  full.pause();
  say($("refineStatus"), "");
  const doing = "הבינה המלאכותית משפרת את הטקסט…";
  busy("refine", doing);
  const stop = working = new AbortController(), started = Date.now();
  const about = `${parts.length} חלקים, ${letterCount(parts.map(p => p.text))} אותיות` + ($("wishes").value.trim() ? ", עם הוראות מיוחדות" : "")
    + (parts.length < state.parts.filter(p => p.include && p.text.trim()).length ? ", ניסיון חוזר לחלקים שלא שופרו" : "");
  const step = (i, n) => { if (n > 1) google.live.status(busy.text = `${doing} (שלב ${i} מתוך ${n})`); };
  try {
    const { suggestions, tokens, missed, error } = await google.refine(parts.map(({ id, text }) => ({ id, text })), $("wishes").value, stop.signal, step);
    busy(null);
    log("שיפור טקסט", { details: `${about}, ${changesOf(suggestions).length} שינויים מוצעים, ${tokens} טוקנים`
      + (missed.length ? `, ${missed.length} חלקים לא שופרו` : ""), error: error ? error.message : "", seconds: since(started) });
    const used = ` השיפור השתמש ב-${tokens.toLocaleString("he")} טוקנים.`;
    if (parts.every(p => state.parts.includes(p))) {  // the same questionnaire is still open
      state.missed = { ids: missed, why: error ? error.message : "" };
      const rest = missed.length ? ` ${missed.length === 1 ? "חלק אחד לא שופר" : `${missed.length} חלקים לא שופרו`}${error?.passing ? " בגלל עומס אצל Google" : ""}. אחרי האישור אפשר לנסות שוב רק ${missed.length === 1 ? "אותו" : "אותם"}.` : "";
      if (suggestions.length) {
        state.review = parts.map(p => {
          const found = suggestions.find(x => x.id === p.id);
          return { id: p.id, note: found ? found.note : "", pieces: spaced(found ? found.pieces : [p.text]) };
        });
        drawReview();
        news(`✓ השיפור מוכן: ${changesOf(state.review).length} שינויים מחכים לאישור שלך.` + rest + used, false, true);
      } else if (missed.length) {
        news("הבדיקה הסתיימה רק בחלק מהשאלון, ושם אין הצעות לשינוי." + rest.replace(" אחרי האישור", "") + used, true);
      } else news("✓ הבדיקה הסתיימה. אין הצעות לשינוי." + used);
      drawMissed();
    }
  } catch (err) {
    busy(null);
    if (!stop.signal.aborted && state.missed.ids.length) state.missed.why = err.message;  // the reason shown beside the retry button
    drawMissed();
    news(stop.signal.aborted ? "השיפור בוטל, והטקסט לא השתנה. ייתכן שהוא עדיין נספר במכסה." : "השיפור לא הצליח. " + err.message, !stop.signal.aborted);
    log(stop.signal.aborted ? "שיפור בוטל" : "שיפור נכשל", { details: about, error: stop.signal.aborted ? "" : err.message, seconds: since(started) });
  }
  drawUsage();
}
$("refine").onclick = () => improve(state.parts.filter(p => p.include && spoken(p.text).trim()));
$("refineMissed").onclick = () => improve(stillMissed());

/* The whole text: one recording, used both for listening and for downloading */
function wanted() {
  const parts = state.parts.map(p => ({ ...p, text: spoken(p.text) })).filter(p => p.include && p.text.trim()).map(({ title, text }) => ({ title, text }));
  return JSON.stringify({ ...settings(), name: state.name, parts });
}
const current = () => state.recording && state.recording.made === wanted() ? state.recording : null;

let narrow = narrowQuery();  // a phone, or big text: the three buttons share one row
const watchNarrow = () => narrow.addEventListener("change", () => drawDock());
watchNarrow();
addEventListener("textsize", () => { narrow = narrowQuery(); watchNarrow(); if (state.parts.length) drawDock(); });
function drawDock() {
  const ready = current(), playing = !full.paused, blocked = Boolean(state.busy) || state.review.length > 0;
  $("listenAll").textContent = playing ? "⏸ עצירה" : ready && full.currentTime > 0 && !full.ended ? "▶ המשך" : narrow.matches ? "▶ האזנה" : "▶ האזנה לכל הטקסט";
  $("listenAll").disabled = blocked && !playing;
  $("mp3").disabled = $("share").disabled = $("byQuestion").disabled = blocked;
  document.body.classList.toggle("reviewing", state.review.length > 0);
  $("refine").disabled = Boolean(state.busy);
  drawMissed();
  $("track").hidden = !(ready || playing);
  const left = state.left ? ` נשארו היום כ-${state.left.count} הקלטות.` : "";
  $("dockNote").textContent = state.busy ? "" : state.review.length ? "כדי להאזין יש קודם לאשר או לדחות את השינויים."
    : ready ? `ההקלטה מוכנה, ${clock(ready.seconds)} דקות.` + (ready.tokens ? ` היא השתמשה ב-${ready.tokens.toLocaleString("he")} טוקנים.` : "") + " לפני המבחן חשוב להאזין עד הסוף." + left
    : state.recording ? "הטקסט או ההגדרות השתנו, ולכן תיווצר הקלטה חדשה." + left
    : "ההאזנה וההורדה משתמשות באותה הקלטה. היא נוצרת פעם אחת, בלחיצה הראשונה." + left;
}

async function record() {
  const ready = current();
  if (ready) return ready;
  const made = wanted(), body = JSON.parse(made);
  if (!body.parts.length) throw new Error("לא נבחרו חלקים להקראה.");
  // A whole book once went to the recorder: it needed more requests than a day allows, and was cancelled again and again
  const texts = body.parts.map(p => p.text), needed = google.wholeTexts(texts).length, u = google.usage().speech;
  const left = Math.max(u.limit - u.used, 0), minutes = Math.round(letterCount(texts) / 8 / 60);
  if (needed > 3 && needed > left && !confirm(`הטקסט ארוך מאוד: כ-${minutes} דקות הקראה, שדורשות ${needed} בקשות ל-Google. `
    + `לפי מה שנספר במכשיר הזה נשארו היום כ-${left} בקשות, ולכן כנראה שההקלטה לא תושלם היום.\n\n`
    + `כדאי לבטל את הסימון "להקריא" בחלקים שלא צריך, או להקליט את השאלון בכמה ימים.\n\nלהתחיל בכל זאת?`)) return null;
  stopPreview();
  busy("record", "Google מקליטה את כל הטקסט. זה עשוי להימשך כמה דקות…");
  const stop = working = new AbortController(), started = Date.now();
  const about = `${body.parts.length} חלקים, ${letterCount(body.parts.map(p => p.text))} אותיות, קול ${body.voice}, מהירות ${body.speed}`;
  try {
    const { blob, seconds, suspect, tokens, questions } = await google.record(body.parts.map(p => p.text), body, stop.signal, (done, n, all) => {
      $("progress").value = done;
      if (all > 1) $("workText").textContent = `Google מקליטה את הטקסט, חלק ${n} מתוך ${all}…`;
    });
    log("הקלטה", { details: `${seconds} שניות הקלטה, ${about}, ${tokens} טוקנים` + (suspect ? ", אורך חשוד" : ""), seconds: since(started) });
    if (state.recording) URL.revokeObjectURL(state.recording.url);
    state.recording = { made, blob, url: URL.createObjectURL(blob), name: body.name, seconds, tokens, questions };
    full.src = state.recording.url;
    $("seek").max = seconds;
    $("seek").value = 0;
    if (suspect) news("אורך ההקלטה לא מתאים לאורך הטקסט. ייתכן שחלק נקטע או הוקרא פעמיים. חשוב להאזין עד הסוף.", true);
    return state.recording;
  } catch (err) {
    log(stop.signal.aborted ? "הקלטה בוטלה" : "הקלטה נכשלה", { details: about, error: stop.signal.aborted ? "" : err.message, seconds: since(started) });
    if (!stop.signal.aborted) throw err;
    if (err.partial) await offerPartial(err.partial, body.name);
    else news("ההקלטה בוטלה. ייתכן שהיא עדיין נספרה במכסה.");
    return null;
  } finally { busy(null); drawUsage(); }
}

/* Cancelled after some parts were recorded: those parts can still be downloaded, as one MP3. */
async function offerPartial(partial, name) {
  let made;
  try { made = await partial.make(); }
  catch { return news("ההקלטה בוטלה. ייתכן שהיא עדיין נספרה במכסה."); }
  const url = URL.createObjectURL(made.blob);
  news(`ההקלטה בוטלה אחרי ${partial.done} מתוך ${partial.all} חלקים. אפשר להוריד את מה שכבר הוקלט (${clock(made.seconds)} דקות). `
    + "אם מתחילים את ההקלטה שוב בלי לשנות את הטקסט וההגדרות, עד 3 מהחלקים שכבר הוקלטו לא יוקלטו שוב ולא ייספרו במכסה.", false, false, () => {
    save(url, `${name || "הקלטה"} - ${partial.done} מתוך ${partial.all} חלקים.mp3`);
    log("הורדת הקלטה חלקית", { details: `${partial.done} מתוך ${partial.all} חלקים, ${made.seconds} שניות` });
  });
}

const attempt = action => async () => {
  try { await action(); } catch (err) { news(err.message, true); }
  drawDock();
};

$("listenAll").onclick = attempt(async () => {
  if (!full.paused) return full.pause();
  const hadNews = !$("news").hidden;
  if (!await record()) return;
  if (hadNews && !$("news").classList.contains("bad")) news("");
  stopPreview();
  try { await full.play(); }
  catch { news("✓ ההקלטה מוכנה. לחיצה על ▶ תתחיל את ההאזנה."); }  // the browser may refuse to start by itself after a long wait
});

function save(url, name) {
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
}
$("mp3").onclick = attempt(async () => {
  const r = await record();
  if (!r) return;
  save(r.url, r.name + ".mp3");
  log("הורדת MP3", { details: `${r.seconds} שניות` });
});
/* One short MP3 for each question, together in one ZIP. Cut from the same recording: no more of the quota. */
$("byQuestion").onclick = attempt(async () => {
  const r = await record();
  if (!r) return;
  const title = r.name || "הקלטה";
  if (google.questionFiles(r.questions, r.seconds).length < 2) return news("בטקסט הזה לא נמצאו כמה שאלות נפרדות. כדי לקבל קובץ לכל שאלה, צריך שורה ריקה בין שאלה לשאלה.", true);
  busy("split", "מכין קובץ נפרד לכל שאלה…");
  const stop = working = new AbortController();
  try {
    const files = await google.splitRecording(r.blob, { questions: r.questions, seconds: r.seconds, title }, stop.signal);
    const folder = title.replace(/[\\/:*?"<>|]+/g, " ").trim() || "הקלטה";
    const zip = zipSync(Object.fromEntries(await Promise.all(files.map(async f => [`${folder}/${f.name}`, new Uint8Array(await f.blob.arrayBuffer())]))), { level: 0 });
    const url = URL.createObjectURL(new Blob([zip], { type: "application/zip" }));
    save(url, `${folder} - קובץ לכל שאלה.zip`);
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    log("הורדת קובץ לכל שאלה", { details: `${files.length} קבצים, ${r.seconds} שניות` });
    news(`✓ הורד קובץ ZIP עם ${files.length} קבצים, אחד לכל שאלה. לפני שמעבירים לתלמיד, כדאי לפתוח אותו ולהאזין לתחילת כמה קבצים.`);
  } catch (err) {
    if (stop.signal.aborted) return;
    log("קובץ לכל שאלה נכשל", { error: err.message });
    throw new Error("לא הצלחנו לחלק את ההקלטה לקבצים. אפשר לנסות שוב, זה לא משתמש במכסה.");
  } finally { busy(null); }
});
/* Sending: the device's share menu (WhatsApp is one of its choices). WhatsApp links can carry only text, not files. */
$("share").onclick = attempt(async () => {
  const wasReady = Boolean(current());
  const r = await record();
  if (!r) return;
  const file = new File([r.blob], r.name + ".mp3", { type: "audio/mpeg" });
  if (!navigator.canShare || !navigator.canShare({ files: [file] })) {
    save(r.url, file.name);
    log("שיתוף", { details: "הדפדפן לא תומך בשיתוף, הקובץ הורד" });
    return news("הדפדפן הזה לא יכול לשתף קבצים ישירות, ולכן ההקלטה הורדה למחשב. בווטסאפ אפשר לצרף אותה עם סימן 📎.");
  }
  try {
    await navigator.share({ files: [file], title: file.name });
    log("שיתוף", { details: `${r.seconds} שניות` });
  } catch (err) {
    if (err.name === "AbortError") return;  // the teacher closed the share menu
    if (err.name === "NotAllowedError" && !wasReady) return news("✓ ההקלטה מוכנה. לחיצה נוספת על \"שיתוף\" תפתח את תפריט השיתוף.");
    throw new Error("השיתוף לא הצליח. אפשר להוריד את ההקלטה ולצרף אותה בווטסאפ עם סימן 📎.");
  }
});
$("cancel").onclick = () => working.abort();

full.onplay = full.onpause = full.onended = drawDock;
full.ontimeupdate = () => {
  if (document.activeElement !== $("seek") || !seeking) $("seek").value = full.currentTime;
  $("clock").textContent = `${clock(full.currentTime)} / ${clock(full.duration || 0)}`;
};
full.onloadedmetadata = full.ontimeupdate;
let seeking = false;
$("seek").oninput = () => { seeking = true; };
$("seek").onchange = () => { full.currentTime = +$("seek").value; seeking = false; };
for (const type of ["input", "change", "click"]) document.querySelector("main").addEventListener(type, () => setTimeout(() => { if (state.parts.length) drawDock(); }));

/* Page */
$("back").onclick = () => show();
$("replaceKey").onclick = () => show(true);
$("whatIsKey").onclick = () => $("keyHelp").showModal();
$("file").onchange = e => { openFile(e.target.files[0]); e.target.value = ""; };
const drop = $("drop");
drop.ondragover = e => { e.preventDefault(); drop.classList.add("over"); };
drop.ondragleave = () => drop.classList.remove("over");
drop.ondrop = e => { e.preventDefault(); drop.classList.remove("over"); openFile(e.dataTransfer.files[0]); };
$("keyForm").onsubmit = async e => {
  e.preventDefault();
  const key = $("key").value.trim();
  if (key.length < 10) return say($("keyStatus"), "יש להדביק כאן את המפתח שהועתק מהאתר של Google.", true);
  $("saveKey").disabled = true;
  say($("keyStatus"), "בודק את המפתח מול Google…");
  try {
    await google.saveKey(key, $("keep").checked);
    log("מפתח נשמר", { details: $("keep").checked ? "נשמר בדפדפן" : "רק עד סגירת הדפדפן" });
    $("key").value = "";
    state.hasKey = true;
    say($("keyStatus"), "");
    show();
    if (!state.parts.length) say($("fileStatus"), "המפתח נשמר. עכשיו אפשר לבחור את השאלון.");
  } catch (err) {
    say($("keyStatus"), err.message, true);
    log("מפתח נדחה", { error: err.message });
  }
  $("saveKey").disabled = false;
};
$("deleteKey").onclick = () => {
  if (!confirm("למחוק את המפתח מהדפדפן הזה? כדי להשתמש שוב יהיה צורך להדביק אותו מחדש.")) return;
  google.forget("key");
  log("מפתח נמחק");
  state.hasKey = false;
  show();
};
addEventListener("beforeunload", e => { if (state.parts.length) e.preventDefault(); });

$("wishes").value = google.load("wishes") || "";
$("wishes").onchange = () => google.store("wishes", $("wishes").value);
$("privacy").textContent = PRIVACY;
$("voice").replaceChildren(...google.VOICES.map(v => new Option(`${v.id} (${v.sex === "f" ? "אישה" : "גבר"})`, v.id)));
show();
log("כניסה", { details: state.hasKey ? "עם מפתח שמור" : "בלי מפתח" });
addEventListener("error", e => {
  log("שגיאה בדף", { error: `${e.message} (${(e.filename || "").split("/").pop()}:${e.lineno})` });
  // a browser that kept an old copy of one file next to a new copy of another: loading again fetches both anew
  if (/does not provide an export|import/i.test(e.message || "") && !sessionStorage.getItem("reloaded")) {
    sessionStorage.setItem("reloaded", "1");
    setTimeout(() => location.reload(), 500);  // time for the log line to leave
  }
});
addEventListener("unhandledrejection", e => log("שגיאה בדף", { error: String(e.reason?.message || e.reason) }));
