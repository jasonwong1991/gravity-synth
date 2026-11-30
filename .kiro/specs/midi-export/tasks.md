# Implementation Plan: MIDI 导出

## Overview

按三段顺序实现：先完成项目基础设施（任务 1：始终注入的项目约束 steering 文件，以及保存 `public/src/*.js` 后自动运行引擎测试的 Agent Hook）；再完成全部实现（任务 2–9）：在新文件 `public/src/midi.js`（Midi_Module）中依次写常量表、VLQ、Midi_Recorder、Midi_Song_Builder、Smf_Writer、Smf_Parser，然后改动 `public/src/i18n.js`、`public/index.html` 与 `public/src/main.js` 完成 DOM 接线；最后集中编写测试（任务 10–15）：在 `tests/midi.test.mjs` 中用 `node:test` + `node:assert/strict` 与手写的 mulberry32 种子 PRNG 覆盖属性 P1–P10 与全部示例/边界/错误用例。实现阶段的检查点只能运行现有的 `tests/engine.test.mjs`，并检查 `midi.js` 能在 Node 中加载；MIDI 逻辑的正确性由测试阶段验证。实现语言为原生 JavaScript（ES Modules），不新增任何 npm 依赖，所有新增引用使用 `./` 开头的相对路径。

## Tasks

- [x] 1. 项目基础设施
  - [x] 1.1 创建项目约束 steering 文件 `.kiro/steering/project-constraints.md`
    - 文件以 front matter 开头：第一行 `---`，第二行 `inclusion: always`，第三行 `---`，使该文件自动注入后续每个任务的上下文
    - 正文使用简体中文，写成简短、可检查的规则，包含以下五条：
      - 零依赖原生 ES Modules：不新增任何 npm `dependencies` 或 `devDependencies`，不引入打包或转译工具；浏览器直接加载 `public/` 下的文件；模块之间用 `./x.js` 形式的相对路径互相导入
      - 中英文案同步：每个新增或修改的 UI 文案都要同时加入 `public/src/i18n.js` 的 `TRANSLATIONS.en` 与 `TRANSLATIONS.zh`（包括嵌套的 `toasts`）；`tests/engine.test.mjs` 断言 en 与 zh 的顶层键一致
      - 相对路径：`.github/workflows/pages.yml` 把 `public/` 部署到 GitHub Pages 子路径，因此 HTML、JS、CSS 中一律使用 `./` 开头的路径，不使用以 `/` 开头的绝对路径
      - 测试约定：测试使用 `node:test` 与 `node:assert/strict`，通过 `npm test`（`node --test tests/*.test.mjs`）运行；属性测试使用手写的带种子 PRNG，不使用 fast-check
      - 纯逻辑模块（`harmony.js`、`physics.js`、`serializer.js`、`midi.js`）不访问 DOM，保证可以在 Node 中直接导入
    - _Requirements: 10.1, 10.2, 11.1, 11.2, 11.3, 11.4, 11.5_

  - [x] 1.2 创建 Agent Hook 文件 `.kiro/hooks/engine-tests-on-save.json`
    - 使用当前的 Kiro v1 hook 格式（顶层 `version: "v1"` 与 `hooks` 数组，每个 hook 含 `trigger`、`matcher`、`action`），不要使用旧版 `.kiro.hook` 的 `when`/`then` 格式
    - 文件内容与下面完全一致：
      ```
      {
        "version": "v1",
        "hooks": [
          {
            "name": "engine-tests-on-save",
            "description": "保存 public/src/*.js 后运行引擎测试，失败时把输出交给 agent 修复",
            "trigger": "PostFileSave",
            "matcher": "public/src/[^/]+\\.js$",
            "action": {
              "type": "command",
              "command": "node --test --test-reporter=spec tests/engine.test.mjs 1>&2 && echo 'engine tests passed' || { echo '[engine-tests-on-save] tests/engine.test.mjs 失败：请根据上面的失败用例修复 public/src 中的代码后再继续。' >&2; exit 1; }"
            },
            "timeout": 120
          }
        ]
      }
      ```
    - 设计理由：按 Kiro 文档，command 类 hook 以非 0 退出码结束时，其 stderr 会连同错误提示一起发送给 agent；而 `node --test` 把 spec 报告写到 stdout，所以命令用 `1>&2` 把 stdout 重定向到 stderr，使失败用例出现在 agent 收到的输出里；失败分支再追加一条修复指引并以 `exit 1` 结束
    - Kiro 在会话开始时加载 hook，因此该 hook 从下一个会话起对保存 `public/src/` 下的 `.js` 文件生效
    - 验证：在仓库根目录手动运行 `command` 字段中的命令，确认在当前代码上退出码为 0 并输出 `engine tests passed`
    - _Requirements: 11.5_

- [x] 2. 实现 Midi_Module 常量、VLQ 编解码与 Midi_Recorder
  - [x] 2.1 创建 `public/src/midi.js` 并导出固定映射表与常量
    - 新建原生 ES Module 文件，只使用 ECMAScript 内置对象，不引用 DOM、`performance`、`window` 或任何其他模块
    - 导出 `PPQ = 480`、`MAX_RECORDS = 20000`、`INSTRUMENT_ORDER = ['crystal','pluck','synth','kalimba','drum']`
    - 导出 `CHANNEL_TABLE`（crystal→0、pluck→1、synth→2、kalimba→3、drum→9）与 `PROGRAM_TABLE`（crystal→8、pluck→46、synth→81、kalimba→108，drum 无条目）
    - 导出 `MELODIC_DURATION_MS`（crystal 1450、pluck 1150、synth 1350、kalimba 850）与 `DRUM_DURATION_MS`（36→360、38→220、42→110）
    - 导出 `resolveInstrument(name)`：属于五种音色时原样返回，否则返回 `'crystal'`
    - 导出 `drumKeyFor(midi)`：`midi < 56`→36，`56 ≤ midi < 68`→38，`midi ≥ 68`→42（作用于原始 `midi`，不先取整）
    - _Requirements: 4.1, 4.2, 4.3, 4.6, 4.7, 4.8, 5.1, 11.1, 11.2, 11.3_

  - [x] 2.2 在 `public/src/midi.js` 中实现 `encodeVlq(value)` 与 `decodeVlq(bytes, offset)`
    - `encodeVlq`：对 0 到 0x0FFFFFFF 的整数输出字节数组，每字节 7 位数据、高位组在前、除末字节外最高位为 1、最多 4 字节；值为负、非整数、非有限或大于 0x0FFFFFFF 时抛 `Error`
    - `decodeVlq`：从 `offset` 读取并返回 `{ value, bytesRead }`；读满 4 字节仍未结束，或在结束前到达 `bytes` 末尾时抛 `Error`，错误信息包含出错字节偏移
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 9.3_

  - [x] 2.3 在 `public/src/midi.js` 中实现 `createMidiRecorder({ maxRecords = MAX_RECORDS } = {})`
    - 返回 `isCapturing()`、`getRecords()`（返回副本）、`getCaptureTempo()`、`start(captureTempo, startClockMs)`、`record(ev, nowClockMs)`、`stop()`
    - `start`：进入捕获态，保存 `captureTempo` 与 `startClockMs`，清空上一次的 Note_Record；捕获期间不提供任何改写 Capture_Tempo 的入口
    - `record`：空闲态直接返回 `{ autoStopped: false }` 且不改列表；捕获态追加 `{ timeMs: nowClockMs − startClockMs, midi, instrument, velocity }`（字段原样复制，不读取 `timeScale`、`isPlaying` 或任何音频状态）；追加后数量达到 `maxRecords` 时自动回到空闲态并返回 `{ autoStopped: true }`
    - `stop`：回到空闲态并返回 `{ records, captureTempo }`；在自动结束后调用仍返回本次 Capture_Session 的记录，供 App_Controller 导出
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.9, 1.10, 2.1_

- [x] 3. 实现 Midi_Song_Builder
  - [x] 3.1 在 `public/src/midi.js` 中实现 tempo 校验、记录合法性判定与单音符映射助手
    - 导出 `tempoToUsPerQuarter(captureTempo)`：非有限数或不在 [40, 300] 时抛 `Error`，错误信息包含该值；否则返回 `Math.round(60000000 / captureTempo)`
    - 导出 `msToTick(timeMs, usPerQuarter)`：返回 `Math.round(timeMs × 1000 × 480 / usPerQuarter)`；`buildMidiSong` 必须使用同一函数换算起始与结束 tick
    - 导出 `velocityToMidi(velocity)`：先限制到 [0.18, 1.0]，再计算 `Math.round(1 + (v − 0.18) × 126 / 0.82)`
    - 导出 `isValidNoteRecord(rec)`：`timeMs` 有限且 ≥ 0、`midi` 有限、`Math.round(midi)` ∈ [0, 127]、`velocity` 有限时为真；对包括 drum 在内的所有音色执行同一判定（以需求 6.5 为准）
    - 导出 `mapNoteRecord(rec, usPerQuarter)`：经 `resolveInstrument` 得到音色，返回 `{ instrument, channel, key, velocity, startTick, durationTick }`；drum 的 `key` 取 `drumKeyFor(midi)`，其余取 `Math.round(midi)`；时长 ms 按 `MELODIC_DURATION_MS` 或 `DRUM_DURATION_MS[key]`；`durationTick = Math.max(1, msToTick(timeMs + durMs) − startTick)`
    - _Requirements: 4.1, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 5.2, 5.3, 5.4, 5.5, 6.5_

  - [x] 3.2 在 `public/src/midi.js` 中实现 `buildMidiSong(records, captureTempo)`
    - 先调用 `tempoToUsPerQuarter` 校验 tempo；逐条以 `isValidNoteRecord` 过滤，非法记录计入 `skippedCount`；合法记录以 `mapNoteRecord` 映射并保留原始序号 `order`
    - 按 `resolveInstrument` 结果分组，仅为至少有一个有效音符的音色建 Instrument_Track，顺序固定为 crystal、pluck、synth、kalimba、drum（未知音色归入 crystal 轨）；旋律轨在 tick 0 写 `{ kind: 'program', channel, program }`，drum 轨不写
    - 在每轨内按「通道 + 音符号」处理：同起始 tick 的音符合并为一个（力度取大、时长 tick 取大、`order` 取小）；若前一音符的结束 tick 大于下一音符的起始 tick，把前一音符的结束 tick 截断为下一音符的起始 tick
    - 为每个音符生成 `noteOn`（带 `order`）与 `noteOff` 事件，按排序键 `[tick, classRank, key, order]` 升序排序（元事件与 Program Change 为 0、Note Off 为 1、Note On 为 2；非音符事件 key 为 -1）；排序后在轨末追加 `endOfTrack`，其 tick 等于轨内最后一个其他事件的 tick
    - 构建 Conductor_Track 作为 `tracks[0]`：tick 0 依次为 `trackName('GravitySynth')`、`timeSig`、`setTempo(T)`、`endOfTrack`
    - 返回 `{ song: { format: 1, division: 480, tracks }, noteCount, skippedCount }`，`noteCount` 为合并后写入的 Note On 数
    - _Requirements: 2.2, 4.2, 5.2, 6.1, 6.2, 6.3, 6.4, 6.6, 6.7, 7.2, 7.3_

- [x] 4. Checkpoint - 确保现有测试通过且 `midi.js` 可在 Node 中加载
  - 运行 `npm test`（即 `node --test tests/*.test.mjs`），确保现有 `tests/engine.test.mjs` 全部通过；此时尚无 `tests/midi.test.mjs`，MIDI 逻辑的测试在任务 10–14 中编写
  - 在仓库根目录运行 `node --input-type=module -e "import './public/src/midi.js'"`，确认退出码为 0，即 `midi.js` 不访问 DOM、可在 Node 中直接加载
  - 确保所有测试通过，如有疑问请询问用户。

- [x] 5. 实现 Smf_Writer 与 Smf_Parser
  - [x] 5.1 在 `public/src/midi.js` 中实现 `writeSmf(song)`
    - 写 14 字节头块：`MThd`、长度 6、format 1、轨道数、division 480，多字节整数为大端序
    - 每条轨道写 `MTrk` + 4 字节大端长度（等于轨道数据字节数）+ 轨道数据；按事件数组顺序写出，不重新排序
    - 每个事件先写 `encodeVlq(tick − 上一事件 tick)`（delta 为负时由 `encodeVlq` 抛错），再写事件字节：`trackName` → `FF 03 len 文本`，`timeSig` → `FF 58 04 04 02 18 08`，`setTempo` → `FF 51 03` + 3 字节大端 T，`endOfTrack` → `FF 2F 00`，`program` → `Cn program`，`noteOn` → `9n key vel`，`noteOff` → `8n key 40`
    - 每个通道事件都写完整状态字节，不使用 running status；返回 `Uint8Array`
    - _Requirements: 2.3, 5.1, 7.1, 7.2, 7.4, 7.5, 7.6, 7.7_

  - [x] 5.2 在 `public/src/midi.js` 中实现并导出 `parseSmf(bytes)`
    - 解析头块（校验 `MThd`、长度 6、format 1、division 最高位为 0），再按轨道数逐个解析 `MTrk` 块，校验块长度不超出剩余字节
    - 用 `decodeVlq` 读 delta-time 并累加为绝对 tick；把事件还原为与 Midi_Song 相同的 `kind` 结构（`trackName`、`timeSig`、`setTempo`、`endOfTrack`、`program`、`noteOn`、`noteOff`），使其输出可直接再交给 `writeSmf`
    - 以下情况抛 `Error` 且信息包含出错字节偏移：块标识错误、块长度越界、头块长度不是 6、format 不是 1、SMPTE division、VLQ 超长或截断、首字节最高位为 0（running status）、Smf_Writer 不会写出的状态字节或元事件类型、元事件长度与 Smf_Writer 写法不符（例如非 4/4 的 Time Signature）
    - 返回 `{ format, division, tracks }`
    - _Requirements: 9.1, 9.2, 9.3_

- [x] 6. Checkpoint - 确保 Midi_Module 实现完成后现有测试通过
  - 运行 `npm test`（即 `node --test tests/*.test.mjs`），确保现有 `tests/engine.test.mjs` 全部通过
  - 在仓库根目录运行 `node --input-type=module -e "import './public/src/midi.js'"`，确认退出码为 0
  - 确保所有测试通过，如有疑问请询问用户。

- [x] 7. 新增双语文案与按钮标记
  - [x] 7.1 在 `public/src/i18n.js` 的 `TRANSLATIONS.en` 与 `TRANSLATIONS.zh` 中新增 MIDI 文案
    - 顶层键：`btnMidi`（空闲文案，例如 `'♪ MIDI'`）、`btnMidiStop`（捕获中文案，例如 `'■ MIDI'`）、`btnMidiTitle`（悬停提示，说明会记录音符并导出 `.mid`），en 与 zh 各一份，均为非空字符串
    - `toasts` 中新增 `midiStarted`、`midiSaved`（形如 `(n) => \`...${n}...\`` 的函数）、`midiEmpty`、`midiLimitReached`（提及 20,000 条上限）、`midiFailed`，en 与 zh 键集合保持一致
    - 在同一次编辑中同时写入 en 与 zh，避免保存时任务 1.2 的 hook 因顶层键不一致而报错
    - _Requirements: 10.1, 10.2, 10.3_

  - [x] 7.2 在 `public/index.html` 的 `.action-bar` 中紧跟 `#btnRecord` 插入 Midi_Toggle_Button
    - 标记为 `<button id="btnMidi" class="btn btn-ghost" type="button" data-i18n="btnMidi" data-i18n-title="btnMidiTitle" title="...">`，英文默认文本与 `title` 与 `en` 文案一致，写法与相邻的 `#btnRecord` 相同
    - 不新增任何脚本或样式引用；页面继续只通过 `./src/main.js` 等 `./` 相对路径加载资源，`recording` 样式复用现有 `.btn.recording` 规则
    - _Requirements: 3.1, 11.4_

- [x] 8. 在 `public/src/main.js` 中接线 MIDI 导出
  - [x] 8.1 导入 Midi_Module、创建 Midi_Recorder 并在 `applyLanguage` 中刷新按钮文案
    - 在现有 import 区新增 `import { createMidiRecorder, buildMidiSong, writeSmf } from './midi.js';`（相对路径）
    - 新增 `const btnMidi = document.getElementById('btnMidi');`、`const midiRecorder = createMidiRecorder();` 与 Wall_Clock 注入函数 `const nowMs = () => performance.now();`
    - 在 `applyLanguage`（约第 230 行 `btnRecord.textContent` 赋值之后）加入 `btnMidi.textContent = midiRecorder.isCapturing() ? d.btnMidiStop : d.btnMidi;`
    - _Requirements: 3.2, 3.5, 10.4, 11.1, 11.3, 11.4_

  - [x] 8.2 实现结束捕获与下载函数 `finishMidiCapture({ autoStopped = false } = {})`
    - 调用 `midiRecorder.stop()` 取得 `{ records, captureTempo }`；无论结果如何都移除 `btnMidi` 的 `recording` class，并把文案恢复为 `dict().btnMidi`
    - 记录数为 0 时跳过构建与下载，显示 `dict().toasts.midiEmpty`
    - 否则在 `try` 中调用 `buildMidiSong(records, captureTempo)` 与 `writeSmf(song)`，用字节创建 `new Blob([bytes], { type: 'audio/midi' })`，经 `URL.createObjectURL` 得到 URL，创建临时 `<a>`，设置 `download = \`gravity-synth-${Date.now()}.mid\`` 后调用 `click()`，并 `setTimeout(() => URL.revokeObjectURL(url), 5000)`；随后显示 `dict().toasts.midiSaved(noteCount)`
    - `autoStopped` 为真时，把 `midiLimitReached` 与 `midiSaved(noteCount)` 拼成一条提示显示，避免 `showToast` 连续调用时前一条被覆盖
    - `catch` 中显示 `dict().toasts.midiFailed`，不重新抛出，使 Physics_World 与 Audio_Engine 继续运行
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 3.4, 10.4_

  - [x] 8.3 在 `initUI` 中为 `#btnMidi` 注册 click 处理函数
    - 空闲时调用 `midiRecorder.start(world.settings.bpm, nowMs())`，给按钮加 `recording` class，文案设为 `dict().btnMidiStop`，显示 `dict().toasts.midiStarted`
    - 捕获中时调用 `finishMidiCapture()`
    - 处理函数不读写 `audio.isRecording` 或 `btnRecord`，使两个按钮相互独立；不修改 `keydown` 快捷键映射、`toggleStageMode`、BPM 滑块、预设、画廊与随机灵感的处理函数，因此 Stage_Mode 与这些操作都不会结束捕获或改写 Capture_Tempo
    - _Requirements: 1.1, 1.2, 1.3, 1.10, 3.3, 3.6, 3.7, 3.8, 10.4_

  - [x] 8.4 在 `world.onTriggerNote` 回调（约第 774 行）中记录 Note_Trigger_Event
    - 在回调开头加入：若 `midiRecorder.isCapturing()`，调用 `const { autoStopped } = midiRecorder.record(ev, nowMs());`
    - 保持其后现有逻辑不变：仅在 `audioUnlocked` 时调用 `audio.triggerNote(ev)`，`world.floatingNotes.length < 28` 时推入浮动音名
    - 现有音频与视觉逻辑执行完后，若 `autoStopped` 为真则调用 `finishMidiCapture({ autoStopped: true })`
    - _Requirements: 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 2.10, 3.4, 3.8_

- [x] 9. Checkpoint - 确保全部实现完成后现有测试通过
  - 运行 `npm test`（即 `node --test tests/*.test.mjs`），确保现有 `tests/engine.test.mjs` 全部通过；其中的 en/zh 顶层键一致断言此时也覆盖了任务 7.1 新增的 `btnMidi`、`btnMidiStop`、`btnMidiTitle`
  - 确保所有测试通过，如有疑问请询问用户。

- [x] 10. 搭建测试基础设施并测试 VLQ 与 Midi_Recorder
  - [x] 10.1 创建 `tests/midi.test.mjs` 与手写属性测试基础设施
    - 以 `import ... from '../public/src/midi.js'` 导入 Midi_Module，使用 `node:test` 与 `node:assert/strict`，不新增 devDependency
    - 实现 `mulberry32(seed)` 种子 PRNG，以及 `randInt(rng, lo, hi)`、`randFloat(rng, lo, hi)`、`pick(rng, arr)`、`randInstrument(rng)`（五种音色加偶发未知音色如 `'bogus'`）、`randVelocity(rng)`（以一定概率取 0.18 与 1.0 端点）、`randMonotonicClock(rng, n, start)`（单调不减毫秒序列，含相等读数）
    - 实现 `forAll(name, iterations, baseSeed, fn)` 助手：默认迭代 100 次，第 i 次种子为 `baseSeed + i`；断言失败时在错误消息中带上 `seed` 与输入摘要以便复现
    - _Requirements: 11.5_

  - [x] 10.2 编写 VLQ 往返属性测试
    - **Property 8: VLQ 编解码往返**
    - 随机 n ∈ [0, 0x0FFFFFFF]，并按比例覆盖 1/2/3/4 字节边界（0x7F、0x80、0x3FFF、0x4000、0x1FFFFF、0x200000、0x0FFFFFFF）；断言 `decodeVlq(Uint8Array.from(encodeVlq(n)), 0)` 的 `value === n` 且 `bytesRead === encodeVlq(n).length`
    - **Validates: Requirements 8.5**

  - [x] 10.3 编写 VLQ 固定样例与错误单元测试
    - 固定样例：0→`00`、0x40→`40`、0x7F→`7F`、0x80→`81 00`、0x2000→`C0 00`、0x3FFF→`FF 7F`、0x4000→`81 80 00`、0x0FFFFFFF→`FF FF FF 7F`
    - `encodeVlq` 对 -1、1.5、`NaN`、0x10000000 抛错
    - `decodeVlq` 对 `FF FF FF FF 7F`（超过 4 字节）与 `81`（被截断）抛错，且错误信息包含字节偏移
    - _Requirements: 8.2, 8.3, 8.4, 9.3_

  - [x] 10.4 编写记录一致性属性测试
    - **Property 1: 记录一致性**
    - 生成长度 0–2000 的随机 Note_Trigger_Event 序列（随机 `x/y/midi/instrument/velocity/pan/color`）与 `randMonotonicClock` 读数；`start(bpm, t0)` → 逐条 `record(ev, t_i)` → `stop()`；断言记录与事件一一对应、顺序相同，`midi`/`instrument`/`velocity` 严格相等，`timeMs === t_i − t0`，且记录不含 `pan`/`color`/`x`/`y`
    - **Validates: Requirements 1.11**

  - [x] 10.5 编写 Midi_Recorder 单元测试
    - 空闲态 `record` 不改变列表；第二次 `start` 清空上一次记录；`getRecords()` 返回的数组被修改后不影响内部状态；`getCaptureTempo()` 在捕获期间保持 `start` 时的值
    - 以 `maxRecords: 5` 验证第 5 条后 `autoStopped === true`、`isCapturing() === false`、之后的 `record` 不再追加、`stop()` 仍返回 5 条；另验证默认上限为 20,000 条
    - _Requirements: 1.3, 1.6, 1.9, 1.10_

- [x] 11. 测试 Midi_Song_Builder
  - [x] 11.1 编写时间到 tick 换算精度属性测试
    - **Property 3: 时间到 tick 的换算精度**
    - 随机 `timeMs`（含 0、小数与最长约 2 小时的大值）与 [40, 300] 内的随机 Capture_Tempo；令 `T = tempoToUsPerQuarter(bpm)`，断言 `Math.abs(msToTick(timeMs, T) × T / 480 − timeMs × 1000) ≤ T / 960 + 1e-6`
    - **Validates: Requirements 5.6**

  - [x] 11.2 编写时间到 tick 顺序保持属性测试
    - **Property 4: 时间到 tick 的顺序保持**
    - 随机生成一组 `timeMs`（含相等值）与随机 Capture_Tempo，对所有满足 `timeMs_i ≤ timeMs_j` 的记录对断言 `msToTick(timeMs_i, T) ≤ msToTick(timeMs_j, T)`
    - **Validates: Requirements 5.7**

  - [x] 11.3 编写 Note On/Off 配对与不重叠属性测试
    - **Property 5: Note On/Off 配对且同键区间不重叠**
    - 在测试文件中新增 `randNoteRecords(rng, n)` 生成器：任意乱序 `timeMs`，刻意制造同音色同音高的重叠、完全重复与同起始 tick 记录，并混入少量非法记录
    - 对 `buildMidiSong(...).song` 的每条 Instrument_Track 按「通道 + 音符号」顺序扫描配对：每个 Note On 都有同通道、同音符号、tick 严格更大的 Note Off，且相邻区间 `[on, off)` 互不重叠；同时断言每轨事件 tick 不减、末事件为 `endOfTrack`
    - **Validates: Requirements 6.8**

  - [x] 11.4 编写 Midi_Song_Builder 示例与边界单元测试
    - 鼓键边界：drum 记录 midi 55→36、56→38、67→38、68→42
    - 力度端点：0.18→1、1.0→127、0.1→1（下限截断）、1.5→127（上限截断），并抽样验证一个中间值的四舍五入结果
    - 时长：各旋律音色与鼓键 36/38/42 在 120 BPM 下的时长 tick（例如 crystal 1450 ms → 1392 tick）
    - 回退：`instrument: 'bogus'` 使用 crystal 的通道 0、音色号 8 与 1450 ms 时长，并归入 crystal 轨
    - tempo 校验：`NaN`、`Infinity`、39、301 抛错且错误信息包含该值；40 与 300 不抛错
    - 合并与截断：同键同起始 → 只剩一个音符，力度与时长取大；同键重叠 → 前一音符的 Note Off 位于后一音符的起始 tick
    - 跳过与计数：混入 `timeMs` 为 -1/`NaN`、`midi` 为 `Infinity`/128.6、`velocity` 为 `NaN` 的记录（其中包括 drum 记录的越界 `midi`），断言 `skippedCount` 与 `noteCount`
    - 排序与轨道：同 tick 下 Program Change < Note Off < Note On，同类按音符号升序；多音色输入的轨道顺序为 crystal、pluck、synth、kalimba、drum；drum 轨无 Program Change；每轨 `endOfTrack` 的 tick 等于前一事件的 tick
    - _Requirements: 4.2, 4.3, 4.5, 4.6, 4.7, 4.8, 5.3, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 7.3_

- [x] 12. Checkpoint - 确保 VLQ、Midi_Recorder 与 Midi_Song_Builder 测试通过
  - 运行 `npm test`（即 `node --test tests/*.test.mjs`），确保 `tests/midi.test.mjs` 与现有 `tests/engine.test.mjs` 全部通过；若有失败，先判断是实现还是测试有误再修复
  - 确保所有测试通过，如有疑问请询问用户。

- [x] 13. 测试 Smf_Writer、Smf_Parser 与端到端映射
  - [x] 13.1 编写构建与写出确定性属性测试
    - **Property 6: 构建与写出的确定性**
    - 用 `randNoteRecords` 与随机 Capture_Tempo，两次独立调用 `writeSmf(buildMidiSong(records, bpm).song)`（第二次传入记录的深拷贝），断言两份字节逐字节相同
    - **Validates: Requirements 6.9**

  - [x] 13.2 编写 SMF 总长度等式属性测试
    - **Property 7: SMF 总长度等式**
    - 在测试文件中新增 `randValidMidiSong(rng)` 生成器（经 `buildMidiSong` 产出，覆盖从只有 Conductor_Track 到含全部五条 Instrument_Track 的各种音色组合）
    - 读取输出中每个 `MTrk` 的长度字段，断言 `bytes.length === 14 + Σ(8 + 长度字段值)`，并断言头块轨道数等于 `song.tracks.length`
    - **Validates: Requirements 7.8**

  - [x] 13.3 编写 Smf_Writer 字节布局单元测试
    - 头块：前 14 字节精确等于 `4D 54 68 64 00 00 00 06 00 01 <轨道数 2 字节> 01 E0`
    - Conductor_Track：数据依次为 `00 FF 03 0C "GravitySynth"`、`00 FF 58 04 04 02 18 08`、`00 FF 51 03 <T>`、`00 FF 2F 00`；对 120 BPM 断言 T = 500000（`07 A1 20`），并断言全文件只有一个 Set Tempo
    - 通道事件：Note Off 为 `8n key 40`，Note On 为 `9n key vel`，Program Change 为 `Cn program`；逐事件检查状态字节最高位为 1（无 running status）
    - 每条轨道以 `FF 2F 00` 结尾，且 `MTrk` 长度字段等于轨道数据字节数
    - _Requirements: 5.1, 5.2, 7.1, 7.2, 7.4, 7.5, 7.6, 7.7_

  - [x] 13.4 编写音符到 MIDI 端到端一致性属性测试
    - **Property 2: 音符到 MIDI 的端到端一致性**
    - 在测试文件中新增 `randNoOverlapRecords(rng)` 生成器：按映射后的「通道 + 音符号」分组（未知音色与 crystal 同组，drum 按 `drumKeyFor` 结果分组），保证同组相邻记录的起始间隔严格大于该音符时长 ms
    - 在测试内按需求 4.1–4.8 与 5.4–5.5 独立计算期望音符 `{ channel, key, velocity, startTick, durationTick }`；对 `parseSmf(writeSmf(buildMidiSong(records, bpm).song))` 配对 Note On/Off 得到实际音符；两组按 `(channel, startTick, key)` 排序后逐项全等
    - **Validates: Requirements 4.9**

  - [x] 13.5 编写解析往返（结构等价）属性测试
    - **Property 9: 解析往返（结构等价）**
    - 对 `randValidMidiSong` 产出的 s，断言 `parseSmf(writeSmf(s))` 的 format、division、轨道数相等，且每条轨道的事件按 `{ kind, tick, channel, key, velocity, program, text, usPerQuarter }` 投影后逐项相等（忽略仅供排序使用的 `order` 字段）
    - **Validates: Requirements 9.4**

  - [x] 13.6 编写写出往返（字节等价）属性测试
    - **Property 10: 写出往返（字节等价）**
    - 用 `randNoteRecords` 与随机 Capture_Tempo 经 `buildMidiSong` + `writeSmf` 得到字节 b，断言 `writeSmf(parseSmf(b))` 与 b 逐字节相同
    - **Validates: Requirements 9.5**

  - [x] 13.7 编写 Smf_Parser 错误条件单元测试
    - 以一份合法字节为基础分别篡改：`MThd` 改为 `MThx`、`MTrk` 改为 `MTrx`、块长度大于剩余字节、头块长度改为 7、format 改为 0、division 改为 `E7 28`（SMPTE）、delta-time 改为超过 4 字节的 VLQ、在轨道末尾截断 VLQ、把某个 Note On 的状态字节删除形成 running status、插入 `B0` 控制器事件
    - 每种情况断言 `parseSmf` 抛错，且错误信息包含数字形式的字节偏移
    - _Requirements: 9.3_

- [x] 14. 编写 i18n 文案单元测试
  - 在 `tests/midi.test.mjs` 中断言 en 与 zh 的 `btnMidi`、`btnMidiStop`、`btnMidiTitle`、`midiStarted`、`midiEmpty`、`midiLimitReached`、`midiFailed` 为非空字符串
  - 断言 `midiSaved` 为函数，且对 0、1、20000 与随机非负整数返回非空字符串
  - 断言 `assert.deepEqual(Object.keys(TRANSLATIONS.en.toasts).sort(), Object.keys(TRANSLATIONS.zh.toasts).sort())`，并确认 `tests/engine.test.mjs` 第 157 行的顶层键一致断言仍然通过
  - _Requirements: 10.1, 10.2, 10.3, 10.5_

- [x] 15. Final Checkpoint - 确保全部测试通过
  - 运行 `npm test`（即 `node --test tests/*.test.mjs`），确保 `tests/midi.test.mjs` 与现有 `tests/engine.test.mjs` 全部通过，且 `package.json` 未新增任何依赖
  - 确保所有测试通过，如有疑问请询问用户。

## Notes

- 所有测试子任务均为必做：需求 10.5 与 11.5 要求 Test_Suite 覆盖 i18n toasts 键一致断言与性质 1.11、4.9、5.6、5.7、6.8、6.9、7.8、8.5、9.4、9.5。
- 任务顺序为「基础设施 → 实现 → 测试」。任务 4、6、9 三个检查点只能运行现有的 `tests/engine.test.mjs`，并用 `node --input-type=module -e "import './public/src/midi.js'"` 确认 Midi_Module 能在 Node 中加载；MIDI 逻辑的缺陷要到任务 10–15 才会暴露，届时修复 `public/src/midi.js` 中的实现。
- 任务 1.1 的 steering 文件以 `inclusion: always` 注入后续每个任务的上下文；任务 1.2 的 hook 只运行 `tests/engine.test.mjs`，不运行 `tests/midi.test.mjs`。
- 所有测试都依赖任务 10.1 中的 PRNG 与 `forAll` 助手；其余生成器在首次使用它们的任务中加入同一测试文件：`randNoteRecords` 在 11.3，`randValidMidiSong` 在 13.2，`randNoOverlapRecords` 在 13.4。
- 每条属性测试至少迭代 100 次，种子为 `baseSeed + i`，失败信息需包含种子与输入摘要。
- 任务 3.1 对 drum 记录同样执行 `Math.round(midi)` ∈ [0, 127] 的合法性判定，以需求 6.5 为准；设计文档该处的括注「仅旋律音色需要」存在歧义，实现时以需求为准。
- 任务 8.2 在达到 20,000 条上限自动结束时，把 `midiLimitReached` 与 `midiSaved(noteCount)` 合成一条提示，是为同时满足需求 2.7 与 2.10 而做的实现选择。
- DOM 接线（任务 7.2、8.x）的下载、按钮状态与 Stage_Mode 行为依赖浏览器环境，不写自动化测试；其纯逻辑产物由 Midi_Module 的属性与示例测试覆盖。

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2"] },
    { "id": 3, "tasks": ["2.3"] },
    { "id": 4, "tasks": ["3.1"] },
    { "id": 5, "tasks": ["3.2"] },
    { "id": 6, "tasks": ["4"] },
    { "id": 7, "tasks": ["5.1"] },
    { "id": 8, "tasks": ["5.2"] },
    { "id": 9, "tasks": ["6"] },
    { "id": 10, "tasks": ["7.1", "7.2"] },
    { "id": 11, "tasks": ["8.1"] },
    { "id": 12, "tasks": ["8.2"] },
    { "id": 13, "tasks": ["8.3"] },
    { "id": 14, "tasks": ["8.4"] },
    { "id": 15, "tasks": ["9"] },
    { "id": 16, "tasks": ["10.1"] },
    { "id": 17, "tasks": ["10.2"] },
    { "id": 18, "tasks": ["10.3"] },
    { "id": 19, "tasks": ["10.4"] },
    { "id": 20, "tasks": ["10.5"] },
    { "id": 21, "tasks": ["11.1"] },
    { "id": 22, "tasks": ["11.2"] },
    { "id": 23, "tasks": ["11.3"] },
    { "id": 24, "tasks": ["11.4"] },
    { "id": 25, "tasks": ["12"] },
    { "id": 26, "tasks": ["13.1"] },
    { "id": 27, "tasks": ["13.2"] },
    { "id": 28, "tasks": ["13.3"] },
    { "id": 29, "tasks": ["13.4"] },
    { "id": 30, "tasks": ["13.5"] },
    { "id": 31, "tasks": ["13.6"] },
    { "id": 32, "tasks": ["13.7"] },
    { "id": 33, "tasks": ["14"] },
    { "id": 34, "tasks": ["15"] }
  ]
}
```
