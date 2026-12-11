// Pitch measurement: estimate the sounding frequency of a recorded sample and
// compare it against a target. Pure and dependency-free so the same code runs
// in a node:test process, in a worker thread, and in the browser.
import { centsBetween } from "./pitch.js";

export const DEFAULT_TOLERANCE_CENTS = 5;

// Positive-going zero crossings, interpolated to sub-sample positions. The
// segment near each buffer edge is skipped so an attack or a cut packet cannot
// bias the estimate.
export function estimateFrequency(samples, sampleRate) {
  if (!samples || samples.length < 4) {
    return { error: "sample-too-short", crossings: 0 };
  }
  const start = Math.max(1, Math.floor(samples.length / 8));
  const end = samples.length - start;
  const crossings = [];
  for (let i = start + 1; i < end; i++) {
    if (samples[i - 1] <= 0 && samples[i] > 0) {
      const t = i - 1 + -samples[i - 1] / (samples[i] - samples[i - 1]);
      crossings.push(t);
    }
  }
  if (crossings.length < 2) {
    return { error: "no-pitch-detected", crossings: crossings.length };
  }
  const periods = crossings.length - 1;
  const frequency = (sampleRate * periods) / (crossings[crossings.length - 1] - crossings[0]);
  if (!Number.isFinite(frequency) || frequency <= 0) {
    return { error: "no-pitch-detected", crossings: crossings.length };
  }
  return { frequency, crossings: crossings.length };
}

export function evaluateSample(samples, sampleRate, targetFreq, options = {}) {
  const tolerance = options.toleranceCents ?? DEFAULT_TOLERANCE_CENTS;
  const measurement = estimateFrequency(samples, sampleRate);
  if (measurement.error) {
    return { ok: false, error: measurement.error, targetFreq, toleranceCents: tolerance };
  }
  const cents = centsBetween(measurement.frequency, targetFreq);
  return {
    ok: true,
    measuredFreq: measurement.frequency,
    targetFreq,
    cents,
    absCents: Math.abs(cents),
    crossings: measurement.crossings,
    toleranceCents: tolerance,
    inTune: Math.abs(cents) <= tolerance,
  };
}

// Synthesize a recorded sample at a given frequency, optionally detuned by a
// fixed number of cents. Used to stand in for a real microphone capture in
// tests and in the board demo.
export function synthesizeSample(freq, sampleRate, seconds = 1, { amplitude = 0.25, phase = 0, centsOffset = 0 } = {}) {
  const actual = freq * Math.pow(2, centsOffset / 1200);
  const length = Math.max(16, Math.round(sampleRate * seconds));
  const buffer = new Float64Array(length);
  const step = (2 * Math.PI * actual) / sampleRate;
  for (let i = 0; i < length; i++) buffer[i] = amplitude * Math.sin(step * i + phase);
  return buffer;
}
