// Raw sample (.bin) formats, shared by the Luma-1 and Luma-Mu editors.
// A .bin has no header, so the editor guesses which format it was written in;
// the Raw Sample Format menu can still change it.

// Which of the .bin formats bytes is in. Drum sounds spend most of their time
// near silence; read in the wrong format, those quiet samples land near full
// scale (Luma uLaw read as PCM puts every quiet negative sample near -1, and
// so on). So the format with the smallest average level is the right one.
// Luma uLaw wins ties, being what the Luma-1 itself writes.
const BINARY_FORMAT_DECODERS = {
  ulaw_u8: (b) => ulaw_to_linear(~b & 0xff) / 32768,
  pcm_u8: (b) => (b - 128) / 128,
  pcm_s8: (b) => (b > 127 ? b - 256 : b) / 128
};

function detectBinaryFormat(bytes) {
  if (!bytes.length) return "ulaw_u8";
  let best = "ulaw_u8", bestLevel = Infinity;
  for (const [format, decode] of Object.entries(BINARY_FORMAT_DECODERS)) {
    let sum = 0;
    for (let i = 0; i < bytes.length; i++) sum += Math.abs(decode(bytes[i]));
    const level = sum / bytes.length * (format === "ulaw_u8" ? 0.9 : 1);
    if (level < bestLevel) { best = format; bestLevel = level; }
  }
  return best;
}
