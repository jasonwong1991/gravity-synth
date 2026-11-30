# Design Document

## Overview

本设计为 GravitySynth_App 增加「MIDI 导出」。用户点击 `.action-bar` 中紧跟 `#btnRecord` 的新按钮 Midi_Toggle_Button 开始一段 Capture_Session，Midi_Recorder 记录演奏期间 `world.onTriggerNote` 传出的每个 Note_Trigger_Event；再次点击时，Midi_Song_Builder 把 Note_Record 列表与 Capture_Tempo 转换为 Midi_Song，Smf_Writer 序列化为标准 MIDI 文件（SMF，format 1）字节，App_Controller 以 `gravity-synth-<Date.now()>.mid` 下载。随写入器一起发布的 Smf_Parser 让测试可以对字节做往返校验。

核心设计决策：

- **纯逻辑与副作用分离**：所有 MIDI 逻辑（Midi_Recorder、Midi_Song_Builder、Smf_Writer、Smf_Parser、VLQ 编解码）作为纯函数放入新模块 `public/src/midi.js`，仅依赖传入参数与 ECMAScript 内置对象。Wall_Clock 以函数参数注入，不在模块内调用 `performance.now()`。DOM、Blob、`URL.createObjectURL`、`<a download>`、`showToast` 等副作用全部留在 `public/src/main.js`。这样 `midi.js` 可在 Node.js 18+ 直接 `import` 并用 `node:test` 测试，无需浏览器或打包工具。
- **时间以真实流逝时间为准**：`timeMs` 由注入的 Wall_Clock 读数减去 Capture_Session 起点得到，与 `world.settings.timeScale`（Bullet_Time）和 `isPlaying`（暂停）无关，使导出的节奏与用户实际听到的一致（需求 1.7）。
- **零依赖、手写 SMF**：不新增 npm 运行时依赖、不引入打包工具，VLQ 与 SMF 的写入/解析均手写。所有新增 HTML/JS 引用使用以 `./` 开头的相对路径，兼容 `.github/workflows/pages.yml` 把 `public/` 部署到 GitHub Pages 子路径。
- **可测试性优先**：由于 SMF 写入器/解析器与数据换算本质是解析/序列化与纯数值转换，适合属性测试（PBT）。本仓库未安装任何属性测试库，为保持零依赖，在测试文件内手写一个带种子的 PRNG（mulberry32）与生成器，自行循环迭代。

本设计满足需求 1–11 的全部验收标准。

## Architecture

### 模块与数据流

```mermaid
flowchart LR
  PW["Physics_World<br/>physics.js<br/>emitNoteTrigger → onTriggerNote"] -->|"Note_Trigger_Event<br/>{x,y,midi,instrument,velocity,pan,color}"| MC

  subgraph MAIN["App_Controller · main.js (副作用层)"]
    MC["world.onTriggerNote 回调<br/>（~line 774）"]
    BTN["#btnMidi 点击处理"]
    DL["Blob + URL.createObjectURL<br/>+ &lt;a download&gt; + showToast"]
  end

  subgraph MIDI["Midi_Module · public/src/midi.js (纯逻辑层)"]
    REC["Midi_Recorder<br/>createMidiRecorder()"]
    BUILD["Midi_Song_Builder<br/>buildMidiSong()"]
    WRITE["Smf_Writer<br/>writeSmf() + encodeVlq()"]
    PARSE["Smf_Parser<br/>parseSmf() + decodeVlq()"]
  end

  MC -->|"捕获态: recorder.record(ev, nowMs)"| REC
  MC -->|"audioUnlocked 时"| AE["Audio_Engine<br/>audio.triggerNote(ev)"]
  BTN -->|"start / stop"| REC
  REC -->|"stop(): Note_Record[] + captureTempo"| BUILD
  BUILD -->|"Midi_Song + {noteCount, skippedCount}"| WRITE
  WRITE -->|"Uint8Array"| DL
  WRITE -. "测试往返" .-> PARSE
```

### 分层职责

| 层 | 文件 | 职责 | 依赖 |
| --- | --- | --- | --- |
| 纯逻辑 | `public/src/midi.js`（Midi_Module，新增） | Midi_Recorder、Midi_Song_Builder、Smf_Writer、Smf_Parser、VLQ 编解码 | 仅参数 + ES 内置对象 |
| 副作用 | `public/src/main.js`（App_Controller，改动） | 连接 `#btnMidi`、注入 Wall_Clock、调用纯逻辑、Blob/下载、showToast、`applyLanguage` 刷新文案 | DOM、Midi_Module |
| 文案 | `public/src/i18n.js`（i18n_Dictionary，改动） | 新增 `btnMidi`/`btnMidiStop`/`btnMidiTitle` 顶层键与五条 toasts | 无 |
| 视图 | `public/index.html`（改动） | 在 `.action-bar` 中 `#btnRecord` 之后插入 `#btnMidi` | 无 |
| 测试 | `tests/midi.test.mjs`（新增） | `node:test` + `node:assert/strict` 覆盖性质与示例 | Midi_Module |

### 关键集成点（对照现有源码）

- **note 触发回调（`main.js` ~line 774）**：`world.onTriggerNote = (ev) => {...}` 现在只在 `audioUnlocked` 时调用 `audio.triggerNote(ev)`，并在 `world.floatingNotes.length < 28` 时推浮动音名。新增一行：当 Midi_Recorder 处于捕获态时，先调用 `midiRecorder.record(ev, nowMs())`，其中 `nowMs` 为注入的 Wall_Clock。音频与视觉路径保持不变（需求 1.8）。
- **按钮交互模式（`main.js` ~line 387–411 的 `#btnRecord`）**：`#btnMidi` 复用同一套模式——切换 `recording` class、用 `dict().btnMidi`/`dict().btnMidiStop` 设文案、用 `dict().toasts.*` 提示、用临时 `<a download>` + `URL.createObjectURL` 下载、5000ms 后 `URL.revokeObjectURL`。两按钮状态互不影响（需求 3.6）。
- **语言切换（`main.js` ~line 230 的 `applyLanguage`）**：在该处 `btnRecord.textContent` 赋值旁，按 Midi_Recorder 当前状态设置 `btnMidi.textContent`（捕获中 `btnMidiStop`，空闲 `btnMidi`）（需求 3.5）。
- **快捷键（`main.js` ~line 734 的 `keydown`）与 Bullet_Time（~line 758 将 `timeScale` 设为 0.25）**：不新增 MIDI 快捷键；仅 `#btnMidi` 的 click 作为起止入口（需求 3.7）。Bullet_Time 只改仿真速度，不改 Wall_Clock，故不影响 `timeMs`。
- **Stage_Mode（`main.js` ~line 461 `toggleStageMode`）**：Stage_Mode 下 `.hud-panel` 透明且 `pointer-events:none`，`#btnMidi` 随之隐藏且不可点击；已开始的 Capture_Session 继续，用户退出 Stage_Mode 后再结束（需求 3.8）。
- **鼓分段边界（`audio.js` `_playDrum`）**：`midi < 56` 底鼓、`56 ≤ midi < 68` 军鼓、`midi ≥ 68` 踩镲，与 Drum_Key_Table 完全一致。
- **包络时长（`audio.js`）**：crystal 1.45s、pluck 1.15s、synth 1.35s、kalimba 0.85s；底鼓 0.36s、军鼓 0.22s、踩镲 0.11s，对应 Note_Duration_Table（毫秒）。

## Components and Interfaces

所有 Midi_Module 函数为具名导出的纯函数。签名如下（以 JSDoc/TypeScript 风格标注类型，实际为原生 JS）。

### Midi_Recorder — `createMidiRecorder()`

一个最小状态机，持有「空闲」/「捕获中」两态与 Note_Record 列表。不读取 AudioEngine 或仿真时间，因此静音、未解锁、满声部都不影响记录（需求 1.5）。

```js
/**
 * @typedef {{ timeMs:number, midi:number, instrument:string, velocity:number }} NoteRecord
 * @typedef {{ x:number, y:number, midi:number, instrument:string, velocity:number, pan:number, color:string }} NoteTriggerEvent
 */

/**
 * @param {{ maxRecords?: number }} [opts]  // 默认 maxRecords = 20000（需求 1.9）
 * @returns {{
 *   isCapturing: () => boolean,
 *   getRecords: () => NoteRecord[],          // 返回副本
 *   getCaptureTempo: () => number | null,
 *   start: (captureTempo:number, startClockMs:number) => void,
 *   record: (ev:NoteTriggerEvent, nowClockMs:number) => { autoStopped:boolean },
 *   stop: () => { records:NoteRecord[], captureTempo:number }
 * }}
 */
export function createMidiRecorder(opts) { /* ... */ }
```

行为契约：

- `start(captureTempo, startClockMs)`：置为捕获态，记录 `captureTempo`（需求 1.2）与起点 `startClockMs`（需求 1.1），清空上一次的 Note_Record（需求 1.3）。
- `record(ev, nowClockMs)`：空闲态直接返回 `{autoStopped:false}` 且不改列表（需求 1.6）；捕获态追加 `{ timeMs: nowClockMs − startClockMs, midi: ev.midi, instrument: ev.instrument, velocity: ev.velocity }`（需求 1.4、1.7、1.11）。追加后若列表达到 `maxRecords`，自动置回空闲并返回 `{autoStopped:true}`（需求 1.9）。
- `stop()`：置回空闲态，返回当前 Note_Record 列表与 `captureTempo`（需求 2.1）。
- Capture_Tempo 在 `start` 后不被任何后续操作改写（需求 1.10）：Recorder 不监听 bpm/预设/画廊/灵感，App_Controller 也不在捕获中回写它。

App_Controller 侧对应：`#btnMidi` 点击时若空闲 → `midiRecorder.start(world.settings.bpm, nowMs())`、加 `recording` class、文案 `btnMidiStop`、提示 `midiStarted`（需求 3.3）；若捕获中 → 走结束导出流程。`world.onTriggerNote` 回调中若 `midiRecorder.isCapturing()` 为真，调用 `record(ev, nowMs())`，若返回 `autoStopped` 为真则触发「自动结束导出」并显示 `midiLimitReached`（需求 2.10、3.4）。

### Midi_Song_Builder — `buildMidiSong(records, captureTempo)`

把 Note_Record 列表与 Capture_Tempo 转换为 Midi_Song。

```js
/**
 * @param {NoteRecord[]} records
 * @param {number} captureTempo  // BPM；非有限或不在 40–300 抛错（需求 5.3）
 * @returns {{ song: MidiSong, noteCount:number, skippedCount:number }}
 */
export function buildMidiSong(records, captureTempo) { /* ... */ }
```

构建流程（纯函数，确定性）：

1. **校验 tempo**：`captureTempo` 非有限数或不在 `[40, 300]` → 抛 `Error`，信息含该值（需求 5.3）。计算 `T = Math.round(60000000 / captureTempo)`（微秒/四分音符，需求 5.2）。
2. **逐条规整 Note_Record**：对每条记录判定合法性（需求 6.5）——`timeMs` 有限且 ≥ 0、`midi` 有限、`Math.round(midi)` ∈ `[0,127]`（仅旋律音色需要；drum 用 Drum_Key_Table 另行取号）、`velocity` 有限。非法则 `skippedCount++` 并跳过。
3. **映射为内部音符**（需求 4.1–4.8）：
   - 识别音色：crystal/pluck/synth/kalimba/drum；其余按 crystal 回退（需求 4.8）。
   - 通道 = Channel_Table[音色]。
   - 音符号：drum → Drum_Key_Table 按原始 `midi` 分段取 36/38/42（需求 4.3）；其余 → `Math.round(midi)`（需求 4.4）。
   - 力度 = `Math.round(1 + (clamp(velocity,0.18,1.0) − 0.18) × 126 / 0.82)`（需求 4.5）。
   - 时长 ms = Note_Duration_Table：旋律按音色，drum 按所取音符号（36→360/38→220/42→110）（需求 4.6、4.7）。
   - 起始 tick = `Math.round(timeMs × 1000 × 480 / T)`（需求 5.4）；结束 tick = 同式作用于 `timeMs + 时长ms`；时长 tick = `Math.max(1, 结束tick − 起始tick)`（需求 5.5）。
4. **分轨**：为每种至少有一个有效音符的音色各建一条 Instrument_Track，固定顺序 crystal、pluck、synth、kalimba、drum（需求 7.3）。旋律轨在 tick 0 写 Program Change（Program_Table），drum 轨不写（需求 4.2）。
5. **合并与截断**（逐轨、逐「通道+音符号」处理）：
   - 同通道同音符号同起始 tick 的多条合并为一个音符，力度取大、时长 tick 取大（需求 6.3）。
   - 若新音符在同键前一音符结束前开始，把前一音符的结束 tick 截断到新音符起始 tick（需求 6.4），保证区间 `[on, off)` 不重叠（需求 6.8）。
6. **生成事件并排序**（见 Data Models 的事件排序键）：每轨按绝对 tick 升序、同 tick 固定次序（元事件/Program Change < Note Off < Note On；同类按音符号升序，再按原始顺序）（需求 6.1、6.2）。每轨末尾放 End of Track，其 tick 等于轨内最后一个其他事件 tick（需求 6.7）。
7. **Conductor_Track**：第一条轨道，tick 0 依次为 Track Name(`GravitySynth`)、Time Signature 4/4、Set Tempo(T)、End of Track（需求 7.2、5.2）。
8. 返回 `{ song, noteCount, skippedCount }`，`noteCount` = 写入的 Note On 数，`skippedCount` = 跳过数（需求 6.6）。

### Smf_Writer — `writeSmf(song)` 与 `encodeVlq(value)`

```js
/** @param {MidiSong} song @returns {Uint8Array} */
export function writeSmf(song) { /* ... */ }

/** @param {number} value  // 0..0x0FFFFFFF；越界/负/非整数抛错（需求 8.3） @returns {number[]} 字节数组 */
export function encodeVlq(value) { /* ... */ }
```

- 头块 14 字节：`MThd`、长度 6、format 1、轨道数、division 480，多字节大端（需求 7.1、5.1）。
- 每条轨道：`MTrk` + 4 字节大端长度（= 轨道数据字节数）+ 数据（需求 7.4）。
- 每个事件：VLQ delta-time（与同轨上一事件 tick 差）+ 事件字节（需求 7.5）。始终写完整状态字节，不使用 running status（需求 7.6）：Note On `0x9n key vel`、Note Off `0x8n key 0x40`、Program Change `0xCn program`，元事件 `FF type len ...`。
- 每轨以 End of Track `FF 2F 00` 结束（需求 7.7）。
- VLQ：每字节 7 位，高位组在前，除末字节外最高位置 1，最多 4 字节（需求 8.1、8.2）。

### Smf_Parser — `parseSmf(bytes)` 与 `decodeVlq(bytes, offset)`

作为产品代码随 Midi_Module 一起在 `public/src/` 导出（需求 9.1），供测试往返与未来复用。

```js
/** @param {Uint8Array} bytes @returns {MidiSong}  // 事件 tick 为绝对 tick（需求 9.2） */
export function parseSmf(bytes) { /* ... */ }

/** @param {Uint8Array} bytes @param {number} offset @returns {{ value:number, bytesRead:number }} （需求 8.4） */
export function decodeVlq(bytes, offset) { /* ... */ }
```

错误条件（均抛 `Error`，信息含出错字节偏移，需求 9.3）：块标识非 `MThd`/`MTrk`、块长度超出剩余字节、头块长度 ≠ 6、format ≠ 1、division 为 SMPTE 格式（最高位为 1）、VLQ 超过 4 字节仍未结束或被截断、遇到 Smf_Writer 不会写出的事件类型（含 running status，即首字节最高位为 0 的「数据字节」出现在状态位）。

## Data Models

### Note_Trigger_Event（来自 Physics_World，既有）

`{ x:number, y:number, midi:number, instrument:string, velocity:number, pan:number, color:string }`，其中 `velocity` 已被 `emitNoteTrigger` 归一化到 `[0.18, 1.0]`，不带时间戳。

### Note_Record（Midi_Recorder 产出）

`{ timeMs:number, midi:number, instrument:string, velocity:number }`，`timeMs` 为相对 Capture_Session 起点的毫秒数（Wall_Clock 差值）。

### Midi_Song（内存 MIDI 数据结构）

```js
/**
 * @typedef {Object} MidiSong
 * @property {1} format             // 固定 1
 * @property {480} division         // 固定 480（PPQ）
 * @property {MidiTrack[]} tracks   // tracks[0] 为 Conductor_Track
 */
/**
 * @typedef {Object} MidiTrack
 * @property {MidiEvent[]} events   // 带绝对 tick，已按排序键排序
 */
/**
 * @typedef {Object} MidiEvent  // 判别联合，kind 决定字段
 * kind:'trackName'   { tick, text:string }                       → FF 03 len <text>
 * kind:'timeSig'     { tick }                                    → FF 58 04 04 02 18 08
 * kind:'setTempo'    { tick, usPerQuarter:number }               → FF 51 03 <3 字节大端 T>
 * kind:'endOfTrack'  { tick }                                    → FF 2F 00
 * kind:'program'     { tick, channel:number, program:number }   → Cn program
 * kind:'noteOn'      { tick, channel, key:number, velocity:number, order:number } → 9n key vel
 * kind:'noteOff'     { tick, channel, key:number }              → 8n key 0x40
 */
```

**Valid_Midi_Song**（需求定义，属性测试的输入域）：format=1、division=480、tracks[0] 为 Conductor_Track、每轨事件 tick 为非负整数且不减、所有数据字节 ∈ `[0,127]`、每轨以 End of Track 结束。

### 固定映射表（常量，导出以便测试引用）

| 表 | 内容 |
| --- | --- |
| **Channel_Table** | crystal→0, pluck→1, synth→2, kalimba→3, drum→9 |
| **Program_Table** | crystal→8 (Celesta), pluck→46 (Orchestral Harp), synth→81 (Lead 2 saw), kalimba→108 (Kalimba)；drum 无 |
| **Drum_Key_Table** | `midi<56`→36 (Bass Drum 1), `56≤midi<68`→38 (Acoustic Snare), `midi≥68`→42 (Closed Hi-Hat) |
| **Note_Duration_Table** | crystal 1450ms, pluck 1150ms, synth 1350ms, kalimba 850ms；key36 360ms, key38 220ms, key42 110ms |

### 同 tick 事件排序键（需求 6.1、6.2）

对每轨事件按元组升序排序：`[tick, classRank, key, order]`，其中

- `classRank`：元事件/Program Change = 0，Note Off = 1，Note On = 2；
- `key`：Note On/Off 为音符号，其余为 -1（使元事件/PC 稳定居前）；
- `order`：Note_Record 的原始输入序号（稳定次序）。

### i18n_Dictionary 新增键（需求 10）

- 顶层：`btnMidi`、`btnMidiStop`、`btnMidiTitle`（en/zh 各一，均非空，保证 `tests/engine.test.mjs` ~line 157 顶层键集合一致断言通过）。
- `toasts`：`midiStarted`、`midiSaved`（接收 `noteCount` 的函数，返回含该数的非空字符串）、`midiEmpty`、`midiLimitReached`、`midiFailed`。

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

属性测试在 `tests/midi.test.mjs` 内用手写的带种子 mulberry32 PRNG 驱动，每条属性至少迭代 **100** 次；每次迭代使用的种子由迭代下标派生（`baseSeed + i`），断言失败时在断言消息中打印触发失败的 `seed` 与最小化前的输入，便于复现。

### Property 1: 记录一致性

*For any* 不超过 20,000 个 Note_Trigger_Event 的序列与任意单调不减的 Wall_Clock 读数序列，Capture_Session 结束后的 Note_Record 列表与捕获期间触发的事件一一对应、顺序相同，`midi`/`instrument`/`velocity` 完全相等，且每条 `timeMs` 等于对应 Wall_Clock 读数减去起点。

**Validates: Requirements 1.11**

### Property 2: 音符到 MIDI 的端到端一致性

*For any* 合法 Note_Record 列表（同通道、同音符号的发声区间互不重叠），经 Midi_Song_Builder 构建、Smf_Writer 写出、Smf_Parser 解析后得到的音符与按需求 4.1–4.8 映射后的 Note_Record 一一对应，通道、音符号、力度、起始 tick 与时长 tick 全部相等。

**Validates: Requirements 4.9**

### Property 3: 时间到 tick 的换算精度

*For any* `timeMs ≥ 0` 与 40–300 BPM 内的任意 Capture_Tempo，起始 tick 满足 `|起始tick × T / 480 − timeMs × 1000| ≤ T / 960`（允许 1e-6 微秒浮点误差），其中 `T = Math.round(60000000 / Capture_Tempo)`。

**Validates: Requirements 5.6**

### Property 4: 时间到 tick 的顺序保持

*For any* Note_Record 列表中的任意两条记录 i 与 j 及任意 40–300 BPM 内的 Capture_Tempo，若 `timeMs_i ≤ timeMs_j`，则起始 tick_i ≤ 起始 tick_j。

**Validates: Requirements 5.7**

### Property 5: Note On/Off 配对且同键区间不重叠

*For any* Note_Record 列表，Midi_Song_Builder 构建的每条轨道中，每个 Note On 都有一个同通道、同音符号、tick 更大的 Note Off 与之配对，且同通道、同音符号的任意两个音符区间 `[Note On tick, Note Off tick)` 互不重叠。

**Validates: Requirements 6.8**

### Property 6: 构建与写出的确定性

*For any* 相同的 Note_Record 列表与 Capture_Tempo，两次 `buildMidiSong` 并 `writeSmf` 得到逐字节相同的 SMF 字节。

**Validates: Requirements 6.9**

### Property 7: SMF 总长度等式

*For any* Valid_Midi_Song，`writeSmf` 输出的总字节数等于 `14 + Σ(8 + 各轨道的 MTrk 长度字段值)`。

**Validates: Requirements 7.8**

### Property 8: VLQ 编解码往返

*For any* 0 到 0x0FFFFFFF 之间的整数 n，`decodeVlq(encodeVlq(n))` 得到 n，且消耗的字节数等于 `encodeVlq(n)` 的长度。

**Validates: Requirements 8.5**

### Property 9: 解析往返（结构等价）

*For any* Valid_Midi_Song s，`parseSmf(writeSmf(s))` 与 s 等价：format、division、轨道数以及每条轨道的事件类型、通道、数据字节与绝对 tick 全部相等。

**Validates: Requirements 9.4**

### Property 10: 写出往返（字节等价）

*For any* 由 Smf_Writer 生成的字节 b，`writeSmf(parseSmf(b))` 与 b 逐字节相同。

**Validates: Requirements 9.5**

## Error Handling

| 场景 | 位置 | 处理 | 需求 |
| --- | --- | --- | --- |
| Capture_Tempo 非有限或不在 40–300 | Midi_Song_Builder | 抛 `Error`，信息含该 tempo 值 | 5.3 |
| Note_Record 字段非法（`timeMs` 非有限/<0、`midi` 非有限、`round(midi)`∉0–127、`velocity` 非有限） | Midi_Song_Builder | 跳过该条，`skippedCount++`，不计入 `noteCount` | 6.5、6.6 |
| VLQ 待编码值为负/非整数/>0x0FFFFFFF | Smf_Writer `encodeVlq` | 抛 `Error` | 8.3 |
| SMF 字节非法（块标识/块长/头长≠6/format≠1/SMPTE division/VLQ 越界或截断/非法事件含 running status） | Smf_Parser | 抛 `Error`，信息含出错字节偏移 | 9.3 |
| Capture_Session 结束时 Note_Record 数为 0 | App_Controller | 跳过构建与下载，显示 `midiEmpty`，按钮回空闲 | 2.8 |
| Midi_Song_Builder 或 Smf_Writer 抛错 | App_Controller | `try/catch` 捕获，显示 `midiFailed`，按钮回空闲，Physics_World 与 Audio_Engine 继续运行 | 2.9 |
| Note_Record 达到 20,000 上限 | Midi_Recorder → App_Controller | Recorder 自动结束并返回 `autoStopped`，App_Controller 执行导出并显示 `midiLimitReached` | 1.9、2.10 |

设计原则：纯逻辑层（Midi_Module）通过抛错把非法输入信号化（Error Conditions 模式），副作用层（App_Controller）负责捕获、提示并保证应用其余部分（物理、音频、UI）不受影响地继续运行。

## Testing Strategy

### 采用属性测试的理由与范围

Midi_Module 是纯函数集合：Midi_Recorder 为可注入时钟的状态机，Midi_Song_Builder/Smf_Writer/Smf_Parser 是数据换算与解析/序列化。这类代码有清晰的输入/输出与大量「for all」不变量（往返、单调、长度等式、配对不重叠），且输入域大（任意记录序列、任意整数、任意 tempo），运行成本低（纯内存），因此适合属性测试。相比之下：

- 需求 2、3 的下载/按钮/Stage_Mode 依赖 DOM 与 Blob，行为不随输入大范围变化 → 用浏览器冒烟测试，不写属性测试；其纯逻辑产物（`noteCount`/`skippedCount`/字节）由 Midi_Module 的属性与示例覆盖。
- 需求 9.1、11.1–11.5 是结构/部署约束 → 由「测试能在 Node 直接 `import ../public/src/midi.js` 并通过 `npm test`」间接证明。

### 零依赖属性测试基础设施

本仓库未安装 fast-check 等属性测试库。为保持零运行时依赖与零 devDependency，在 `tests/midi.test.mjs`（或 `tests/` 内的小助手）中手写：

- **mulberry32 种子 PRNG**：`function mulberry32(seed){ return function(){ let t=(seed+=0x6D2B79F5); t=Math.imul(t^(t>>>15),t|1); t^=t+Math.imul(t^(t>>>7),t|61); return ((t^(t>>>14))>>>0)/4294967296; }; }`
- **生成器助手**：`randInt(rng,lo,hi)`、`randInstrument(rng)`（含 crystal/pluck/synth/kalimba/drum 与偶发未知音色）、`randVelocity(rng)`（覆盖 0.18/1.0 端点）、`randNoteRecords(rng,n)`、`randMonotonicClock(rng,n)`（单调不减毫秒序列）、`randValidMidiSong(rng)`（经 `buildMidiSong` 产出以保证 Valid_Midi_Song）、`randNoOverlapRecords(rng)`（控制同音色同音高间隔 > 其时长，满足 4.9 输入域）。
- **迭代与复现**：每条属性 `for (let i=0;i<100;i++)` 迭代，种子 `seed = BASE_SEED + i`；断言消息包含 `seed` 与输入摘要，失败即可定位复现（手写最小化可选：失败时按半分法缩短记录列表后重试并打印）。

### 属性测试 → 需求映射

| 属性 | 需求 | 生成器要点 |
| --- | --- | --- |
| P1 记录一致性 | 1.11 | 随机事件序列（随机 midi/instrument/velocity）+ 单调不减时钟；start→record*→stop 后逐条比对 |
| P2 端到端映射一致性 | 4.9 | `randNoOverlapRecords`；build→write→parse 后按 4.1–4.8 映射逐音符比对通道/音符号/力度/起始与时长 tick |
| P3 换算精度 | 5.6 | 随机 `timeMs≥0` + 随机 40–300 tempo；断言半 tick 不等式 |
| P4 顺序保持 | 5.7 | 随机 timeMs 列表 + 随机 tempo；断言 tick 排序与 timeMs 排序一致 |
| P5 配对不重叠 | 6.8 | 任意记录列表（含重叠/重复/乱序）；逐轨用配对算法验证 |
| P6 确定性 | 6.9 | 随机记录+tempo；两次 build+write 字节全等 |
| P7 长度等式 | 7.8 | `randValidMidiSong`；断言总长 = 14+Σ(8+MTrk 长度) |
| P8 VLQ 往返 | 8.5 | 随机 n∈[0,0x0FFFFFFF]（含 1/2/3/4 字节边界）；encode→decode 值与字节数 |
| P9 解析往返 | 9.4 | `randValidMidiSong`；parse(write(s)) 结构等价 |
| P10 写出往返 | 9.5 | 随机记录→write 得 b；write(parse(b)) 逐字节等于 b |

### 示例/边界/错误用例（node:test + node:assert/strict）

- **VLQ 固定样例（8.2）**：`0→00`、`0x40→40`、`0x7F→7F`、`0x80→81 00`、`0x2000→C0 00`、`0x3FFF→FF 7F`、`0x4000→81 80 00`、`0x0FFFFFFF→FF FF FF 7F`。
- **头块字节（7.1）**：断言前 14 字节精确等于 `MThd`+`00 00 00 06`+`00 01`+轨数+`01 E0`（480）。
- **Conductor_Track 字节（7.2、5.2）**：Track Name `FF 03 0C GravitySynth`、Time Signature `FF 58 04 04 02 18 08`、Set Tempo `FF 51 03 <T>`、EOT `FF 2F 00`；对给定 bpm 断言 T=round(60000000/bpm) 且唯一。
- **鼓键边界（4.3）**：midi 55→36、56→38、67→38、68→42。
- **力度端点（4.5）**：0.18→1、1.0→127、0.1(clamp)→1、1.5(clamp)→127，中间值四舍五入抽样。
- **时长（4.6、4.7）**：各音色与各鼓键的 ms 经换算后的时长 tick 示例。
- **回退（4.8）**：`instrument:'bogus'` → crystal 通道/音色号/时长。
- **tempo 校验（5.3）**：`NaN`/`Infinity`/39/301 抛错且信息含值；40、300 不抛错。
- **合并/截断（6.3、6.4）**：等键同起始→合并取大；等键重叠→前音符 Note Off 移到后音符起始 tick。
- **跳过与计数（6.5、6.6）**：各类非法记录混入合法记录，断言 `skippedCount`/`noteCount`。
- **轨顺序与轨数（7.3）**：含多音色记录 → 轨顺序 crystal,pluck,synth,kalimba,drum，头块轨数=1+Instrument_Track 数。
- **Note Off 字节与无 running status（7.6）**：断言 Note Off 为 `8n key 0x40`，每事件都带状态字节。
- **解析错误（9.3）**：篡改块标识、块长越界、头长≠6、format=0、SMPTE division、超长/截断 VLQ、running status，各断言抛错且信息含偏移。
- **i18n（10.1–10.5）**：断言 en/zh 的 `btnMidi`/`btnMidiStop`/`btnMidiTitle` 非空；`midiSaved(n)` 对非负整数返回非空字符串；`assert.deepEqual(Object.keys(en.toasts).sort(), Object.keys(zh.toasts).sort())`；并保持现有 `tests/engine.test.mjs` ~line 157 顶层键一致断言通过。

### 运行方式

所有 MIDI 测试放入 `tests/midi.test.mjs`，`npm test`（`node --test tests/*.test.mjs`）与现有 `tests/engine.test.mjs` 一同运行通过（需求 11.5）。单元测试聚焦固定样例、边界与错误条件；属性测试聚焦全域不变量——两者互补，共同覆盖需求 1.11、4.9、5.6、5.7、6.8、6.9、7.8、8.5、9.4、9.5 及其余可测验收标准。
