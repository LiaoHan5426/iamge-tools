# `packages/image-tools` 架构分析报告

> 分析日期：2026-12-29。基于对 `src/` 全部 43 个源文件（约 230 KB）的逐文件阅读，
> 以及 `package.json`、`vite.config.ts`、`vite.legacy.config.ts` 的构建配置核查。
> 本报告只做分析，不改动任何源代码。

---

## 1. 现状架构概述

### 1.1 分层结构

```
src/index.ts            浏览器挂载层：window.imageCorrectionClient + re-export
  ├── core/             基础设施层（surface/decode/opencv/ort/pixel/types/capability）
  ├── correction/       几何纠偏核心（client 路由 → worker/compat → processor 六步流水线）
  │     ├── geometry/   线检测/轮廓/纠斜/ONNX 分割（scanner 1012 行、math 373 行…）
  │     ├── crop/       裁剪策略（strategies 1113 行、bounds、edge-cleanup、frame-padding）
  │     ├── orientation/ 方向分类（predict/webgl/refine，ONNX 模型）
  │     ├── render/     透视变换渲染（OpenCV 优先 + 纯 JS 双线性回退）
  │     └── workers/    standard / low-memory 双 worker + shared 协议
  ├── clean/            污渍/背景清理（auto 参数估计 + OpenCV/JS 双后端）
  ├── enhance/          锐化/对比度增强（同上对称结构）
  ├── core/pipeline.ts  统一管线适配（correction → clean → enhance 单次解码编码）
  └── legacy/           IE11 兼容入口（ES5 IIFE，纯 Canvas 引擎，无 Worker/WASM）
```

### 1.2 数据流与执行路径

- **现代路径**：`correctImageFile` → `correction/client.ts` 按能力与内存压力选择
  `standard` / `low-memory` worker，失败时降级到 `compatibility` 同步路径
  （`compat.ts` → `processor.ts` 六步流水线：解码 → 预览 → 纠斜 → 方向 → 裁剪 → 渲染）。
- **Worker 内部**：解码为 `ImageBitmap` → 降采样预览（768 px）→ 纠斜/方向分析
  （OpenCV + WASM/WebGL ORT）→ `processDocumentSurface` 几何处理 → 编码回 Blob。
- **IE11 路径**：`vite.legacy.config.ts` 用 Babel 把 `legacy/browser-entry.ts`
  及其依赖 downlevel 到 ES5，剔除 Worker/WASM/ORT/OpenCV，只保留纯 Canvas 引擎。
- **参数自适应**：`core/image-stats.ts` 的 `measureDocumentImage` 产出
  `DocumentImageStats`，`resolveAutoParams` 泛型把「用户选项 + 估计值 + 默认值」
  合成 `ResolvedParams`；clean 与 enhance 各自实现 `DEFAULTS/estimate/resolve`。

### 1.3 构建体系（双配置）

| 配置                    | 产物                                                     | 用途                        |
| ----------------------- | -------------------------------------------------------- | --------------------------- |
| `vite.config.ts`        | `dist/` ESM 库 + 2 个 worker + 3 个 ONNX 模型 + ORT WASM | 现代浏览器                  |
| `vite.legacy.config.ts` | `dist/legacy/image-tools.compat.js`（ES5 IIFE）          | IE11 / 传统 `<script>` 页面 |

**注意**：`package.json` 的主 `exports` 指向 `./src/*.ts` **源码**而非 `dist`，
而 `publishConfig` 里另有 dist 映射——两者不一致（见问题 H5）。

---

## 2. 问题清单（按严重度）

### H1. 工具函数大面积重复 —— 缺少统一工具层（最核心问题）

以下重复均已逐处核实（grep 证据附行号）：

**(a) Rec.601 整数亮度公式 `(r*77 + g*150 + b*29) >> 8` 独立实现 8 处**

| 位置                                         | 说明                                                                |
| -------------------------------------------- | ------------------------------------------------------------------- |
| `core/pixel.ts:20,26,43`                     | `rgbLuminance` / `pixelLuminance` / `toGrayscaleBuffer`（**正主**） |
| `core/image-stats.ts:48`                     | 直方图统计内联                                                      |
| `correction/geometry/preprocess.ts:29`       | 本地内联                                                            |
| `correction/geometry/skew.ts:10`             | 本地 `luminance()` 函数                                             |
| `correction/crop/edge-cleanup.ts:43,240,370` | **同一文件内 3 处**内联闭包                                         |

**(b) chroma/饱和度定义不一致且并存**

- `core/pixel.ts:31` 导出 `pixelChroma`（正主）；
- `edge-cleanup.ts:241` 定义本地 `chroma()` 闭包，**同文件 :415 又 import 并使用
  `pixelChroma`** —— 两套定义并存，语义漂移风险最高的单点；
- `crop/bounds.ts:161` 本地 `saturation()`；`geometry/scanner.ts:113` 用 `max-min`
  （另一种定义）；`orientation/refine.ts` 亦各自重写。

**(c) 统计函数重复**：`core/pixel.ts` 有 `median/quantile`；
`core/image-stats.ts` 有 `histogramPercentile/listPercentile/round`；
`geometry/skew.ts:13` 本地 `percentile`；`strategies.ts`/`stain.ts`/`frame-padding.ts`
内联 `sort` + 取中位/分位。

**(d) `round` 至少 3 个定义**：`core/pixel.ts:14`（`round2`）、
`geometry/math.ts:38`（`round(digits=3)`）、`correction/diagnostics.ts`（又一份）。

**(e) 「降采样画布取样」模式重复 7+ 处**：
`k = min(1, MAX/长边)` → `createSurface` → `getContext2d` → `drawImage` →
`getImageData` → `releaseSurface` 六步样板见于 `scanner.ts`、`contour.ts`、
`crop/bounds.ts`、`orientation/refine.ts`×3、`geometry/skew.ts`、
`diagnostics.ts`（captureSnapshot）、`segment-onnx.ts`。
且 **canvas 创建方式不一致**：`orientation/webgl.ts:33` 直接
`document.createElement("canvas")`、`workers/shared.ts` 直接 `new OffscreenCanvas`，
绕过 `core/surface.ts` 抽象（IE11 兼容路径下前者会炸）。

**(f) BFS 连通域标记重复 3+ 处**：`clean/stain.ts`（Int32Array 队列）、
`crop/strategies.ts`（insetReceiptBounds）、`geometry/scanner.ts` 各自实现 flood fill。

**(g) 红章/暖色检测公式内联 4+ 处**：`rgba[j]-rgba[j+1] >= 18 && rgba[j]-rgba[j+2] >= 14`
及其变体散落于 `strategies.ts`（4 处）、`edge-cleanup.ts`、`strategies.ts`
（blankSheetBounds）等——纯魔法数，无命名。

**(h) 四边扫描闭包重复 6 处**：`vertical = side===0||side===2; reverse = side>=2;
index(z, t)` 模式在 `strategies.ts`×3、`edge-cleanup.ts`×3 逐字重复。

**(i) 方向判定阈值双份**：`workers/shared.ts:14-16` 的
`ORIENTATION_*_THRESHOLD`（0.6/0.3/0.75）+ `isOrientationAccepted`，与
`orientation/refine.ts` 的 `directionAccepted` 同值同逻辑、异名异文件。

**(j) 模型输入归一化三重复制**：`predict.ts`（OpenCV 版 + ImageData 版）与
`webgl.ts` 三份相同的 mean/std 归一化循环；`EARLY_EXIT_CONFIDENCE=0.92` /
`EARLY_EXIT_MARGIN=0.65` 在 `predict.ts:11-12` 与 `webgl.ts:11-12` 重复定义。

**(k) `orderQuadClockwise` 近重复**：`geometry/contour.ts:20` 与
`geometry/segment-onnx.ts:16` 两份几乎相同实现（后者多一个 `normalized` 参数）。

**(l) 双线性重采样重复**：`clean/background.ts` 的 JS 回退与
`render/perspective.ts` 的 `renderWithJs` 使用相同的 bilinear 权重模式。

**影响**：任何像素级算法调参（如亮度权重、chroma 阈值）都要改 8+ 处；
`edge-cleanup.ts` 的两套 chroma 已经是潜在 bug 温床；IE11 路径的 canvas
创建绕过 core 抽象属于兼容性隐患。

### H2. 分层依赖倒置

`core/pipeline.ts:1-2` 反向 import `../clean/types.js`、`../correction/client.js`、
`../enhance/types.js` —— **基础设施层依赖功能层**。`core` 本应是叶子层，
现在却知道上层业务，导致：core 无法独立测试/复用；`legacy` 构建若引入
`core/pipeline.ts` 会把整个 correction/clean/enhance 拉进 ES5 bundle。

### H3. 巨型文件、职责混杂

| 文件                   | 行数 | 混杂职责                                                                                |
| ---------------------- | ---- | --------------------------------------------------------------------------------------- |
| `geometry/scanner.ts`  | 1012 | 线检测（Hough/基线投票/轮廓）+ 候选生成 + quality 评分闭包 + merit 选择，全部在一个文件 |
| `crop/strategies.ts`   | 1113 | 9 个独立裁剪策略函数，零共享基础设施，各自局部算中位数/分位/ink 对比度                  |
| `correction/types.ts`  | 297  | 选项、诊断、worker 协议、几何类型、metadata 五类混存                                    |
| `correction/client.ts` | 340  | 路由 + worker 池状态机 + 回退链 + 超时管理                                              |

### H4. 模块级可变单例状态

- `correction/client.ts`：`workers Map` / `sequence` / `generation` / 队列 /
  `lowMemoryPromise` 全部是模块级 `let`——无法多实例、无法重置、测试困难；
- `orientation/webgl.ts:14`：模块级 `sessionPromise` 缓存（含 catch 置 null 的
  自旋 hack）；`workers/standard.worker.ts` 同样有模块级 `cvPromise`/session 缓存；
- `core/opencv.ts`：thenable 黑洞 hack（延迟解析的 OpenCV 模块包装）。

三处「惰性单例 + 失败重置」逻辑平行存在，应统一为一个缓存/池设施。

### H5. 构建产物与入口不一致

`package.json` 主 `exports` 指向 `./src/*.ts`（源码直出，消费方需自行编译 TS），
`publishConfig.exports` 却映射到 `dist/`。发布态与开发态入口分裂，
下游若依赖主 exports 会拿到源码而非构建产物。

### M1. OpenCV Mat 生命周期手工管理

`contour.ts`、`preprocess.ts`、`segment-onnx.ts`、`stain.ts`、`contrast.ts`、
`sharpen.ts`、`standard.worker.ts` 中大量 `new cv.Mat()` + `try/finally delete()`
样板（`contrast.ts:47-112` 一个函数 9 个 Mat）。漏 delete 即 WASM 内存泄漏，
且样板噪音大。

### M2. Worker 编排平行重复

`standard.worker.ts`（472 行）与 `low-memory.worker.ts`（162 行）共享
「解码 → 预览 → skew → 方向 → 决策 → processDocumentSurface → 回退编码」
结构与 metadata/timings 组装模式，但各写一遍；`shared.ts` 只抽了协议绑定与
预览/阈值常量，编排骨架未抽。

### M3. 中文文案硬编码

错误消息（「请选择非空图片文件」「缺少图片数据」等）与诊断阶段名
（如 types.ts 注释里的「几何方案」快照名）散落逻辑中，无集中文案表，
未来 i18n 或多语言宿主集成时无处收口。

### M4. 能力检测分散

`core/capability.ts` + `core/opencv.ts` + 各模块内 `typeof cv.xxx === "function"`
探测（如 `contrast.ts:38-44` 的 canClahe 五连探测、`perspective.ts:286-288`）
三套风格并存。

### L1.（正面观察）对称设计值得保留

- `clean/` 与 `enhance/` 完全对称：`apply*ToSurface`（就地、零重编码）+
  `*ImageFile`（经 `runSurfaceTransform`）+ `DEFAULTS/estimate/resolve`，
  且都复用 `core` 的 `resolveAutoParams` 泛型——这是好设计，
  可进一步共享 resolved-params 管道而非各写一份 index；
- 诊断系统（`DiagnosticSink`/`DiagnosticReporter`，按 source 分路由、
  snapshot 可选）接口设计干净；
- worker 三级回退链（standard → low-memory → compatibility）语义清晰。

---

## 3. 调整建议

### P0 — 工具层提取（行为保持的纯重构，收益最大）

**新增/扩展 `core` 下的工具模块**（全部必须保持 ES5 可编译，供 IE11 路径使用）：

1. **`core/pixel.ts` 扩展为唯一像素数学源**
   - 亮度：唯一 `luminance(data, i)`（Rec.601 整数版），8 处内联全部改为调用；
   - chroma：唯一实现，**先裁决 `edge-cleanup.ts` 本地 `chroma()` 与
     `pixelChroma` 的语义差异**（两者阈值用法不同），统一后再删本地版；
   - `round2`/`round3`/`clamp`/`clampByte` 收口，删 `math.ts`、`image-stats.ts`、
     `diagnostics.ts` 的本地 `round`。

2. **`core/stats.ts`（新）**：`histogramPercentile`、`listPercentile`、`median`、
   `quantile`、`trimmedMeanRgb` 单一实现；`skew.ts`/`strategies.ts`/`stain.ts`/
   `frame-padding.ts`/`image-stats.ts` 的内联 sort+分位全部改为调用。

3. **`core/sampling.ts`（新）**：封装 7+ 处重复的降采样取样模式——

   ```ts
   sampleSurface(src: CanvasSurface, maxSide: number): { surface; imageData }
   // 内部统一 createSurface/getContext2d/drawImage/getImageData/releaseSurface
   ```

   同时**统一 canvas 创建**：`webgl.ts` 与 `shared.ts` 的裸
   `document.createElement`/`new OffscreenCanvas` 改走 `core/surface.ts`
   （或 core 提供 `createAnalysisCanvas()` 供非主线程场景使用）。

4. **`core/regions.ts`（新）**：
   - `labelComponents(mask, w, h)`：单一 BFS 连通域（stain/strategies/scanner 三处复用）；
   - `isRedInk(r,g,b)` / `isWarmTint(r,g,b)`：具名化 4+ 处内联的红章/暖色公式；
   - `borderBand(side, band, length)`：四边扫描抽象，返回
     `{ index(z,t), reverse }`，替换 strategies×3 + edge-cleanup×3 的闭包。

5. **`core/quad.ts`（新）或并入 `geometry/math.ts`**：唯一
   `orderQuadClockwise`（合并 contour.ts 与 segment-onnx.ts 两版，
   以带 `normalized` 参数的版本为准）。

6. **`correction/geometry/normalize.ts`（新）**：共享模型输入归一化
   （mean/std + resize + center-crop），`predict.ts` 两个版本与 `webgl.ts`
   三处循环收口为一份；`EARLY_EXIT_*` 常量移到此处单一导出。

7. **方向阈值单一来源**：`isOrientationAccepted`/`directionAccepted` 合并到
   `geometry/math.ts`（或 `workers/shared.ts` 导出、refine.ts 复用），
   0.6/0.3/0.75 只定义一次。

8. **`core/resample.ts`（可选）**：bilinear 权重单一实现，
   `background.ts` 与 `perspective.ts` 复用。

> ⚠️ 执行顺序：**先统一语义、再删重复**。重复实现之间存在细微差异
> （edge-cleanup 两套 chroma、`round(3)` vs `round2`、scanner 的 `max-min`
> saturation），直接合并会改变算法行为；每处替换应单独提交并跑回归。

### P1 — 拆分巨型文件与修正分层

9. **`scanner.ts`（1012 行）三分**：
   - `geometry/scanner/lines.ts`：Hough、基线投票、轮廓提取；
   - `geometry/scanner/candidates.ts`：候选生成 + quality 评分 + merit/selectBest；
   - `geometry/scanner/index.ts`：编排（保持 `scanDocument` 导出签名不变）。

10. **`strategies.ts`（1113 行）拆分**：
    - `crop/strategies/shared.ts`：ink 对比度、局部统计、四边扫描（用 P0 的工具）；
    - 9 个策略各自一文件（content/dark-frame/blank-sheet/wide-margin/
      receipt/rim/scanner-inset/gray-sheet/uniform-rim）；
    - `strategies.ts` 退化为注册表/编排器，对外 API 不变。

11. **`correction/types.ts`（297 行）拆分**：
    `types/options.ts`、`types/diagnostics.ts`、`types/protocol.ts`（worker 消息）、
    `types/result.ts`（metadata/result），`types.ts` 只做 re-export，
    保持现有 import 路径兼容。

12. **`core/pipeline.ts` 上移**：移到 `src/pipeline.ts`（顶层编排层，与
    `index.ts` 同级）或并入 `legacy/` 的入口装配；`core` 恢复为叶子层。
    `index.ts` 与 `legacy/browser-entry.ts` 改 import 路径即可，行为不变。

### P1 — 状态与资源管理收口

13. **`WorkerPool` 类抽取**（`correction/client.ts`）：把 workers Map、
    sequence、generation、队列、回退链、30s webgl 超时封进类实例；
    模块导出默认实例保持 `correctImageFile` 等 API 不变。
    **这是风险最高的改动**（并发/回退状态机），建议最后做并配全面回归。

14. **统一模型/模块缓存**（`core/model-cache.ts` 新）：
    `cachedSession(loader)` 泛型（含失败置 null 重试），替换
    `webgl.ts` sessionPromise、`standard.worker.ts` cvPromise、
    `core/opencv.ts` thenable hack 三处平行实现。

15. **Mat 生命周期助手**（可选，低风险）：`withMats(cv, fn)` 或
    `MatScope`（自动收集 delete），替换 contrast/sharpen/stain/segment-onnx/
    worker 中的 try/finally 样板；先在一个文件试点。

16. **Worker 编排模板**：`workers/pipeline.ts` 抽
    `runDocumentPipeline(scope, payload, steps)` 骨架
    （decode→preview→analyze→process→encode + metadata/timings 组装），
    standard/low-memory 只注入各自的分析步骤。

### P2 — 构建与文案

17. **修正 `package.json` exports**：主 exports 指向 `dist/`（与 publishConfig
    对齐），开发态用 `exports.development` 条件或单独 `src` 导出；
    需与下游消费方/构建脚本协调后再改。

18. **legacy API 面生成**：`legacy/browser-entry.ts` 手工列举 12 个导出，
    易漂移；改为从单一 manifest（或 `index.ts` 的导出表）生成。

19. **文案集中化**：错误消息与诊断阶段名收进 `src/messages.ts`
    （或 `core/messages.ts`），逻辑只引用 key；为未来 i18n 留口。

20. **能力探测统一**：`core/capability.ts` 提供 `hasClahe(cv)`/`hasPerspective(cv)`
    等具名探测函数，替换各模块内联 `typeof cv.xxx` 链。

---

## 4. 优先级与风险评估

| 项                                               | 收益                  | 风险                             | 建议顺序         |
| ------------------------------------------------ | --------------------- | -------------------------------- | ---------------- |
| P0 工具提取（1-8）                               | ★★★★★ 消除 30+ 处重复 | 低（纯重构），但需先裁决语义差异 | 第一批，逐处提交 |
| P1 scanner/strategies/types 拆分（9-11）         | ★★★★ 可维护性         | 低（文件移动 + import 改写）     | 第二批           |
| P1 pipeline 上移（12）                           | ★★★ 分层修复          | 低（import 路径）                | 与第二批同做     |
| P1 model-cache / Mat 助手 / worker 模板（14-16） | ★★★                   | 中                               | 第三批           |
| P1 WorkerPool（13）                              | ★★★ 可测试性          | **高**（状态机）                 | 最后做，配回归   |
| P2 exports 修正（17）                            | ★★ 发布正确性         | 中（影响下游）                   | 需协调后单独做   |
| P2 文案/探测/legacy manifest（18-20）            | ★                     | 极低                             | 随手做           |

**总体原则**：

1. 先「统一语义」再「删除重复」——重复实现间的细微差异（两套 chroma、
   round 精度、saturation 定义）必须先裁决，否则重构会静默改变算法行为；
2. 所有提取的工具必须通过 `vite.legacy.config.ts` 的 ES5 校验
   （`viteVerifyAssetsPlugin` 已兜底，但新代码应避免 ES2015+ 语法依赖）；
3. 每批改动后跑 `vp build` + legacy build + 现有回归（README 53 KB 中含
   使用示例，可作为行为基准）。

---

## 附：证据索引（关键重复位置）

- 亮度公式：`core/pixel.ts:20,26,43`、`core/image-stats.ts:48`、
  `geometry/preprocess.ts:29`、`geometry/skew.ts:10`、`crop/edge-cleanup.ts:43,240,370`
- chroma 并存：`crop/edge-cleanup.ts:241`（本地）vs `:1,415`（import pixelChroma）；
  `crop/bounds.ts:161`、`geometry/scanner.ts:113`、`core/image-stats.ts:230`
- round 三份：`core/pixel.ts:14`、`geometry/math.ts:38`、`correction/diagnostics.ts`
- orderQuadClockwise 两份：`geometry/contour.ts:20`、`geometry/segment-onnx.ts:16`
- EARLY_EXIT 双份：`orientation/predict.ts:11-12`、`orientation/webgl.ts:11-12`
- 方向阈值双份：`workers/shared.ts:14-16,23-29`、`orientation/refine.ts`
- 裸 canvas 创建：`orientation/webgl.ts:33`、`workers/shared.ts`
- 分层倒置：`core/pipeline.ts:1-2`（import ../clean、../correction/client.js、../enhance）
- 单例状态：`correction/client.ts`（模块级 workers/sequence/generation/queue）、
  `orientation/webgl.ts:14`（sessionPromise）
- exports 不一致：`package.json`（exports → ./src/*.ts vs publishConfig → dist）
