# Requirements Document

## Introduction

本功能为 GravitySynth 增加“MIDI 导出”。用户点击一个新的切换按钮，开始捕获演奏过程中实际触发的音符；再次点击时，捕获结果被写成标准 MIDI 文件（SMF，`.mid`）并下载，供 DAW 或其他音序器继续编辑。

### 音符的产生路径（已对照源码核实）

1. 碰撞计算音高（`public/src/physics.js` 中的 `PhysicsWorld.step`）：
   - 琴弦：`lengthToMidi(segLen, scaleId, rootMidi)` 加上 `orb.pitchOffset`，再用 `Math.max(36, Math.min(96, …))` 限制在 36–96（第 530 行），随后调用 `emitNoteTrigger`（第 543 行）。
   - 音垫：`radiusToMidi(b.radius, scaleId, rootMidi)` 加上 `orb.pitchOffset`，同样限制在 36–96（第 574 行），随后调用 `emitNoteTrigger`（第 585 行）。
   - 棱镜：音高为 `radiusToMidi(pr.radius, scaleId, rootMidi) + 7`，既不加 `orb.pitchOffset`，也不做 36–96 限制（第 647–648 行）。按 `harmony.js` 当前的根音表（48–58）与音阶表计算，该值落在 55–89。
   - 传送门：只把 `orb.pitchOffset` 在 0 与 `pitchShift`（默认 12）之间切换（第 602 行），本身从不触发音符；音高变化体现在该光球之后碰到的琴弦或音垫上。棱镜分裂出的双子球带 `pitchOffset: 7`。
2. `emitNoteTrigger(x, y, midi, instrument, velocity, color)`（第 300 行）把原始撞击速度归一化为 `normVel = clamp(velocity / 620, 0.18, 1.0)`（第 303 行），按 x 坐标计算 `pan`（−0.9 到 0.9），然后调用 `onTriggerNote({ x, y, midi, instrument, velocity: normVel, pan, color })`（第 330–331 行）。该事件对象不带时间戳。
3. `public/src/main.js` 中的 `world.onTriggerNote`（第 774 行）仅在 `audioUnlocked` 为真时调用 `audio.triggerNote(ev)`（第 775–776 行），并在 `world.floatingNotes.length < 28` 时推入浮动音名标签（第 778 行）。
4. `public/src/audio.js` 中的 `AudioEngine.triggerNote` 在 AudioContext 未运行或已静音时直接返回（第 185 行），在 `activeVoices >= maxVoices`（36，第 28 行）时也直接返回（第 186 行），因此“被触发”的音符不一定“被听到”。各音色时长：crystal 1.45 s（第 237 行）、pluck 1.15 s（第 268 行）、synth 1.35 s（第 305 行）、kalimba 0.85 s（第 339 行）；未知音色按 crystal 播放（第 230–231 行）。`_playDrum` 按 midi 分段：`midi < 56` 为底鼓 0.36 s，`midi < 68` 为军鼓 0.22 s，其余为踩镲 0.11 s（第 370–422 行）。
5. 时间相关：主循环只在 `isPlaying` 为真时调用 `world.step(dt)`（`main.js` 第 821–822 行），暂停期间不产生音符；按住空格时 `timeScale` 被设为 0.25（第 758 行，子弹时间），物理变慢，音符在真实时间里变稀。发射器节拍间隔为 `60 / Math.max(40, bpm)` 秒（`physics.js` 第 419 行）。BPM 滑块范围为 60–170（`index.html`），内置预设为 86–128，随机灵感生成 92–131。
6. 现有 `#btnRecord`（`main.js` 第 387–411 行）的交互模式：切换 `recording` class，用 `dict().btnRecord` / `dict().btnRecordStop` 设置文案，用 `dict().toasts.*` 显示提示，通过临时 `<a download>` 与 `URL.createObjectURL` 下载文件，5000 毫秒后调用 `URL.revokeObjectURL`；`applyLanguage` 在第 230 行按录音状态刷新按钮文案。

### 项目约束

- 零依赖原生 ES Modules：不新增 npm 运行时依赖，不引入打包工具；SMF 写入器与解析器手写实现。
- 双语：每个新增 UI 文案在 `public/src/i18n.js` 的 `en` 与 `zh` 中都有条目；`tests/engine.test.mjs` 第 157 行已断言 `en` 与 `zh` 的顶层键完全一致。
- 相对路径：`.github/workflows/pages.yml` 把 `public/` 目录部署到 GitHub Pages 子路径，`index.html` 以 `./styles.css`、`./src/main.js` 引用资源；新增引用同样使用相对路径。
- 可测试性：MIDI 逻辑为纯函数，可在 Node.js（`package.json` 要求 ≥ 18）中直接导入，并用 `node:test` 测试（`npm test` 即 `node --test tests/*.test.mjs`）。

### 不在范围内

- Web MIDI API 的实时输入或输出到外部设备。
- 把 `.mid` 文件导入为场景，或在应用内回放 `.mid` 文件。
- 捕获期间的速度变化（多段 Tempo Map）以及把音符量化到节拍网格。
- 导出声像（`pan`，CC10）、颜色、坐标、混响与延迟参数、弯音或延音踏板等控制器信息。
- 修改现有 `#btnRecord` 的 `.webm` 音频录制行为。
- 服务端（`server.mjs`）改动，以及在画廊中保存 MIDI 文件。
- MIDI 捕获的键盘快捷键，以及 Stage 模式下的捕获控制入口。
- Format 0 输出、可配置的 PPQ 或可配置的音色映射表。

## Glossary

- **GravitySynth_App**：整个网页应用，由 `public/index.html`、`public/styles.css` 与 `public/src/` 下的模块组成。
- **App_Controller**：`public/src/main.js`，负责连接 UI、物理世界、音频引擎与新增的 Midi_Module。
- **Physics_World**：`public/src/physics.js` 中的 `PhysicsWorld` 实例（`main.js` 中的 `world`）。
- **Audio_Engine**：`public/src/audio.js` 中的 `AudioEngine` 实例（`main.js` 中的 `audio`）。
- **Note_Trigger_Event**：Physics_World 通过 `world.onTriggerNote` 传出的对象 `{ x, y, midi, instrument, velocity, pan, color }`，其中 `velocity` 为 0.18–1.0 的归一化值。
- **i18n_Dictionary**：`public/src/i18n.js` 中的 `TRANSLATIONS` 对象，含 `en` 与 `zh` 两套文案；`main.js` 通过 `dict()` 读取当前语言。
- **Midi_Module**：`public/src/` 下新增的原生 ES 模块（例如 `public/src/midi.js`），包含 Midi_Recorder、Midi_Song_Builder、Smf_Writer 与 Smf_Parser。
- **Midi_Recorder**：Midi_Module 中负责 Capture_Session 状态与 Note_Record 列表的部分，有“空闲”与“捕获中”两种状态。
- **Midi_Song_Builder**：Midi_Module 中把 Note_Record 列表与 Capture_Tempo 转换为 Midi_Song 的部分，同时返回 `noteCount` 与 `skippedCount`。
- **Smf_Writer**：Midi_Module 中把 Midi_Song 序列化为 SMF 字节（`Uint8Array`）的部分，包含 VLQ 编码。
- **Smf_Parser**：Midi_Module 中把 SMF 字节解析回 Midi_Song 的部分，包含 VLQ 解码。
- **Capture_Session**：从 Midi_Recorder 进入捕获状态到回到空闲状态之间的一段时间。
- **Capture_Tempo**：Capture_Session 开始时 `world.settings.bpm` 的值，单位 BPM。
- **Wall_Clock**：单调递增的毫秒时钟；浏览器中为 `performance.now()`，以函数参数形式注入 Midi_Recorder，测试中可替换为假时钟。
- **Note_Record**：Midi_Recorder 为每个 Note_Trigger_Event 保存的记录 `{ timeMs, midi, instrument, velocity }`，`timeMs` 为相对 Capture_Session 起点的毫秒数。
- **Midi_Song**：内存中的 MIDI 数据结构，包含 format、division 与轨道列表；每条轨道是带绝对 tick 的事件列表。
- **Valid_Midi_Song**：满足以下条件的 Midi_Song：format 为 1，division 为 480，第一条轨道为 Conductor_Track，每条轨道的事件 tick 为非负整数且不减，所有数据字节在 0–127，每条轨道以 End of Track 结束。
- **Conductor_Track**：SMF 的第一条轨道，只含 Track Name、Time Signature、Set Tempo 与 End of Track 元事件。
- **Instrument_Track**：Conductor_Track 之后、每种用到的音色各一条的轨道。
- **Midi_Toggle_Button**：新增的按钮 `#btnMidi`，位于 `.action-bar` 中 `#btnRecord` 之后，用于开始和结束 Capture_Session。
- **Stage_Mode**：按 H 键或点击 `#btnStageMode` 进入的路演模式；此时 `.app-shell.stage-mode .hud-panel` 透明且 `pointer-events: none`，顶部控制栏不可点击。
- **Bullet_Time**：按住空格时 `world.settings.timeScale` 被临时设为 0.25 的状态。
- **Channel_Table**：固定的音色到 MIDI 通道（0 起始）映射：crystal→0，pluck→1，synth→2，kalimba→3，drum→9。
- **Program_Table**：固定的音色到 GM 音色号（Program Change 数据字节，0 起始）映射：crystal→8（Celesta），pluck→46（Orchestral Harp），synth→81（Lead 2 sawtooth），kalimba→108（Kalimba）。
- **Drum_Key_Table**：固定的鼓音符号映射，分段与 `_playDrum` 相同：`midi < 56`→36（Bass Drum 1），`56 ≤ midi < 68`→38（Acoustic Snare），`midi ≥ 68`→42（Closed Hi-Hat）。
- **Note_Duration_Table**：固定的音符时长表，取自 `audio.js` 包络：crystal 1450 ms，pluck 1150 ms，synth 1350 ms，kalimba 850 ms；底鼓 360 ms，军鼓 220 ms，踩镲 110 ms。
- **PPQ**：每四分音符的 tick 数，本功能固定为 480。
- **Tick**：SMF 中的时间单位，一个 tick 的时长为 T / 480 微秒，T 为 Set Tempo 中的微秒/四分音符值。
- **VLQ**：SMF 的可变长度整数编码，每字节 7 位数据，除最后一个字节外最高位为 1。
- **SMF**：Standard MIDI File 格式。
- **Test_Suite**：`tests/` 目录下由 `npm test`（`node --test tests/*.test.mjs`）运行的测试文件。

## Requirements

### Requirement 1: 开始 MIDI 捕获会话

**User Story:** 作为一名用 GravitySynth 即兴演奏的创作者，我希望一键开始记录正在触发的所有音符，以便之后把这段演奏带进 DAW 编辑。

#### Acceptance Criteria

1. WHEN 用户在 Midi_Recorder 空闲时点击 Midi_Toggle_Button, THE Midi_Recorder SHALL 进入捕获状态，并把当时的 Wall_Clock 读数记为 Capture_Session 的起点。
2. WHEN Capture_Session 开始, THE Midi_Recorder SHALL 把当时的 `world.settings.bpm` 保存为 Capture_Tempo。
3. WHEN Capture_Session 开始, THE Midi_Recorder SHALL 清空上一次 Capture_Session 留下的全部 Note_Record。
4. WHILE Midi_Recorder 处于捕获状态, WHEN `world.onTriggerNote` 收到一个 Note_Trigger_Event, THE Midi_Recorder SHALL 追加一条 Note_Record，原样保存该事件的 `midi`、`instrument` 与 `velocity`，并写入 `timeMs`。
5. WHILE Midi_Recorder 处于捕获状态, WHEN `world.onTriggerNote` 在 `audio.muted` 为 true、`audioUnlocked` 为 false 或 `audio.activeVoices` 已达到 36（`maxVoices`）的情况下收到 Note_Trigger_Event, THE Midi_Recorder SHALL 按第 4 条同样追加 Note_Record。
6. WHILE Midi_Recorder 处于空闲状态, WHEN `world.onTriggerNote` 收到 Note_Trigger_Event, THE Midi_Recorder SHALL 保持 Note_Record 列表不变。
7. THE Midi_Recorder SHALL 以 Wall_Clock 的真实流逝时间计算 `timeMs`（当前读数减去 Capture_Session 起点，单位毫秒），与 `world.settings.timeScale` 和 `isPlaying` 无关，使暂停期间成为静默段、Bullet_Time 期间的音符间隔与用户听到的一致。
8. WHILE Midi_Recorder 处于捕获状态, THE App_Controller SHALL 保持现有音频与视觉路径：仅在 `audioUnlocked` 为 true 时调用 `audio.triggerNote(ev)`，并在 `world.floatingNotes` 少于 28 条时推入浮动音名。
9. WHEN Note_Record 数量达到 20,000 条, THE Midi_Recorder SHALL 自动结束 Capture_Session，并交由 Requirement 2 的导出流程处理。
10. WHILE Midi_Recorder 处于捕获状态, WHEN 用户修改 BPM 滑块、加载预设、加载画廊作品或使用随机灵感, THE Midi_Recorder SHALL 保持 Capture_Tempo 为 Capture_Session 开始时的值。
11. THE Midi_Recorder SHALL 满足记录一致性：对任意不超过 20,000 个 Note_Trigger_Event 的序列以及任意单调不减的 Wall_Clock 读数序列，Capture_Session 结束后的 Note_Record 列表与捕获期间触发的事件一一对应、顺序相同，`midi`、`instrument`、`velocity` 完全相等，`timeMs` 等于对应 Wall_Clock 读数减去起点。

### Requirement 2: 结束捕获并下载 .mid 文件

**User Story:** 作为创作者，我希望再次点击按钮就能结束捕获并得到一个 `.mid` 文件，以便直接拖进 DAW。

#### Acceptance Criteria

1. WHEN 用户在 Midi_Recorder 处于捕获状态时点击 Midi_Toggle_Button, THE Midi_Recorder SHALL 结束 Capture_Session 并回到空闲状态。
2. WHEN Capture_Session 结束且 Note_Record 至少有 1 条, THE Midi_Song_Builder SHALL 用 Note_Record 列表与 Capture_Tempo 构建 Midi_Song。
3. WHEN Midi_Song 构建完成, THE Smf_Writer SHALL 把该 Midi_Song 写成 `Uint8Array` 形式的 SMF 字节。
4. WHEN SMF 字节生成, THE App_Controller SHALL 用这些字节创建 type 为 `audio/midi` 的 Blob，通过 `URL.createObjectURL` 得到 `blob:` URL，并调用临时 `<a download>` 元素的 `click()` 触发下载；`blob:` URL 与站点部署路径无关，在 GitHub Pages 子路径下同样可用。
5. THE App_Controller SHALL 把下载文件命名为 `gravity-synth-<Date.now()>.mid`，与现有 `.webm` 录音和 `.png` 截图的命名方式一致。
6. WHEN 下载触发后经过 5000 毫秒, THE App_Controller SHALL 调用 `URL.revokeObjectURL` 释放该 `blob:` URL，与 `main.js` 第 396 行的现有录音逻辑一致。
7. WHEN 下载触发, THE App_Controller SHALL 显示 `midiSaved` 提示，提示内容包含 Midi_Song_Builder 返回的 `noteCount`。
8. IF Capture_Session 结束时 Note_Record 数为 0, THEN THE App_Controller SHALL 跳过构建与下载，并显示 `midiEmpty` 提示。
9. IF Midi_Song_Builder 或 Smf_Writer 抛出错误, THEN THE App_Controller SHALL 显示 `midiFailed` 提示，让 Midi_Toggle_Button 回到空闲状态，并让 Physics_World 与 Audio_Engine 继续运行。
10. WHEN Capture_Session 因 20,000 条上限自动结束, THE App_Controller SHALL 显示 `midiLimitReached` 提示，并执行第 2–7 条的导出流程。

### Requirement 3: 切换按钮的状态

**User Story:** 作为创作者，我希望 MIDI 按钮的外观清楚地告诉我当前是否在捕获，以便我不会忘记停止或误以为已经开始。

#### Acceptance Criteria

1. THE GravitySynth_App SHALL 在 `.action-bar` 中紧跟 `#btnRecord` 之后放置 Midi_Toggle_Button（`id="btnMidi"`，`class="btn btn-ghost"`，`type="button"`，`data-i18n-title="btnMidiTitle"`）。
2. WHILE Midi_Recorder 处于空闲状态, THE Midi_Toggle_Button SHALL 显示 `dict().btnMidi` 文案，并且 class 列表中没有 `recording`。
3. WHEN Capture_Session 开始, THE App_Controller SHALL 给 Midi_Toggle_Button 加上 `recording` class，把文案换成 `dict().btnMidiStop`，并显示 `midiStarted` 提示。
4. WHEN Capture_Session 结束（手动点击或达到上限自动结束）, THE App_Controller SHALL 移除 Midi_Toggle_Button 的 `recording` class，并把文案恢复为 `dict().btnMidi`。
5. WHEN `applyLanguage` 切换语言, THE App_Controller SHALL 按 Midi_Recorder 的当前状态设置 Midi_Toggle_Button 文案（捕获中为 `btnMidiStop`，空闲为 `btnMidi`），与 `main.js` 第 230 行处理 `#btnRecord` 的方式一致。
6. THE App_Controller SHALL 让 Midi_Toggle_Button 与 `#btnRecord` 相互独立：两者可以同时处于工作状态，操作其中一个按钮时另一个按钮的状态保持原样。
7. THE App_Controller SHALL 仅以 Midi_Toggle_Button 的 click 事件作为开始与结束 Capture_Session 的入口，`keydown` 处理函数中的现有快捷键映射保持原样。
8. WHILE Stage_Mode 处于激活状态, THE Midi_Recorder SHALL 继续已经开始的 Capture_Session；此时 Midi_Toggle_Button 随 `.hud-panel` 隐藏且不可点击，用户按 H 键或点击 `#exitStageBtn` 退出 Stage_Mode 后再结束捕获。

### Requirement 4: 音符到 MIDI 的映射

**User Story:** 作为把导出文件放进 DAW 的创作者，我希望每种音色落在固定的通道和接近的 GM 音色上，音长与应用里听到的一致，以便打开文件就能听到相似的编排。

#### Acceptance Criteria

1. THE Midi_Song_Builder SHALL 按 Channel_Table 为每个音符分配通道：crystal→0，pluck→1，synth→2，kalimba→3，drum→9（GM 打击乐通道，即 1 起始编号的第 10 通道）。
2. WHEN Midi_Song_Builder 为 crystal、pluck、synth 或 kalimba 生成 Instrument_Track, THE Midi_Song_Builder SHALL 在该轨道 tick 0 写入一个 Program Change，数据字节按 Program_Table 取值：crystal→8，pluck→46，synth→81，kalimba→108；drum 的 Instrument_Track 只包含音符事件与 End of Track。
3. WHEN Note_Record 的 `instrument` 为 drum, THE Midi_Song_Builder SHALL 用 Note_Record 的原始 `midi` 值按 Drum_Key_Table 选择音符号：`midi < 56`→36，`56 ≤ midi < 68`→38，`midi ≥ 68`→42。
4. WHEN Note_Record 的 `instrument` 为 crystal、pluck、synth 或 kalimba, THE Midi_Song_Builder SHALL 以 `Math.round(midi)` 作为音符号，包括未经 36–96 限制的棱镜音符。
5. THE Midi_Song_Builder SHALL 把 `velocity` 线性映射为 MIDI 力度：先把 `velocity` 限制在 0.18–1.0，再计算 `Math.round(1 + (velocity − 0.18) × 126 / 0.82)`，使 0.18 映射为 1、1.0 映射为 127。
6. THE Midi_Song_Builder SHALL 按 Note_Duration_Table 设置旋律音符的时长：crystal 1450 ms，pluck 1150 ms，synth 1350 ms，kalimba 850 ms。
7. THE Midi_Song_Builder SHALL 按 Note_Duration_Table 设置鼓音符的时长：音符号 36 为 360 ms，音符号 38 为 220 ms，音符号 42 为 110 ms。
8. IF Note_Record 的 `instrument` 不属于 crystal、pluck、synth、kalimba、drum, THEN THE Midi_Song_Builder SHALL 按 crystal 的通道、音色号与时长处理该音符，与 `audio.js` 第 230–231 行的回退行为一致。
9. THE Midi_Module SHALL 满足端到端一致性：对任意合法 Note_Record 列表（同一通道、同一音符号的发声区间互不重叠），经 Midi_Song_Builder 构建、Smf_Writer 写出、Smf_Parser 解析后得到的音符与按第 1–8 条映射后的 Note_Record 一一对应，通道、音符号、力度、起始 tick 与时长 tick 全部相等。

### Requirement 5: 时间到 tick 的换算

**User Story:** 作为创作者，我希望导出文件里的节奏与我在应用里听到的一致，以便在 DAW 中对齐其他素材。

#### Acceptance Criteria

1. THE Smf_Writer SHALL 在头块的 division 字段写入 480（PPQ 为 480）。
2. THE Midi_Song_Builder SHALL 在 Conductor_Track 的 tick 0 写入唯一一个 Set Tempo 事件，值 T 为 `Math.round(60000000 / Capture_Tempo)` 微秒/四分音符。
3. IF Capture_Tempo 不是有限数或不在 40–300 BPM 范围内, THEN THE Midi_Song_Builder SHALL 抛出错误，错误信息包含该 Capture_Tempo 值。
4. THE Midi_Song_Builder SHALL 把每个音符的 `timeMs` 换算为起始 tick：`Math.round(timeMs × 1000 × 480 / T)`。
5. THE Midi_Song_Builder SHALL 用第 4 条的公式把 `timeMs + 时长 ms` 换算为结束 tick，并取“结束 tick 减起始 tick”与 1 中的较大值作为时长 tick。
6. THE Midi_Song_Builder SHALL 满足换算精度：对任意 `timeMs ≥ 0` 与 40–300 BPM 内的任意 Capture_Tempo，`|起始 tick × T / 480 − timeMs × 1000| ≤ T / 960`（误差不超过半个 tick，允许 1e-6 微秒的浮点误差）。
7. THE Midi_Song_Builder SHALL 满足顺序保持：对任意 Note_Record 列表中的任意两条记录 i 与 j，若 `timeMs_i ≤ timeMs_j`，则起始 tick_i ≤ 起始 tick_j。

### Requirement 6: 事件排序与音符配对

**User Story:** 作为创作者，我希望导出文件中不会出现“卡住不停”或互相打架的音符，以便 DAW 能正确显示和播放每个音符。

#### Acceptance Criteria

1. THE Midi_Song_Builder SHALL 在每条轨道内按绝对 tick 升序排列事件。
2. WHEN 多个事件位于同一轨道的同一 tick, THE Midi_Song_Builder SHALL 按固定次序排列：元事件与 Program Change 在前，Note Off 其次，Note On 最后；同类事件按音符号升序，音符号相同时按 Note_Record 的原始顺序。
3. WHEN 两条 Note_Record 映射到同一通道、同一音符号、同一起始 tick, THE Midi_Song_Builder SHALL 把两者合并为一个音符，力度取两者较大值，时长 tick 取两者较大值。
4. WHEN 一个音符在同一通道、同一音符号的前一个音符结束之前开始, THE Midi_Song_Builder SHALL 把前一个音符的 Note Off 移到新音符的起始 tick。
5. IF Note_Record 的 `timeMs` 不是有限数或小于 0、`midi` 不是有限数、`Math.round(midi)` 超出 0–127，或 `velocity` 不是有限数, THEN THE Midi_Song_Builder SHALL 跳过该 Note_Record，并把构建结果中的 `skippedCount` 加 1。
6. THE Midi_Song_Builder SHALL 在构建结果中返回 `noteCount`（写入的 Note On 数量）与 `skippedCount`（被跳过的 Note_Record 数量）。
7. THE Midi_Song_Builder SHALL 在每条轨道末尾放置一个 End of Track 元事件，该事件的 tick 等于轨道中最后一个其他事件的 tick。
8. THE Midi_Song_Builder SHALL 满足配对性质：对任意 Note_Record 列表，每条轨道中的每个 Note On 都有一个同通道、同音符号、tick 更大的 Note Off 与之配对，并且同通道、同音符号的任意两个音符区间 [Note On tick, Note Off tick) 互不重叠。
9. THE Midi_Module SHALL 满足确定性：对相同的 Note_Record 列表与 Capture_Tempo，两次构建并写出得到逐字节相同的 SMF 字节。

### Requirement 7: SMF 字节布局

**User Story:** 作为创作者，我希望导出文件符合标准 MIDI 文件格式，以便主流 DAW 和播放器都能打开。

#### Acceptance Criteria

1. THE Smf_Writer SHALL 写出 14 字节的头块：ASCII `MThd`、4 字节长度 6、2 字节 format 1、2 字节轨道数、2 字节 division 480，所有多字节整数均为大端序。
2. THE Smf_Writer SHALL 把 Conductor_Track 写为第一条轨道，在 tick 0 依次包含 Track Name 元事件（`FF 03`，ASCII 文本 `GravitySynth`）、Time Signature 4/4 元事件（`FF 58 04 04 02 18 08`）、Set Tempo 元事件（`FF 51 03` 加 3 字节大端 T 值）与 End of Track 元事件。
3. THE Midi_Song_Builder SHALL 为每种至少有一个有效音符的音色生成一条 Instrument_Track，按 crystal、pluck、synth、kalimba、drum 的固定顺序排在 Conductor_Track 之后，使头块中的轨道数等于 1 加 Instrument_Track 数量。
4. THE Smf_Writer SHALL 把每条轨道写成 ASCII `MTrk`、4 字节大端长度和轨道数据，长度值等于轨道数据的字节数。
5. THE Smf_Writer SHALL 把每个事件写成 VLQ 编码的 delta-time（与同一轨道上一个事件的 tick 差）加事件字节。
6. THE Smf_Writer SHALL 为每个通道事件写出完整状态字节：Note On 为 `0x9n 音符号 力度`，Note Off 为 `0x8n 音符号 0x40`，Program Change 为 `0xCn 音色号`，n 为通道号。
7. THE Smf_Writer SHALL 以 End of Track 元事件（`FF 2F 00`）结束每条轨道。
8. THE Smf_Writer SHALL 满足长度性质：对任意 Valid_Midi_Song，输出的总字节数等于 14 + Σ(8 + 各轨道的长度字段值)。

### Requirement 8: VLQ 编码

**User Story:** 作为维护者，我希望 VLQ 编解码有明确的样例与往返保证，以便 delta-time 在任意长度的演奏中都正确。

#### Acceptance Criteria

1. THE Smf_Writer SHALL 把 0 到 0x0FFFFFFF 之间的整数编码为 VLQ：每字节 7 位数据，高位组在前，除最后一个字节外最高位为 1，最多 4 字节。
2. THE Smf_Writer SHALL 对以下固定样例输出所列字节：0→`00`，0x40→`40`，0x7F→`7F`，0x80→`81 00`，0x2000→`C0 00`，0x3FFF→`FF 7F`，0x4000→`81 80 00`，0x0FFFFFFF→`FF FF FF 7F`。
3. IF 待编码的值为负数、非整数或大于 0x0FFFFFFF, THEN THE Smf_Writer SHALL 抛出错误。
4. WHEN Smf_Parser 在某个字节偏移处读取 VLQ, THE Smf_Parser SHALL 返回解码后的整数值与消耗的字节数。
5. THE Midi_Module SHALL 满足 VLQ 往返性质：对 0 到 0x0FFFFFFF 之间的任意整数 n，解码 encode(n) 得到 n，且消耗的字节数等于 encode(n) 的长度。

### Requirement 9: SMF 解析器

**User Story:** 作为维护者，我希望解析器随产品代码一起发布，以便测试能对写入器做往返校验，后续功能也能复用。

#### Acceptance Criteria

1. THE Midi_Module SHALL 在 `public/src/` 中以导出函数的形式提供 Smf_Parser，与 Smf_Writer 位于同一个 Midi_Module，作为产品代码随站点发布，而不是放在 `tests/` 中的测试辅助代码。
2. WHEN Smf_Parser 收到 Smf_Writer 生成的字节, THE Smf_Parser SHALL 解析出 Midi_Song，包括 format、division、轨道列表，以及每条轨道中带绝对 tick 的事件。
3. IF 输入字节的块标识不是 `MThd` 或 `MTrk`、块长度超出剩余字节、头块长度不是 6、format 不是 1、division 为 SMPTE 格式、VLQ 超过 4 字节仍未结束或被截断，或遇到 Smf_Writer 不会写出的事件类型（包括 running status）, THEN THE Smf_Parser SHALL 抛出错误，错误信息包含出错位置的字节偏移。
4. THE Midi_Module SHALL 满足解析往返性质：对任意 Valid_Midi_Song s，parse(write(s)) 与 s 等价（format、division、轨道数以及每条轨道的事件类型、通道、数据字节与绝对 tick 全部相等）。
5. THE Midi_Module SHALL 满足写出往返性质：对任意由 Smf_Writer 生成的字节 b，write(parse(b)) 与 b 逐字节相同。

### Requirement 10: 双语文案

**User Story:** 作为中文或英文用户，我希望 MIDI 相关的按钮和提示使用我当前选择的语言，以便界面保持一致。

#### Acceptance Criteria

1. THE i18n_Dictionary SHALL 在 `TRANSLATIONS.en` 与 `TRANSLATIONS.zh` 中同时新增顶层键 `btnMidi`（空闲时的按钮文案）、`btnMidiStop`（捕获中的按钮文案）与 `btnMidiTitle`（按钮悬停提示），使 `tests/engine.test.mjs` 第 157 行的顶层键一致断言继续通过。
2. THE i18n_Dictionary SHALL 在 `en.toasts` 与 `zh.toasts` 中同时新增五条提示：`midiStarted`（已开始捕获）、`midiSaved`（导出完成，为接收音符数的函数）、`midiEmpty`（没有捕获到音符）、`midiLimitReached`（达到 20,000 条上限并自动结束）与 `midiFailed`（导出失败）。
3. THE i18n_Dictionary SHALL 让每个新增文案在 `en` 与 `zh` 中都是非空字符串；`midiSaved` 对任意非负整数参数返回非空字符串。
4. WHEN App_Controller 显示 MIDI 相关的按钮文案或提示, THE App_Controller SHALL 通过 `dict()` 读取当前语言的文案。
5. THE Test_Suite SHALL 断言 `TRANSLATIONS.en.toasts` 与 `TRANSLATIONS.zh.toasts` 的键集合相同。

### Requirement 11: 零依赖、可在 Node 运行与相对路径

**User Story:** 作为维护者，我希望新功能沿用项目现有的零依赖结构，以便 GitHub Pages 部署和 `npm test` 不需要任何额外步骤。

#### Acceptance Criteria

1. THE Midi_Module SHALL 以原生 ES Module 文件的形式放在 `public/src/`，由 `main.js` 通过相对路径（例如 `./midi.js`）导入，浏览器直接加载，无需打包步骤。
2. THE Midi_Module SHALL 手写 SMF 写入与解析逻辑，`package.json` 的运行时依赖保持为空，页面只加载 `public/` 目录内的脚本。
3. THE Midi_Module SHALL 让 Midi_Recorder、Midi_Song_Builder、Smf_Writer 与 Smf_Parser 仅依赖传入的参数与 ECMAScript 内置对象（Wall_Clock 以函数参数注入），使这些部分可在 Node.js 18 及以上版本中直接导入运行。
4. THE GravitySynth_App SHALL 在新增的 HTML 与 JavaScript 引用中使用以 `./` 开头的相对路径，使 `pages.yml` 把 `public/` 部署到 GitHub Pages 子路径后 MIDI 导出功能可用。
5. THE Test_Suite SHALL 使用 `node:test` 与 `node:assert` 覆盖 1.11、4.9、5.6、5.7、6.8、6.9、7.8、8.5、9.4、9.5 中的性质，并通过 `npm test`（`node --test tests/*.test.mjs`）与现有测试一起运行通过。
