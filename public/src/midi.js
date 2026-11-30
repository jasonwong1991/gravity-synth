/**
 * GravitySynth Zero-Dependency Standard MIDI File (SMF Format 1) Module.
 * Pure logic only: no DOM, window, localStorage, or performance references.
 * Exports Midi_Recorder, Midi_Song_Builder, Smf_Writer, Smf_Parser, and VLQ helpers.
 */

export const PPQ = 480;
export const MAX_RECORDS = 20000;
export const INSTRUMENT_ORDER = Object.freeze(['crystal', 'pluck', 'synth', 'kalimba', 'drum']);

export const CHANNEL_TABLE = Object.freeze({
  crystal: 0,
  pluck: 1,
  synth: 2,
  kalimba: 3,
  drum: 9,
});

export const PROGRAM_TABLE = Object.freeze({
  crystal: 8,   // Celesta
  pluck: 46,    // Orchestral Harp
  synth: 81,    // Lead 2 (sawtooth)
  kalimba: 108, // Kalimba
});

export const MELODIC_DURATION_MS = Object.freeze({
  crystal: 1450,
  pluck: 1150,
  synth: 1350,
  kalimba: 850,
});

export const DRUM_DURATION_MS = Object.freeze({
  36: 360, // Bass Drum 1
  38: 220, // Acoustic Snare
  42: 110, // Closed Hi-Hat
});

const VALID_INSTRUMENTS = new Set(INSTRUMENT_ORDER);
const MAX_VLQ = 0x0fffffff;
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

/**
 * Resolve instrument name, falling back to 'crystal' for unknown instruments.
 */
export function resolveInstrument(name) {
  return VALID_INSTRUMENTS.has(name) ? name : 'crystal';
}

/**
 * Map raw MIDI value to GM Drum key, matching AudioEngine._playDrum boundaries.
 */
export function drumKeyFor(midi) {
  if (midi < 56) return 36;
  if (midi < 68) return 38;
  return 42;
}

/**
 * Encode an integer in [0, 0x0FFFFFFF] into SMF Variable-Length Quantity bytes.
 */
export function encodeVlq(value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_VLQ) {
    throw new Error(`Invalid VLQ value: ${value} (expected integer in 0..${MAX_VLQ})`);
  }
  if (value === 0) return [0];

  const out = [];
  let v = value;
  out.push(v & 0x7f);
  v >>>= 7;
  while (v > 0) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.reverse();
  return out;
}

/**
 * Decode an SMF Variable-Length Quantity starting at byte offset.
 */
export function decodeVlq(bytes, offset) {
  if (!bytes || typeof bytes.length !== 'number') {
    throw new Error(`Invalid byte buffer at offset ${offset}`);
  }
  if (!Number.isInteger(offset) || offset < 0 || offset >= bytes.length) {
    throw new Error(`Truncated VLQ at offset ${offset}`);
  }

  let value = 0;
  let bytesRead = 0;
  while (bytesRead < 4) {
    const pos = offset + bytesRead;
    if (pos >= bytes.length) {
      throw new Error(`Truncated VLQ at offset ${pos}`);
    }
    const b = bytes[pos];
    bytesRead += 1;
    value = (value << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) {
      return { value, bytesRead };
    }
  }
  throw new Error(`VLQ exceeds 4 bytes at offset ${offset}`);
}

/**
 * Create a pure Midi_Recorder state machine with injected wall-clock timestamps.
 */
export function createMidiRecorder({ maxRecords = MAX_RECORDS } = {}) {
  let capturing = false;
  let startClockMs = 0;
  let captureTempo = null;
  let records = [];

  return {
    isCapturing() {
      return capturing;
    },
    getRecords() {
      return records.map((r) => ({ ...r }));
    },
    getCaptureTempo() {
      return captureTempo;
    },
    start(tempo, clockMs) {
      capturing = true;
      captureTempo = tempo;
      startClockMs = clockMs;
      records = [];
    },
    record(ev, nowClockMs) {
      if (!capturing) {
        return { autoStopped: false };
      }
      records.push({
        timeMs: nowClockMs - startClockMs,
        midi: ev.midi,
        instrument: ev.instrument,
        velocity: ev.velocity,
      });
      if (records.length >= maxRecords) {
        capturing = false;
        return { autoStopped: true };
      }
      return { autoStopped: false };
    },
    stop() {
      capturing = false;
      return {
        records: records.map((r) => ({ ...r })),
        captureTempo,
      };
    },
  };
}

/**
 * Validate BPM in [40, 300] and convert to microseconds per quarter note.
 */
export function tempoToUsPerQuarter(captureTempo) {
  if (
    typeof captureTempo !== 'number' ||
    !Number.isFinite(captureTempo) ||
    captureTempo < 40 ||
    captureTempo > 300
  ) {
    throw new Error(`Invalid captureTempo: ${captureTempo} (expected finite BPM in 40..300)`);
  }
  return Math.round(60000000 / captureTempo);
}

/**
 * Convert milliseconds into SMF ticks at PPQ = 480.
 */
export function msToTick(timeMs, usPerQuarter) {
  return Math.round((timeMs * 1000 * PPQ) / usPerQuarter);
}

/**
 * Linearly map normalized velocity [0.18, 1.0] to MIDI velocity [1, 127].
 */
export function velocityToMidi(velocity) {
  const v = Math.max(0.18, Math.min(1.0, velocity));
  return Math.round(1 + ((v - 0.18) * 126) / 0.82);
}

/**
 * Validate a Note_Record according to Requirement 6.5 (applies to all instruments including drum).
 */
export function isValidNoteRecord(rec) {
  if (!rec || typeof rec !== 'object') return false;
  if (typeof rec.timeMs !== 'number' || !Number.isFinite(rec.timeMs) || rec.timeMs < 0) return false;
  if (typeof rec.midi !== 'number' || !Number.isFinite(rec.midi)) return false;
  const roundedMidi = Math.round(rec.midi);
  if (roundedMidi < 0 || roundedMidi > 127) return false;
  if (typeof rec.velocity !== 'number' || !Number.isFinite(rec.velocity)) return false;
  return true;
}

/**
 * Map a single validated Note_Record into MIDI channel, key, velocity, startTick, and durationTick.
 */
export function mapNoteRecord(rec, usPerQuarter) {
  const instrument = resolveInstrument(rec.instrument);
  const channel = CHANNEL_TABLE[instrument];
  const key = instrument === 'drum' ? drumKeyFor(rec.midi) : Math.round(rec.midi);
  const velocity = velocityToMidi(rec.velocity);
  const durationMs = instrument === 'drum' ? DRUM_DURATION_MS[key] : MELODIC_DURATION_MS[instrument];
  const startTick = msToTick(rec.timeMs, usPerQuarter);
  const endTick = msToTick(rec.timeMs + durationMs, usPerQuarter);
  const durationTick = Math.max(1, endTick - startTick);
  return {
    instrument,
    channel,
    key,
    velocity,
    startTick,
    durationTick,
  };
}

function eventClassRank(ev) {
  if (ev.kind === 'noteOff') return 1;
  if (ev.kind === 'noteOn') return 2;
  return 0;
}

function eventSortKey(ev) {
  return ev.kind === 'noteOn' || ev.kind === 'noteOff' ? ev.key : -1;
}

function eventSortOrder(ev) {
  return typeof ev.order === 'number' ? ev.order : -1;
}

/**
 * Build a deterministic, overlap-free SMF Format 1 MidiSong from Note_Record[].
 */
export function buildMidiSong(records, captureTempo) {
  const usPerQuarter = tempoToUsPerQuarter(captureTempo);
  const inputList = Array.isArray(records) ? records : [];

  let skippedCount = 0;
  const groupedByInstrument = new Map();
  for (const inst of INSTRUMENT_ORDER) {
    groupedByInstrument.set(inst, []);
  }

  for (let i = 0; i < inputList.length; i++) {
    const rec = inputList[i];
    if (!isValidNoteRecord(rec)) {
      skippedCount += 1;
      continue;
    }
    const mapped = mapNoteRecord(rec, usPerQuarter);
    groupedByInstrument.get(mapped.instrument).push({
      ...mapped,
      order: i,
    });
  }

  const conductorTrack = {
    events: [
      { kind: 'trackName', tick: 0, text: 'GravitySynth' },
      { kind: 'timeSig', tick: 0 },
      { kind: 'setTempo', tick: 0, usPerQuarter },
      { kind: 'endOfTrack', tick: 0 },
    ],
  };

  const tracks = [conductorTrack];
  let noteCount = 0;

  for (const inst of INSTRUMENT_ORDER) {
    const instNotes = groupedByInstrument.get(inst);
    if (!instNotes || instNotes.length === 0) continue;

    const events = [];
    const channel = CHANNEL_TABLE[inst];
    if (inst !== 'drum') {
      events.push({
        kind: 'program',
        tick: 0,
        channel,
        program: PROGRAM_TABLE[inst],
      });
    }

    // Group by MIDI key within this instrument track to merge same-start & truncate overlaps
    const byKey = new Map();
    for (const n of instNotes) {
      let arr = byKey.get(n.key);
      if (!arr) {
        arr = [];
        byKey.set(n.key, arr);
      }
      arr.push(n);
    }

    for (const notesForKey of byKey.values()) {
      notesForKey.sort((a, b) => a.startTick - b.startTick || a.order - b.order);

      // Merge notes with identical startTick (max velocity, max durationTick, min order)
      const merged = [];
      for (const n of notesForKey) {
        const last = merged[merged.length - 1];
        if (last && last.startTick === n.startTick) {
          if (n.velocity > last.velocity) last.velocity = n.velocity;
          if (n.durationTick > last.durationTick) last.durationTick = n.durationTick;
          if (n.order < last.order) last.order = n.order;
        } else {
          merged.push({ ...n });
        }
      }

      // Truncate overlapping note intervals so [on, off) never overlap for same channel+key
      for (let idx = 0; idx < merged.length; idx++) {
        const cur = merged[idx];
        const next = merged[idx + 1];
        let endTick = cur.startTick + cur.durationTick;
        if (next && endTick > next.startTick) {
          endTick = next.startTick;
        }
        noteCount += 1;
        events.push({
          kind: 'noteOn',
          tick: cur.startTick,
          channel: cur.channel,
          key: cur.key,
          velocity: cur.velocity,
          order: cur.order,
        });
        events.push({
          kind: 'noteOff',
          tick: endTick,
          channel: cur.channel,
          key: cur.key,
          order: cur.order,
        });
      }
    }

    events.sort((a, b) => {
      if (a.tick !== b.tick) return a.tick - b.tick;
      const ra = eventClassRank(a);
      const rb = eventClassRank(b);
      if (ra !== rb) return ra - rb;
      const ka = eventSortKey(a);
      const kb = eventSortKey(b);
      if (ka !== kb) return ka - kb;
      return eventSortOrder(a) - eventSortOrder(b);
    });

    const lastTick = events.length > 0 ? events[events.length - 1].tick : 0;
    events.push({ kind: 'endOfTrack', tick: lastTick });
    tracks.push({ events });
  }

  return {
    song: {
      format: 1,
      division: PPQ,
      tracks,
    },
    noteCount,
    skippedCount,
  };
}

function pushUint16BE(arr, val) {
  arr.push((val >>> 8) & 0xff, val & 0xff);
}

function pushUint32BE(arr, val) {
  arr.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
}

/**
 * Serialize a MidiSong into Standard MIDI File (SMF Format 1) Uint8Array bytes.
 */
export function writeSmf(song) {
  if (!song || !Array.isArray(song.tracks)) {
    throw new Error('Invalid MidiSong: tracks array is required');
  }

  const out = [];
  // 14-byte MThd header
  out.push(0x4d, 0x54, 0x68, 0x64); // 'MThd'
  pushUint32BE(out, 6);
  pushUint16BE(out, song.format ?? 1);
  pushUint16BE(out, song.tracks.length);
  pushUint16BE(out, song.division ?? PPQ);

  for (let tIdx = 0; tIdx < song.tracks.length; tIdx++) {
    const track = song.tracks[tIdx];
    const events = track.events || [];
    const trkBytes = [];
    let prevTick = 0;

    for (let eIdx = 0; eIdx < events.length; eIdx++) {
      const ev = events[eIdx];
      const delta = ev.tick - prevTick;
      const vlq = encodeVlq(delta);
      for (let i = 0; i < vlq.length; i++) trkBytes.push(vlq[i]);
      prevTick = ev.tick;

      if (ev.kind === 'trackName') {
        const textBytes = TEXT_ENCODER.encode(ev.text || '');
        const lenVlq = encodeVlq(textBytes.length);
        trkBytes.push(0xff, 0x03);
        for (let i = 0; i < lenVlq.length; i++) trkBytes.push(lenVlq[i]);
        for (let i = 0; i < textBytes.length; i++) trkBytes.push(textBytes[i]);
      } else if (ev.kind === 'timeSig') {
        trkBytes.push(0xff, 0x58, 0x04, 0x04, 0x02, 0x18, 0x08);
      } else if (ev.kind === 'setTempo') {
        const t = ev.usPerQuarter;
        trkBytes.push(0xff, 0x51, 0x03, (t >>> 16) & 0xff, (t >>> 8) & 0xff, t & 0xff);
      } else if (ev.kind === 'endOfTrack') {
        trkBytes.push(0xff, 0x2f, 0x00);
      } else if (ev.kind === 'program') {
        trkBytes.push(0xc0 | (ev.channel & 0x0f), ev.program & 0x7f);
      } else if (ev.kind === 'noteOn') {
        trkBytes.push(0x90 | (ev.channel & 0x0f), ev.key & 0x7f, ev.velocity & 0x7f);
      } else if (ev.kind === 'noteOff') {
        trkBytes.push(0x80 | (ev.channel & 0x0f), ev.key & 0x7f, 0x40);
      } else {
        throw new Error(`Unsupported MidiEvent kind "${ev.kind}" in track ${tIdx} event ${eIdx}`);
      }
    }

    out.push(0x4d, 0x54, 0x72, 0x6b); // 'MTrk'
    pushUint32BE(out, trkBytes.length);
    for (let i = 0; i < trkBytes.length; i++) out.push(trkBytes[i]);
  }

  return Uint8Array.from(out);
}

function readUint16BE(bytes, offset) {
  return (bytes[offset] << 8) | bytes[offset + 1];
}

function readUint32BE(bytes, offset) {
  return (
    ((bytes[offset] << 24) >>> 0) +
    ((bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3])
  );
}

/**
 * Parse Standard MIDI File (SMF Format 1) bytes generated by Smf_Writer back into a MidiSong.
 */
export function parseSmf(inputBytes) {
  const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  if (bytes.length < 14) {
    throw new Error(`Truncated SMF header at offset 0 (length ${bytes.length})`);
  }

  // Validate MThd magic
  if (bytes[0] !== 0x4d || bytes[1] !== 0x54 || bytes[2] !== 0x68 || bytes[3] !== 0x64) {
    throw new Error(`Invalid header chunk ID at offset 0`);
  }

  const headerLen = readUint32BE(bytes, 4);
  if (headerLen !== 6) {
    throw new Error(`Invalid header length ${headerLen} at offset 4 (expected 6)`);
  }

  const format = readUint16BE(bytes, 8);
  if (format !== 1) {
    throw new Error(`Unsupported SMF format ${format} at offset 8 (expected 1)`);
  }

  const numTracks = readUint16BE(bytes, 10);
  const division = readUint16BE(bytes, 12);
  if ((division & 0x8000) !== 0) {
    throw new Error(`Unsupported SMPTE time division 0x${division.toString(16)} at offset 12`);
  }

  const tracks = [];
  let offset = 14;

  for (let t = 0; t < numTracks; t++) {
    if (offset + 8 > bytes.length) {
      throw new Error(`Truncated track header at offset ${offset}`);
    }
    if (
      bytes[offset] !== 0x4d ||
      bytes[offset + 1] !== 0x54 ||
      bytes[offset + 2] !== 0x72 ||
      bytes[offset + 3] !== 0x6b
    ) {
      throw new Error(`Invalid track chunk ID at offset ${offset}`);
    }

    const trkLen = readUint32BE(bytes, offset + 4);
    const trkStart = offset + 8;
    const trkEnd = trkStart + trkLen;
    if (trkEnd > bytes.length) {
      throw new Error(`Track length ${trkLen} exceeds remaining bytes at offset ${offset + 4}`);
    }

    const events = [];
    let pos = trkStart;
    let absTick = 0;

    while (pos < trkEnd) {
      const vlqRes = decodeVlq(bytes, pos);
      if (pos + vlqRes.bytesRead > trkEnd) {
        throw new Error(`Delta-time VLQ extends past track end at offset ${pos}`);
      }
      absTick += vlqRes.value;
      pos += vlqRes.bytesRead;

      if (pos >= trkEnd) {
        throw new Error(`Missing event status byte at offset ${pos}`);
      }

      const statusOffset = pos;
      const status = bytes[pos++];
      if ((status & 0x80) === 0) {
        throw new Error(`Unexpected running status byte 0x${status.toString(16)} at offset ${statusOffset}`);
      }

      if (status === 0xff) {
        if (pos >= trkEnd) {
          throw new Error(`Truncated meta event type at offset ${pos}`);
        }
        const metaTypeOffset = pos;
        const metaType = bytes[pos++];
        const lenRes = decodeVlq(bytes, pos);
        const metaLen = lenRes.value;
        pos += lenRes.bytesRead;
        if (pos + metaLen > trkEnd) {
          throw new Error(`Meta event payload exceeds track bounds at offset ${pos}`);
        }

        if (metaType === 0x03) {
          const text = TEXT_DECODER.decode(bytes.subarray(pos, pos + metaLen));
          events.push({ kind: 'trackName', tick: absTick, text });
        } else if (metaType === 0x58) {
          if (
            metaLen !== 4 ||
            bytes[pos] !== 0x04 ||
            bytes[pos + 1] !== 0x02 ||
            bytes[pos + 2] !== 0x18 ||
            bytes[pos + 3] !== 0x08
          ) {
            throw new Error(`Unsupported Time Signature meta event at offset ${metaTypeOffset}`);
          }
          events.push({ kind: 'timeSig', tick: absTick });
        } else if (metaType === 0x51) {
          if (metaLen !== 3) {
            throw new Error(`Invalid Set Tempo length ${metaLen} at offset ${metaTypeOffset}`);
          }
          const usPerQuarter = (bytes[pos] << 16) | (bytes[pos + 1] << 8) | bytes[pos + 2];
          events.push({ kind: 'setTempo', tick: absTick, usPerQuarter });
        } else if (metaType === 0x2f) {
          if (metaLen !== 0) {
            throw new Error(`Invalid End of Track length ${metaLen} at offset ${metaTypeOffset}`);
          }
          events.push({ kind: 'endOfTrack', tick: absTick });
        } else {
          throw new Error(`Unsupported meta event type 0x${metaType.toString(16)} at offset ${metaTypeOffset}`);
        }

        pos += metaLen;
      } else {
        const msgType = status & 0xf0;
        const channel = status & 0x0f;

        if (msgType === 0xc0) {
          if (pos >= trkEnd || (bytes[pos] & 0x80) !== 0) {
            throw new Error(`Invalid Program Change data byte at offset ${pos}`);
          }
          const program = bytes[pos++];
          events.push({ kind: 'program', tick: absTick, channel, program });
        } else if (msgType === 0x90) {
          if (pos + 2 > trkEnd || (bytes[pos] & 0x80) !== 0 || (bytes[pos + 1] & 0x80) !== 0) {
            throw new Error(`Invalid Note On data bytes at offset ${pos}`);
          }
          const key = bytes[pos++];
          const velocity = bytes[pos++];
          events.push({ kind: 'noteOn', tick: absTick, channel, key, velocity });
        } else if (msgType === 0x80) {
          if (pos + 2 > trkEnd || (bytes[pos] & 0x80) !== 0 || (bytes[pos + 1] & 0x80) !== 0) {
            throw new Error(`Invalid Note Off data bytes at offset ${pos}`);
          }
          const key = bytes[pos++];
          const releaseVel = bytes[pos++];
          if (releaseVel !== 0x40) {
            throw new Error(`Unsupported Note Off release velocity 0x${releaseVel.toString(16)} at offset ${pos - 1}`);
          }
          events.push({ kind: 'noteOff', tick: absTick, channel, key });
        } else {
          throw new Error(`Unsupported MIDI status byte 0x${status.toString(16)} at offset ${statusOffset}`);
        }
      }
    }

    tracks.push({ events });
    offset = trkEnd;
  }

  return { format, division, tracks };
}
