// Usage and error log, sent to the site owner's Google Sheet (see LOG in config.js).
// Never sent: questionnaire text, file names, the key, or anything that identifies the teacher.
import { LOG } from "./config.js";

export const logging = Boolean(LOG);

/* A random number kept in this browser, to count different teachers without knowing who they are */
function visitor() {
  const name = "questionnaire-reader:visitor";
  try {
    let id = localStorage.getItem(name);
    if (!id) localStorage.setItem(name, id = Math.random().toString(36).slice(2, 8));
    return id;
  } catch { return "-"; }
}

const agent = navigator.userAgent;
const device = /iPad|Tablet/i.test(agent) ? "טאבלט" : /Mobi|Android|iPhone/i.test(agent) ? "טלפון" : "מחשב";
const browser = [[/Edg\//, "Edge"], [/SamsungBrowser/, "Samsung"], [/Firefox|FxiOS/, "Firefox"], [/OPR\//, "Opera"],
  [/Chrome|CriOS/, "Chrome"], [/Safari/, "Safari"]].find(([test]) => test.test(agent))?.[1] || "אחר";

const clean = value => String(value ?? "").replace(/AIza[\w-]{20,}/g, "[מפתח]").slice(0, 1500);

/** log("הקלטה", {details, seconds, error, google}). Never waits and never fails. */
export function log(event, { details = "", seconds = "", error = "", google = "" } = {}) {
  if (!logging) return;
  const row = { visitor: visitor(), device, browser, event, details: clean(details),
    seconds: seconds === "" ? "" : Math.round(seconds), error: clean(error), google: clean(google) };
  try {
    fetch(LOG, { method: "POST", mode: "no-cors", keepalive: true, headers: { "Content-Type": "text/plain" }, body: JSON.stringify(row) })
      .catch(() => {});
  } catch { /* logging must never break the page */ }
}

/** A comment or improvement request the teacher chose to send. Resolves once sent; rejects if there is no connection. */
export async function sendFeedback({ kind, text, email, page }) {
  if (!logging) throw new Error("no log");
  const row = { type: "feedback", visitor: visitor(), device, browser, kind, page, code: replyCode(),
    text: String(text).replace(/AIza[\w-]{20,}/g, "[מפתח]").slice(0, 3000), email: String(email).slice(0, 200) };
  await fetch(LOG, { method: "POST", mode: "no-cors", headers: { "Content-Type": "text/plain" }, body: JSON.stringify(row) });
}

/* Answers to comments, shown on a later visit from the same browser. A long random code, made when a comment
 * is sent, is what lets this browser read the answer; comments sent before the code existed go by the visitor number. */
const CODE = "makrion:reply-code", CHECKED = "makrion:reply-checked";
function replyCode() {
  try {
    let code = localStorage.getItem(CODE);
    if (!code) localStorage.setItem(CODE, code = Array.from(crypto.getRandomValues(new Uint8Array(12)), b => b.toString(16).padStart(2, "0")).join(""));
    return code;
  } catch { return ""; }
}

/** [{asked, answer}] not yet shown in this browser; [] when there are none or on any problem.
 * A browser that sent a comment asks on every visit; any other at most once a day. */
export async function replies() {
  if (!logging) return [];
  try {
    const code = localStorage.getItem(CODE) || "", last = +localStorage.getItem(CHECKED) || 0;
    if (!code && Date.now() - last < 864e5) return [];
    localStorage.setItem(CHECKED, Date.now());
    const answer = await fetch(`${LOG}?reply=1&v=${encodeURIComponent(visitor())}&code=${code}`).then(r => r.json());
    return Array.isArray(answer.replies) ? answer.replies.filter(r => r && r.answer) : [];
  } catch { return []; }
}
/** Tells the sheet these answers were shown, so they do not come back. */
export function repliesShown(list) {
  const row = { type: "replyShown", visitor: visitor(), code: localStorage.getItem(CODE) || "", rows: list.map(r => r.row) };
  fetch(LOG, { method: "POST", mode: "no-cors", keepalive: true, headers: { "Content-Type": "text/plain" }, body: JSON.stringify(row) }).catch(() => {});
}

/** Seconds since a Date.now() value */
export const since = start => (Date.now() - start) / 1000;
