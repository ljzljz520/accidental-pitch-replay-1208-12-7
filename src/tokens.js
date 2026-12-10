// Token grammar (whitespace separated):
//   tempo:<bpm>            tempo directive
//   meter:<num>/<den>      time signature directive
//   scope:all|first|none   declaration scope for the following repeat block
//   |                      barline
//   |: ... :|              repeat block (played twice)
//   k<key>[+n|-n|=][:beats] note; key is MIDI 0..127, n is semitones
//
// A note without an accidental inherits the accidental declared earlier in the
// same measure. "=" is a natural and declares zero.
const NOTE_RE = /^k([0-9]{1,3})(?:([+\-=])([0-9]{1,2})?)?(?::([0-9]+(?:\.[0-9]+)?))?$/;

export function parseNoteToken(token) {
  const match = NOTE_RE.exec(token);
  if (!match) return null;
  const key = Number(match[1]);
  if (!Number.isInteger(key) || key < 0 || key > 127) {
    return { error: "key-out-of-range", token };
  }
  const sign = match[2] || null;
  let explicit = null;
  if (sign === "=") {
    explicit = 0;
  } else if (sign === "+" || sign === "-") {
    if (!match[3]) {
      // Reaching here means the token was terminated while the accidental
      // value was still missing. Never guess a pitch.
      return { error: "accidental-value-missing", token };
    }
    explicit = (sign === "-" ? -1 : 1) * Number(match[3]);
  }
  const durationBeats = match[4] === undefined ? 1 : Number(match[4]);
  if (!(durationBeats > 0)) {
    return { error: "bad-duration", token };
  }
  return { key, explicit, durationBeats, token };
}

export function declarationEnabled(scope, pass, passCount) {
  switch (scope) {
    case "all":
      return true;
    case "none":
      return false;
    case "first":
      return pass === 0;
    case "last":
      return pass === passCount - 1;
    default:
      return true;
  }
}
