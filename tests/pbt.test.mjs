/**
 * Property-Based Testing (PBT) Suite for GravitySynth Core Engines:
 *   - harmony.js (scale quantization, pitch monotonicity, octave frequency law)
 *   - physics.js (closestPointOnSegment geometry, numerical stability, velocity/pan bounds)
 *   - serializer.js (scene JSON & Base64URL hash roundtrip idempotence)
 *
 * Zero external dependencies: uses deterministic seeded mulberry32 PRNG.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ROOT_NOTES,
  SCALES,
  INSTRUMENTS,
  midiToFreq,
  lengthToMidi,
  radiusToMidi,
  normalizedToMidi,
} from '../public/src/harmony.js';
import { PhysicsWorld, closestPointOnSegment, dist } from '../public/src/physics.js';
import { serializeScene, encodeSceneToHash, decodeSceneFromHash } from '../public/src/serializer.js';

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
      assert.fail(`[PBT ${name}] failed at iteration ${i} (seed=${seed}) input=${summary}: ${msg}`);
    }
  }
}

const SCALE_IDS = Object.keys(SCALES);
const INST_IDS = Object.keys(INSTRUMENTS);

// ============================================================
// 1. harmony.js Property-Based Tests
// ============================================================

test('PBT harmony.js: lengthToMidi & radiusToMidi always quantize into the selected scale', () => {
  forAll('Scale membership invariant', 200, 20000, (rng, _seed, describe) => {
    const scaleId = pick(rng, SCALE_IDS);
    const rootMidi = pick(rng, ROOT_NOTES).midi;
    const len = randFloat(rng, 1, 2500);
    const rad = randFloat(rng, 1, 200);
    const norm = randFloat(rng, -0.5, 1.5);
    describe({ scaleId, rootMidi, len, rad, norm });

    const allowed = new Set(SCALES[scaleId].intervals);
    for (const m of [
      lengthToMidi(len, scaleId, rootMidi),
      radiusToMidi(rad, scaleId, rootMidi),
      normalizedToMidi(norm, scaleId, rootMidi),
    ]) {
      const pc = (((m - rootMidi) % 12) + 12) % 12;
      assert.ok(allowed.has(pc), `MIDI ${m} (offset ${pc}) is not in scale ${scaleId}`);
      assert.ok(m >= rootMidi && m <= rootMidi + 48);
    }
  });
});

test('PBT harmony.js: shorter strings and smaller bumpers never produce lower pitches', () => {
  forAll('Pitch monotonicity', 150, 21000, (rng, _seed, describe) => {
    const scaleId = pick(rng, SCALE_IDS);
    const rootMidi = pick(rng, ROOT_NOTES).midi;
    const l1 = randFloat(rng, 1, 1000);
    const l2 = randFloat(rng, 1, 1000);
    const r1 = randFloat(rng, 1, 150);
    const r2 = randFloat(rng, 1, 150);
    describe({ scaleId, rootMidi, l1, l2, r1, r2 });

    if (l1 <= l2) {
      assert.ok(lengthToMidi(l1, scaleId, rootMidi) >= lengthToMidi(l2, scaleId, rootMidi));
    }
    if (r1 <= r2) {
      assert.ok(radiusToMidi(r1, scaleId, rootMidi) >= radiusToMidi(r2, scaleId, rootMidi));
    }
  });
});

test('PBT harmony.js: midiToFreq satisfies octave doubling and strict monotonicity', () => {
  forAll('Frequency octave law', 120, 22000, (rng, _seed, describe) => {
    const m = randFloat(rng, 0, 115);
    describe({ m });
    const f1 = midiToFreq(m);
    const f2 = midiToFreq(m + 12);
    assert.ok(f1 > 0 && Number.isFinite(f1));
    assert.ok(Math.abs(f2 / f1 - 2.0) < 1e-12);
    assert.ok(midiToFreq(m + 0.01) > f1);
  });
});

// ============================================================
// 2. physics.js Property-Based Tests
// ============================================================

test('PBT physics.js: closestPointOnSegment satisfies geometric optimality & segment bounds', () => {
  forAll('Segment projection geometry', 200, 23000, (rng, _seed, describe) => {
    const px = randFloat(rng, -500, 1500);
    const py = randFloat(rng, -500, 1500);
    const x1 = randFloat(rng, -500, 1500);
    const y1 = randFloat(rng, -500, 1500);
    const x2 = rng() < 0.08 ? x1 : randFloat(rng, -500, 1500);
    const y2 = rng() < 0.08 ? y1 : randFloat(rng, -500, 1500);
    describe({ px, py, x1, y1, x2, y2 });

    const cp = closestPointOnSegment(px, py, x1, y1, x2, y2);
    assert.ok(cp.t >= 0 && cp.t <= 1);
    assert.ok(Math.abs(cp.distance - dist(px, py, cp.x, cp.y)) < 1e-9);
    // Distance to closest point cannot exceed distance to either endpoint or midpoint
    const dA = dist(px, py, x1, y1);
    const dB = dist(px, py, x2, y2);
    const dMid = dist(px, py, (x1 + x2) * 0.5, (y1 + y2) * 0.5);
    assert.ok(cp.distance <= dA + 1e-9);
    assert.ok(cp.distance <= dB + 1e-9);
    assert.ok(cp.distance <= dMid + 1e-9);
  });
});

test('PBT physics.js: randomized worlds remain numerically finite, bounded, and trigger valid events', () => {
  forAll('Physics simulation stability', 100, 24000, (rng, _seed, describe) => {
    const W = randInt(rng, 640, 1600);
    const H = randInt(rng, 420, 1000);
    const world = new PhysicsWorld(W, H);
    world.settings.scaleId = pick(rng, SCALE_IDS);
    world.settings.rootMidi = pick(rng, ROOT_NOTES).midi;
    world.settings.bpm = randInt(rng, 60, 170);
    world.settings.gravity = pick(rng, [-300, 0, 220, 430]);
    world.settings.timeScale = randFloat(rng, 0.25, 2.0);

    const nStr = randInt(rng, 1, 5);
    for (let i = 0; i < nStr; i++) {
      world.addString(
        randFloat(rng, 40, W - 40),
        randFloat(rng, 40, H - 40),
        randFloat(rng, 40, W - 40),
        randFloat(rng, 40, H - 40),
        { instrument: pick(rng, INST_IDS) }
      );
    }
    const nBmp = randInt(rng, 1, 4);
    for (let i = 0; i < nBmp; i++) {
      world.addBumper(randFloat(rng, 60, W - 60), randFloat(rng, 60, H - 60), randInt(rng, 14, 54), {
        instrument: pick(rng, INST_IDS),
      });
    }
    if (rng() < 0.7) {
      world.addWell(randFloat(rng, 100, W - 100), randFloat(rng, 100, H - 100), rng() < 0.5 ? 120000 : -80000);
    }
    if (rng() < 0.6) {
      world.addPortal(randFloat(rng, 80, W - 80), randFloat(rng, 80, H - 80), 'p1', '#22d3ee', 12);
      world.addPortal(randFloat(rng, 80, W - 80), randFloat(rng, 80, H - 80), 'p1', '#22d3ee', 12);
    }
    if (rng() < 0.6) {
      world.addPrism(randFloat(rng, 80, W - 80), randFloat(rng, 80, H - 80), { instrument: pick(rng, INST_IDS) });
    }
    world.addEmitter(randFloat(rng, 100, W - 100), randFloat(rng, 60, 140), {
      angle: randFloat(rng, 0, Math.PI * 2),
      speed: randFloat(rng, 120, 360),
      beatDiv: 0.5,
      instrument: pick(rng, INST_IDS),
    });

    describe({ W, H, g: world.settings.gravity, bpm: world.settings.bpm });

    world.onTriggerNote = (ev) => {
      assert.ok(Number.isFinite(ev.midi) && ev.midi >= 36 && ev.midi <= 110);
      assert.ok(ev.velocity >= 0.18 && ev.velocity <= 1.0);
      assert.ok(ev.pan >= -0.9 && ev.pan <= 0.9);
      assert.ok(INST_IDS.includes(ev.instrument));
    };

    for (let step = 0; step < 50; step++) {
      world.step(1 / 60);
      assert.ok(world.orbs.length <= world.settings.maxOrbs);
      for (const orb of world.orbs) {
        assert.ok(Number.isFinite(orb.x) && Number.isFinite(orb.y));
        assert.ok(Number.isFinite(orb.vx) && Number.isFinite(orb.vy));
        assert.ok(orb.generation <= 2, 'Prism splitting must cap orb generation at 2');
      }
    }
  });
});

// ============================================================
// 3. serializer.js Property-Based Tests
// ============================================================

test('PBT serializer.js: serialize -> encodeSceneToHash -> decodeSceneFromHash -> loadScene roundtrip', () => {
  forAll('Scene serialization roundtrip', 120, 25000, (rng, _seed, describe) => {
    const world = new PhysicsWorld(1200, 720);
    world.settings.scaleId = pick(rng, SCALE_IDS);
    world.settings.rootMidi = pick(rng, ROOT_NOTES).midi;
    world.settings.bpm = randInt(rng, 60, 170);
    world.settings.gravity = pick(rng, [-300, 0, 220, 430]);
    world.settings.timeScale = Number(randFloat(rng, 0.25, 2.0).toFixed(2));
    world.settings.reverbMix = Number(randFloat(rng, 0, 0.85).toFixed(2));
    world.settings.delayMix = Number(randFloat(rng, 0, 0.75).toFixed(2));

    for (let i = 0; i < randInt(rng, 0, 4); i++) {
      world.addEmitter(randInt(rng, 50, 1100), randInt(rng, 50, 650), {
        angle: Number(randFloat(rng, -Math.PI, Math.PI).toFixed(3)),
        speed: randInt(rng, 90, 400),
        beatDiv: pick(rng, [0.5, 1, 1.5, 2]),
        instrument: pick(rng, INST_IDS),
      });
    }
    for (let i = 0; i < randInt(rng, 0, 6); i++) {
      world.addString(
        randInt(rng, 50, 500),
        randInt(rng, 50, 300),
        randInt(rng, 560, 1100),
        randInt(rng, 350, 650),
        { instrument: pick(rng, INST_IDS), restitution: Number(randFloat(rng, 0.8, 1.08).toFixed(2)) }
      );
    }
    for (let i = 0; i < randInt(rng, 0, 4); i++) {
      world.addBumper(randInt(rng, 80, 1100), randInt(rng, 80, 640), randInt(rng, 14, 54), {
        instrument: pick(rng, INST_IDS),
        boost: Number(randFloat(rng, 1.0, 1.25).toFixed(2)),
      });
    }
    for (let i = 0; i < randInt(rng, 0, 2); i++) {
      world.addWell(randInt(rng, 100, 1100), randInt(rng, 100, 620), rng() < 0.5 ? 110000 : -75000);
    }
    if (rng() < 0.6) {
      world.addPortal(randInt(rng, 80, 500), randInt(rng, 80, 600), 'pair_a', '#22d3ee', 12);
      world.addPortal(randInt(rng, 600, 1100), randInt(rng, 80, 600), 'pair_a', '#22d3ee', 12);
    }
    for (let i = 0; i < randInt(rng, 0, 2); i++) {
      world.addPrism(randInt(rng, 80, 1100), randInt(rng, 80, 620), { instrument: pick(rng, INST_IDS) });
    }

    const s1 = serializeScene(world);
    describe({ strings: s1.strings.length, emitters: s1.emitters.length, scale: s1.settings.scaleId });

    const hash = encodeSceneToHash(s1);
    assert.ok(hash.startsWith('#scene='));
    const decoded = decodeSceneFromHash(hash);
    assert.deepEqual(decoded, s1);

    const world2 = new PhysicsWorld(1200, 720);
    world2.loadScene(decoded);
    const s2 = serializeScene(world2);
    assert.deepEqual(s2, s1);
  });
});
