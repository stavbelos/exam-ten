// Accessibility menu: bigger text, high contrast, marked links and buttons, no motion. Kept in this browser.
// Bigger text zooms the whole page, so nothing overlaps; the phone layout's breakpoints are moved along with it.
const $ = id => document.getElementById(id);
const SAVED = "makrion:a11y", SIZES = [1, 1.25, 1.5, 2];
const BREAK = 680;  // the width under which the phone layout is used, in style.css and exam.css

let choice = { size: 1, contrast: false, links: false, still: false };
try { Object.assign(choice, JSON.parse(localStorage.getItem(SAVED)) || {}); } catch { /* defaults */ }
if (!SIZES.includes(choice.size)) choice.size = 1;

// On a small screen the page keeps at least this many points of width, or buttons are cut; pinching still zooms further.
const LEAST = 300;
const zoom = () => Math.min(choice.size, Math.max(1, Math.round(innerWidth / LEAST * 100) / 100));
/** Matches the phone layout at the current text size. */
export const narrowQuery = () => matchMedia(`(max-width: ${Math.round(BREAK * zoom())}px)`);

const base = new WeakMap();
function moveBreakpoints() {
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of rules) {
      if (!(rule instanceof CSSMediaRule)) continue;
      if (!base.has(rule)) base.set(rule, rule.media.mediaText);
      const text = base.get(rule);
      if (/max-width:\s*\d+px/.test(text)) rule.media.mediaText = text.replace(/max-width:\s*(\d+)px/, (_, n) => `max-width: ${Math.round(n * zoom())}px`);
    }
  }
}

function apply() {
  const root = document.documentElement;
  const z = zoom();
  root.style.zoom = z === 1 ? "" : String(z);
  $("a11yLimited").hidden = z === choice.size;
  root.classList.toggle("contrast", choice.contrast);
  root.classList.toggle("links", choice.links);
  root.classList.toggle("still", choice.still);
  moveBreakpoints();
  dispatchEvent(new Event("textsize"));
  for (const b of document.querySelectorAll("[data-size]")) b.setAttribute("aria-pressed", +b.dataset.size === choice.size);
  for (const b of document.querySelectorAll("[data-flag]")) b.setAttribute("aria-pressed", Boolean(choice[b.dataset.flag]));
}
function save() {
  try { localStorage.setItem(SAVED, JSON.stringify(choice)); } catch { /* still applied for this visit */ }
  apply();
}

apply();
addEventListener("load", moveBreakpoints);  // style sheets that were still loading
let wide = innerWidth;
addEventListener("resize", () => { if (Math.abs(innerWidth - wide) > 40) { wide = innerWidth; apply(); } });  // turning a tablet

const menu = $("a11yMenu");
for (const b of document.querySelectorAll("[data-a11y-open]")) b.onclick = () => menu.showModal();
$("a11yClose").onclick = () => menu.close();
for (const b of document.querySelectorAll("[data-size]")) b.onclick = () => { choice.size = +b.dataset.size; save(); };
for (const b of document.querySelectorAll("[data-flag]")) b.onclick = () => { choice[b.dataset.flag] = !choice[b.dataset.flag]; save(); };
$("a11yReset").onclick = () => { choice = { size: 1, contrast: false, links: false, still: false }; save(); };
$("a11yStatementOpen").onclick = () => { menu.close(); $("a11yStatement").showModal(); };
$("a11yStatementClose").onclick = () => $("a11yStatement").close();
$("a11yToFeedback").onclick = () => {
  $("a11yStatement").close();
  if (!$("feedbackOpen")) return;
  if ($("feedbackForm").hidden) $("feedbackOpen").click();
  $("feedbackAccess").checked = true;
  $("feedback").scrollIntoView();
  $("feedbackText").focus();
};
// Ctrl/Cmd and + or - are the browser's own zoom, which also works; this menu is for those who do not know it.
