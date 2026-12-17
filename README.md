# exam-ten (מקריאון)

A Hebrew web page for teachers: open a Word or PDF questionnaire, check the text, and get an MP3 reading for students entitled to have it read aloud.

- Runs entirely in the browser. There is no server: text goes straight to Google's Gemini API, using each teacher's own free key.
- The key stays in the teacher's browser. Questionnaires and recordings are not stored by this site.
- `config.js` holds the public identifiers for the Google Drive button. The button is hidden while they are empty. Never put a Gemini key there.

## Included libraries (`lib/`)
- [pdf.js](https://mozilla.github.io/pdf.js/) 6.5.438, Apache-2.0
- [fflate](https://github.com/101arrowz/fflate) 0.8.2, MIT
- [lamejs](https://github.com/zhuker/lamejs) 1.2.1, LGPL, unmodified. MP3 encoding uses [LAME](https://lame.sourceforge.net).
