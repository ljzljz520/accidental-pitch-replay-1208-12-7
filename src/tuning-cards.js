// Tuning-card sessions for piano tuners.
//
// A card binds one instrument (serial number) to one target pitch. The target
// is read from the parsed accidental stream at a specific performance beat, so
// repeat scope and pass are already resolved: the same stream fed in any chunk
// sizes yields identical cards. Each test round stores the recorded sample's
// measured deviation; out-of-tune cards are sent back for retuning, and every
// retest keeps the previous rounds on file for the before/after archive.
import { ScoreParser, parseScore, measureAtBeat } from "./engine.js";
import { centsBetween } from "./pitch.js";
import { evaluateSample, DEFAULT_TOLERANCE_CENTS } from "./measure.js";

export { ScoreParser, parseScore };

const ROUND_TEST = "test";
const ROUND_RETEST = "retest";
const STATUSES = new Set(["issued", "needs-retune", "retuning", "passed", "archived"]);

// Resolve the target pitch that the stream itself declares for a beat. Reads
// the flattened event list, so repeat scope/pass are already applied.
export function targetAtBeat(score, beat) {
  const instance = measureAtBeat(score, beat);
  if (!instance) return null;
  let event = null;
  for (let i = instance.eventStart; i < instance.eventEnd; i++) {
    const candidate = score.events[i];
    if (candidate.instanceAbsBeat <= beat) event = candidate;
    else break;
  }
  if (!event) return null;
  return {
    beat: event.instanceAbsBeat,
    eventIndex: event.index,
    instanceId: instance.id,
    sourceMeasureIndex: instance.sourceMeasureIndex,
    pass: instance.pass,
    passCount: instance.passCount,
    scope: instance.scope,
    meterLabel: instance.meterLabel,
    key: event.key,
    token: event.token,
    offset: event.offset,
    midiPitch: event.midiPitch,
    targetFreq: event.freq,
  };
}

export function createTuningSession(score, options = {}) {
  if (!score || !Array.isArray(score.events)) {
    throw new Error("createTuningSession requires a parsed score");
  }
  const toleranceCents = options.toleranceCents ?? DEFAULT_TOLERANCE_CENTS;
  const clock = options.clock ?? (() => Date.now());
  const cards = new Map();
  let cardSerial = 0;

  function requireCard(instrumentId) {
    const card = cards.get(String(instrumentId));
    if (!card) {
      const error = new Error(`no card for instrument ${instrumentId}`);
      error.code = "card-not-found";
      throw error;
    }
    return card;
  }

  function issueCard({ instrumentId, beat }) {
    if (instrumentId === undefined || instrumentId === null) {
      throw new Error("instrumentId is required");
    }
    const id = String(instrumentId);
    if (cards.has(id)) {
      const existing = cards.get(id);
      const error = new Error(`card already issued for instrument ${id}`);
      error.code = "card-already-exists";
      error.cardId = existing.cardId;
      throw error;
    }
    const target = targetAtBeat(score, beat);
    if (!target) throw new Error(`no note event at beat ${beat}`);
    const card = {
      cardId: `TC-${String(++cardSerial).padStart(4, "0")}`,
      instrumentId: id,
      issuedAt: clock(),
      status: "issued",
      toleranceCents,
      target,
      retuneNote: null,
      sentBackAt: null,
      archivedAt: null,
      rounds: [],
    };
    cards.set(id, card);
    return cardView(card);
  }

  function addRound(card, kind, options) {
    let evaluation;
    if (options.measuredFreq !== undefined) {
      const cents = centsBetween(options.measuredFreq, card.target.targetFreq);
      evaluation = {
        ok: true,
        measuredFreq: options.measuredFreq,
        cents,
        toleranceCents: card.toleranceCents,
        inTune: Math.abs(cents) <= card.toleranceCents,
        crossings: null,
      };
    } else {
      evaluation = evaluateSample(
        options.samples,
        options.sampleRate,
        card.target.targetFreq,
        { toleranceCents: card.toleranceCents },
      );
    }
    if (!evaluation.ok) {
      const error = new Error(`measurement failed for ${card.instrumentId}: ${evaluation.error}`);
      error.code = evaluation.error;
      throw error;
    }
    const round = {
      kind,
      roundNo: card.rounds.length + 1,
      at: clock(),
      sampleRate: options.sampleRate ?? null,
      sampleFrames: options.samples ? options.samples.length : null,
      measuredFreq: evaluation.measuredFreq,
      targetFreq: card.target.targetFreq,
      cents: evaluation.cents,
      inTune: evaluation.inTune,
      note: options.note ?? null,
    };
    card.rounds.push(round);
    card.status = round.inTune ? "passed" : "needs-retune";
    return { ...round };
  }

  function recordTest(instrumentId, options) {
    const card = requireCard(instrumentId);
    if (card.status === "archived") {
      const error = new Error(`card ${card.cardId} is archived`);
      error.code = "card-archived";
      throw error;
    }
    return addRound(card, ROUND_TEST, options);
  }

  function sendBackForRetune(instrumentId, note) {
    const card = requireCard(instrumentId);
    const last = card.rounds[card.rounds.length - 1];
    if (!last) {
      const error = new Error(`card ${card.cardId} has no test round yet`);
      error.code = "no-test-round";
      throw error;
    }
    if (last.inTune) {
      const error = new Error(`instrument ${card.instrumentId} already passes, no retune needed`);
      error.code = "already-in-tune";
      throw error;
    }
    card.status = "retuning";
    card.retuneNote = note ?? card.retuneNote;
    card.sentBackAt = clock();
    return cardView(card);
  }

  function recordRetest(instrumentId, options) {
    const card = requireCard(instrumentId);
    if (card.status !== "retuning" && card.status !== "needs-retune") {
      const error = new Error(`card ${card.cardId} is not awaiting retest`);
      error.code = "not-awaiting-retest";
      throw error;
    }
    return addRound(card, ROUND_RETEST, options);
  }

  function archive(instrumentId) {
    const card = requireCard(instrumentId);
    if (card.status !== "passed") {
      const error = new Error(`card ${card.cardId} cannot archive while ${card.status}`);
      error.code = "not-passed";
      throw error;
    }
    card.status = "archived";
    card.archivedAt = clock();
    return cardView(card);
  }

  function hydrate(savedCards) {
    cardSerial = 0;
    cards.clear();
    for (const saved of savedCards) {
      if (!STATUSES.has(saved.status)) {
        throw new Error(`unknown archived status ${saved.status}`);
      }
      cards.set(saved.instrumentId, {
        cardId: saved.cardId,
        instrumentId: saved.instrumentId,
        issuedAt: saved.issuedAt,
        status: saved.status,
        toleranceCents: saved.toleranceCents,
        target: { ...saved.target },
        retuneNote: saved.retuneNote ?? null,
        sentBackAt: saved.sentBackAt ?? null,
        archivedAt: saved.archivedAt ?? null,
        rounds: saved.rounds.map((round) => ({ ...round })),
      });
      const serial = Number(saved.cardId.replace(/^TC-/, ""));
      if (Number.isFinite(serial)) cardSerial = Math.max(cardSerial, serial);
    }
  }

  return {
    score,
    toleranceCents,
    issueCard,
    getCard: (instrumentId) => cardView(requireCard(instrumentId)),
    listCards: () => [...cards.values()].map(cardView),
    recordTest,
    sendBackForRetune,
    recordRetest,
    archive,
    roundComparison: (instrumentId) => compareRounds(requireCard(instrumentId)),
    outOfTuneCards: () =>
      [...cards.values()]
        .filter((card) => card.status === "needs-retune" || card.status === "retuning")
        .map(cardView),
    hydrate,
    toJSON() {
      return {
        toleranceCents,
        cards: [...cards.values()].map((card) => ({
          cardId: card.cardId,
          instrumentId: card.instrumentId,
          issuedAt: card.issuedAt,
          status: card.status,
          toleranceCents: card.toleranceCents,
          target: { ...card.target },
          retuneNote: card.retuneNote,
          sentBackAt: card.sentBackAt,
          archivedAt: card.archivedAt,
          rounds: card.rounds.map((round) => ({ ...round })),
        })),
      };
    },
  };
}

function cardView(card) {
  return {
    cardId: card.cardId,
    instrumentId: card.instrumentId,
    issuedAt: card.issuedAt,
    status: card.status,
    toleranceCents: card.toleranceCents,
    target: { ...card.target },
    retuneNote: card.retuneNote,
    sentBackAt: card.sentBackAt,
    archivedAt: card.archivedAt,
    rounds: card.rounds.map((round) => ({ ...round })),
  };
}

function compareRounds(card) {
  const rounds = card.rounds;
  const changes = [];
  for (let i = 1; i < rounds.length; i++) {
    const previous = rounds[i - 1];
    const current = rounds[i];
    changes.push({
      fromRound: previous.roundNo,
      toRound: current.roundNo,
      fromCents: previous.cents,
      toCents: current.cents,
      centsImprovement: previous.cents - current.cents,
      fromInTune: previous.inTune,
      toInTune: current.inTune,
    });
  }
  return {
    cardId: card.cardId,
    instrumentId: card.instrumentId,
    rounds: rounds.map((round) => ({ ...round })),
    changes,
  };
}

// Rebuild an archived session from its JSON form so the before/after records
// survive being written out and read back with timestamps intact.
export function restoreSession(score, data) {
  const session = createTuningSession(score, { toleranceCents: data.toleranceCents });
  session.hydrate(data.cards);
  return session;
}
