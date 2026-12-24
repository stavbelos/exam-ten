// Exam-specific Hebrew reading rules. Same rules as server/hebrew_text.py.
const LETTER_WORD = {
  "א": "אָלֶף", "ב": "בֵּית", "ג": "גִּימֶל", "ד": "דָּלֶת", "ה": "הֵא", "ו": "וָו", "ז": "זַיִן", "ח": "חֵית",
  "ט": "טֵית", "י": "יוּד", "כ": "כָּף", "ל": "לָמֶד", "מ": "מֵם", "נ": "נוּן", "ס": "סָמֶךְ", "ע": "עַיִן",
  "פ": "פֵּא", "צ": "צָדִי", "ק": "קוּף", "ר": "רֵישׁ", "ש": "שִׁין", "ת": "תָּו",
};
const ABBREVIATIONS = {
  'ק"מ': "קילומטר", 'ס"מ': "סנטימטר", 'מ"מ': "מילימטר", 'ק"ג': "קילוגרם", 'מ"ל': "מיליליטר",
  'קמ"ש': "קילומטר לשעה", "עמ'": "עמוד", "מס'": "מספר", "וכו'": "וכולי", "וכד'": "וכדומה",
  "לדוג'": "לדוגמה", "נק'": "נקודות", "דק'": "דקות", "שנ'": "שניות", 'ע"י': "על ידי",
  'ע"פ': "על פי", 'עפ"י': "על פי", 'בד"כ': "בדרך כלל", 'סה"כ': "סך הכול", 'ארה"ב': "ארצות הברית",
  'חו"ל': "חוץ לארץ", 'ביה"ס': "בית הספר", 'לפנה"ס': "לפני הספירה", 'ביהמ"ש': "בית המשפט",
};
const HE = "\\u0590-\\u05ff";
const re = (source, flags = "g") => new RegExp(source, flags);
const ABBR = re(`(?<![${HE}])([ובלמהכש]?)(${Object.keys(ABBREVIATIONS).sort((a, b) => b.length - a.length).join("|")})(?![${HE}])`);
// A single letter with a geresh (א'), or a grade such as י"א / י"ב.
const LETTER = re(`(?<![${HE}"'])(?:([א-ת])'|(י)"([אבג]))(?![${HE}])`);

export const bare = text => text.replace(/[֑-ׇ]/g, "");  // without nikud
export const hasWords = text => /[\p{L}\p{N}]/u.test(text);

export const expandAbbreviations = text => text.replace(/[״”“]/g, '"').replace(/[׳’]/g, "'")
  .replace(ABBR, (_, before, short) => before + ABBREVIATIONS[short]);

export function cleanForReading(text) {
  return expandAbbreviations(text)
    .replace(/\s*>\s*/g, " גדול מ ").replace(/\s*<\s*/g, " קטן מ ")
    .replace(/^\s*[-–•]\s*/, "")
    .replace(/^\s*([א-ת])[.)]\s+/, "סְעִיף $1'. ")  // "א. ..." opens a section
    .replace(/(?<![א-ת])סעיף(?=\s+[א-ת]')/g, "סְעִיף")
    .replace(/([א-ת]+)\/(ים|ות)(?![א-ת])/g, "$1 או $1$2")  // תפקיד/ים
    .replace(re(`(?<=[${HE}])\\s*/\\s*(?=[${HE}])`), ", ")
    .replace(re(`([${HE}]{5,})[-–](?=[${HE}]{2})`), "$1, ")  // a dash typed without spaces
    .replace(re(`(?<=[${HE}]{2})[-–](?=[${HE}]{2})`), " ")  // תל-אביב
    .replace(/\s+[-–]\s+|\s*\|\s*|:(?=\s)/g, ", ")
    .replace(/(?<![א-ת])(ו?)צייני(?![א-ת])/g, "$1צַיְנִי")  // common exam verb the engine misreads
    .replace(re(`(?<![${HE}])"|"(?![${HE}])`), "")  // quotation marks, not ש"ח
    .replace(/([.?!,:;])\s*([.,])/g, "$1")
    .replace(/\s+/g, " ").trim();
}

// ה' is the name of God (השם), except where it is a letter: an answer, a section, a grade, a day or a date.
const GOD = re(`(?<![${HE}"'])([בלמכו]?)ה'(?![${HE}])`);
const LABEL_BEFORE = /(?:^|[^א-ת])[ובלמהכש]{0,2}(?:סעיף|סעיפים|תת סעיף|תשובה|תשובות|תשובת|שאלה|שאלות|כיתה|כיתות|יום|ימים|אות|האות|חלק|פרק|רמה|שורה|עמודה|קבוצה|מספר|היא|הוא)\s*$|^\s*$|[א-ת]'\s*[,–-]?\s*$/;
const LABEL_AFTER = /^\s*(?:[,–-]\s*ו?[א-ת]'|ב?(?:תשרי|חשוון|חשון|כסלו|טבת|שבט|אדר|ניסן|אייר|סיוון|סיון|תמוז|אב|אלול)(?![א-ת]))/;
const OTHER_LETTER = /(?<![א-ת"'])[א-דו-ת]'(?![א-ת])/;  // ד' or ב' elsewhere in the line: a list of answers or sections
const nameOfGod = text => text.replace(GOD, (all, before, at, whole) => {
  const left = bare(whole.slice(0, at)), right = whole.slice(at + all.length);
  return LABEL_BEFORE.test(left) || LABEL_AFTER.test(right) || OTHER_LETTER.test(left) || OTHER_LETTER.test(right) ? all : GOD_WITH[before];
});
const GOD_WITH = { "": "הַשֵּׁם", "ב": "בַּשֵּׁם", "ל": "לַשֵּׁם", "כ": "כַּשֵּׁם", "מ": "מֵהַשֵּׁם", "ו": "וְהַשֵּׁם" };  // בה' is read בַּשֵּׁם

/** Text for the voice, with letter names written as words. */
export function speakable(text) {
  text = nameOfGod(cleanForReading(text)).replace(LETTER,(_, ...m) => m.slice(0, 3).filter(Boolean).map(c => LETTER_WORD[c]).join(" "));
  return /[.?!]$/.test(text) ? text : text.replace(/[,: ]+$/, "") + ".";
}
