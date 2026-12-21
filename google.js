// Everything that talks to Google's AI, straight from this page with the teacher's own key.
import { bare, expandAbbreviations, hasWords, speakable } from "./hebrew.js";
import { log } from "./log.js";

const GEMINI = "https://generativelanguage.googleapis.com/v1beta";
const SPEECH = "gemini-3.8-flash-tts", TEXT = "gemini-3.8-flash";
const LITE = "gemini-3.5-flash-lite";  // prepares the text when the usual model is busy
const RATE = 24000;
const MAX_SECONDS = 655;  // one answer holds at most 16,384 audio tokens, 25 per second
const MAX_CHARS = 6000;   // letters that safely fit in one request
const OFFLINE = "אין חיבור ל-Google. יש לבדוק את החיבור לאינטרנט.";

export const VOICES = [  // the first is the default
  { id: "Sulafat", sex: "f" }, { id: "Kore", sex: "f" }, { id: "Charon", sex: "m" }, { id: "Iapetus", sex: "m" },
];

/* Browser storage can be switched off; the page still works then, until it is closed */
const PREFIX = "questionnaire-reader:", memory = {};
const places = () => { try { return [localStorage, sessionStorage]; } catch { return []; } };
export function load(name) {
  for (const s of places()) { try { const v = s.getItem(PREFIX + name); if (v !== null) return v; } catch { /* off */ } }
  return memory[name] ?? null;
}
export function store(name, value, keep = true) {
  forget(name);
  memory[name] = value;
  try { places()[keep ? 0 : 1]?.setItem(PREFIX + name, value); } catch { /* off or full */ }
}
export function forget(name) {
  delete memory[name];
  for (const s of places()) { try { s.removeItem(PREFIX + name); } catch { /* off */ } }
}

/* Key */
export async function saveKey(text, keep) {
  const key = text.replace(/\s+/g, "");
  let r;
  try { r = await fetch(`${GEMINI}/models?pageSize=1`, { headers: { "x-goog-api-key": key } }); }  // does not use the recording quota
  catch { throw new Error(/^[\x21-\x7e]+$/.test(key) ? OFFLINE : "המפתח מכיל תווים לא מתאימים. כדאי להעתיק אותו שוב."); }
  if ([400, 401, 403].includes(r.status)) throw new Error("Google לא זיהתה את המפתח. כדאי להעתיק אותו שוב במלואו, בלי רווחים, ולהדביק מחדש.");
  if (!r.ok) throw new Error("לא הצלחנו לבדוק את המפתח מול Google כרגע. אפשר לנסות שוב בעוד רגע.");
  store("key", key, keep);
}

/* Daily use: numbers only, counted in this browser */
const LIMITS = { speech: 10, text: 20 };  // requests a day, as reported by users; replaced when Google states another number
function pacific() {  // Google's day starts at midnight there
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(new Date()).map(p => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, passed: parts.hour * 3600 + parts.minute * 60 + +parts.second };
}
function counter() {
  const { day, passed } = pacific(), data = { day, speech: { used: 0, tokens: 0, limit: LIMITS.speech }, text: { used: 0, tokens: 0, limit: LIMITS.text } };
  try {
    const old = JSON.parse(load("usage"));
    for (const k of ["speech", "text"]) {
      data[k].limit = +old[k].limit || LIMITS[k];
      if (old.day === day) Object.assign(data[k], { used: +old[k].used || 0, tokens: +old[k].tokens || 0 });
    }
  } catch { /* first use */ }
  return { data, reset: Date.now() + (86400 - passed) * 1000 };
}
export function usage() { const { data, reset } = counter(); return { ...data, reset }; }
function count(kind, tokens) {
  const { data } = counter();
  data[kind].used++;
  data[kind].tokens += tokens;
  store("usage", JSON.stringify(data));
}
function exhausted(kind, limit) {
  const { data } = counter();
  if (limit) data[kind].limit = limit;
  data[kind].used = Math.max(data[kind].used, data[kind].limit);
  store("usage", JSON.stringify(data));
}

const sleep = (ms, signal) => new Promise((done, stop) => {
  signal.throwIfAborted();
  const timer = setTimeout(done, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); stop(signal.reason); }, { once: true });
});

/** What Google answered, for the owner's log only; the teacher sees a short Hebrew message. */
const report = (kind, what, google) => log("תקלה ב-Google", { details: `${kind === "speech" ? "הקלטה" : "שיפור טקסט"}: ${what}`, google });

/* What the page is waiting for, shown to the teacher; an empty text means the work goes on as usual */
export const live = { status: () => {} };

/* A phone may cut the connection of a page that is not on the screen */
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => { if (document.hidden) hiddenAt = Date.now(); });
const KEEP_OPEN = " חשוב להשאיר את הדף פתוח על המסך עד הסוף.";

/** One request, streamed so that a long answer does not time out. Calls onDelta for each piece, and onRestart
 * before trying again after an answer that broke off; returns {cut, tokens, model}.
 * When Google is busy, a text request moves to a lighter model; a recording keeps its model, so the voice stays the same. */
async function ask(payload, signal, onDelta, onRestart = () => {}) {
  const key = load("key"), kind = payload.model === SPEECH ? "speech" : "text";
  if (!key) throw new Error("יש להזין קודם מפתח אישי.");
  let model = payload.model, lighter = kind === "text";  // the lighter model is tried once
  let busy = 0;   // waits so far because Google was busy
  let again = 1;  // tries after an answer that broke off in the middle
  for (;;) {
    signal.throwIfAborted();
    const started = Date.now();
    let r, received = 0;
    const hidden = () => document.hidden || hiddenAt >= started;
    const state = () => `${model}, אחרי ${Math.round((Date.now() - started) / 1000)} שניות, הגיעו `
      + (kind === "speech" ? `${Math.round(received * 3 / 4 / 2 / RATE)} שניות הקלטה` : `${received} תווים`) + (hidden() ? ", הדף היה ברקע" : ", הדף היה על המסך");
    const counted = tokens => { if (model !== LITE) count(kind, tokens); };  // the lighter model has a daily limit of its own
    try {
      r = await fetch(`${GEMINI}/interactions`, { method: "POST", signal, body: JSON.stringify({ ...payload, model, stream: true, store: false }),
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" } });
    } catch (e) {
      if (signal.aborted) { counted(0); throw e; }
      if (!navigator.onLine) { report(kind, `אין חיבור לאינטרנט (${state()})`, String(e)); throw new Error(OFFLINE); }
      counted(0);  // it may have counted against the daily limit, so it is not repeated
      report(kind, `החיבור נקטע לפני שהתחילה תשובה (${state()})`, String(e));
      throw new Error("החיבור ל-Google נקטע. אפשר לנסות שוב." + (hidden() ? KEEP_OPEN : ""));
    }
    if (r.ok) {
      live.status("");
      let end = null, tokens = 0, problem = "", dropped = false;
      try {
        for await (const event of events(r.body)) {
          if (event.event_type === "step.delta" && event.delta) { received += (event.delta.data || event.delta.text || "").length; onDelta(event.delta); }
          if (event.event_type === "error" || event.error) problem ||= JSON.stringify(event.error || event);
          if (event.interaction?.usage) tokens = event.interaction.usage.total_tokens || 0;
          if (/^interaction\.(completed|incomplete|failed)$/.test(event.event_type)) {
            end = event.interaction?.status || "completed";
            if (end === "failed") problem ||= "interaction failed: " + JSON.stringify(event.interaction?.error || event.interaction?.status_details || "");
          }
        }
      } catch (e) { if (signal.aborted) throw e; dropped = !problem; problem ||= "החיבור נסגר באמצע התשובה: " + String(e); }
      finally { counted(tokens); }
      if (!problem && !end) problem = "התשובה נגמרה בלי סיום מסודר";
      if (!problem) return { cut: end === "incomplete", tokens, model };
      report(kind, `התשובה נקטעה באמצע${again ? ", מנסה שוב" : " גם בניסיון החוזר"} (${state()})`, problem);
      const advice = hidden() ? KEEP_OPEN : "";
      if (!again--) throw new Error((dropped ? "החיבור ל-Google נקטע באמצע" : "Google הפסיקה באמצע") + ", והתוצאה לא נשמרה. אפשר לנסות שוב בעוד כמה דקות." + advice);
      onRestart();
      live.status((dropped ? "החיבור נקטע באמצע. מנסה שוב מההתחלה…" : "Google הפסיקה באמצע. מנסה שוב מההתחלה…") + advice);
      await sleep(5000, signal);
      continue;
    }
    const text = await r.text().catch(() => ""), raw = `${r.status} ${text}`;
    if (model === LITE) {  // whatever the reason, go back to the usual model, which did accept the key
      report(kind, `גם המודל הקל לא ענה, מחכה 20 שניות וחוזר למודל הרגיל (${state()})`, raw);
      model = payload.model;
      busy++;
      live.status("Google עמוסה. מנסה שוב בעוד 20 שניות…");
      await sleep(20000, signal);
      continue;
    }
    if ([401, 403].includes(r.status) || r.status === 400 && text.includes("API key")) {
      report(kind, "המפתח נדחה", raw);
      throw new Error("המפתח האישי אינו תקין או שאין לו הרשאה. אפשר להחליף אותו בתחילת הדף.");
    }
    if (r.status !== 429 && r.status < 500) {
      report(kind, "הבקשה נדחתה", raw);
      throw new Error(`Google דחתה את הבקשה (שגיאה ${r.status}).`);
    }
    if (r.status === 429 && /per.?day|daily/i.test(text)) {
      report(kind, "המכסה היומית נגמרה", raw);
      exhausted(kind, +(text.match(/"quotaValue"\s*:\s*"?(\d+)/) || [])[1]);
      throw new Error("המכסה היומית החינמית של Google נגמרה. היא מתחדשת בסביבות 10:00 בבוקר.");
    }
    if (r.status !== 429 && lighter) {
      report(kind, `Google עמוסה, עובר למודל קל יותר (${state()})`, raw);
      lighter = false;
      model = LITE;
      live.status("Google עמוסה. מנסה מודל אחר…");
      continue;
    }
    const wait = (r.status === 429 ? [20, 45] : [20])[busy++];  // a limit per minute needs more than a minute to pass
    report(kind, `Google ${r.status === 429 ? "חוסמת זמנית" : "עמוסה"}${wait ? `, מחכה ${wait} שניות ומנסה שוב` : " גם בניסיון האחרון"} (${state()})`, raw);
    if (wait) live.status(`Google עמוסה. מנסה שוב בעוד ${wait} שניות…`);
    if (!wait) throw new Error(r.status === 429
      ? "Google עדיין חוסמת בקשות בגלל מגבלת השימוש החינמי. אפשר לנסות שוב בעוד כמה דקות. אם זה נמשך, כנראה שהמכסה היומית נגמרה, והיא מתחדשת בסביבות 10:00 בבוקר."
      : "השירות של Google אינו זמין כרגע. אפשר לנסות שוב מאוחר יותר.");
    await sleep(wait * 1000, signal);
  }
}

async function* events(body) {
  const reader = body.getReader(), decoder = new TextDecoder();
  let rest = [];  // audio events are long, so pieces are joined only when a line ends
  for (;;) {
    const { done, value } = await reader.read();
    const lines = (done ? "\n" : decoder.decode(value, { stream: true })).split("\n");
    for (let i = 0; i < lines.length; i++) {
      rest.push(lines[i]);
      if (i === lines.length - 1) break;
      const line = rest.join("").trim();
      rest = [];
      if (line.startsWith("data:") && line !== "data: [DONE]") yield JSON.parse(line.slice(5));
    }
    if (done) return;
  }
}

/* Recording */
const LONG_PAUSE = "\n\n<long pause>\n\n";
const letters = text => bare(text).length;

/** The questionnaire as one request; more only when it would not fit in one answer. */
export function wholeTexts(texts) {
  const out = [];
  let size = 0;
  const groups = texts.flatMap(t => t.split(/\n\s*\n/)).map(b => b.split("\n").filter(hasWords).map(speakable)).filter(g => g.length);
  for (const group of groups) {
    const fits = size + group.reduce((n, x) => n + letters(x), 0) <= MAX_CHARS;
    group.forEach((line, i) => {
      // A new request starts between questions; inside one only if it is too long by itself.
      if (!out.length || !i && !fits || size + letters(line) > MAX_CHARS) { out.push(line); size = 0; }
      else out[out.length - 1] += (i ? "\n" : LONG_PAUSE) + line;
      size += letters(line);
    });
  }
  return out;
}

const recent = new Map();  // latest recordings, in memory only: repeating one does not use the daily limit again

async function speakOne(text, { voice, gender, speed }, signal, onSeconds) {
  const known = JSON.stringify([text, voice, gender, speed]);
  if (recent.has(known)) return { ...recent.get(known), tokens: 0 };
  const pace = speed < .95 ? "slowly" : speed > 1.05 ? "at a brisk pace" : "at a measured pace";
  const listener = { m: " Address a male student.", f: " Address a female student." }[gender] || "";
  const chunks = [];
  let size = 0;
  const { cut, tokens } = await ask({
    model: SPEECH,
    input: [{ type: "user_input", content: [{ type: "text", text,
      annotations: [{ type: "speech_metadata", style: `Clear, calm exam reader, ${pace}.${listener}` }] }] }],
    response_format: { type: "audio", mime_type: "audio/l16", sample_rate: RATE },
    generation_config: { speech_config: [{ voice }] },
  }, signal, delta => {
    if (delta.type !== "audio" || !delta.data) return;
    const bytes = Uint8Array.from(atob(delta.data), c => c.charCodeAt(0));
    chunks.push(bytes);
    size += bytes.length;
    onSeconds(size / 2 / RATE);
  }, () => { chunks.length = 0; size = 0; onSeconds(0); });
  if (!size) throw new Error("Google לא החזירה הקלטה. אפשר לנסות שוב.");
  const all = new Uint8Array(size + size % 2);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.length; }
  const made = { audio: new Int16Array(all.buffer), cut };
  if (recent.size >= 3) recent.delete(recent.keys().next().value);
  recent.set(known, made);
  return { ...made, tokens };
}

/** Hebrew is read at roughly 10-14 letters a second; far outside that, text was skipped or repeated. */
export const isOdd = (text, seconds) => {
  const pace = letters(text) / Math.max(seconds, .1);
  return letters(text) > 200 && !(pace > 5 && pace < 22) || seconds > MAX_SECONDS - 10;
};

/** Texts -> {blob, seconds, suspect, tokens}. onProgress gets (part of the work done, request number, requests). */
export async function record(texts, settings, signal, onProgress = () => {}) {
  const requests = wholeTexts(texts), pieces = [];
  if (!requests.length) throw new Error("אין כאן טקסט להקראה.");
  let suspect = false, tokens = 0;
  for (const [i, text] of requests.entries()) {
    const expected = letters(text) / 12;
    const made = await speakOne(text, settings, signal, s => onProgress((i + Math.min(s / expected, .98)) / requests.length, i + 1, requests.length));
    if (i) pieces.push(new Int16Array(1.5 * RATE));
    pieces.push(made.audio);
    suspect ||= made.cut || isOdd(text, made.audio.length / RATE);
    tokens += made.tokens;
  }
  return { blob: await toMp3(pieces, signal), seconds: Math.round(pieces.reduce((n, p) => n + p.length, 0) / RATE), suspect, tokens };
}

function toMp3(pieces, signal) {
  return new Promise((done, stop) => {
    const worker = new Worker("mp3-worker.js");
    const end = (act, value) => { worker.terminate(); act(value); };
    worker.onmessage = e => end(done, new Blob(e.data, { type: "audio/mpeg" }));
    worker.onerror = () => end(stop, new Error("ההקלטה התקבלה, אבל לא הצלחנו להפוך אותה לקובץ MP3. לחיצה נוספת תנסה שוב בלי להשתמש במכסה."));
    signal.addEventListener("abort", () => end(stop, signal.reason), { once: true });
    worker.postMessage({ pieces, rate: RATE });
  });
}

/* AI preparation of the text. Suggestions only: the teacher approves them. */
const list = fields => ({ type: "array", items: { type: "object", properties: fields, required: Object.keys(fields) } });
const NUMBER = { type: "integer" }, STRING = { type: "string" };
const SCHEMA = { type: "object", required: ["changes", "notes"], properties: {
  changes: list({ id: NUMBER, line: NUMBER, text: STRING }), notes: list({ id: NUMBER, line: NUMBER, note: STRING }) } };

/** The words alone: no nikud, punctuation or spacing. Equal wording means nothing was rephrased. */
const wording = text => (bare(expandAbbreviations(text)).match(/[\p{L}\p{N}_]+/gu) || []).join(" ");

function* matches(a, b, i, j, k, m) {  // longest common run first, like Python's difflib
  let best = [i, k, 0], before = [];
  for (let x = i; x < j; x++) {
    const now = [];
    for (let y = k; y < m; y++) if (a[x] === b[y]) {
      now[y] = (before[y - 1] || 0) + 1;
      if (now[y] > best[2]) best = [x - now[y] + 1, y - now[y] + 1, now[y]];
    }
    before = now;
  }
  const [x, y, n] = best;
  if (!n) return;
  yield* matches(a, b, i, x, k, y);
  yield best;
  yield* matches(a, b, x + n, j, y + n, m);
}

/** The text as a list: unchanged strings, and changes {old, new, safe} the teacher can pick separately. */
export function pieces(before, after) {
  const a = before.split(/(\s+)/), b = after.split(/(\s+)/), out = [];
  let i = 0, k = 0;
  for (const [x, y, n] of [...matches(a, b, 0, a.length, 0, b.length), [a.length, b.length, 0]]) {
    const old = a.slice(i, x).join(""), fresh = b.slice(k, y).join("");
    if (old || fresh) out.push(!old.trim() && !fresh.trim() ? old : { old, new: fresh, safe: wording(old) === wording(fresh) });
    if (n) out.push(a.slice(x, x + n).join(""));
    [i, k] = [x + n, y + n];
  }
  return out;
}

/** [{id, text}] -> {suggestions: [{id, note, pieces}], tokens, lite: whether the lighter model answered} */
export async function refine(parts, wishes, signal) {
  const skill = await fetch("refine_skill.txt").then(r => { if (!r.ok) throw 0; return r.text(); })
    .catch(() => { throw new Error("הדף לא נטען במלואו. יש לבדוק את החיבור לאינטרנט ולרענן."); });
  const lines = new Map(parts.map(p => [p.id, p.text.split("\n")])), batches = [{ size: 0, parts: {} }];
  for (const [id, all] of lines) all.forEach((line, n) => {
    if (!line.trim()) return;
    if (batches.at(-1).size && batches.at(-1).size + letters(line) > MAX_CHARS) batches.push({ size: 0, parts: {} });
    (batches.at(-1).parts[id] ||= {})[n] = line;
    batches.at(-1).size += letters(line);
  });
  const answers = await Promise.all(batches.filter(b => b.size).map(async batch => {
    let text = "";
    const { tokens, model } = await ask({
      model: TEXT,
      input: skill + (wishes.trim() ? `\n\nThe teacher's own instructions for this text (they come before rules 1-3):\n${wishes.trim()}` : "")
        + "\n\nThe questionnaire parts:\n" + JSON.stringify(Object.entries(batch.parts).map(([id, x]) => ({ id: +id, lines: x }))),
      response_format: { type: "text", mime_type: "application/json", schema: SCHEMA },
      generation_config: { thinking_level: "low" },
    }, signal, delta => { if (delta.type === "text") text += delta.text || ""; }, () => { text = ""; });
    try {
      const { changes, notes } = JSON.parse(text);
      return { tokens, lite: model === LITE, changes: changes.map(c => [`${c.id}/${c.line}`, c.text.trim().replace(/\s+/g, " ")]), notes: notes.filter(n => n.note.trim()) };
    } catch { throw new Error("התקבלה מ-Google תשובה לא תקינה. אפשר לנסות שוב."); }
  }));
  const changes = new Map(answers.flatMap(a => a.changes)), notes = answers.flatMap(a => a.notes), suggestions = [];
  for (const [id, old] of lines) {
    const found = old.flatMap((line, n) => {
      const fresh = line.trim() && changes.get(`${id}/${n}`);
      return [...(n ? ["\n"] : []), ...(fresh ? pieces(line, fresh) : [line])];
    });
    const about = notes.filter(n => n.id === id).map(n => (old[n.line] ? `${old[n.line].trim().split(/\s+/).slice(0, 6).join(" ")}… - ` : "") + n.note.trim());
    if (about.length || found.some(p => typeof p !== "string")) suggestions.push({ id, note: about.join("\n"), pieces: found });
  }
  return { suggestions, tokens: answers.reduce((n, a) => n + a.tokens, 0), lite: answers.some(a => a.lite) };
}
