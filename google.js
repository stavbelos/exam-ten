// Everything that talks to Google's AI, straight from this page with the teacher's own key.
import { bare, expandAbbreviations, hasWords, speakable } from "./hebrew.js";
import { examTag } from "./id3.js";
import { log } from "./log.js";

const GEMINI = "https://generativelanguage.googleapis.com/v1beta";
const SPEECH = "gemini-3.8-flash-tts", TEXT = "gemini-3.8-flash";
const RATE = 24000;
const MAX_SECONDS = 655;  // one answer holds at most 16,384 audio tokens, 25 per second
const MAX_CHARS = 6000;   // letters of text to improve in one request
const SPEECH_CHARS = 4800;  // letters read in one request: the log shows 8-11 a second (spaces included), so 4800 stay under MAX_SECONDS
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
/* A failure that may pass by itself (Google busy, a cut connection); trying the same request later makes sense */
const passing = text => Object.assign(new Error(text), { passing: true });
/* Waits before each new try when Google is busy. The text is the heart of the site, so it is given about five minutes */
const WAITS = { text: [20, 40, 60, 90, 90], speechLimit: [20, 45], speech: [20] };
/* Milliseconds without any news from Google before a request counts as stuck. Audio arrives every few seconds;
 * the text model may think for a while before it writes. */
const STALL = { speech: 150000, text: 420000 };

/** One request, streamed so that a long answer does not time out. Calls onDelta for each piece, and onRestart
 * before trying again after an answer that broke off: it may give {payload, kept} to ask only for the rest; returns {cut, tokens}.
 * When Google is busy it waits and tries the same model again. A lighter model was tried for the text and dropped:
 * on a real questionnaire it missed most of the corrections. */
async function ask(payload, signal, onDelta, onRestart = () => null) {
  const key = load("key"), kind = payload.model === SPEECH ? "speech" : "text";
  if (!key) throw new Error("יש להזין קודם מפתח אישי.");
  const model = payload.model;
  let busy = 0;   // waits so far because Google was busy
  let again = 1;  // tries after an answer that broke off in the middle
  for (;;) {
    signal.throwIfAborted();
    const started = Date.now();
    let r, received = 0;
    const hidden = () => document.hidden || hiddenAt >= started;
    const state = () => `${model}, אחרי ${Math.round((Date.now() - started) / 1000)} שניות, הגיעו `
      + (kind === "speech" ? `${Math.round(received * 3 / 4 / 2 / RATE)} שניות הקלטה` : `${received} תווים`) + (hidden() ? ", הדף היה ברקע" : ", הדף היה על המסך");
    const counted = tokens => count(kind, tokens);
    // A request that hangs: no answer and no error. Audio streams faster than it plays, so a long silence means stuck.
    const mine = new AbortController(), quiet = STALL[kind];
    let stalled = false, timer;
    const poke = () => { clearTimeout(timer); timer = setTimeout(() => { stalled = true; mine.abort(); }, quiet); };
    const stop = () => mine.abort(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", stop); };
    poke();
    try {
      r = await fetch(`${GEMINI}/interactions`, { method: "POST", signal: mine.signal, body: JSON.stringify({ ...payload, model, stream: true, store: false }),
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" } });
    } catch (e) {
      done();
      if (signal.aborted) { counted(0); throw e; }
      if (stalled) {
        counted(0);
        report(kind, `אין תשובה מ-Google${again ? ", מנסה שוב" : " גם בניסיון החוזר"} (${state()})`, "stalled before the answer");
        if (!again--) throw passing("Google לא ענתה במשך כמה דקות. אפשר לנסות שוב בעוד כמה דקות." + (hidden() ? KEEP_OPEN : ""));
        live.status("Google לא ענתה. מנסה שוב…");
        continue;
      }
      if (!navigator.onLine) { report(kind, `אין חיבור לאינטרנט (${state()})`, String(e)); throw new Error(OFFLINE); }
      counted(0);  // it may have counted against the daily limit, so it is not repeated
      report(kind, `החיבור נקטע לפני שהתחילה תשובה (${state()})`, String(e));
      throw passing("החיבור ל-Google נקטע. אפשר לנסות שוב." + (hidden() ? KEEP_OPEN : ""));
    }
    if (r.ok) {
      live.status("");
      let end = null, tokens = 0, problem = "", dropped = false;
      try {
        for await (const event of events(r.body)) {
          poke();
          if (event.event_type === "step.delta" && event.delta) { received += (event.delta.data || event.delta.text || "").length; onDelta(event.delta); }
          if (event.event_type === "error" || event.error) problem ||= JSON.stringify(event.error || event);
          if (event.interaction?.usage) tokens = event.interaction.usage.total_tokens || 0;
          if (/^interaction\.(completed|incomplete|failed)$/.test(event.event_type)) {
            end = event.interaction?.status || "completed";
            if (end === "failed") problem ||= "interaction failed: " + JSON.stringify(event.interaction?.error || event.interaction?.status_details || "");
          }
        }
      } catch (e) {
        if (signal.aborted) throw e;
        dropped = !problem;
        problem ||= stalled ? `לא הגיע שום דבר במשך ${quiet / 1000} שניות` : "החיבור נסגר באמצע התשובה: " + String(e);
      }
      finally { counted(tokens); done(); }
      if (!problem && !end) problem = "התשובה נגמרה בלי סיום מסודר";
      if (!problem) return { cut: end === "incomplete", tokens };
      const advice = hidden() ? KEEP_OPEN : "", where = state();
      // the part that came in whole is kept, and only the rest is asked for again
      const rest = again ? onRestart(payload) : null;
      report(kind, `התשובה נקטעה באמצע${!again ? " גם בניסיון החוזר" : rest ? `, ממשיך מהמקום שנקטע (נשמרו ${rest.kept})` : ", מנסה שוב"} (${where})`, problem);
      if (!again--) throw passing((dropped ? "החיבור ל-Google נקטע באמצע" : "Google הפסיקה באמצע") + ", והתוצאה לא נשמרה. אפשר לנסות שוב בעוד כמה דקות." + advice);
      if (rest) payload = rest.payload;
      live.status((dropped ? "החיבור נקטע באמצע. " : "Google הפסיקה באמצע. ") + (rest ? "ממשיך מהמקום שנקטע…" : "מנסה שוב מההתחלה…") + advice);
      await sleep(5000, signal);
      continue;
    }
    const text = await r.text().catch(() => ""), raw = `${r.status} ${text}`;
    done();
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
    // a limit per minute needs more than a minute to pass; a busy model often needs a few minutes
    const waits = kind === "text" ? WAITS.text : r.status === 429 ? WAITS.speechLimit : WAITS.speech, wait = waits[busy++];
    report(kind, `Google ${r.status === 429 ? "חוסמת זמנית" : "עמוסה"}${wait ? `, מחכה ${wait} שניות ומנסה שוב` : " גם בניסיון האחרון"} (${state()})`, raw);
    if (!wait) throw passing(r.status === 429
      ? "Google עדיין חוסמת בקשות בגלל מגבלת השימוש החינמי. אפשר לנסות שוב בעוד כמה דקות. אם זה נמשך, כנראה שהמכסה היומית נגמרה, והיא מתחדשת בסביבות 10:00 בבוקר."
      : kind === "text" ? "Google עמוסה כרגע, גם אחרי כמה דקות של ניסיונות. אפשר לנסות שוב מאוחר יותר, או להמשיך להקלטה בלי שיפור."
      : "השירות של Google אינו זמין כרגע. אפשר לנסות שוב מאוחר יותר.");
    for (let left = wait; left > 0; left--) {
      live.status(`Google עמוסה. מנסה שוב בעוד ${left} שניות (ניסיון ${busy + 1} מתוך ${waits.length + 1})…`);
      await sleep(1000, signal);
    }
    live.status("");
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

/** The questionnaire as one request; more only when it would not fit in one answer.
 * Also where each block (a question, a passage: text between empty lines) starts: {request, at: letters before it in that request}. */
/** A line longer than one request (a whole page pasted as one paragraph) is cut between sentences, or between words. */
function cut(line) {
  if (letters(line) <= SPEECH_CHARS) return [line];
  const out = [];
  let now = "";
  for (const piece of line.split(/(?<=[.?!:;])\s+/).flatMap(s => letters(s) > SPEECH_CHARS ? s.split(/\s+/) : [s])) {
    if (now && letters(now) + letters(piece) > SPEECH_CHARS) { out.push(now); now = ""; }
    now += (now ? " " : "") + piece;
  }
  if (now) out.push(now);
  return out;
}

export function plan(texts) {
  const out = [], sizes = [], blocks = [];
  let size = 0;
  for (const raw of texts.flatMap(t => t.split(/\n\s*\n/))) {
    const group = raw.split("\n").filter(hasWords).map(speakable).flatMap(cut);
    if (!group.length) continue;
    const fits = size + group.reduce((n, x) => n + letters(x), 0) <= SPEECH_CHARS;
    group.forEach((line, i) => {
      // A new request starts between questions; inside one only if it is too long by itself.
      if (!out.length || !i && !fits || size + letters(line) > SPEECH_CHARS) { out.push(line); size = 0; }
      else out[out.length - 1] += (i ? "\n" : LONG_PAUSE) + line;
      if (!i) blocks.push({ request: out.length - 1, at: size, text: raw.trim() });
      size += letters(line);
      sizes[out.length - 1] = size;
    });
  }
  return { requests: out, sizes, blocks };
}
export const wholeTexts = texts => plan(texts).requests;

/* Where each question starts in the recording, so that a student can jump to it */
const GAP = 1.5;  // seconds of silence between requests
/** Silent stretches of at least half a second: [{from, to}] in samples. */
function silences(audio) {
  const step = RATE / 20, runs = [];
  let peak = 0;
  for (let i = 0; i < audio.length; i += 7) peak = Math.max(peak, Math.abs(audio[i]));
  const quiet = Math.max(peak * .04, 200);
  let from = -1;
  for (let i = 0; i <= audio.length; i += step) {
    let sum = 0;
    const end = Math.min(i + step, audio.length);
    for (let j = i; j < end; j++) sum += audio[j] * audio[j];
    const still = end > i && Math.sqrt(sum / (end - i)) < quiet;
    if (still && from < 0) from = i;
    if ((!still || end >= audio.length) && from >= 0) { if (i - from >= RATE / 2) runs.push({ from, to: i }); from = -1; }
  }
  return runs;
}
/** Seconds into one request's audio where each of its blocks starts. The first starts at 0; the others are placed by
 * their share of the letters, then moved to the pause the reader made before them (<long pause>). */
export function blockStarts(audio, ats, size) {
  const runs = silences(audio), total = audio.length / RATE, guess = ats.map(at => at / Math.max(size, 1) * total);
  const at = run => Math.max(0, run.to / RATE - .2);  // just before the voice comes back
  const need = ats.length - 1, longest = [...runs].sort((a, b) => (b.to - b.from) - (a.to - a.from)).slice(0, need).sort((a, b) => a.from - b.from);
  const slack = Math.max(6, total * .15);
  if (need && longest.length === need && longest.every((r, k) => Math.abs(at(r) - guess[k + 1]) < slack)) return [0, ...longest.map(at)];
  let after = 0;
  return guess.map((g, k) => {
    if (!k) return 0;
    const near = runs.filter(r => at(r) > after && Math.abs(at(r) - g) < 6).sort((a, b) => (b.to - b.from) - (a.to - a.from))[0];
    return after = near ? at(near) : Math.max(g, after + .5);
  });
}
/* A request cut in the middle: keep the blocks that came in whole, and ask again only for the rest */
const BREATH = .15;  // seconds of the reader's silence kept before the voice, where the rest is joined on
const heardLetters = text => (text.replace(/<[^>]*>/g, "").match(/[\p{L}\p{N}]/gu) || []).length;  // letters and digits the reader says
/** How much of the audio that came in before a cut to keep: {blocks: blocks heard to their end, samples} or null.
 * lengths: letters in each block of the request. The blocks are laid on the silences: each ends at one, at a
 * reading pace that may change from block to block (a passage is read faster than a question), and the longest
 * silences are taken. It is kept only if that is clear: each pause between blocks is longer by a third than every
 * pause inside the blocks next to it, and than every pause after the last one. Otherwise nothing is kept, and the request is asked for again from its start. */
export function resumePoint(audio, lengths) {
  const runs = silences(audio), n = lengths.length, m = runs.length;
  if (n < 2 || !m) return null;
  const long = r => (r.to - r.from) / RATE;
  const fits = (letters, from, to) => { const pace = letters / Math.max((to - from) / RATE, .05); return pace >= 4 && pace <= 15; };
  // best[k][a]: the best way to end block k-1 at silence a; the score is the pauses' lengths (in log)
  const best = [null, runs.map(r => fits(lengths[0], 0, r.from) ? { score: Math.log(long(r)), back: -1 } : null)];
  for (let k = 2; k < n; k++) best[k] = runs.map((r, a) => {
    let top = null;
    for (let b = 0; b < a; b++) {
      const prev = best[k - 1][b];
      if (prev && fits(lengths[k - 1], runs[b].to, r.from) && (!top || prev.score > top.score)) top = { score: prev.score, back: b };
    }
    return top && { score: top.score + Math.log(long(r)), back: top.back };
  });
  for (let k = n - 1; k >= 1; k--) {
    let end = -1;
    best[k].forEach((c, a) => { if (c && (end < 0 || c.score > best[k][end].score)) end = a; });
    if (end < 0) continue;
    const ends = [end];  // the silence that ends each block, first block first
    for (let j = k; j > 1; j--) ends.unshift(best[j][ends[0]].back);
    // the rest came in only in part: not longer than its letters allow
    if ((audio.length - runs[end].to) / RATE > lengths[k] / 4 + .5) continue;
    const clear = ends.every((e, j) => {
      const inside = runs.filter((_, x) => x > (j ? ends[j - 1] : -1) && x < e), bound = long(runs[e]) * .75;
      return inside.every(r => long(r) < bound && (!j || long(r) < long(runs[ends[j - 1]]) * .75));
    }) && runs.filter((_, x) => x > end).every(r => long(r) < long(runs[end]) * .75);
    if (!clear) continue;
    // the reader's own pause, kept; if the cut came in the middle of it, as long as such a pause usually is
    const r = runs[end], pause = r.to >= audio.length - RATE / 20 ? Math.max(long(r), 1.5) : Math.min(long(r), 3);
    return { blocks: k, samples: r.from + Math.round((pause - BREATH) * RATE) };
  }
  return null;
}
/** The audio kept, then the rest: the rest's own silence at the start is cut down to a breath, so that the pause
 * between them is as long as the reader's pause was. */
export function stitch(kept, rest) {
  if (!kept.length) return rest;
  let peak = 0;
  for (let i = 0; i < rest.length; i += 7) peak = Math.max(peak, Math.abs(rest[i]));
  const quiet = Math.max(peak * .04, 200), step = RATE / 100;
  let voice = 0;
  for (; voice < rest.length; voice += step) {
    let sum = 0;
    const end = Math.min(voice + step, rest.length);
    for (let j = voice; j < end; j++) sum += rest[j] * rest[j];
    if (Math.sqrt(sum / (end - voice)) >= quiet) break;
  }
  const from = Math.max(0, voice - Math.round(BREATH * RATE)), out = new Int16Array(kept.length + rest.length - from);
  out.set(kept);
  out.set(rest.subarray(from), kept.length);
  const fade = Math.min(RATE / 100, kept.length, out.length - kept.length);  // no click where they meet
  for (let i = 0; i < fade; i++) { out[kept.length - 1 - i] *= i / fade; out[kept.length + i] *= i / fade; }
  return out;
}

const titleOf = text => {
  const first = text.split("\n")[0].trim();
  return first.length <= 50 ? first : first.slice(0, 50).replace(/\s+\S*$/, "") + "…";
};

const recent = new Map();  // latest recordings, in memory only: repeating one does not use the daily limit again

// The voice sometimes said "long pause" aloud instead of pausing
const TAGS_SILENT = " Tags in angle brackets, such as <long pause>, are directions: follow them silently and never say them.";

/** pace: letters a second heard so far in this recording, when known; it helps to find where a cut answer may go on. */
async function speakOne(text, { voice, gender, speed }, signal, onSeconds) {
  const known = JSON.stringify([text, voice, gender, speed]);
  if (recent.has(known)) return { ...recent.get(known), tokens: 0 };
  const style = speed < .95 ? "slowly" : speed > 1.05 ? "at a brisk pace" : "at a measured pace";
  const listener = { m: " Address a male student.", f: " Address a female student." }[gender] || "";
  const body = text => ({
    model: SPEECH,
    input: [{ type: "user_input", content: [{ type: "text", text,
      annotations: [{ type: "speech_metadata", style: `Clear, calm exam reader, ${style}.${listener}${TAGS_SILENT}` }] }] }],
    response_format: { type: "audio", mime_type: "audio/l16", sample_rate: RATE },
    generation_config: { speech_config: [{ voice }] },
  });
  const chunks = [];
  let size = 0, kept = new Int16Array(0), left = text.split(LONG_PAUSE);  // kept: blocks heard whole before a cut; left: the blocks still to come
  const heard = () => {
    const all = new Uint8Array(size - size % 2);
    let at = 0;
    for (const c of chunks) { all.set(c.subarray(0, all.length - at), at); at += c.length; if (at >= all.length) break; }
    return new Int16Array(all.buffer);
  };
  const { cut, tokens } = await ask(body(text), signal, delta => {
    if (delta.type !== "audio" || !delta.data) return;
    const bytes = Uint8Array.from(atob(delta.data), c => c.charCodeAt(0));
    chunks.push(bytes);
    size += bytes.length;
    onSeconds((kept.length * 2 + size) / 2 / RATE);
  }, () => {
    const point = resumePoint(heard(), left.map(heardLetters));
    if (point) {
      const mine = new Int16Array(point.samples);  // silence added if the cut came in the middle of the pause
      mine.set(heard().subarray(0, point.samples));
      kept = stitch(kept, mine); left = left.slice(point.blocks);
    }
    chunks.length = 0; size = 0; onSeconds(kept.length / RATE);
    return point && { payload: body(left.join(LONG_PAUSE)), kept: `${Math.round(kept.length / RATE)} שניות, ${point.blocks} קטעים` };
  });
  if (!size) throw new Error("Google לא החזירה הקלטה. אפשר לנסות שוב.");
  const made = { audio: stitch(kept, heard()), cut };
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
  const { requests, sizes, blocks } = plan(texts), pieces = [], starts = [];
  if (!requests.length) throw new Error("אין כאן טקסט להקראה.");
  let suspect = false, tokens = 0, offset = 0;
  // Cancelled after some requests: what is done is kept, so the teacher can still download it.
  const finish = async (done, encodeSignal) => {
    const kept = blocks.filter(b => b.request < done);
    const questions = kept.map((b, k) => ({ title: titleOf(b.text), text: b.text, start: Math.round(starts[k] * 10) / 10 }));
    const tag = examTag({ title: settings.name || "מבחן", questions, seconds: Math.round(offset * 10) / 10 });
    return { blob: new Blob([tag, await toMp3(pieces, encodeSignal)], { type: "audio/mpeg" }), seconds: Math.round(offset), suspect, tokens, questions };
  };
  for (const [i, text] of requests.entries()) {
    const expected = letters(text) / 10;
    let made;
    try {
      made = await speakOne(text, settings, signal, s => onProgress((i + Math.min(s / expected, .98)) / requests.length, i + 1, requests.length));
    } catch (err) {
      if (signal.aborted && i) err.partial = { done: i, all: requests.length, make: () => finish(i, new AbortController().signal) };
      throw err;
    }
    if (i) { pieces.push(new Int16Array(GAP * RATE)); offset += GAP; }
    pieces.push(made.audio);
    const mine = blocks.filter(b => b.request === i);
    if (mine.length) starts.push(...blockStarts(made.audio, mine.map(b => b.at), sizes[i]).map(s => offset + s));
    offset += made.audio.length / RATE;
    suspect ||= made.cut || isOdd(text, made.audio.length / RATE);
    tokens += made.tokens;
  }
  return finish(requests.length, signal);
}

/* One file for each question, for players that cannot jump inside a long file */
// A heading: "שאלה 3", "סעיף ב'", "טקסט מס' 1". A letter needs its geresh, so that "חלק מהתלמידים" is no heading.
const HEADING = /^\s*(שאלה|תרגיל|משימה|סעיף|פרק|חלק|קטע|טקסט|מקור|תמונה|נספח)\s+(?:מס(?:פר|['׳])\s*)?(\d+|[א-ת]{1,2}['׳])(?=[\s.:)\-–]|$)/;
const safeName = text => text.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").replace(/[.\s]+$/, "").trim().slice(0, 40);
/** The recording's blocks grouped into files: [{name, title, text, from, to}].
 * Each heading opens a file; blocks without one ("א. הסבירו") stay with the heading before them. A heading alone
 * ("משימה 1:") goes with what comes after it. When every file is "שאלה N", the files are named "שאלה 01" and on;
 * otherwise by order and heading: "03 סעיף ב'". With no headings at all, each block is a file. */
export function questionFiles(questions, seconds) {
  const headed = questions.some(q => HEADING.test(q.title)), groups = [];
  let alone = false;  // the last group is only a heading
  for (const q of questions) {
    const found = q.title.match(HEADING);
    const only = Boolean(found) && q.text.slice(found[0].length).replace(/[^\p{L}\p{N}]/gu, "").length < 3;
    if (groups.length && (alone || headed && !found)) { groups.at(-1).text += "\n\n" + q.text; alone &&= only; continue; }
    groups.push({ word: found?.[1], label: found ? found[0].trim().replace(/׳/g, "'") : "", n: found && /^\d+$/.test(found[2]) ? +found[2] : 0,
      title: q.title, text: q.text, from: q.start });
    alone = only;
  }
  if (alone && groups.length > 1) { const last = groups.pop(); groups.at(-1).text += "\n\n" + last.text; }
  groups.forEach((g, k) => g.to = groups[k + 1]?.from ?? seconds);
  const width = String(groups.length).length > 2 ? 3 : 2, pad = n => String(n).padStart(width, "0");
  const asked = groups.filter((g, k) => k || g.label), numbers = asked.map(g => g.n);
  const byNumber = asked.length > 0 && asked.every(g => g.n && g.word === asked[0].word && /שאלה|תרגיל/.test(g.word))
    && new Set(numbers).size === numbers.length;  // "שאלה 1" twice (two chapters): by order instead
  return groups.map((g, k) => ({ ...g, name: (byNumber ? (g.label ? `${g.word} ${pad(g.n)}` : `${pad(0)} פתיחה`)
    : `${pad(k + 1)} ${safeName(g.label || g.title) || "חלק"}`) + ".mp3" }));
}
/** The MP3 cut into one MP3 per question: [{name, blob}]. Done here, from the file: Google is not asked again. */
export async function splitRecording(blob, { questions, seconds, title }, signal) {
  const files = questionFiles(questions, seconds);
  const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await blob.arrayBuffer());
  const pcm = decoded.getChannelData(0), out = [];
  for (const f of files) {
    signal.throwIfAborted();
    const part = pcm.subarray(Math.round(f.from * RATE), Math.min(pcm.length, Math.round(f.to * RATE)));
    const piece = Int16Array.from(part, x => Math.max(-32768, Math.min(32767, Math.round(x * 32767))));
    const label = f.name.replace(/\.mp3$/, ""), length = Math.round(piece.length / RATE * 10) / 10;
    const tag = examTag({ title: `${title} - ${label}`, seconds: length, questions: [{ title: f.title, text: f.text, start: 0 }] });
    out.push({ name: f.name, blob: new Blob([tag, await toMp3([piece], signal)], { type: "audio/mpeg" }) });
  }
  return out;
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

/** [{id, text}] -> {suggestions: [{id, note, pieces}], tokens, missed: [ids], error}
 * A long questionnaire goes in several requests, one after the other: several at once to a busy Google are turned
 * away together. What came back is kept even when a later request fails; the parts it did not reach are in missed,
 * with the reason in error. Only when nothing came back does it throw. onStep(i, n) tells which request is on. */
export async function refine(parts, wishes, signal, onStep = () => {}) {
  const skill = await fetch("refine_skill.txt").then(r => { if (!r.ok) throw 0; return r.text(); })
    .catch(() => { throw new Error("הדף לא נטען במלואו. יש לבדוק את החיבור לאינטרנט ולרענן."); });
  const lines = new Map(parts.map(p => [p.id, p.text.split("\n")])), batches = [{ size: 0, parts: {} }];
  const silent = new Set();  // lines all inside ⟦ ⟧: the teacher chose not to read them, so they need not be improved
  for (const [id, all] of lines) {
    let off = false;
    all.forEach((line, n) => {
      let heard = "";
      for (const c of line) { if (c === "⟦") off = true; else if (c === "⟧") off = false; else if (!off) heard += c; }
      if (!hasWords(heard)) silent.add(`${id}/${n}`);
    });
  }
  for (const [id, all] of lines) all.forEach((line, n) => {
    if (!line.trim() || silent.has(`${id}/${n}`)) return;
    if (batches.at(-1).size && batches.at(-1).size + letters(line) > MAX_CHARS) batches.push({ size: 0, parts: {} });
    (batches.at(-1).parts[id] ||= {})[n] = line;
    batches.at(-1).size += letters(line);
  });
  const asked = batches.filter(b => b.size), answers = [], missed = new Set();
  let error = null;
  for (const [i, batch] of asked.entries()) {
    if (error && !error.passing) {  // the key, the daily limit: the rest would fail the same way
      Object.keys(batch.parts).forEach(id => missed.add(+id));
      continue;
    }
    onStep(i + 1, asked.length);
    try { answers.push(await improve(batch)); }
    catch (e) {
      if (signal.aborted) throw e;
      if (!error || !e.passing) error = e;
      Object.keys(batch.parts).forEach(id => missed.add(+id));
    }
  }
  if (!answers.length) throw error;
  async function improve(batch) {
    let text = "";
    const { tokens } = await ask({
      model: TEXT,
      input: skill + (wishes.trim() ? `\n\nThe teacher's own instructions for this text (they come before rules 1-3):\n${wishes.trim()}` : "")
        + (/[⟦⟧]/.test(JSON.stringify(batch.parts)) ? "\n\nText between ⟦ and ⟧ is not read aloud: leave it and the signs exactly as they are." : "")
        + "\n\nThe questionnaire parts:\n" + JSON.stringify(Object.entries(batch.parts).map(([id, x]) => ({ id: +id, lines: x }))),
      response_format: { type: "text", mime_type: "application/json", schema: SCHEMA },
      generation_config: { thinking_level: "low" },
    }, signal, delta => { if (delta.type === "text") text += delta.text || ""; }, () => { text = ""; });
    try {
      const { changes, notes } = JSON.parse(text);
      return { tokens, changes: changes.map(c => [`${c.id}/${c.line}`, c.text.trim().replace(/\s+/g, " ")]), notes: notes.filter(n => n.note.trim()) };
    } catch { throw passing("התקבלה מ-Google תשובה לא תקינה. אפשר לנסות שוב."); }
  }
  const changes = new Map(answers.flatMap(a => a.changes)), notes = answers.flatMap(a => a.notes), suggestions = [];
  for (const [id, old] of lines) {
    const found = old.flatMap((line, n) => {
      const signs = s => s.replace(/[^⟦⟧]/g, "");
      let fresh = line.trim() && changes.get(`${id}/${n}`);
      if (fresh && signs(fresh) !== signs(line)) fresh = "";  // the change moved what is not to be read: the line stays as it was
      return [...(n ? ["\n"] : []), ...(fresh ? pieces(line, fresh) : [line])];
    });
    const about = notes.filter(n => n.id === id).map(n => (old[n.line] ? `${old[n.line].trim().split(/\s+/).slice(0, 6).join(" ")}… - ` : "") + n.note.trim());
    if (about.length || found.some(p => typeof p !== "string")) suggestions.push({ id, note: about.join("\n"), pieces: found });
  }
  return { suggestions, tokens: answers.reduce((n, a) => n + a.tokens, 0), missed: [...missed], error: missed.size ? error : null };
}
