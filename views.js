// Which part of the site is open: the home page (#), preparing a recording (#record) or the exam area (#exam).
const $ = id => document.getElementById(id);
const VIEWS = {
  home: { title: "מקריאון", lead: "הקראת שאלונים בקול אנושי, לתלמידים שזכאים להקראה." },
  record: { title: "מקריאון", lead: "הכנת הקלטה: מעלים שאלון ומקבלים הקלטה, לתלמידים שזכאים להקראה." },
  exam: { title: "אזור בחינה", lead: "המורה מעלה את קובץ השמע של המבחן. התלמיד מאזין, עובר בין שאלות, ויכול להקליד ולהקליט תשובות." },
};

function show() {
  const name = { "#record": "record", "#exam": "exam" }[location.hash] || "home";
  const testing = document.body.classList.contains("testing");  // set by exam.js once the exam starts
  document.body.classList.remove("view-home", "view-record", "view-exam");
  document.body.classList.add("view-" + name);
  $("homeView").hidden = name !== "home";
  $("recordView").hidden = name !== "record";
  $("examView").hidden = name !== "exam" || testing;
  $("examScreen").hidden = !testing || name !== "exam";
  $("top").hidden = name === "exam" && testing;
  if ($("feedback")) $("feedback").hidden = name === "exam" && testing;  // not during an exam
  $("homeLink").hidden = name === "home";
  $("pageTitle").textContent = VIEWS[name].title;
  $("pageLead").textContent = VIEWS[name].lead;
  document.title = name === "exam" ? "מקריאון - אזור בחינה" : "מקריאון - הקראת שאלונים";
}
addEventListener("hashchange", () => { show(); scrollTo(0, 0); });
addEventListener("makrion:view", show);
show();
