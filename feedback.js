// Comments and improvement requests at the bottom of the page, sent to the "הערות" tab of the log sheet.
import { logging, sendFeedback } from "./log.js";

const $ = id => document.getElementById(id);
const form = $("feedbackForm"), open = $("feedbackOpen"), status = $("feedbackStatus");

if (!logging) $("feedback").remove();
else {
  const show = on => {
    form.hidden = !on;
    open.hidden = on;
    open.setAttribute("aria-expanded", on);
    if (on) { status.textContent = ""; status.classList.remove("error"); $("feedbackText").focus(); }
    else open.focus();
  };
  open.onclick = () => show(true);
  $("feedbackClose").onclick = () => show(false);

  form.onsubmit = async event => {
    event.preventDefault();
    const text = $("feedbackText").value.trim();
    if (!text) { $("feedbackText").focus(); return; }
    const page = { "#record": "הכנת הקלטה", "#exam": "אזור בחינה" }[location.hash] || "דף הבית";
    $("feedbackSend").disabled = true;
    status.classList.remove("error");
    status.textContent = "שולח…";
    try {
      await sendFeedback({ kind: form.elements.feedbackKind.value, text, email: $("feedbackEmail").value.trim(), page });
      $("feedbackText").value = "";
      status.textContent = "תודה! ההערה נשלחה.";
    } catch {
      status.classList.add("error");
      status.textContent = "השליחה לא הצליחה. כדאי לבדוק את החיבור לאינטרנט ולנסות שוב.";
    } finally {
      $("feedbackSend").disabled = false;
    }
  };
}
