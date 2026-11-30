import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PPQ,
  MAX_RECORDS,
  INSTRUMENT_ORDER,
  CHANNEL_TABLE,
  PROGRAM_TABLE,
  MELODIC_DURATION_MS,
  DRUM_DURATION_MS,
  resolveInstrument,
  drumKeyFor,
  encodeVlq,
  decodeVlq,
  createMidiRecorder,
  tempoToUsPerQuarter,
  msToTick,
  velocityToMidi,
  isValidNoteRecord,
  mapNoteRecord,
  buildMidiSong,
  writeSmf,
  parseSmf,
} from '../public/src/midi.js';
import { TRANSLATIONS } from '../public/src/i18n.js';

// ============================================================
// Task 10.1: Zero-dependency Seeded PRNG & PBT Infrastructure
// ============================================================

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, lo, hi) {
  return lo + Math.floor(rng() * (hi - lo + 1));
}

function randFloat(rng, lo, hi) {
  return lo + rng() * (hi - lo);
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function randInstrument(rng) {
  if (rng() < 0.12) return pick(rng, ['bogus', 'alien_harp', '', undefined]);
  return pick(rng, INSTRUMENT_ORDER);
}

function randVelocity(rng) {
  const r = rng();
  if (r < 0.1) return 0.18;
  if (r < 0.2) return 1.0;
  return randFloat(rng, 0.18, 1.0);
}

function randMonotonicClock(rng, n, start = 1000) {
  const times = [];
  let cur = start;
  for (let i = 0; i < n; i++) {
    if (rng() < 0.2) {
      // Equal reading allowed (monotonic non-decreasing)
      times.push(cur);
    } else {
      cur += randFloat(rng, 0.1, 180);
      times.push(cur);
    }
  }
  return times;
}

function forAll(name, iterations, baseSeed, fn) {
  for (let i = 0; i < iterations; i++) {
    const seed = baseSeed + i;
    const rng = mulberry32(seed);
    let summary = '';
    const describe = (info) => {
      summary = typeof info === 'string' ? info : JSON.stringify(info);
    };
    try {
      fn(rng, seed, describe);
    } catch (err) {
      const msg = err && err.message ? err.message : String(err);
      assert.fail(`[PBT ${name}] failed on iteration ${i} (seed=${seed}) input=${summary}: ${msg}`);
    }
  }
}

// Generator for arbitrary Note_Records with deliberate overlaps, duplicates, disorder & invalid entries
function randNoteRecords(rng, maxLen = 60) {
  const n = randInt(rng, 0, maxLen);
  const recs = [];
  const hotKeys = [60, 64, 67, 55, 56, 68];
  const hotTimes = [0, 120, 250, 500, 750];

  for (let i = 0; i < n; i++) {
    const mode = rng();
    if (mode < 0.08) {
      // Invalid record
      const badKind = randInt(rng, 0, 4);
      if (badKind === 0) recs.push({ timeMs: -5, midi: 60, instrument: 'crystal', velocity: 0.7 });
      else if (badKind === 1) recs.push({ timeMs: NaN, midi: 60, instrument: 'pluck', velocity: 0.7 });
      else if (badKind === 2) recs.push({ timeMs: 100, midi: Infinity, instrument: 'synth', velocity: 0.7 });
      else if (badKind === 3) recs.push({ timeMs: 100, midi: 129, instrument: 'drum', velocity: 0.7 });
      else recs.push({ timeMs: 100, midi: 60, instrument: 'kalimba', velocity: NaN });
    } else if (mode < 0.45) {
      // Deliberate overlapping / same-startTick collisions
      recs.push({
        timeMs: pick(rng, hotTimes) + (rng() < 0.5 ? 0 : randInt(rng, 0, 60)),
        midi: pick(rng, hotKeys),
        instrument: randInstrument(rng),
        velocity: randVelocity(rng),
      });
    } else {
      recs.push({
        timeMs: randFloat(rng, 0, 8000),
        midi: randFloat(rng, 24, 108),
        instrument: randInstrument(rng),
        velocity: randVelocity(rng),
      });
    }
  }
  return recs;
}

function randValidMidiSong(rng) {
  const bpm = randInt(rng, 40, 300);
  const records = rng() < 0.12 ? [] : randNoteRecords(rng, 45);
  return buildMidiSong(records, bpm).song;
}

function randNoOverlapRecords(rng) {
  const count = randInt(rng, 1, 40);
  const nextTimeByChannelKey = new Map();
  const records = [];

  for (let i = 0; i < count; i++) {
    const instRaw = randInstrument(rng);
    const inst = resolveInstrument(instRaw);
    const midi = randInt(rng, 30, 102);
    const key = inst === 'drum' ? drumKeyFor(midi) : Math.round(midi);
    const channel = CHANNEL_TABLE[inst];
    const durMs = inst === 'drum' ? DRUM_DURATION_MS[key] : MELODIC_DURATION_MS[inst];
    const ck = `${channel}:${key}`;
    const minStart = nextTimeByChannelKey.get(ck) ?? randFloat(rng, 0, 200);
    const startMs = minStart + randFloat(rng, 15, 300);
    // Guarantee strictly non-overlapping start interval > durationMs + safety margin for tick rounding
    nextTimeByChannelKey.set(ck, startMs + durMs + 25);

    records.push({
      timeMs: startMs,
      midi,
      instrument: instRaw,
      velocity: randVelocity(rng),
    });
  }

  // Shuffle order to verify invariance to input ordering
  for (let i = records.length - 1; i > 0; i--) {
    const j = randInt(rng, 0, i);
    [records[i], records[j]] = [records[j], records[i]];
  }
  return records;
}

function projectEvent(ev) {
  const out = { kind: ev.kind, tick: ev.tick };
  if (ev.channel !== undefined) out.channel = ev.channel;
  if (ev.key !== undefined) out.key = ev.key;
  if (ev.velocity !== undefined) out.velocity = ev.velocity;
  if (ev.program !== undefined) out.program = ev.program;
  if (ev.text !== undefined) out.text = ev.text;
  if (ev.usPerQuarter !== undefined) out.usPerQuarter = ev.usPerQuarter;
  return out;
}

function readU32(bytes, off) {
  return (
    ((bytes[off] << 24) >>> 0) +
    ((bytes[off + 1] << 16) | (bytes[off + 2] << 8) | bytes[off + 3])
  );
}

// ============================================================
// Task 10.2 & 10.3: VLQ Properties & Unit Tests
// ============================================================

test('Property 8 (Req 8.5): VLQ encode/decode roundtrip across [0, 0x0FFFFFFF]', () => {
  const boundaries = [0, 1, 0x7f, 0x80, 0x3fff, 0x4000, 0x1fffff, 0x200000, 0x0fffffff];
  for (const n of boundaries) {
    const encoded = encodeVlq(n);
    const decoded = decodeVlq(Uint8Array.from(encoded), 0);
    assert.equal(decoded.value, n);
    assert.equal(decoded.bytesRead, encoded.length);
  }

  forAll('VLQ roundtrip', 150, 1000, (rng, _seed, describe) => {
    const bucket = randInt(rng, 0, 3);
    const n =
      bucket === 0
        ? randInt(rng, 0, 0x7f)
        : bucket === 1
          ? randInt(rng, 0x80, 0x3fff)
          : bucket === 2
            ? randInt(rng, 0x4000, 0x1fffff)
            : randInt(rng, 0x200000, 0x0fffffff);
    describe({ n });
    const encoded = encodeVlq(n);
    assert.ok(encoded.length >= 1 && encoded.length <= 4);
    const decoded = decodeVlq(Uint8Array.from(encoded), 0);
    assert.equal(decoded.value, n);
    assert.equal(decoded.bytesRead, encoded.length);
  });
});

test('VLQ fixed examples & error handling (Req 8.2, 8.3, 8.4, 9.3)', () => {
  const cases = [
    [0, [0x00]],
    [0x40, [0x40]],
    [0x7f, [0x7f]],
    [0x80, [0x81, 0x00]],
    [0x2000, [0xc0, 0x00]],
    [0x3fff, [0xff, 0x7f]],
    [0x4000, [0x81, 0x80, 0x00]],
    [0x0fffffff, [0xff, 0xff, 0xff, 0x7f]],
  ];
  for (const [val, expected] of cases) {
    assert.deepEqual(encodeVlq(val), expected);
    const dec = decodeVlq(Uint8Array.from(expected), 0);
    assert.deepEqual(dec, { value: val, bytesRead: expected.length });
  }

  for (const bad of [-1, 1.5, NaN, Infinity, 0x10000000]) {
    assert.throws(() => encodeVlq(bad));
  }

  assert.throws(() => decodeVlq(Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0x7f]), 0), /\b0\b/);
  assert.throws(() => decodeVlq(Uint8Array.from([0x00, 0x81]), 1), /\b2\b/);
});

// ============================================================
// Task 10.4 & 10.5: Midi_Recorder Property & Unit Tests
// ============================================================

test('Property 1 (Req 1.11): Midi_Recorder preserves exact order, fields, and wall-clock deltas', () => {
  forAll('Recorder consistency', 100, 2000, (rng, _seed, describe) => {
    const n = randInt(rng, 0, 250);
    const bpm = randInt(rng, 40, 300);
    const t0 = randFloat(rng, 0, 10000);
    const clocks = randMonotonicClock(rng, n, t0);
    const events = Array.from({ length: n }, () => ({
      x: randFloat(rng, 0, 1200),
      y: randFloat(rng, 0, 720),
      midi: randInt(rng, 36, 96),
      instrument: randInstrument(rng),
      velocity: randVelocity(rng),
      pan: randFloat(rng, -0.9, 0.9),
      color: '#38bdf8',
    }));
    describe({ n, bpm, t0 });

    const rec = createMidiRecorder();
    rec.start(bpm, t0);
    for (let i = 0; i < n; i++) {
      const res = rec.record(events[i], clocks[i]);
      assert.equal(res.autoStopped, false);
    }
    const { records, captureTempo } = rec.stop();
    assert.equal(captureTempo, bpm);
    assert.equal(records.length, n);
    for (let i = 0; i < n; i++) {
      assert.equal(records[i].midi, events[i].midi);
      assert.equal(records[i].instrument, events[i].instrument);
      assert.equal(records[i].velocity, events[i].velocity);
      assert.equal(records[i].timeMs, clocks[i] - t0);
      assert.deepEqual(Object.keys(records[i]).sort(), ['instrument', 'midi', 'timeMs', 'velocity']);
    }
  });
});

test('Midi_Recorder state machine, isolation, and maxRecords auto-stop (Req 1.3, 1.6, 1.9, 1.10)', () => {
  const rec = createMidiRecorder({ maxRecords: 5 });
  assert.equal(rec.isCapturing(), false);
  assert.deepEqual(rec.record({ midi: 60, instrument: 'crystal', velocity: 0.8 }, 10), { autoStopped: false });
  assert.equal(rec.getRecords().length, 0);

  rec.start(124, 100);
  assert.equal(rec.isCapturing(), true);
  assert.equal(rec.getCaptureTempo(), 124);

  for (let i = 0; i < 4; i++) {
    assert.deepEqual(rec.record({ midi: 60 + i, instrument: 'pluck', velocity: 0.7 }, 110 + i * 10), {
      autoStopped: false,
    });
  }
  // Mutating getRecords() copy must not affect internal records
  const copy = rec.getRecords();
  copy.push({ timeMs: 999, midi: 99, instrument: 'synth', velocity: 1 });
  copy[0].midi = 1;
  assert.equal(rec.getRecords().length, 4);
  assert.equal(rec.getRecords()[0].midi, 60);

  // 5th record hits maxRecords -> autoStopped
  assert.deepEqual(rec.record({ midi: 64, instrument: 'pluck', velocity: 0.9 }, 200), { autoStopped: true });
  assert.equal(rec.isCapturing(), false);
  // Extra record while idle is ignored
  assert.deepEqual(rec.record({ midi: 65, instrument: 'pluck', velocity: 0.9 }, 210), { autoStopped: false });
  const stopped = rec.stop();
  assert.equal(stopped.captureTempo, 124);
  assert.equal(stopped.records.length, 5);

  // Second start clears previous records
  rec.start(96, 500);
  assert.equal(rec.getRecords().length, 0);
  assert.equal(rec.getCaptureTempo(), 96);

  // Default maxRecords is 20,000
  assert.equal(MAX_RECORDS, 20000);
  const bigRec = createMidiRecorder();
  bigRec.start(120, 0);
  for (let i = 0; i < 19999; i++) {
    assert.equal(bigRec.record({ midi: 60, instrument: 'crystal', velocity: 0.5 }, i).autoStopped, false);
  }
  assert.equal(bigRec.record({ midi: 60, instrument: 'crystal', velocity: 0.5 }, 19999).autoStopped, true);
  assert.equal(bigRec.isCapturing(), false);
  assert.equal(bigRec.stop().records.length, 20000);
});

// ============================================================
// Task 11.1–11.4: Midi_Song_Builder Properties & Unit Tests
// ============================================================

test('Property 3 (Req 5.6): msToTick error is at most half a tick', () => {
  forAll('msToTick precision', 150, 3000, (rng, _seed, describe) => {
    const bpm = randFloat(rng, 40, 300);
    const timeMs = rng() < 0.1 ? 0 : randFloat(rng, 0, 7200000);
    const T = tempoToUsPerQuarter(bpm);
    const tick = msToTick(timeMs, T);
    describe({ bpm, timeMs, T, tick });
    const errUs = Math.abs((tick * T) / PPQ - timeMs * 1000);
    assert.ok(errUs <= T / 960 + 1e-6, `errUs=${errUs} exceeded ${T / 960}`);
  });
});

test('Property 4 (Req 5.7): msToTick preserves non-decreasing order', () => {
  forAll('msToTick order preservation', 120, 4000, (rng, _seed, describe) => {
    const bpm = randFloat(rng, 40, 300);
    const T = tempoToUsPerQuarter(bpm);
    const times = Array.from({ length: 25 }, () => (rng() < 0.2 ? 500 : randFloat(rng, 0, 60000)));
    describe({ bpm, T });
    for (let i = 0; i < times.length; i++) {
      for (let j = 0; j < times.length; j++) {
        if (times[i] <= times[j]) {
          assert.ok(msToTick(times[i], T) <= msToTick(times[j], T));
        }
      }
    }
  });
});

test('Property 5 (Req 6.8): Every Note On has a paired Note Off and same-key intervals never overlap', () => {
  forAll('Note On/Off pairing & non-overlap', 120, 5000, (rng, _seed, describe) => {
    const bpm = randInt(rng, 40, 300);
    const records = randNoteRecords(rng, 80);
    describe({ bpm, count: records.length });
    const { song, noteCount } = buildMidiSong(records, bpm);

    let countedOns = 0;
    for (let ti = 0; ti < song.tracks.length; ti++) {
      const evs = song.tracks[ti].events;
      assert.ok(evs.length > 0);
      assert.equal(evs[evs.length - 1].kind, 'endOfTrack');
      for (let i = 1; i < evs.length; i++) {
        assert.ok(evs[i].tick >= evs[i - 1].tick, 'Event ticks must be non-decreasing');
      }
      if (ti === 0) continue;

      const activeOn = new Map();
      const lastOffTick = new Map();
      for (const ev of evs) {
        if (ev.kind === 'noteOn') {
          countedOns += 1;
          const ck = `${ev.channel}:${ev.key}`;
          assert.equal(activeOn.has(ck), false, `Overlapping Note On for ${ck} at tick ${ev.tick}`);
          if (lastOffTick.has(ck)) {
            assert.ok(ev.tick >= lastOffTick.get(ck), `Interval overlap for ${ck}`);
          }
          activeOn.set(ck, ev.tick);
        } else if (ev.kind === 'noteOff') {
          const ck = `${ev.channel}:${ev.key}`;
          assert.equal(activeOn.has(ck), true, `Unmatched Note Off for ${ck} at tick ${ev.tick}`);
          assert.ok(ev.tick > activeOn.get(ck), `Note Off tick must be > Note On tick for ${ck}`);
          activeOn.delete(ck);
          lastOffTick.set(ck, ev.tick);
        }
      }
      assert.equal(activeOn.size, 0, 'All Note On events must be closed by Note Off');
    }
    assert.equal(countedOns, noteCount);
  });
});

test('Midi_Song_Builder examples, boundaries, merging, truncation & skipping (Req 4–7)', () => {
  // Drum key boundaries
  assert.equal(drumKeyFor(55), 36);
  assert.equal(drumKeyFor(55.9), 36);
  assert.equal(drumKeyFor(56), 38);
  assert.equal(drumKeyFor(67), 38);
  assert.equal(drumKeyFor(68), 42);

  // Velocity mapping
  assert.equal(velocityToMidi(0.18), 1);
  assert.equal(velocityToMidi(1.0), 127);
  assert.equal(velocityToMidi(0.1), 1);
  assert.equal(velocityToMidi(1.5), 127);
  assert.equal(velocityToMidi(0.59), Math.round(1 + ((0.59 - 0.18) * 126) / 0.82));

  // Tempo validation
  for (const bad of [NaN, Infinity, -Infinity, 39, 301]) {
    assert.throws(() => tempoToUsPerQuarter(bad), new RegExp(String(bad)));
  }
  assert.equal(tempoToUsPerQuarter(40), 1500000);
  assert.equal(tempoToUsPerQuarter(120), 500000);
  assert.equal(tempoToUsPerQuarter(300), 200000);

  // Duration ticks at 120 BPM (1 ms = 0.96 tick)
  const T120 = tempoToUsPerQuarter(120);
  assert.equal(mapNoteRecord({ timeMs: 0, midi: 60, instrument: 'crystal', velocity: 1 }, T120).durationTick, 1392);
  assert.equal(mapNoteRecord({ timeMs: 0, midi: 60, instrument: 'pluck', velocity: 1 }, T120).durationTick, 1104);
  assert.equal(mapNoteRecord({ timeMs: 0, midi: 60, instrument: 'synth', velocity: 1 }, T120).durationTick, 1296);
  assert.equal(mapNoteRecord({ timeMs: 0, midi: 60, instrument: 'kalimba', velocity: 1 }, T120).durationTick, 816);
  assert.equal(mapNoteRecord({ timeMs: 0, midi: 50, instrument: 'drum', velocity: 1 }, T120).durationTick, 346);
  assert.equal(mapNoteRecord({ timeMs: 0, midi: 60, instrument: 'drum', velocity: 1 }, T120).durationTick, 211);
  assert.equal(mapNoteRecord({ timeMs: 0, midi: 72, instrument: 'drum', velocity: 1 }, T120).durationTick, 106);

  // Fallback for unknown instrument -> crystal channel 0, program 8, 1450 ms
  assert.equal(resolveInstrument('bogus'), 'crystal');
  const fallbackMapped = mapNoteRecord({ timeMs: 0, midi: 64, instrument: 'bogus', velocity: 0.5 }, T120);
  assert.equal(fallbackMapped.channel, 0);
  assert.equal(fallbackMapped.durationTick, 1392);

  // Same-key same-start merge & overlap truncation
  const mergeRes = buildMidiSong(
    [
      { timeMs: 0, midi: 60, instrument: 'crystal', velocity: 0.3 },
      { timeMs: 0, midi: 60, instrument: 'bogus', velocity: 0.9 },
      { timeMs: 500, midi: 60, instrument: 'crystal', velocity: 0.7 },
    ],
    120
  );
  assert.equal(mergeRes.noteCount, 2);
  assert.equal(mergeRes.song.tracks.length, 2); // Conductor + crystal
  const cEvents = mergeRes.song.tracks[1].events;
  assert.equal(cEvents[0].kind, 'program');
  assert.equal(cEvents[0].program, 8);
  assert.equal(cEvents[1].kind, 'noteOn');
  assert.equal(cEvents[1].tick, 0);
  assert.equal(cEvents[1].velocity, velocityToMidi(0.9));
  // Overlapping first note truncated to second note's startTick (480)
  assert.equal(cEvents[2].kind, 'noteOff');
  assert.equal(cEvents[2].tick, 480);
  assert.equal(cEvents[3].kind, 'noteOn');
  assert.equal(cEvents[3].tick, 480);
  assert.equal(cEvents[4].kind, 'noteOff');
  assert.equal(cEvents[5].kind, 'endOfTrack');
  assert.equal(cEvents[5].tick, cEvents[4].tick);

  // Invalid record skipping (including drum with out-of-range midi per Req 6.5)
  assert.equal(isValidNoteRecord({ timeMs: 0, midi: 128.6, instrument: 'drum', velocity: 0.5 }), false);
  const skipRes = buildMidiSong(
    [
      { timeMs: -1, midi: 60, instrument: 'crystal', velocity: 0.5 },
      { timeMs: NaN, midi: 60, instrument: 'crystal', velocity: 0.5 },
      { timeMs: 0, midi: Infinity, instrument: 'pluck', velocity: 0.5 },
      { timeMs: 0, midi: 128.6, instrument: 'drum', velocity: 0.5 },
      { timeMs: 0, midi: 60, instrument: 'synth', velocity: NaN },
      { timeMs: 100, midi: 60, instrument: 'drum', velocity: 0.8 },
      { timeMs: 100, midi: 62, instrument: 'kalimba', velocity: 0.8 },
      { timeMs: 100, midi: 64, instrument: 'synth', velocity: 0.8 },
      { timeMs: 100, midi: 65, instrument: 'pluck', velocity: 0.8 },
      { timeMs: 100, midi: 67, instrument: 'crystal', velocity: 0.8 },
    ],
    120
  );
  assert.equal(skipRes.skippedCount, 5);
  assert.equal(skipRes.noteCount, 5);
  // Fixed track order: Conductor, crystal(0), pluck(1), synth(2), kalimba(3), drum(9)
  assert.equal(skipRes.song.tracks.length, 6);
  assert.deepEqual(
    skipRes.song.tracks.slice(1).map((tr) => tr.events.find((e) => e.kind === 'noteOn').channel),
    [0, 1, 2, 3, 9]
  );
  // Drum track has no Program Change
  assert.equal(skipRes.song.tracks[5].events.some((e) => e.kind === 'program'), false);
});

// ============================================================
// Task 13.1–13.7: Smf_Writer, Smf_Parser & End-to-End Tests
// ============================================================

test('Property 6 (Req 6.9): Deterministic build + write yields identical bytes', () => {
  forAll('Determinism', 100, 6000, (rng, _seed, describe) => {
    const bpm = randInt(rng, 40, 300);
    const records = randNoteRecords(rng, 50);
    const copy = records.map((r) => ({ ...r }));
    describe({ bpm, count: records.length });

    const b1 = writeSmf(buildMidiSong(records, bpm).song);
    const b2 = writeSmf(buildMidiSong(copy, bpm).song);
    assert.deepEqual(b1, b2);
  });
});

test('Property 7 (Req 7.8): SMF total length equals 14 + sum(8 + MTrk length)', () => {
  forAll('SMF length equation', 100, 7000, (rng, _seed, describe) => {
    const song = randValidMidiSong(rng);
    const bytes = writeSmf(song);
    describe({ tracks: song.tracks.length, totalBytes: bytes.length });

    const headerTracks = (bytes[10] << 8) | bytes[11];
    assert.equal(headerTracks, song.tracks.length);

    let off = 14;
    let sum = 14;
    for (let t = 0; t < headerTracks; t++) {
      assert.equal(String.fromCharCode(...bytes.slice(off, off + 4)), 'MTrk');
      const len = readU32(bytes, off + 4);
      sum += 8 + len;
      off += 8 + len;
    }
    assert.equal(bytes.length, sum);
  });
});

test('Smf_Writer exact byte layout: header, conductor track, channel events, no running status', () => {
  const { song } = buildMidiSong([{ timeMs: 0, midi: 60, instrument: 'crystal', velocity: 1.0 }], 120);
  const bytes = writeSmf(song);

  // Header: MThd | 00 00 00 06 | 00 01 | 00 02 | 01 E0
  assert.deepEqual(
    Array.from(bytes.slice(0, 14)),
    [0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x01, 0x00, 0x02, 0x01, 0xe0]
  );

  // Conductor track exact data
  assert.equal(String.fromCharCode(...bytes.slice(14, 18)), 'MTrk');
  const cLen = readU32(bytes, 18);
  const cData = Array.from(bytes.slice(22, 22 + cLen));
  const nameBytes = Array.from(new TextEncoder().encode('GravitySynth'));
  assert.deepEqual(cData, [
    0x00, 0xff, 0x03, 0x0c, ...nameBytes,
    0x00, 0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08,
    0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, // 500000 us = 120 BPM
    0x00, 0xff, 0x2f, 0x00,
  ]);

  // Verify instrument track bytes: PC C0 08, NoteOn 90 3C 7F, NoteOff 80 3C 40, EOT FF 2F 00
  const instOff = 22 + cLen;
  assert.equal(String.fromCharCode(...bytes.slice(instOff, instOff + 4)), 'MTrk');
  const instLen = readU32(bytes, instOff + 4);
  const instData = Array.from(bytes.slice(instOff + 8, instOff + 8 + instLen));
  assert.deepEqual(instData, [
    0x00, 0xc0, 0x08,
    0x00, 0x90, 0x3c, 0x7f,
    ...encodeVlq(1392), 0x80, 0x3c, 0x40,
    0x00, 0xff, 0x2f, 0x00,
  ]);

  // Verify single Set Tempo across entire file
  const parsed = parseSmf(bytes);
  const tempos = parsed.tracks.flatMap((tr) => tr.events).filter((e) => e.kind === 'setTempo');
  assert.equal(tempos.length, 1);
  assert.equal(tempos[0].usPerQuarter, 500000);
});

test('Property 2 (Req 4.9): End-to-end note-to-MIDI mapping consistency (build -> write -> parse)', () => {
  forAll('End-to-end mapping consistency', 100, 8000, (rng, _seed, describe) => {
    const bpm = randInt(rng, 40, 300);
    const records = randNoOverlapRecords(rng);
    describe({ bpm, count: records.length });

    const T = tempoToUsPerQuarter(bpm);
    const expected = records.map((r) => {
      const inst = resolveInstrument(r.instrument);
      const channel = CHANNEL_TABLE[inst];
      const key = inst === 'drum' ? drumKeyFor(r.midi) : Math.round(r.midi);
      const velocity = velocityToMidi(r.velocity);
      const durMs = inst === 'drum' ? DRUM_DURATION_MS[key] : MELODIC_DURATION_MS[inst];
      const startTick = msToTick(r.timeMs, T);
      const durationTick = Math.max(1, msToTick(r.timeMs + durMs, T) - startTick);
      return { channel, key, velocity, startTick, durationTick };
    });

    const { song } = buildMidiSong(records, bpm);
    const parsed = parseSmf(writeSmf(song));
    const actual = [];
    for (let ti = 1; ti < parsed.tracks.length; ti++) {
      const open = new Map();
      for (const ev of parsed.tracks[ti].events) {
        if (ev.kind === 'noteOn') {
          open.set(`${ev.channel}:${ev.key}`, ev);
        } else if (ev.kind === 'noteOff') {
          const on = open.get(`${ev.channel}:${ev.key}`);
          assert.ok(on);
          open.delete(`${ev.channel}:${ev.key}`);
          actual.push({
            channel: on.channel,
            key: on.key,
            velocity: on.velocity,
            startTick: on.tick,
            durationTick: ev.tick - on.tick,
          });
        }
      }
    }

    const cmp = (a, b) => a.channel - b.channel || a.startTick - b.startTick || a.key - b.key;
    expected.sort(cmp);
    actual.sort(cmp);
    assert.deepEqual(actual, expected);
  });
});

test('Property 9 (Req 9.4): Parse roundtrip parseSmf(writeSmf(s)) is structurally equivalent', () => {
  forAll('Parse roundtrip', 100, 9000, (rng, _seed, describe) => {
    const song = randValidMidiSong(rng);
    describe({ tracks: song.tracks.length });
    const parsed = parseSmf(writeSmf(song));

    assert.equal(parsed.format, song.format);
    assert.equal(parsed.division, song.division);
    assert.equal(parsed.tracks.length, song.tracks.length);
    for (let ti = 0; ti < song.tracks.length; ti++) {
      assert.deepEqual(
        parsed.tracks[ti].events.map(projectEvent),
        song.tracks[ti].events.map(projectEvent)
      );
    }
  });
});

test('Property 10 (Req 9.5): Write roundtrip writeSmf(parseSmf(b)) is byte-identical', () => {
  forAll('Write roundtrip', 100, 10000, (rng, _seed, describe) => {
    const bpm = randInt(rng, 40, 300);
    const records = randNoteRecords(rng, 55);
    describe({ bpm, count: records.length });
    const b = writeSmf(buildMidiSong(records, bpm).song);
    const b2 = writeSmf(parseSmf(b));
    assert.deepEqual(b2, b);
  });
});

test('Smf_Parser error conditions include byte offsets (Req 9.3)', () => {
  const base = writeSmf(
    buildMidiSong([{ timeMs: 0, midi: 60, instrument: 'crystal', velocity: 0.8 }], 120).song
  );

  // 1. Corrupt MThd -> MThx
  const badMThd = base.slice();
  badMThd[3] = 0x78;
  assert.throws(() => parseSmf(badMThd), /offset 0/);

  // 2. Corrupt MTrk -> MTrx
  const badMTrk = base.slice();
  badMTrk[17] = 0x78;
  assert.throws(() => parseSmf(badMTrk), /offset 14/);

  // 3. Track length exceeds remaining bytes
  const badTrkLen = base.slice();
  badTrkLen[21] = 0xff;
  assert.throws(() => parseSmf(badTrkLen), /offset 18/);

  // 4. Header length != 6
  const badHdrLen = base.slice();
  badHdrLen[7] = 7;
  assert.throws(() => parseSmf(badHdrLen), /offset 4/);

  // 5. Format = 0
  const badFmt = base.slice();
  badFmt[9] = 0;
  assert.throws(() => parseSmf(badFmt), /offset 8/);

  // 6. SMPTE division (0xE7 0x28)
  const badDiv = base.slice();
  badDiv[12] = 0xe7;
  badDiv[13] = 0x28;
  assert.throws(() => parseSmf(badDiv), /offset 12/);

  // 7. Overlong >4-byte VLQ delta-time
  const badVlq = Uint8Array.from([
    0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x01, 0x00, 0x01, 0x01, 0xe0,
    0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, 0x08,
    0xff, 0xff, 0xff, 0xff, 0x7f, 0xff, 0x2f, 0x00,
  ]);
  assert.throws(() => parseSmf(badVlq), /offset 22/);

  // 8. Truncated VLQ at end of track
  const truncVlq = Uint8Array.from([
    0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x01, 0x00, 0x01, 0x01, 0xe0,
    0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, 0x01,
    0x81,
  ]);
  assert.throws(() => parseSmf(truncVlq), /offset \d+/);

  // 9. Running status (missing status byte -> data byte < 0x80)
  const runningStatus = Uint8Array.from([
    0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x01, 0x00, 0x01, 0x01, 0xe0,
    0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, 0x0a,
    0x00, 0x90, 0x3c, 0x7f,
    0x00, 0x3e, 0x7f, // running status at offset 27!
    0x00, 0xff, 0x2f, 0x00,
  ]);
  // Fix track length to 11
  runningStatus[21] = 11;
  assert.throws(() => parseSmf(runningStatus), /offset 27/);

  // 10. Unsupported Control Change (0xB0)
  const ccEvent = Uint8Array.from([
    0x4d, 0x54, 0x68, 0x64, 0x00, 0x00, 0x00, 0x06, 0x00, 0x01, 0x00, 0x01, 0x01, 0xe0,
    0x4d, 0x54, 0x72, 0x6b, 0x00, 0x00, 0x00, 0x08,
    0x00, 0xb0, 0x0a, 0x40,
    0x00, 0xff, 0x2f, 0x00,
  ]);
  assert.throws(() => parseSmf(ccEvent), /offset 23/);
});

// ============================================================
// Task 14: i18n Bilingual Keys & Toast Consistency Tests
// ============================================================

test('i18n MIDI keys and en/zh toasts key parity (Req 10.1, 10.2, 10.3, 10.5)', () => {
  for (const lang of ['en', 'zh']) {
    const d = TRANSLATIONS[lang];
    for (const k of ['btnMidi', 'btnMidiStop', 'btnMidiTitle']) {
      assert.equal(typeof d[k], 'string');
      assert.ok(d[k].trim().length > 0, `${lang}.${k} must be non-empty`);
    }
    for (const tk of ['midiStarted', 'midiEmpty', 'midiLimitReached', 'midiFailed']) {
      assert.equal(typeof d.toasts[tk], 'string');
      assert.ok(d.toasts[tk].trim().length > 0, `${lang}.toasts.${tk} must be non-empty`);
    }
    assert.equal(typeof d.toasts.midiSaved, 'function');
    for (const n of [0, 1, 20000]) {
      const msg = d.toasts.midiSaved(n);
      assert.equal(typeof msg, 'string');
      assert.ok(msg.trim().length > 0 && msg.includes(String(n)));
    }
  }

  forAll('midiSaved random counts', 100, 11000, (rng) => {
    const n = randInt(rng, 0, 50000);
    for (const lang of ['en', 'zh']) {
      const msg = TRANSLATIONS[lang].toasts.midiSaved(n);
      assert.equal(typeof msg, 'string');
      assert.ok(msg.length > 0 && msg.includes(String(n)));
    }
  });

  assert.deepEqual(
    Object.keys(TRANSLATIONS.en.toasts).sort(),
    Object.keys(TRANSLATIONS.zh.toasts).sort()
  );
});
