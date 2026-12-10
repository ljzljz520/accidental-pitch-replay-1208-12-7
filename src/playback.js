// Derived playback state. Everything here reads the flattened event list,
// which already encodes repeat scope, so seeking across a repeat boundary
// always resolves to the instance actually in effect.
import { midiToFrequency } from "./pitch.js";

export function measureAtBeat(score, beat) {
  let found = null;
  for (const instance of score.instances) {
    if (beat >= instance.startBeat && beat < instance.endBeat) return instance;
    if (instance.startBeat <= beat) found = instance;
    else break;
  }
  return found || score.instances[score.instances.length - 1] || null;
}

export function activeEventAtBeat(score, beat) {
  let found = null;
  for (const event of score.events) {
    if (event.instanceAbsBeat <= beat) found = event;
    else break;
  }
  return found;
}

export function eventRangeForBeat(score, beat) {
  const instance = measureAtBeat(score, beat);
  if (!instance) return { instance: null, start: 0, end: 0 };
  return { instance, start: instance.eventStart, end: instance.eventEnd };
}

export function playbackStateAtBeat(score, beat) {
  const instance = measureAtBeat(score, beat);
  if (!instance) {
    return { beat, instance: null, activeEvent: null, mix: [], nextChangeBeat: null };
  }
  const clampedBeat = Math.min(Math.max(beat, instance.startBeat), instance.endBeat);
  const activeEvent = activeEventAtBeat(score, clampedBeat);
  const mix = soundingAtBeat(score, clampedBeat);
  const nextChange = nextDeclarationBeat(score, clampedBeat);
  return { beat, instance, activeEvent, mix, nextChangeBeat: nextChange };
}

export function soundingAtBeat(score, beat) {
  const instance = measureAtBeat(score, beat);
  if (!instance) return [];
  const events = score.events;
  const out = [];
  for (let i = instance.eventStart; i < instance.eventEnd; i++) {
    const event = events[i];
    const end = event.instanceAbsBeat + event.durationBeats;
    if (event.instanceAbsBeat <= beat && beat < end) {
      const local = runOffsetState(events, event.instanceId, beat);
      out.push({
        key: event.key,
        eventIndex: event.index,
        offset: local.get(event.key) ?? event.offset,
        midiPitch: event.key + (local.get(event.key) ?? event.offset),
        freq: midiToFrequency(event.key + (local.get(event.key) ?? event.offset)),
        token: event.token,
        endBeat: end,
      });
    }
  }
  return out;
}

// Accidental state local to one measure instance, replayed from its start.
function runOffsetState(events, instanceId, beat) {
  const state = new Map();
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    if (event.instanceId > instanceId) break;
    if (event.instanceId !== instanceId) continue;
    if (event.instanceAbsBeat > beat) break;
    if (event.explicit !== null && event.effective) state.set(event.key, event.offset);
  }
  return state;
}

export function nextDeclarationBeat(score, beat) {
  for (const event of score.events) {
    if (event.explicit !== null && event.instanceAbsBeat > beat) return event.instanceAbsBeat;
  }
  return null;
}

export function declarationsByMeasure(score) {
  const map = new Map();
  for (const instance of score.instances) {
    map.set(instance.id, []);
  }
  for (const event of score.events) {
    if (event.explicit === null) continue;
    map.get(event.instanceId).push(event);
  }
  return map;
}

export function seekTargets(score, beat) {
  const instance = measureAtBeat(score, beat);
  if (!instance) return { beat, instance: null };
  const declaration = score.events
    .slice(instance.eventStart, instance.eventEnd)
    .find((event) => event.explicit !== null);
  return {
    beat,
    instance,
    declaration,
    declarationBeat: declaration ? declaration.instanceAbsBeat : null,
  };
}

export function audibleDifferenceForDeclaration(event) {
  const beforeMidi = event.key + event.priorOffset;
  const afterMidi = event.midiPitch;
  const beforeFreq = midiToFrequency(beforeMidi);
  const afterFreq = midiToFrequency(afterMidi);
  return {
    key: event.key,
    beforeMidi,
    afterMidi,
    beforeFreq,
    afterFreq,
    cents: 1200 * Math.log2(afterFreq / beforeFreq),
  };
}
