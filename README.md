# 变音声明回放谱板

按步骤回放升降音声明的电子谱板。进度可拖到任意声明前/后，试听同一个键名在不同小节实例里实际发出的音高。

## 运行

```bash
node tools/gen-fixtures.js   # 重新生成 fixtures/
npm test                     # 38 个单元测试
npm run serve                # http://localhost:8080/
```

浏览器测试需要 Playwright Chromium：

```bash
npm run test:browser         # 需先启动 npm run serve
```

## 记号

空格分隔的 token，`#` 行注释。

| token | 含义 |
| --- | --- |
| `k60+1` / `k62-2` | 键号 + 变音（半音数）；必须等整个 token 以空白结束后才确认 |
| `k60=` | 还原（声明 0） |
| `k60` | 无声明，继承本小节实例内先前已生效的变音 |
| `k60+1:1` | 可带 `:拍数`（默认 1） |
| `|` `|:` `:|` | 小节线、重复段起止（固定演奏 2 遍） |
| `scope:first\|last\|all\|none` | 其后的重复段里，声明只在指定遍生效 |
| `tempo:120`、`meter:4/4` | 速度与拍号 |

## 规约

- **流式确认**：token 只有在空白终止后才生效。收到 `k60-` 后停顿，即使数字没到也不会提前变音；直到流结束仍不完整才报 `accidental-value-missing`。
- **重复作用域**：`scope:first` 的声明只在第 1 遍进入本地变音状态，第 2 遍按未声明处理；`last` 反之，`all` 两遍都生效。未生效的声明仍保留在事件流里（`effective:false`），实际音高取继承值。
- **跨遍拖动**：播放位置、当前小节、落调点列表、试听目标都从展开后的小节实例解析，因此跨重复边界后自动采用正确的遍。
- **两种对照表**：`fixtures/pitch-table.json`（生成器产出）与 `fixtures/pitch-table-hand.json`（按规则手算）逐音符比对，并与单路流式读取互相校验。

## 结构

- `src/lexer.js` — 字节级 tokenizer，保留未完成 token
- `src/tokens.js` — 音符文法与 `declarationEnabled`
- `src/engine.js` — 流式解析、重复展开、逐拍音高表
- `src/playback.js` — 按演奏拍位置解析生效实例、试听差异
- `src/pitch.js` — MIDI/Hz/音分换算
- `src/measure.js` — 零交叉测频、音分偏差判定、样音合成
- `src/tuning-cards.js` — 定音卡会话：出单、初测/复测、返修、前后两轮留档
- `src/pitch-worker-pool.js` / `src/worker-pitch.js` — 双核 worker 池与测频 worker 入口
- `web/` — 谱板界面（进度、当前小节、落调点、键名对照、对照表、流式读取演示、定音卡面板）
- `tools/gen-fixtures.js` — 24 段原始变音流与对照表生成

## 压力指标

`test/performance.test.js`：4 路并发、每秒 4 万条事件的吞吐遍历，并以零交叉测得 4 路混音频率与参考值偏差 < 1 音分（实测约 0.000012 音分）。

## 调律师定音卡

谱板底部的定音卡面板（`web/tuning.js` + `src/tuning-cards.js`）从变音排练段直接出单：

- **目标音取自指令流当时状态**：每张卡按所属拍位读取展开后的事件，重复段作用域、遍次、拍号都已解析；同一段流无论怎么切包，出的卡逐张相同。
- **切包不换音**：传输从逐字节模式突变为突发长包、截口落在升降号或延续符中间时，残缺 token 保持待定，不产生任何事件；缺的字节补齐后，各卡音高与拍号与整段一次解码完全一致（`test/tuning-stream.test.js` 覆盖全部两包切分边界）。
- **一乐器一卡**：20 支同型号乐器各自出卡，卡 ID 与乐器序列号绑定且不可重复出单；初测走音的 6 支各自领到本人的卡，按各自偏差返修，复测把初测/复测两轮完整留档，可导出 JSON 并原样恢复（`test/tuning-card.test.js`）。
- **双核 8 路延迟**：`src/pitch-worker-pool.js` 用两个常驻 worker 轮询 8 路音频，计时只含缓冲交接到偏差判定可见的区间，`test/tuning-latency.test.js` 120 轮测得 P95 远低于 130 ms（本机约 0.5 ms）。
- 录音频谱由 `src/measure.js` 的零交叉测频 + 音分偏差统一计算，Node 测试、worker 与浏览器走同一份代码。
- 验收用 20 小节谱在 `fixtures/score-tuning.txt`（由 `tools/gen-fixtures.js` 生成）。
