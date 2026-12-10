// Pure view-model logic for the score board. The browser app and the
// Playwright test both consume this module, so display values cannot drift
// from the parser's pitch data.
import { parseScore, buildPitchTable, buildDeclarationSteps } from "../src/engine.js";
import { measureAtBeat, playbackStateAtBeat, soundingAtBeat, audibleDifferenceForDeclaration } from "../src/playback.js";import { midiToFrequency } from "../src/pitch.js";

const NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

export function midiName(midi) {
  const rounded = Math.round(midi);
  const name = NAMES[((rounded % 12) + 12) % 12];
  const octave = Math.floor(rounded / 12) - 1;
  return `${name}${octave}`;
}

export function offsetLabel(offset) {
  if (offset === 0) return "还原";
  return `${offset > 0 ? "+" : ""}${offset}`;
}

export function formatFreq(hz) {
  return `${hz.toFixed(2)} Hz`;
}

export function formatCents(cents) {
  if (Math.abs(cents) < 1e-6) return "0 音分";
  const sign = cents > 0 ? "+" : "";
  return `${sign}${cents.toFixed(1)} 音分`;
}

export function loadBoard(text) {
  const score = parseScore(text);
  const table = buildPitchTable(score);
  const declarations = buildDeclarationSteps(score);
  const segments = score.instances
    .filter((instance) => instance.pass === 0)
    .map((instance) => buildSegment(score, instance, declarations));
  const keys = [...new Set(score.events.map((event) => event.key))].sort((a, b) => a - b);
  return { text, score, table, declarations, segments, keys, durationBeats: score.durationBeats };
}

function buildSegment(score, firstInstance, declarations) {
  const instances = score.instances.filter(
    (instance) => instance.sourceMeasureIndex === firstInstance.sourceMeasureIndex,
  );
  const notes = score.events
    .slice(firstInstance.eventStart, firstInstance.eventEnd)
    .map((event) => ({
      token: event.token,
      key: event.key,
      offset: event.offset,
      midiPitch: event.midiPitch,
      freq: event.freq,
      explicit: event.explicit,
    }));
  const passPitches = instances.map((instance) => ({
    pass: instance.pass,
    startBeat: instance.startBeat,
    endBeat: instance.endBeat,
    pitches: score.events
      .slice(instance.eventStart, instance.eventEnd)
      .map((event) => ({ midiPitch: event.midiPitch, offset: event.offset })),
  }));
  return {
    index: firstInstance.sourceMeasureIndex,
    sourceMeasureIndex: firstInstance.sourceMeasureIndex,
    scope: firstInstance.scope,
    repeatId: firstInstance.repeatId,
    key: firstInstance.eventEnd > firstInstance.eventStart ? score.events[firstInstance.eventStart].key : null,
    startBeat: instances[0].startBeat,
    endBeat: instances[instances.length - 1].endBeat,
    instances: instances.map((instance) => ({ id: instance.id, pass: instance.pass, startBeat: instance.startBeat, endBeat: instance.endBeat })),
    notes,
    passes: passPitches,
    declarationCount: declarations.filter(
      (step) => instances.some((instance) => instance.id === step.instanceId),
    ).length,
    effectiveCount: declarations.filter(
      (step) => step.effective && instances.some((instance) => instance.id === step.instanceId),
    ).length,
  };
}

export function segmentAtBeat(board, beat) {
  const instance = measureAtBeat(board.score, beat);
  if (!instance) return board.segments[0] || null;
  return board.segments[instance.sourceMeasureIndex] || null;
}

// Everything the "now playing" panel renders for a performance beat.
export function nowState(board, beat) {
  const state = playbackStateAtBeat(board.score, beat);
  const instance = state.instance;
  if (!instance) return null;
  const events = board.score.events.slice(instance.eventStart, instance.eventEnd);
  const notes = events.map((event) => {
    const sounding = event.instanceAbsBeat <= beat && beat < event.instanceAbsBeat + event.durationBeats;
    return {
      index: event.index,
      token: event.token,
      key: event.key,
      offset: event.offset,
      midiPitch: event.midiPitch,
      freq: event.freq,
      name: midiName(event.midiPitch),
      offsetLabel: offsetLabel(event.offset),
      explicit: event.explicit !== null,
      effective: event.effective,
      sounding,
      beatsUntil: event.instanceAbsBeat - beat,
    };
  });
  const declarations = events
    .filter((event) => event.explicit !== null)
    .map((event) => {
      const diff = audibleDifferenceForDeclaration(event);
      return {
        eventIndex: event.index,
        token: event.token,
        key: event.key,
        explicit: event.explicit,
        offset: event.offset,
        beat: event.instanceAbsBeat,
        effective: event.effective,
        beforeMidi: diff.beforeMidi,
        afterMidi: diff.afterMidi,
        beforeName: midiName(diff.beforeMidi),
        afterName: midiName(diff.afterMidi),
        beforeFreq: diff.beforeFreq,
        afterFreq: diff.afterFreq,
        cents: diff.cents,
        deltaCents: (diff.afterMidi - diff.beforeMidi) * 100,
      };
    });

  const activeDeclaration =
    declarations.find((decl) => decl.eventIndex === state.activeEvent?.index) ||
    declarations.find((decl) => Math.abs(decl.beat - beat) < 1e-9) ||
    null;

  return {
    beat,
    instanceId: instance.id,
    pass: instance.pass,
    passCount: instance.passCount,
    repeatId: instance.repeatId,
    scope: instance.scope,
    sourceMeasureIndex: instance.sourceMeasureIndex,
    startBeat: instance.startBeat,
    endBeat: instance.endBeat,
    notes,
    declarations,
    activeDeclaration,
    sounding: soundingAtBeat(board.score, beat),
    segmentIndex: instance.sourceMeasureIndex,
  };
}

// Jump targets anchored to the declaration nearest the playhead. "Before"
// lands a hair earlier so it can resolve into the preceding measure instance;
// "after" lands exactly on the declaration.
export function jumpTargets(board, beat) {
  const segment = segmentAtBeat(board, beat);
  if (!segment) return { beforeDeclaration: beat, afterDeclaration: beat, targets: [] };
  const instance = measureAtBeat(board.score, beat);
  const events = board.score.events.slice(instance.eventStart, instance.eventEnd);
  const declarations = events.filter((event) => event.explicit !== null);
  const targets = [
    { beat: instance.startBeat, label: "本小节起点", kind: "measure-start" },
    ...declarations.map((event) => ({
      beat: event.instanceAbsBeat,
      label: `${event.token}`,
      kind: event.effective ? "declaration" : "declaration-ineffective",
      eventIndex: event.index,
    })),
    { beat: instance.endBeat, label: "本小节终点", kind: "measure-end" },
  ];

  let nearest = null;
  for (const event of board.score.events) {
    if (event.explicit === null) continue;
    if (!nearest || Math.abs(event.instanceAbsBeat - beat) < Math.abs(nearest.instanceAbsBeat - beat)) {
      nearest = event;
    }
  }
  const anchor = nearest ? nearest.instanceAbsBeat : instance.startBeat;
  return {
    beforeDeclaration: Math.max(0, anchor - 0.001),
    afterDeclaration: anchor,
    anchor,
    targets,
  };
}

export function declarationList(board, beat) {
  const instance = measureAtBeat(board.score, beat);
  const currentId = instance ? instance.id : -1;
  return board.declarations.map((step) => ({
    ...step,
    current: step.instanceId === currentId,
    pass: step.pass,
    effective: step.effective,
    label: `${step.token} · 第 ${step.pass + 1} 遍${step.effective ? " · 生效" : " · 本遍不生效"}`,
  }));
}

export function keyInspector(board, key) {
  return board.score.events
    .filter((event) => event.key === key)
    .map((event) => {
      const natural = midiToFrequency(event.key);
      return {
        eventIndex: event.index,
        beat: event.instanceAbsBeat,
        instanceId: event.instanceId,
        pass: event.pass,
        token: event.token,
        offset: event.offset,
        midiPitch: event.midiPitch,
        name: midiName(event.midiPitch),
        freq: event.freq,
        centsFromNatural: 1200 * Math.log2(event.freq / natural),
        effective: event.effective,
      };
    });
}

// The pitch the same key name sounds at a specific beat, resolved in the
// effective measure instance.
export function pitchAtBeat(board, beat, key) {
  const state = playbackStateAtBeat(board.score, beat);
  if (!state.instance) return null;
  let found = null;
  for (let i = state.instance.eventStart; i < state.instance.eventEnd; i++) {
    const event = board.score.events[i];
    if (event.key === key && event.instanceAbsBeat <= beat) found = event;
  }
  if (!found) {
    // Before the key first appears in this measure, use the measure start state.
    for (let i = state.instance.eventStart; i < state.instance.eventEnd; i++) {
      const event = board.score.events[i];
      if (event.key === key) {
        found = { ...event, midiPitch: event.key + event.priorOffset, freq: midiToFrequency(event.key + event.priorOffset) };
        break;
      }
    }
  }
  if (!found) return null;
  return {
    key,
    midiPitch: found.midiPitch,
    name: midiName(found.midiPitch),
    freq: found.freq,
    offset: found.midiPitch - key,
    instanceId: state.instance.id,
    pass: state.instance.pass,
  };
}

export function segmentForPitchComparison(board, segmentIndex) {
  const segment = board.segments[segmentIndex];
  if (!segment) return null;
  const comparisons = segment.notes.map((note) => {
    const natural = midiToFrequency(note.key);
    return {
      token: note.token,
      key: note.key,
      offset: note.offset,
      offsetLabel: offsetLabel(note.offset),
      name: midiName(note.midiPitch),
      freq: note.freq,
      centsFromNatural: 1200 * Math.log2(note.freq / natural),
    };
  });
  return { ...segment, comparisons };
}
