import { Tokenizer } from "./lexer.js";
import { parseNoteToken, declarationEnabled } from "./tokens.js";
import { midiToFrequency } from "./pitch.js";

const DEFAULT_TEMPO = 120;
const DEFAULT_METER = 4;
const REPEAT_PASSES = 2;

function makeMeasure() {
  return { notes: [], beatSum: 0 };
}

export class ScoreParser {
  constructor({ onEvent, onError, onPending } = {}) {
    this.onEvent = onEvent || null;
    this.onError = onError || null;
    this.onPending = onPending || null;
    this.lexer = new Tokenizer((token) => this.feedToken(token));

    this.events = [];
    this.instances = [];
    this.errors = [];
    this.measures = [];

    this.frames = [{ kind: "root", entries: [] }];
    this.emittedEntries = 0;

    this.current = null;
    this.tempo = DEFAULT_TEMPO;
    this.meter = DEFAULT_METER;
    this.meterLabel = "4/4";
    this.pendingScope = null;

    this.notatedCursor = 0;
    this.performanceCursor = 0;
    this.measureSerial = 0;
    this.repeatSerial = 0;
    this.eventSerial = 0;
    this.instanceSerial = 0;

    this.directives = [];
    this.finished = false;
  }

  get pendingToken() {
    return this.lexer.pending;
  }

  feed(text) {
    if (this.finished) throw new Error("stream already ended");
    this.lexer.feed(text);
    if (this.onPending) this.onPending(this.lexer.pending);
  }

  end() {
    if (this.finished) return this.result();
    this.lexer.end();
    this.closeMeasure();

    while (this.frames.length > 1) {
      const frame = this.frames.pop();
      this.recordError("repeat-not-closed", frame.openToken);
      this.frames[this.frames.length - 1].entries.push(...frame.entries);
    }
    this.frames = [this.frames[0]];
    this.flushRoot(true);
    this.finished = true;
    if (this.onPending) this.onPending("");
    return this.result();
  }

  result() {
    return {
      events: this.events,
      instances: this.instances,
      measures: this.measures,
      errors: this.errors,
      directives: this.directives,
      durationBeats: this.performanceCursor,
    };
  }

  recordError(code, token) {
    const error = { code, token };
    this.errors.push(error);
    if (this.onError) this.onError(error);
  }

  feedToken(token) {
    switch (token) {
      case "|":
        this.closeMeasure();
        return;
      case "|:": {
        this.closeMeasure();
        const group = {
          kind: "repeat",
          scope: this.pendingScope || "all",
          entries: [],
          openToken: token,
        };
        this.pendingScope = null;
        this.frames.push(group);
        return;
      }
      case ":|": {
        this.closeMeasure();
        if (this.frames.length === 1) {
          this.recordError("repeat-close-without-open", token);
          return;
        }
        const group = this.frames.pop();
        this.frames[this.frames.length - 1].entries.push(group);
        this.flushRoot();
        return;
      }
      default:
        break;
    }

    if (token.startsWith("tempo:") || token.startsWith("meter:") || token.startsWith("scope:")) {
      this.applyDirective(token);
      return;
    }

    const note = parseNoteToken(token);
    if (!note) {
      this.recordError("unknown-token", token);
      return;
    }
    if (note.error) {
      this.recordError(note.error, token);
      return;
    }
    if (!this.current) this.current = makeMeasure();
    this.pendingScope = null;
    this.current.notes.push({
      key: note.key,
      explicit: note.explicit,
      durationBeats: note.durationBeats,
      token,
    });
    this.current.beatSum += note.durationBeats;
  }

  applyDirective(token) {
    const colon = token.indexOf(":");
    const kind = token.slice(0, colon);
    const value = token.slice(colon + 1);
    if (kind === "tempo") {
      const bpm = Number(value);
      if (Number.isFinite(bpm) && bpm > 0) {
        this.tempo = bpm;
        this.directives.push({ kind, value: bpm });
      } else {
        this.recordError("bad-tempo", token);
      }
      return;
    }
    if (kind === "meter") {
      const match = /^([0-9]+)\/([0-9]+)$/.exec(value);
      const beats = match ? (Number(match[1]) / Number(match[2])) * 4 : NaN;
      if (Number.isFinite(beats) && beats > 0) {
        this.meter = beats;
        this.meterLabel = value;
        this.directives.push({ kind, value });
      } else {
        this.recordError("bad-meter", token);
      }
      return;
    }
    if (kind === "scope") {
      if (!["all", "first", "last", "none"].includes(value)) {
        this.recordError("bad-scope", token);
        return;
      }
      this.pendingScope = value;
      this.directives.push({ kind, value });
    }
  }

  closeMeasure() {
    if (!this.current) return;
    const measure = this.current;
    measure.kind = "measure";
    this.current = null;
    measure.tempo = this.tempo;
    measure.meterBeats = this.meter;
    measure.meterLabel = this.meterLabel;
    measure.lengthBeats = Math.max(measure.beatSum, this.meter);
    measure.notatedBeatStart = this.notatedCursor;
    measure.sourceMeasureIndex = this.measureSerial++;
    measure.sourceStartBeat = 0;
    this.notatedCursor += measure.lengthBeats;
    this.measures.push(measure);
    this.frames[this.frames.length - 1].entries.push(measure);
    if (this.frames.length === 1) this.flushRoot();
  }

  flushRoot(final = false) {
    const root = this.frames[0];
    while (this.emittedEntries < root.entries.length) {
      this.expandEntry(root.entries[this.emittedEntries], {
        scope: "all",
        pass: 0,
        passCount: 1,
        repeatId: null,
      });
      this.emittedEntries++;
    }
    if (final) this.finished = true;
  }

  expandEntry(entry, context) {
    if (entry.kind === "measure") {
      this.emitMeasure(entry, context);
      return;
    }
    const repeatId = ++this.repeatSerial;
    for (let pass = 0; pass < REPEAT_PASSES; pass++) {
      for (const child of entry.entries) {
        this.expandEntry(child, {
          scope: entry.scope,
          pass,
          passCount: REPEAT_PASSES,
          repeatId,
        });
      }
    }
  }

  emitMeasure(measure, context) {
    const startBeat = this.performanceCursor;
    const instanceId = this.instances.length;
    const instance = {
      id: instanceId,
      sourceMeasureIndex: measure.sourceMeasureIndex,
      sourceStartBeat: measure.notatedBeatStart,
      startBeat,
      endBeat: startBeat + measure.lengthBeats,
      tempo: measure.tempo,
      meterBeats: measure.meterBeats,
      meterLabel: measure.meterLabel,
      beatCount: measure.beatSum,
      pass: context.pass,
      passCount: context.passCount,
      repeatId: context.repeatId,
      scope: context.scope,
      eventStart: this.events.length,
      eventEnd: this.events.length,
      startNoteIndex: this.eventSerial,
    };
    this.instances.push(instance);

    const local = new Map();
    let beatInMeasure = 0;
    for (const note of measure.notes) {
      const enabled = declarationEnabled(context.scope, context.pass, context.passCount);
      const priorOffset = local.has(note.key) ? local.get(note.key) : 0;
      let offset;
      let effective = false;
      let declared = note.explicit !== null;
      if (note.explicit !== null && enabled) {
        local.set(note.key, note.explicit);
        offset = note.explicit;
        effective = true;
      } else {
        offset = priorOffset;
      }

      const midiPitch = note.key + offset;
      const event = {
        index: this.events.length,
        instanceId,
        sourceNoteIndex: this.eventSerial++,
        repeatId: context.repeatId,
        pass: context.pass,
        passCount: context.passCount,
        scope: context.scope,
        beatInMeasure,
        absBeat: measure.notatedBeatStart + beatInMeasure,
        instanceAbsBeat: startBeat + beatInMeasure,
        durationBeats: note.durationBeats,
        key: note.key,
        explicit: note.explicit,
        priorOffset,
        declared,
        effective,
        enabled,
        offset,
        midiPitch,
        freq: midiToFrequency(midiPitch),
        token: note.token,
      };
      this.events.push(event);
      if (this.onEvent) this.onEvent(event);
      beatInMeasure += note.durationBeats;
    }

    instance.eventEnd = this.events.length;
    instance.endNoteIndex = this.eventSerial;
    this.performanceCursor = instance.endBeat;
  }
}

export function parseScore(text) {
  const parser = new ScoreParser();
  parser.feed(text);
  return parser.end();
}

export function measureAtBeat(score, beat) {
  for (const instance of score.instances) {
    if (beat >= instance.startBeat && beat < instance.endBeat) return instance;
  }
  return score.instances[score.instances.length - 1] || null;
}

export function eventAtBeat(score, beat) {
  let found = null;
  for (const event of score.events) {
    if (event.instanceAbsBeat <= beat) found = event;
    else break;
  }
  return found;
}

export function buildPitchTable(score) {
  return score.events.map((event) => ({
    index: event.index,
    instanceId: event.instanceId,
    beat: event.absBeat,
    instanceBeat: event.instanceAbsBeat,
    measure: score.instances[event.instanceId].sourceMeasureIndex,
    pass: event.pass,
    key: event.key,
    token: event.token,
    offset: event.offset,
    midiPitch: event.midiPitch,
    freq: Number(event.freq.toFixed(4)),
    effective: event.effective,
  }));
}

export function buildOffsetPoints(score) {
  const points = [];
  const state = new Map();
  for (const event of score.events) {
    const prior = state.has(event.key) ? state.get(event.key) : null;
    const changed = prior === null || prior !== event.offset;
    const explicit = event.explicit !== null;
    if (explicit || changed) {
      points.push({
        eventIndex: event.index,
        instanceId: event.instanceId,
        beat: event.instanceAbsBeat,
        measure: score.instances[event.instanceId].sourceMeasureIndex,
        pass: event.pass,
        repeatId: event.repeatId,
        key: event.key,
        offset: event.offset,
        priorOffset: event.priorOffset,
        midiPitch: event.midiPitch,
        freq: event.freq,
        explicit,
        effective: event.effective,
        kind: explicit ? (event.effective ? "declaration" : "declaration-ineffective") : "change",
      });
      state.set(event.key, event.offset);
    }
  }
  return points;
}

export function buildDeclarationSteps(score) {
  return score.events
    .filter((event) => event.explicit !== null)
    .map((event) => ({
      eventIndex: event.index,
      instanceId: event.instanceId,
      beat: event.instanceAbsBeat,
      measure: score.instances[event.instanceId].sourceMeasureIndex,
      pass: event.pass,
      repeatId: event.repeatId,
      key: event.key,
      token: event.token,
      explicit: event.explicit,
      offset: event.offset,
      midiPitch: event.midiPitch,
      freq: event.freq,
      effective: event.effective,
      beforePitch: event.key + event.priorOffset,
      afterPitch: event.midiPitch,
    }));
}

export function sliceEventsByBeat(score, startBeat, endBeat) {
  return score.events.filter((event) => {
    const start = event.instanceAbsBeat;
    const end = start + event.durationBeats;
    return start < endBeat && end > startBeat;
  });
}
