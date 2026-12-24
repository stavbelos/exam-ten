// The exam inside the MP3: an ID3 tag at the start of the file, which ordinary players skip.
// Chapters (CHAP) let players that know them jump between questions; the full exam is JSON in a TXXX frame.
const NAME = "makrion-exam", VERSION = 1;
const utf8 = new TextEncoder(), latin = text => Uint8Array.from(text, c => c.charCodeAt(0) & 0xff);

const join = arrays => {
  const out = new Uint8Array(arrays.reduce((n, a) => n + a.length, 0));
  let at = 0;
  for (const a of arrays) { out.set(a, at); at += a.length; }
  return out;
};
const int32 = n => Uint8Array.of(n >>> 24 & 255, n >>> 16 & 255, n >>> 8 & 255, n & 255);
const safe = n => Uint8Array.of(n >>> 21 & 127, n >>> 14 & 127, n >>> 7 & 127, n & 127);  // ID3v2.4 sizes use 7 bits a byte
const frame = (id, body) => join([latin(id), safe(body.length), Uint8Array.of(0, 0), body]);
const text = (id, value) => frame(id, join([Uint8Array.of(3), utf8.encode(value)]));  // 3 = UTF-8

/** {title, seconds, questions: [{title, text, start}]} -> the tag's bytes, to put before the MP3 data. */
export function examTag(exam) {
  const ms = s => Math.round(s * 1000);
  const ids = exam.questions.map((_, k) => "q" + (k + 1));
  const chapters = exam.questions.map((q, k) => frame("CHAP", join([
    latin(ids[k] + "\0"), int32(ms(q.start)), int32(ms(exam.questions[k + 1]?.start ?? exam.seconds)),
    int32(0xffffffff), int32(0xffffffff), text("TIT2", q.title),
  ])));
  const toc = frame("CTOC", join([latin("toc\0"), Uint8Array.of(3, ids.length), ...ids.map(id => latin(id + "\0")), text("TIT2", exam.title)]));
  const data = frame("TXXX", join([Uint8Array.of(3), utf8.encode(NAME + "\0"),
    utf8.encode(JSON.stringify({ version: VERSION, title: exam.title, seconds: exam.seconds, questions: exam.questions }))]));
  const frames = join([text("TIT2", exam.title), toc, ...chapters, data]);
  return join([latin("ID3"), Uint8Array.of(4, 0, 0), safe(frames.length), frames]);
}

/** The exam saved in an MP3 by examTag, or null for any other MP3. */
export function readExam(buffer) {
  const b = new Uint8Array(buffer);
  if (b.length < 10 || String.fromCharCode(b[0], b[1], b[2]) !== "ID3" || b[3] !== 4) return null;
  const size = n => (b[n] << 21) | (b[n + 1] << 14) | (b[n + 2] << 7) | b[n + 3];
  const end = 10 + size(6);
  for (let at = 10; at + 10 <= end && b[at];) {
    const id = String.fromCharCode(...b.subarray(at, at + 4)), length = size(at + 4), body = b.subarray(at + 10, at + 10 + length);
    if (id === "TXXX" && body[0] === 3) {
      const zero = body.indexOf(0, 1), name = new TextDecoder().decode(body.subarray(1, zero));
      if (name === NAME) {
        try {
          const exam = JSON.parse(new TextDecoder().decode(body.subarray(zero + 1)));
          if (Array.isArray(exam.questions)) return exam;
        } catch { return null; }
      }
    }
    at += 10 + length;
  }
  return null;
}
