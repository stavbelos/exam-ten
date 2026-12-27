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

/* A number that names something rather than counting it is said in the feminine: שאלה 3 (שָׁלוֹשׁ), כיתה 6 (שֵׁשׁ),
 * אוטובוס מספר 52 (חֲמִשִּׁים וּשְׁתַּיִם), and the numbers in an exercise such as 5 + 3 (חָמֵשׁ וְעוֹד שָׁלוֹשׁ).
 * A number that counts (5 תפוחים, האוטובוס ה-52) is left to the voice, which chooses by the noun. */
const UNITS = ["אֶפֶס", "אַחַת", "שְׁתַּיִם", "שָׁלוֹשׁ", "אַרְבַּע", "חָמֵשׁ", "שֵׁשׁ", "שֶׁבַע", "שְׁמוֹנֶה", "תֵּשַׁע"];
const TEENS = ["עֶשֶׂר", "אַחַת עֶשְׂרֵה", "שְׁתֵּים עֶשְׂרֵה", "שְׁלוֹשׁ עֶשְׂרֵה", "אַרְבַּע עֶשְׂרֵה", "חֲמֵשׁ עֶשְׂרֵה", "שֵׁשׁ עֶשְׂרֵה",
  "שְׁבַע עֶשְׂרֵה", "שְׁמוֹנֶה עֶשְׂרֵה", "תְּשַׁע עֶשְׂרֵה"];
const TENS = ["", "", "עֶשְׂרִים", "שְׁלוֹשִׁים", "אַרְבָּעִים", "חֲמִשִּׁים", "שִׁשִּׁים", "שִׁבְעִים", "שְׁמוֹנִים", "תִּשְׁעִים"];
const HUNDREDS = ["", "מֵאָה", "מָאתַיִים", "שְׁלוֹשׁ מֵאוֹת", "אַרְבַּע מֵאוֹת", "חֲמֵשׁ מֵאוֹת", "שֵׁשׁ מֵאוֹת", "שְׁבַע מֵאוֹת", "שְׁמוֹנֶה מֵאוֹת", "תְּשַׁע מֵאוֹת"];
const THOUSANDS = ["", "אֶלֶף", "אַלְפַּיִים", "שְׁלוֹשֶׁת אֲלָפִים", "אַרְבַּעַת אֲלָפִים", "חֲמֵשֶׁת אֲלָפִים", "שֵׁשֶׁת אֲלָפִים",
  "שִׁבְעַת אֲלָפִים", "שְׁמוֹנַת אֲלָפִים", "תִּשְׁעַת אֲלָפִים"];
const and = word => {  // וּשְׁתַּיִם, וּמֵאָה, וַחֲמֵשׁ, וְאַחַת
  const marks = word.match(/^.[\u05B0-\u05C2]*/)[0];
  return (/^[בומפ]/.test(word) || marks.includes("\u05B0") ? "וּ" : marks.includes("\u05B2") ? "וַ" : "וְ") + word;
};

/** 0-9999 in the feminine; larger numbers stay as digits */
export function feminine(digits) {
  const n = +digits;
  if (!/^\d+$/.test(digits) || n > 9999) return digits;
  if (n < 10) return UNITS[n];
  const parts = [THOUSANDS[Math.floor(n / 1000)], HUNDREDS[Math.floor(n / 100) % 10]].filter(Boolean), rest = n % 100;
  let tail = rest < 10 ? (rest ? UNITS[rest] : "") : rest < 20 ? TEENS[rest - 10] : TENS[Math.floor(rest / 10)] + (rest % 10 ? " " + and(UNITS[rest % 10]) : "");
  if (!tail) tail = parts.pop();
  if (parts.length && !/ ו[ְּ]/.test(tail)) tail = and(tail);  // the last part takes ו: מֵאָה וְעֶשְׂרִים, אֶלֶף וּמֵאָה
  return [...parts, tail].join(" ");
}
/* 2.5 or 3.1.2: each piece in turn, with נקודה between; 0.05 keeps its zeros */
const dotted = number => number.split(".").map((piece, i) => i && /^0/.test(piece)
  ? [...piece.match(/^0+/)[0]].map(() => UNITS[0]).concat(+piece ? [feminine(String(+piece))] : []).join(" ")
  : feminine(piece)).join(" נְקוּדָה ");

const NAMING = "מספר|שאלה|שאלות|סעיף|סעיפים|תת סעיף|תרגיל|תרגילים|משימה|משימות|כיתה|כיתות|עמוד|עמודים|פרק|פרקים|חלק|חלקים|"
  + "שורה|שורות|טור|טורים|שלב|שלבים|טבלה|תמונה|איור|גרף|שרטוט|נספח|קטע|קטעים|מקור|אוטובוס|קו|חדר|דירה|רציף|שער|תחנה";
const NUM = String.raw`\d+(?:\.\d+)*`;
// a naming word, then a number or a list of them: שאלה 3, שאלות 1-5, סעיפים 2, 3 ו-4
const NAMED = re(`(?<![${HE}])([ובלמהכש]{0,2}(?:${NAMING}))(\\s+)(${NUM}(?:\\s*(?:[-–]|,|ו-?|או|עד)\\s*${NUM})*)(?![\\d${HE}])`);
// an exercise: numbers joined by + − × ÷ : =, with at least one of + × ÷ =
const OPS = { "+": "וְעוֹד", "-": "פָּחוֹת", "−": "פָּחוֹת", "–": "פָּחוֹת", "×": "כָּפוּל", "*": "כָּפוּל", "÷": "חֲלָקִי", ":": "חֲלָקִי", "=": "שָׁוֶה" };
const TERM = String.raw`\(*${NUM}\)*`;
const EXERCISE = re(String.raw`(?<![\d.,/:])${TERM}(?:\s*[-−–+×*÷:=]\s*${TERM})+(?:\s*=)?(?![\d/])`);

/* Points: נקודה אחת, שתי נקודות, שלוש נקודות (נקודה is feminine) */
const POINTS = re(String.raw`(?<![\d.])(\d+)\s+נקוד(?:ות|ה)(?![${HE}])`);
const points = (_, n) => +n === 1 ? "נְקוּדָה אַחַת" : +n === 2 ? "שְׁתֵּי נְקוּדוֹת" : feminine(n) + " נְקוּדוֹת";
/* A sentence numbered in parentheses is named: (1)–(4) is אַחַת עַד אַרְבַּע */
const BRACKETED = re(String.raw`\((\d+)\)(?:\s*[-–]\s*\((\d+)\))?`);

export function namingNumbers(text) {
  return text
    .replace(POINTS, points)
    .replace(BRACKETED, (_, a, b) => `(${feminine(a)}${b ? " עַד " + feminine(b) : ""})`)
    .replace(EXERCISE, all => !/[+×*÷=]/.test(all) ? all : all
      .replace(/\s*([-−–+×*÷:=])\s*/g, (_, op) => ` ${OPS[op]} `)
      .replace(re(NUM), dotted).replace(/\s+/g, " ").trim())
    .replace(NAMED, (_, word, space, list) => word + space + list
      .replace(/(^|\s)ו-?(?=\d)/g, "$1ו").replace(/\s*[-–]\s*/g, " עַד ").replace(/\s*,\s*/g, ", ")
      .replace(re(`(ו?)(${NUM})`), (_, also, n) => also ? and(dotted(n)) : dotted(n)));
}

/* A line to write on (____ or ......): the voice would make something up for it, once "שָׁם".
 * At the end of a sentence it is left out; inside one it is said as "מקום ריק", so the student knows where to fill in. */
const BLANK = String.raw`(?:_{3,}|\.{4,}|…{2,}|(?:[._…]\s){3,}[._…])`;
const BLANK_AT_END = re(String.raw`\s*${BLANK}[\s._…]*(?=\(|[?!.:,;]?\s*$)`);
const BLANK_INSIDE = re(String.raw`\s*${BLANK}[\s._…]*`);
export const blanks = text => text.replace(BLANK_AT_END, " ").replace(BLANK_INSIDE, ", מָקוֹם רֵיק, ");

/** Text for the voice, with letter names written as words. */
export function speakable(text) {
  text = nameOfGod(cleanForReading(namingNumbers(blanks(expandAbbreviations(text))))).replace(LETTER,(_, ...m) => m.slice(0, 3).filter(Boolean).map(c => LETTER_WORD[c]).join(" "));
  return /[.?!]$/.test(text) ? text : text.replace(/[,: ]+$/, "") + ".";
}
