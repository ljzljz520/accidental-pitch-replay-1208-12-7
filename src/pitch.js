export const A4_HZ = 440;
export const A4_MIDI = 69;

export function midiToFrequency(midi, a4 = A4_HZ) {
  return a4 * Math.pow(2, (midi - A4_MIDI) / 12);
}

export function centsBetween(measured, reference) {
  return 1200 * Math.log2(measured / reference);
}

export function frequencyToMidi(freq, a4 = A4_HZ) {
  return A4_MIDI + 12 * Math.log2(freq / a4);
}
