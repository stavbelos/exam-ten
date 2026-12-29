// Exam area: listen to the exam's MP3, move between questions, type and record answers, then download them.
// Everything stays in this browser until the answers are downloaded; nothing is sent anywhere.
import { wordFile } from "./docx.js";
import { examTag, readExam } from "./id3.js";
import { log } from "./log.js";
import * as drive from "./drive.js";

const $ = id => document.getElementById(id);
const RATE = 24000;
const audio = new Audio();
const state = { exam: null, id: "", name: "", plain: false, typed: {}, voices: {}, built: null };
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const fileName = text => text.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);

function fail(where, text) {
  $(where).textContent = text;
  $(where).hidden = !text;
}
const problem = text => fail(state.exam && !$("examScreen").hidden ? "examError" : "openError", text);

/* Saving while working: typed answers in localStorage, recordings in IndexedDB, per exam */
const TYPED = id => "makrion-student:" + id;
const readTyped = id => { try { return JSON.parse(localStorage.getItem(TYPED(id))); } catch { return null; } };
let saveTimer = 0;
function saveTyped() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(TYPED(state.id), JSON.stringify({ name: state.name, typed: state.typed })); } catch { /* off or full */ }
  }, 400);
}

let db = null;
const openDb = () => db ||= new Promise((done, stop) => {
  const r = indexedDB.open("makrion-student", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("voices");
  r.onsuccess = () => done(r.result);
  r.onerror = () => stop(r.error);
});
async function voices(mode, act) {
  const store = (await openDb()).transaction("voices", mode).objectStore("voices");
  return new Promise((done, stop) => {
    const r = act(store);
    r.onsuccess = () => done(r.result);
    r.onerror = () => stop(r.error);
  });
}
const mine = id => IDBKeyRange.bound(id + ":", id + ":\uffff");
const saveVoice = (k, blob) => voices("readwrite", s => s.put(blob, `${state.id}:${k}`)).catch(() => {
  problem("הדפדפן לא מאפשר לשמור את ההקלטה. היא נשמרת רק כל עוד הדף פתוח, אז אסור לסגור אותו לפני ההורדה.");
});
async function savedVoices(id) {
  try {
    const [keys, blobs] = await Promise.all([voices("readonly", s => s.getAllKeys(mine(id))), voices("readonly", s => s.getAll(mine(id)))]);
    return Object.fromEntries(keys.map((key, i) => [key.split(":")[1], blobs[i]]));
  } catch { return {}; }
}
async function wipe(id) {
  try { localStorage.removeItem(TYPED(id)); } catch { /* off */ }
  try { await voices("readwrite", s => s.delete(mine(id))); } catch { /* off */ }
}

/* Opening */
const OPEN_FAILED = "לא הצלחנו לפתוח את הקובץ. כדאי לבדוק שזה קובץ ה-MP3 של המבחן.";
function drawChosen() {
  const n = state.exam.questions.length, seconds = state.exam.seconds || audio.duration || 0;
  $("chosenTitle").textContent = state.exam.title;
  $("chosenParts").textContent = state.plain ? "קטע אחד" : `${n} ${n === 1 ? "חלק" : "שאלות וקטעים"}`;
  $("chosenTime").textContent = `${clock(seconds)} דקות`;
  $("chosenTime").hidden = !seconds;
  $("plainNote").hidden = !state.plain;
  $("chosen").classList.toggle("plain", state.plain);
}
function chooseAgain() {
  state.exam = null;
  $("examFile").value = "";
  $("examDrop").hidden = false;
  $("chosen").hidden = $("setup").hidden = $("start").hidden = $("startHint").hidden = true;
}
async function openFile(file) {
  if (!file) return;
  fail("openError", "");
  if (!/\.mp3$/i.test(file.name) && file.type !== "audio/mpeg") return fail("openError", "אפשר לפתוח כאן רק קובץ MP3 של מבחן.");
  const buffer = await file.arrayBuffer();
  const exam = readExam(buffer);
  state.plain = !exam;
  state.exam = exam || { title: file.name.replace(/\.mp3$/i, ""), seconds: 0, questions: [{ title: "התשובות שלי", text: "", start: 0 }] };
  state.id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", buffer))].slice(0, 8).map(b => b.toString(16).padStart(2, "0")).join("");
  URL.revokeObjectURL(audio.src);
  audio.src = URL.createObjectURL(new Blob([buffer], { type: "audio/mpeg" }));
  drawChosen();
  $("examDrop").hidden = true;
  $("chosen").hidden = false;
  $("viewChoice").hidden = state.plain;
  const typed = readTyped(state.id), recorded = await savedVoices(state.id);
  state.typed = {}; state.voices = {};
  if (typed || Object.keys(recorded).length) {
    if (confirm("נמצאו בדפדפן הזה תשובות שמורות למבחן הזה. להמשיך מהן?\n\nביטול יתחיל את המבחן מחדש, והתשובות הקודמות יימחקו.")) {
      state.typed = typed?.typed || {};
      state.voices = recorded;
      $("studentName").value = typed?.name || "";
    } else await wipe(state.id);
  }
  $("setup").hidden = $("start").hidden = $("startHint").hidden = false;
  $("start").focus();
}
$("examFile").onchange = () => openFile($("examFile").files[0]).catch(() => fail("openError", OPEN_FAILED));
$("otherFile").onclick = chooseAgain;
for (const type of ["dragenter", "dragover"]) $("examDrop").addEventListener(type, e => { e.preventDefault(); $("examDrop").classList.add("over"); });
for (const type of ["dragleave", "drop"]) $("examDrop").addEventListener(type, () => $("examDrop").classList.remove("over"));
$("examDrop").addEventListener("drop", e => { e.preventDefault(); openFile(e.dataTransfer.files[0]).catch(() => fail("openError", OPEN_FAILED)); });
$("examDrive").hidden = !drive.enabled;
$("examDrive").onclick = async () => {
  $("examDrive").disabled = true;
  fail("openError", "");
  try {
    const picked = await drive.pick({ types: ["audio/mpeg"], title: "בחירת קובץ המבחן" });
    if (picked) await openFile(new File([await picked.read()], picked.name, { type: "audio/mpeg" }));
  } catch (e) { fail("openError", e.message || OPEN_FAILED); }
  $("examDrive").disabled = false;
};

$("start").onclick = () => {
  state.name = $("studentName").value.trim();
  document.body.classList.toggle("no-text", $("noText").checked || state.plain);
  $("examTitle").textContent = state.exam.title + (state.name ? ` · ${state.name}` : "");
  drawQuestions();
  document.body.classList.add("testing");
  dispatchEvent(new Event("makrion:view"));
  scrollTo(0, 0);
  saveTyped();
  window.onbeforeunload = e => { e.preventDefault(); return ""; };  // asks before closing the exam by mistake
  log("אזור בחינה: מבחן נפתח", { details: `${state.exam.questions.length} שאלות` + (state.plain ? ", בלי רשימת שאלות" : "") });
};

/* Questions */
const cards = [];
function drawQuestions() {
  cards.length = 0;
  $("questions").replaceChildren(...state.exam.questions.map((q, k) => {
    const card = $("questionCard").content.firstElementChild.cloneNode(true), find = c => card.querySelector(c);
    find(".q-title").textContent = q.title;
    find(".q-text").textContent = q.text;
    find(".q-play").hidden = state.plain;
    find(".q-play").onclick = () => { go(k); audio.play(); };
    const answer = find(".q-answer");
    answer.value = state.typed[k] || "";
    answer.setAttribute("aria-label", "התשובה שלי: " + q.title);
    answer.oninput = () => { state.typed[k] = answer.value; saveTyped(); };
    find(".q-record").onclick = () => record(k);
    find(".q-redo").onclick = () => { if (confirm("להקליט מחדש? ההקלטה הקודמת לשאלה הזו תימחק.")) record(k); };
    cards.push(card);
    return card;
  }));
  cards.forEach((_, k) => drawVoice(k));
  drawPlayer();
}

/* Recording an answer */
let rec = null;
function drawVoice(k) {
  const card = cards[k], find = c => card.querySelector(c), on = rec?.k === k, blob = state.voices[k];
  find(".q-record").hidden = Boolean(blob) && !on;
  find(".q-record").textContent = on ? "⏹ עצירת ההקלטה" : "🎤 הקלטת תשובה";
  find(".q-record").classList.toggle("on", on);
  find(".q-recording").hidden = !on;
  find(".q-redo").hidden = !blob || on;
  const player = find(".q-audio");
  if (player.dataset.url) URL.revokeObjectURL(player.dataset.url);
  player.hidden = !blob || on;
  if (blob && !on) player.src = player.dataset.url = URL.createObjectURL(blob);
}
async function record(k) {
  if (rec) {
    if (rec.k === k) rec.recorder.stop();
    else problem("קודם צריך לעצור את ההקלטה הקודמת.");
    return;
  }
  problem("");
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch { return problem("אין גישה למיקרופון. צריך לאשר לדפדפן להשתמש במיקרופון (בסמל שליד כתובת האתר), ולבדוק שהמיקרופון מחובר."); }
  audio.pause();
  const recorder = new MediaRecorder(stream), chunks = [], started = Date.now();
  let saved = Date.now();
  rec = { k, recorder, timer: setInterval(() => { cards[k].querySelector(".q-timer").textContent = clock((Date.now() - started) / 1000); }, 500) };
  recorder.ondataavailable = e => {
    if (!e.data.size) return;
    chunks.push(e.data);
    if (Date.now() - saved > 5000) { saved = Date.now(); saveVoice(k, new Blob(chunks, { type: recorder.mimeType })); }  // a crash loses at most a few seconds
  };
  recorder.onstop = async () => {
    stream.getTracks().forEach(t => t.stop());
    clearInterval(rec.timer);
    rec = null;
    if (chunks.length) {
      state.voices[k] = new Blob(chunks, { type: recorder.mimeType });
      state.built = null;
      await saveVoice(k, state.voices[k]);
    }
    drawVoice(k);
  };
  recorder.start(1000);
  cards[k].querySelector(".q-timer").textContent = "0:00";
  drawVoice(k);
}

/* The exam's recording */
const starts = () => state.exam.questions.map(q => q.start);
const nowAt = () => { const s = starts(); let k = 0; while (k + 1 < s.length && s[k + 1] <= audio.currentTime + .05) k++; return k; };
function go(k) {
  const s = starts();
  audio.currentTime = s[Math.max(0, Math.min(k, s.length - 1))] || 0;
  drawPlayer();
}
let shown = -1;
function drawPlayer() {
  const k = nowAt(), q = state.exam.questions[k], several = state.exam.questions.length > 1;
  $("play").textContent = !audio.paused ? "⏸ עצירה" : audio.currentTime > 0 && !audio.ended ? "▶ המשך" : "▶ האזנה";
  $("prevQ").hidden = $("nextQ").hidden = !several;
  $("nextQ").disabled = k >= state.exam.questions.length - 1;
  $("nowAt").textContent = several ? `עכשיו: ${q.title}` : "";
  $("examClock").textContent = `${clock(audio.currentTime)} / ${clock(audio.duration || state.exam.seconds || 0)}`;
  if (!seeking) $("examSeek").value = audio.currentTime;
  if (k !== shown && several) {
    cards.forEach((c, i) => c.classList.toggle("now", i === k));
    const typing = document.activeElement?.matches("textarea, input, select");
    if (shown >= 0 && !audio.paused && !typing) cards[k].scrollIntoView({ behavior: "smooth", block: "start" });
    shown = k;
  }
}
audio.onplay = audio.onpause = audio.onended = audio.ontimeupdate = audio.onseeked = drawPlayer;
audio.onloadedmetadata = () => { $("examSeek").max = audio.duration; if (state.exam) drawChosen(); if (cards.length) drawPlayer(); };
$("play").onclick = () => audio.paused ? audio.play() : audio.pause();
$("back10").onclick = () => { audio.currentTime = Math.max(0, audio.currentTime - 10); };
$("fwd10").onclick = () => { audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 10); };
$("nextQ").onclick = () => go(nowAt() + 1);
$("prevQ").onclick = () => { const k = nowAt(); go(audio.currentTime - starts()[k] > 3 ? k : k - 1); };  // like a CD player
$("examSpeed").onchange = () => { audio.playbackRate = +$("examSpeed").value; };
let seeking = false;
$("examSeek").oninput = () => { seeking = true; };
$("examSeek").onchange = () => { audio.currentTime = +$("examSeek").value; seeking = false; };
document.addEventListener("keydown", e => {
  if ($("examScreen").hidden || e.target.matches("textarea, input, select, button") || document.querySelector("dialog[open]") || e.ctrlKey || e.altKey || e.metaKey) return;
  const act = { " ": () => $("play").click(), ArrowRight: () => $("fwd10").click(), ArrowLeft: () => $("back10").click() }[e.key];
  if (act) { e.preventDefault(); act(); }
});

/* Finishing: a Word file with the typed answers, one MP3 with the spoken ones in order */
function toMp3(pieces) {
  return new Promise((done, stop) => {
    const worker = new Worker("mp3-worker.js");
    worker.onmessage = e => { worker.terminate(); done(new Blob(e.data, { type: "audio/mpeg" })); };
    worker.onerror = () => { worker.terminate(); stop(new Error("mp3")); };
    worker.postMessage({ pieces, rate: RATE });
  });
}
const tone = seconds => Int16Array.from({ length: seconds * RATE }, (_, i) => Math.round(5000 * Math.sin(2 * Math.PI * 880 * i / RATE) * Math.min(1, i / 600, (seconds * RATE - i) / 600)));
async function spokenAnswers() {
  const order = state.exam.questions.map((_, k) => k).filter(k => state.voices[k]);
  if (!order.length) return null;
  const context = new AudioContext(), pieces = [], marks = {};
  let at = 0;
  try {
    for (const k of order) {
      const decoded = await context.decodeAudioData(await state.voices[k].arrayBuffer());
      const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * RATE)), RATE);
      const source = offline.createBufferSource();
      source.buffer = decoded;
      source.connect(offline.destination);
      source.start();
      const pcm = (await offline.startRendering()).getChannelData(0);
      if (pieces.length) { pieces.push(new Int16Array(RATE / 2), tone(.35), new Int16Array(RATE / 2)); at += 1.35; }
      marks[k] = at;
      pieces.push(Int16Array.from(pcm, x => Math.max(-32768, Math.min(32767, Math.round(x * 32767)))));
      at += pcm.length / RATE;
    }
  } finally { context.close(); }
  const tag = examTag({ title: "תשובות בקול: " + state.exam.title, seconds: Math.round(at * 10) / 10,
    questions: order.map(k => ({ title: state.exam.questions[k].title, text: "", start: Math.round(marks[k] * 10) / 10 })) });
  return { blob: new Blob([tag, await toMp3(pieces)], { type: "audio/mpeg" }), marks };
}

function save(blob, name) {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
const baseName = () => fileName(`תשובות - ${state.exam.title}${state.name ? " - " + state.name : ""}`);

$("finish").onclick = async () => {
  if (rec) rec.recorder.stop();
  audio.pause();
  problem("");
  $("finish").disabled = true;
  $("results").hidden = false;
  const typed = state.exam.questions.filter((_, k) => (state.typed[k] || "").trim()).length;
  const spoken = Object.keys(state.voices).length;
  $("resultsText").textContent = spoken ? "מכין את קובץ השמע…" : "";
  $("getAudio").hidden = !spoken;
  try {
    if (spoken && !state.built) state.built = await spokenAnswers();
    $("resultsText").textContent = `נכתבו תשובות ל-${typed} שאלות, והוקלטו תשובות ל-${spoken} שאלות. קובץ ה-Word עם התשובות ירד למחשב.`
      + (spoken ? " יש להוריד גם את קובץ השמע." : "");
  } catch {
    $("resultsText").textContent = "קובץ ה-Word עם התשובות ירד למחשב. לא הצלחנו להכין את קובץ השמע. ההקלטות שמורות בדפדפן, ואפשר לנסות שוב.";
    $("getAudio").hidden = true;
  } finally { $("finish").disabled = false; }
  $("getWord").click();  // the button says it downloads, so it does (students clicked it again and again)
  $("results").scrollIntoView({ behavior: "smooth", block: "center" });
  log("אזור בחינה: מבחן הסתיים", { details: `${state.exam.questions.length} שאלות, ${typed} בכתב, ${spoken} בקול` });
};
$("getWord").onclick = () => {
  const date = new Date().toLocaleDateString("he-IL");
  const blocks = [{ text: "תשובות: " + state.exam.title, kind: "title" }, { text: (state.name ? `שם התלמיד: ${state.name} · ` : "") + `תאריך: ${date}`, kind: "note" }];
  state.exam.questions.forEach((q, k) => {
    blocks.push({ text: q.title, kind: "heading" });
    const answer = (state.typed[k] || "").trim(), start = state.built?.marks[k];
    blocks.push({ text: answer || (state.voices[k] ? "" : "(לא נכתבה תשובה)") });
    if (state.voices[k]) blocks.push({ text: start === undefined ? "יש תשובה בקול." : `תשובה בקול: בקובץ השמע, מדקה ${clock(start)}.`, kind: "note" });
  });
  save(wordFile(blocks.filter(b => b.text)), baseName() + ".docx");
};
$("getAudio").onclick = () => state.built && save(state.built.blob, baseName() + ".mp3");
$("backToExam").onclick = () => { $("results").hidden = true; };
$("wipe").onclick = async () => {
  if (!confirm("למחוק את כל התשובות של המבחן הזה מהדפדפן? כדאי לוודא קודם שהקבצים הורדו ונשמרו.")) return;
  await wipe(state.id);
  window.onbeforeunload = null;
  location.reload();
};
