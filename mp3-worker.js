// Turns the recording into MP3 away from the page, so the page does not freeze.
importScripts("lib/lame.min.js");
onmessage = ({ data: { pieces, rate } }) => {
  const encoder = new lamejs.Mp3Encoder(1, rate, 96), out = [];
  const keep = bytes => { if (bytes.length) out.push(new Uint8Array(bytes)); };
  for (const piece of pieces)
    for (let i = 0; i < piece.length; i += 1152) keep(encoder.encodeBuffer(piece.subarray(i, i + 1152)));
  keep(encoder.flush());
  postMessage(out);
};
