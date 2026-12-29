# image-tools

浏览器端文档图片处理库：方向识别、纠斜与透视校正、自动裁剪、底色与污渍清理、清晰度增强。所有计算都在本地浏览器完成，不上传图片。

本文分五部分：[功能与算法](#功能与算法)、[处理流程](#处理流程)、[结果元数据](#结果元数据)、[诊断事件](#诊断事件)和[问题排查](#问题排查)。仓库级的安装、命令和接入方式见[根目录 README](../../README.md)，浏览器回归脚本见 [tests/README.md](../../tests/README.md)。

## 入口与导出

| 子路径                              | 主要导出                                                                          | 说明                                             |
| ----------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------ |
| `image-tools`                       | `processImageFile`，以及下列全部导出                                              | 组合管线：纠偏、清理、增强，一次解码一次编码     |
| `image-tools/correction`            | `correctImageFile`、`warmupImageCorrectionWorker`、`disposeImageCorrectionWorker` | 纠偏主入口，自动选择运行路径                     |
| `image-tools/enhance`               | `enhanceImageFile`、`applyEnhanceToSurface`                                       | 单独使用清晰度增强                               |
| `image-tools/clean`                 | `cleanImageFile`、`applyCleanToSurface`                                           | 单独使用底色归一化与污渍清理                     |
| `image-tools/core`                  | 能力探测、解码、画布、OpenCV 与 ONNX Runtime 封装                                 | 供其它子模块和接入方复用                         |
| `dist/legacy/image-tools.compat.js` | `window.ImageTools`、`window.imageCorrectionClient`                               | IE11 与旧页面直接引用的 ES5 包，只含 Canvas 路径 |

导入 `image-tools` 时会把客户端挂到 `window.imageCorrectionClient`，并调用页面预先定义的 `window.registerImageCorrectionClient(client)`。

`correctImageFile(file, options)` 返回 `{ corrected, blob, metadata }`。`corrected === false` 时 `blob` 为 `null`，表示原图可直接使用。常用选项：

| 选项                  | 默认     | 作用                                                                                   |
| --------------------- | -------- | -------------------------------------------------------------------------------------- |
| `mode`                | `"auto"` | `auto`、`standard`、`low-memory`、`compatibility`                                      |
| `orientation`         | 开启     | 0°/90°/180°/270° 阅读方向识别                                                          |
| `orientationStrategy` | `"fast"` | `fast` 单视图足够确定时提前结束；`accurate` 总是跑四个旋转视图                         |
| `deskew`              | 开启     | 小角度纠斜、透视校正、纸边检测                                                         |
| `crop`                | 开启     | 自动内容裁剪与边缘清理                                                                 |
| `segmentation`        | 关闭     | `true` 启用内置 DocAligner 四角模型，或传入自定义模型配置（仅标准路径）                |
| `tools`               | —        | `limit`（1080/720/480 输出短边上限）、`padding`、`turn`、`fine`、`corners` 手动四角    |
| `clean` / `enhance`   | 关闭     | 裁剪后在同一张画布上追加清理与增强。`true` 按图片自动估算参数，见[自动参数](#自动参数) |
| `diagnostics`         | 关闭     | 逐阶段诊断事件，见[诊断事件](#诊断事件)                                                |

## 功能与算法

### 运行路径与回退

库有三条运行路径，区别在于用到的运行时：

| 路径            | 运行位置      | 几何分析                           | 方向模型                                                                  |
| --------------- | ------------- | ---------------------------------- | ------------------------------------------------------------------------- |
| `standard`      | 模块 Worker   | OpenCV WASM（Canny + HoughLinesP） | `models/inference.onnx`，ORT WASM，在 Worker 内执行                       |
| `low-memory`    | 经典 Worker   | 纯 TS 投影轮廓法                   | `models/inference-webgl.onnx`，ORT WebGL，在主线程执行后把结果传给 Worker |
| `compatibility` | 主线程 Canvas | 纯 TS                              | 同 `low-memory`，WebGL 不可用时跳过方向识别                               |

`auto` 的选择规则（`correction/client.ts`）：

- 缺少 Worker、`createImageBitmap`、`OffscreenCanvas.convertToBlob` 等能力时，直接走 `compatibility`。
- 支持 WASM SIMD，且不是 32 位浏览器或 Chromium ≤ 110 时，走 `standard`；否则走 `low-memory`。

选定路径失败后依次回退：`standard → low-memory → compatibility`，每次失败的原因都会累积到 `metadata.fallbackReason`。

### 方向识别（`correction/orientation/`）

模型是 4 分类文档方向分类器，类别为 0°、90°、180°、270°，输入 224×224，按 ImageNet 均值和方差归一化。

1. **整页预测**：短边缩放到 256 后取中心 224×224。`fast` 策略下单视图置信度 ≥ 0.92 且领先第二名 ≥ 0.65 时直接返回；否则把输入再旋转 90°、180°、270° 各跑一次，四个视图对齐后求平均（`aggregateOrientation`）。
2. **文字切块投票**（`resolveDirection` / `predictTextTiles`）：中心裁剪可能落在空白纸面或圆形印章上，此时整页结论不可靠。整页结果未达到“接近确定”（置信度 ≥ 0.9、领先 ≥ 0.8、视图一致性 = 1）时，在约 768px 的采样图上按局部对比度统计文字笔画密度，红色印章像素不计入，取 3 个最密集且互不重叠、边长为短边 40% 的方块分别预测。至少两块达到接受阈值、方向一致且没有任何一块明确反对时，以切块结论为准。
3. **兜底细化**（`refineDirection`）：切块投票不成立且整页结果未被接受时，再尝试长图中文字较多的一半，以及暖色小票区域。
4. **低光照重试**（仅 `standard`）：以上结果仍未被接受且预览图偏暗、低对比或光照不均时，在光照归一化加 CLAHE 的分析副本上再预测一次，只有置信度明显更高时才替换。

接受条件：置信度 ≥ 0.6、领先第二名 ≥ 0.3、视图一致性 ≥ 0.75（`directionAccepted`）。未被接受时不旋转。

### 纠斜角度（`correction/geometry/skew.ts`、`math.ts`）

- **标准路径**：在最长边 768px 的预览图上做 Canny 边缘和 HoughLinesP 直线检测，把每条线的角度折算到 ±45° 内，按线长加权取中位数，再用加权中位绝对偏差（MAD）衡量一致性。图片偏暗或光照不均时，会在光照归一化加 CLAHE 的副本上用自适应阈值重测，结果更可信才替换。
- **低内存与兼容路径**：投影轮廓法。取暗且上下有明显边缘的像素，在 ±10° 内以 0.25° 步长倾斜投影，选行直方图最尖锐的角度。
- **采用条件**：小角度为 0.3°～10°，至少 8 条线且置信度 ≥ 0.65。10°～30° 的大角度候选需要至少 20 条线、置信度 ≥ 0.9、MAD ≤ 1，并且在按该角度旋转后的预览图上复测，残余角度不超过 0.75° 才采用（`largeAngleVerified`）。

### 文档边界与透视（`correction/geometry/scanner.ts`、`contour.ts`、`segment-onnx.ts`）

`scanDocument` 在最长边 560px 的灰度图上生成候选四边形，逐个评分，选出最优方案：

| 候选来源                                   | 说明                                                       |
| ------------------------------------------ | ---------------------------------------------------------- |
| `保留原图 / 仅阅读方向`                    | 基准方案，即不做几何变换                                   |
| `仅小角度纠偏`                             | 文字基线、表格线中位角在 0.35°～15° 之间时生成             |
| `结构消失点透视 100%/70%/45%`              | 横、纵两组结构线各自拟合出线族后，按消失点反推透视         |
| `亮区轮廓`                                 | Otsu 阈值后的亮色连通区域                                  |
| `内部纸边组合`、`三边与安全外沿`           | 纸边 Hough 线组合成四边，允许缺一边                        |
| `OpenCV 多通道轮廓`、`OpenCV 背景色距前景` | 仅标准路径：LAB 三通道闭运算边缘，以及按外圈背景色分离前景 |
| `ONNX 文档分割 (DocAligner)`               | 仅在开启 `segmentation` 时：四角热力图模型                 |

每个候选都要通过安全检查，否则记为拒绝。拒绝原因会写进诊断信息，可在 playground 的“检测调试”面板查看：

- `拉伸或白边过大`：局部缩放比 > 2.6、拉伸 > 1.75，或空白超过 30%。
- `有内容或结构线可能被切掉`：变换后丢失 1.2% 以上的墨迹、12% 以上的结构线，或者丢失的墨迹扎堆、包含彩色印章。
- `结构改善不足`、`纸边变换使结构变差`、`神经网络透视使文档结构变差`：变换后结构线残差、平行度、基线离散度没有改善。
- `连续纸边证据不足`：四条边里少于三条有连续的亮纸与暗背景对比。

通过检查的候选按“结构残差改善、纸边证据、去除的背景面积”减去“墨迹损失、空白、拉伸”打分，得分最高者胜出。没有候选胜过基准时保留原图几何，`metadata.geometry` 为 `保留原图 / 仅阅读方向`。

### 渲染、旋转与裁剪

代码位于 `correction/render/` 和 `correction/crop/`，各步骤的执行顺序和生效条件见[核心管线](#核心管线)。

1. **透视渲染**：有 OpenCV 时用 `warpPerspective`，否则用纯 TS 双线性插值（主线程按 16ms 分片，避免卡住页面）。`仅小角度纠偏` 方案转出的三角空白区会用纸边颜色填充（`paperPaddingPixels`）。
2. **残余纠斜**：采用 ONNX 分割四角后，再测一次残余倾斜（0.35°～8°），确认能改善行对齐后并入旋转步骤。
3. **旋转**：阅读方向、已验证的大角度、兜底纠斜角、残余倾斜以及 `tools.turn` / `tools.fine` 合成一次旋转，只重采样一次。
4. **自动裁剪**（`cropBounds`）：在最长边 1000px 的采样图上依次尝试以下策略，命中即停，结果记入 `cropKind`：
   - `insetReceipt`：中性背景上的暖色小票。
   - `frame`：扫描件的宽暗边框，内侧纸边的缺口会按纸色补齐（`framePaddingRuns`）。
   - `blankSheet`：带清晰接缝的大块空白纸。
   - `content`：按文字墨迹局部对比度求内容框，再把框外的红色印章、彩色笔迹和成簇的高对比像素扩进框内。
   - `narrowRim` / `scanner`：找不到内容框或内容框超过全图 97% 时的兜底，只裁掉窄的黑白混合边或扫描仪条纹。
   - 以上都不成立，或裁剪框等于整图时不裁剪，`cropKind` 为 `null`。
5. **边缘清理**（`cleanThinEdges`）：清除贴边的细黑线、阴影楔形和折角，像素数记入 `thinEdgePixels`。

### 底色清理（`clean/`）

- **光照归一化**：在最长边约 280px 的图上用椭圆核闭运算加高斯模糊估计纸面光照场，原图按光照场做除法归一化，再按 `backgroundStrength` 与原图混合。可去除阴影、发黄和亮度渐变。
- **污渍与黑点**：先做可选的中值去噪，只作用于比邻域更暗的孤立像素。再在比局部纸色暗的中性色连通域中，筛选尺寸不超过 `maxStainSize`、外圈至少 82%～92% 是干净纸面的区域，有 OpenCV 时用 Telea 修复，否则填充外圈纸色。彩色印章、蓝色笔迹和成段文字不会被清除；但句号、小数点这类孤立小点只靠尺寸区分，`maxStainSize` 超过笔画宽度时也会被当作污渍清掉。

### 清晰度增强（`enhance/`）

- **局部对比度**：有 OpenCV 时只对 LAB 亮度通道做 CLAHE，亮白纸面权重渐降到零，避免出现块状噪点；否则用 1.5%～98.5% 分位数做直方图拉伸。
- **锐化**：USM 反锐化掩膜，排在对比度之后，避免锐化光晕再被对比度拉伸放大一次。有 OpenCV 时用高斯模糊，否则用可分离的盒式模糊。亮度差低于 `threshold` 的平坦区域不锐化。

### 自动参数

代码位于 `core/image-stats.ts`、`clean/auto.ts`、`enhance/auto.ts`。清理和增强启用后，先测量当前画布，再把测量值换算成参数，所以同一份配置对干净扫描件和阴影翻拍件会给出不同力度。

```ts
// 全部自动
await correctImageFile(file, { clean: true, enhance: true });
// 部分手动：给出的字段原样使用，其余字段仍自动估算
await correctImageFile(file, { clean: true, enhance: { sharpen: 0.4 } });
// 关闭自动：未给出的字段使用固定默认值
await correctImageFile(file, { clean: { auto: false }, enhance: { auto: false } });
```

规则：

- 调用方给出的字段总是优先，`{}` 与 `true` 等价。
- 只影响已关闭子步骤的字段不估算：`normalizeBackground: false` 时不估算 `backgroundStrength`；`removeStains: false` 时不估算污渍灵敏度、尺寸和去噪；`sharpen: 0` 时不估算 `radius`、`threshold`；`contrast: 0` 时不估算 `clahe`。所有字段都已确定时不测量图片，没有额外开销。
- 显式传 `normalizeBackground: true`，而底色强度被估算为 0（纸面本来就干净）时，强度取 0.4，保证开关有效。
- 实际参数、哪些字段是自动估算的、测量值，都写在 `metadata.cleanParams` / `metadata.enhanceParams` 的 `{ params, autoFields, stats }` 中；单独调用 `applyCleanToSurface` 等函数时在返回值的 `params` 里。`底色清理`、`清晰度增强` 诊断事件携带同样的内容。

**测量**（`measureDocumentImage`）。全局指标跨步采样约 25 万个点，笔画和噪声在原分辨率的 256px 窗口上测量（全图 4×4 个窗口，取墨迹最多的 4 个和最少的 3 个），采样量与图片尺寸无关：

| 指标                    | 测量方法                                                                         | 反映的问题                   |
| ----------------------- | -------------------------------------------------------------------------------- | ---------------------------- |
| `paperLevel`            | 全图分 12×12 格，每格取亮度 90 分位作为局部纸色，再取各格中位数                  | 纸面整体发灰                 |
| `unevenness`            | 各格纸色的 95 分位减 10 分位                                                     | 阴影、光照渐变               |
| `paperTint`             | 纸面像素平均颜色的 RGB 极差                                                      | 纸张发黄、偏色               |
| `inkLevel` / `contrast` | 比所在格纸色暗 40 以上的像素取 25 分位作为笔画核心亮度；`contrast` 为纸色减墨色  | 文字发淡                     |
| `inkCoverage`           | 上述墨迹像素占比                                                                 | 是文字页还是照片、大色块     |
| `strokeWidth`           | 墨迹窗口内横、竖方向暗像素连续长度的中位数                                       | 尺寸类参数随分辨率和字号缩放 |
| `sharpness`             | 墨迹窗口内显著一像素亮度台阶的中位数除以 `contrast`，约等于 1 / 边缘宽度（像素） | 模糊                         |
| `noise`                 | 最平坦窗口的四邻域残差，按中位绝对偏差折算成标准差                               | 噪点、颗粒                   |
| `speckRatio`            | 比一笔还细、周围都是干净纸面的中性暗像素占比；检测半径约 0.6 笔画宽，标点不计入  | 灰尘多少                     |

**清理参数**（在裁剪后的画面上测量）：

| 参数                                         | 估算规则                                                                                                                                                          | 意图                                                                           |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `backgroundStrength` / `normalizeBackground` | 需求度 = max(`unevenness`/40, `paperTint`/30, (240 − `paperLevel`)/60)。小于 0.25 时为 0 且不归一化，否则为 0.4 + 0.5 × min(1, 需求度)；墨迹占比 > 30% 时再乘 0.6 | 干净白纸不动；40 级阴影、30 级偏色或比白纸暗 60 级时接近满强度；照片类页面减弱 |
| `stainSensitivity`                           | 基础 0.45，文字对比度 < 90 时为 0.3；`speckRatio` > 0.02 加 0.2，> 0.05 加 0.3；限 0.2～0.75                                                                      | 淡字接近纸色，检测越敏感越容易误删                                             |
| `maxStainSize`                               | 有文字时取 max(1, ⌊0.75 × `strokeWidth`⌋)；没有文字时取短边的 0.6%，限 4～24                                                                                      | 句号、小数点、i 上的点约一笔宽，上限低于笔画宽度它们才安全                     |
| `denoise`                                    | `noise` < 1.2 时为 0，否则为 (`noise` − 1.2)/5，限 0.1～0.6                                                                                                       | 只在有可见噪点时去噪                                                           |

**增强参数**（在清理后的画面上重新测量）：

| 参数        | 估算规则                                                                                                                                             | 意图                                                                               |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `contrast`  | 有文字时为 (180 − `contrast`)/120，限 0.1～0.9；没有文字时为 0.2                                                                                     | 黑字白纸几乎不动，淡字大幅提升                                                     |
| `clahe`     | `unevenness` > 12，或文字对比度 < 110                                                                                                                | 有残余光照不均或淡字时用局部均衡，否则全局拉伸                                     |
| `sharpen`   | 模糊度 = (边缘宽度 / max(2, `strokeWidth`) − 0.4)/0.8，限 0～1；强度 = (0.2 + 0.8 × 模糊度) × 噪声衰减，噪声衰减 = 1 − (`noise` − 1.5)/6，限 0.35～1 | 模糊相对笔画而言：3px 的边缘对 6px 笔画算清晰，对 2px 笔画就是糊；USM 同样放大噪声 |
| `radius`    | 0.5 + 0.3 × `strokeWidth`（未测到笔画时 1.2），模糊度 > 0.6 时再乘 1.3，限 0.8～3                                                                    | 光晕宽度与笔画匹配                                                                 |
| `threshold` | 2 + 1.8 × `noise`，限 2～18                                                                                                                          | 低于噪声幅度的起伏不锐化                                                           |

`auto: false` 时的固定默认值：清理为 `backgroundStrength` 0.7、`stainSensitivity` 0.5、`maxStainSize` 18、`denoise` 0.25；增强为 `sharpen` 0.65、`radius` 1.5、`threshold` 4、`contrast` 0.35、`clahe` 开启。注意固定的 `maxStainSize: 18` 不随笔画宽度变化，在普通分辨率的文字页上可能清掉标点。

## 处理流程

### 调用链总览

```mermaid
flowchart TD
  A["correctImageFile / processImageFile"] --> B{"能力探测 + mode"}
  B -->|standard| S["standard.worker.ts"]
  B -->|low-memory| W["主线程 WebGL 方向识别"] --> L["low-memory.worker.ts"]
  B -->|compatibility| C["compat.ts（主线程）"]
  S -- 失败 --> W
  L -- 失败 --> C
  S & L & C --> P["processDocumentSurface：缩放 → 几何扫描 → 透视 → 旋转 → 裁剪 → 清理 → 增强 → 编码"]
  P --> R["{ corrected, blob, metadata }"]
```

请求在客户端排队串行执行，同一时间只占用一份解码内存。Worker 单次请求超时 120 秒，主线程 WebGL 方向识别超时 30 秒。`disposeImageCorrectionWorker()` 会终止 Worker 并让排队中的请求失败。

### 标准路径（`workers/standard.worker.ts`）

| 步骤 | 处理内容                                                                                 | 关键产出                                                                                   |
| ---- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1    | 并行初始化 OpenCV WASM 与方向模型                                                        | `timings.initMs`；失败时报 `OpenCV 初始化失败` / `方向模型 初始化失败`，并回退到下一条路径 |
| 2    | 以 `imageOrientation: "none"` 解码，拒绝长宽比超过 20:1 的图片                           | `timings.decodeMs`                                                                         |
| 3    | 生成最长边 768px 的预览图，做 Hough 纠斜分析，必要时用增强副本重测；大角度候选旋转后复测 | `deskewAngle`、`deskewConfidence`、`largeAngleVerified`                                    |
| 4    | 方向识别：整页 → 文字切块投票 → 兜底细化 → 低光照重试                                    | `orientation*`、`timings.orientationMs`                                                    |
| 5    | 可选 ONNX 文档分割                                                                       | `segmentation*`、`timings.segmentationMs`                                                  |
| 6    | 纠偏决策：方向是否接受、纠斜是否采用                                                     | 诊断事件 `纠偏决策`                                                                        |
| 7    | 进入[核心管线](#核心管线)，传入方向、已验证的大角度、兜底纠斜角和分割四边形              | `geometry`、`cropKind`、`outputWidth/Height` 等                                            |
| 8    | 第 7 步抛错且未要求手动四角、清理、增强等功能时，退回只做方向加纠斜的基础旋转            | `geometryFallbackReason`                                                                   |

### 低内存路径（`workers/low-memory.worker.ts`）

1. 主线程先用 WebGL 模型完成方向识别，流程与标准路径的第 4 步相同（不含低光照重试），结果随请求传给 Worker。模型加载失败时继续处理，此时 `orientationAvailable: false`。
2. Worker 解码后，在 768px 预览图上用投影轮廓法求纠斜角度。
3. 调用同一个 `processDocumentSurface`，但不使用 OpenCV 轮廓和 ONNX 分割候选。

### 兼容路径（`compat.ts`）

1. 用 `<img>` 解码，优先 `createObjectURL`，失败时退回 `FileReader`。
2. 调用方提供了 `predictOrientation` 时识别方向（正常入口会传入 WebGL 识别函数；IE11 独立包不含模型）。
3. 调用 `processDocumentSurface`。处理抛错时依次降低输出上限到 1080、720、480 重试，降级后 `degraded: true`。

### 核心管线

三条路径完成解码、纠斜分析和方向识别后，都把原始位图交给 `correction/processor.ts` 的 `processDocumentSurface`。路径只传入“建议”：已接受的阅读方向和已验证的大角度合成 `rotation`，未经扫描验证的小角度纠斜作为 `fallbackDeskew`。最终画面在这里决定，下面的顺序直接影响效果。

```mermaid
flowchart TD
  S0["0 缩放到工作分辨率"] --> S1["1 几何扫描（原始朝向）"]
  S1 --> S2{"2 有候选胜过基准？"}
  S2 -- 是 --> S3["3 透视渲染（第 1 次重采样）"]
  S3 --> S3b["3b 分割四角时测残余倾斜"]
  S2 -- 否 --> S2b["兜底纠斜角通过行对齐检查后并入旋转"]
  S3b --> S4["4 合成旋转（第 2 次重采样）"]
  S2b --> S4
  S4 --> S5["5 自动裁剪（只拷贝像素）"]
  S5 --> S6["6 贴边清理"]
  S6 --> S7["7 底色清理"]
  S7 --> S8["8 清晰度增强"]
  S8 --> S9{"9 有任何变化？"}
  S9 -- 是 --> E["编码一次（JPEG 0.92 / PNG）"]
  S9 -- 否 --> N["corrected: false，blob: null"]
```

| 步骤 | 做什么                                                                                                                                                                                                       | 生效条件                            | 元数据                                           | 诊断事件                   | 耗时            |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- | ------------------------------------------------ | -------------------------- | --------------- |
| 0    | 按 1600 万像素、最长边 8192 缩放；`tools.limit` 为 1080/720/480 时短边不超过该值、长边不超过其 16:9 倍。铺白底消除透明区域                                                                                   | 总是                                | `resized`、`originalWidth/Height`                | —                          | —               |
| 1    | 有 `tools.corners` 时直接用手动四角（必须是 0～1 范围内的凸四边形，否则抛错）；否则收集外部四边形（ONNX 分割，以及 OpenCV 轮廓），交给 `scanDocument` 在 560px 上生成并评分候选                              | 图片两边都不小于 24px               | —                                                | `文档几何扫描`             | `scanMs`        |
| 2    | 判断是否采用几何变换：手动四角，或胜出候选不是基准方案。未采用时，路径给的 `fallbackDeskew` 要在 900px 采样图上证明能让文字行投影更集中，才作为 `legacyDeskew` 并入旋转                                      | 总是                                | `geometry`、`perspectiveApplied`、`legacyDeskew` | `几何方案`                 | —               |
| 3    | 按四角做透视变换，输出尺寸取四边形对边的较长者，再受第 0 步上限约束。有 OpenCV 用 `warpPerspective`，否则用纯 TS 双线性插值；`仅小角度纠偏` 方案转出的空白三角用纸边颜色填充                                 | 第 2 步采用了几何变换               | `renderBackend`、`paperPaddingPixels`            | —                          | `renderMs`      |
| 3b   | 在 768px 预览上用 Hough 再测一次倾斜：至少 8 条线、置信度 ≥ 0.72、角度 0.35°～8°，并且通过行对齐检查才并入旋转                                                                                               | 胜出候选来自 ONNX 分割，且有 OpenCV | —                                                | `分割后残余纠斜`           | 计入 `renderMs` |
| 4    | 合成角度 = −`rotation` + `tools.turn` + `tools.fine`（限 ±30°）− `legacyDeskew` − 残余倾斜。画布扩展为旋转外接矩形并铺白底，再受第 0 步上限约束                                                              | 合成角度不为 0                      | —                                                | `几何方案` 中的 `rotation` | 不单独计时      |
| 5    | `cropBounds` 在 1000px 采样图上按策略顺序找裁剪框（见[渲染、旋转与裁剪](#渲染旋转与裁剪)），`tools.padding`（默认 0.05，范围 0～0.2）控制留白。框小于 8px 或等于整图时放弃；`frame` 策略的纸边缺口按纸色补齐 | `crop !== false`                    | `cropKind`、`cropRectangle`、`framePaddingRuns`  | `自动裁剪`                 | `cropMs`        |
| 6    | `cleanThinEdges` 清除贴边细黑线、阴影楔形和折角                                                                                                                                                              | `crop !== false`，且短边 ≥ 64px     | `thinEdgePixels`                                 | `自动裁剪`                 | 计入 `cropMs`   |
| 7    | 测量裁剪后的画面并估算未给出的参数，再先光照归一化、后去污渍与黑点                                                                                                                                           | `clean` 为 `true` 或对象            | `cleanApplied`、`cleanParams`、`stainsCleaned`   | `底色清理`                 | `cleanMs`       |
| 8    | 重新测量清理后的画面并估算未给出的参数，再先局部对比度（CLAHE 或分位数拉伸）、后 USM 锐化                                                                                                                    | `enhance` 为 `true` 或对象          | `enhanceApplied`、`enhanceParams`                | `清晰度增强`               | `enhanceMs`     |
| 9    | 以上任一步产生变化（缩放、透视、旋转、裁剪、贴边清理、清理、增强）才编码；输入是 PNG 时输出 PNG，否则输出质量 0.92 的 JPEG。`tools.keepCropSource` 额外输出裁剪前画面                                        | 总是                                | `outputWidth/Height`、`corrected`                | —                          | `encodeMs`      |

`deskew: false` 时第 1 步不生成 `仅小角度纠偏` 和 `结构消失点透视` 候选，也不加入 OpenCV 轮廓；纸边类候选仍参与评分，但第 2 步不再使用兜底纠斜角，第 3b 步也会跳过。

**顺序背后的约束**（评估效果时最常需要回到这里）：

- **分辨率在第 0 步就确定了。** 后续所有分析和渲染都在工作分辨率上进行，`tools.limit` 越小处理越快，但细小文字越容易糊。
- **几何扫描看到的是原始朝向。** 阅读方向的 90° 旋转在第 4 步才执行，所以扫描候选和 playground 叠加层的坐标都属于未旋转的原图；`cropRectangle` 则属于旋转后、裁剪前的画面。
- **透视与兜底纠斜二选一。** 透视已经把纸面拉正时，再叠加路径测得的倾斜角会造成二次倾斜，所以兜底角只在没有候选胜出时使用，并且还要通过行对齐检查。分割四角是例外：模型只负责框出纸张，不保证文字水平，因此单独再测一次残余倾斜。
- **所有角度只做一次旋转。** 全程最多两次插值（透视一次、旋转一次），裁剪只拷贝像素，避免反复重采样让文字发虚。如果发现结果偏软，先看 `perspectiveApplied` 和合成角度是否同时存在。
- **先旋转再裁剪。** 裁剪在最终朝向上找内容框，旋转产生的白色三角会被当作空白边裁掉；如果白角残留，问题在第 5、6 步，不在旋转。
- **清理和增强排在裁剪、贴边清理之后。** 自动参数的测量、光照场和 CLAHE 直方图都只该统计纸面：放在裁剪之前，桌面背景会被当成极不均匀的纸面，把底色强度推满；贴边的黑线和阴影楔形会被当成污渍，或拉低对比度统计。反过来，几何步骤也不应该吃增强后的图，锐化光晕会干扰纸边和结构线检测。
- **清理排在增强之前。** 光照归一化先把纸面拉平，增强才不会把阴影边界当成细节放大；锐化会让灰尘和污渍的边缘变硬，更难与文字区分。清理内部先归一化再去污渍，因为污渍检测以局部纸色为参照，阴影下的纸先被提亮，阈值才一致。
- **增强在清理之后重新测量。** 清理会改变纸色、文字对比度和噪声（除法归一化会放大暗处噪声），沿用清理前的测量会高估需要的对比度。例如一张阴影单据清理前文字对比度为 97、清理后为 132，自动对比度相应从 0.69 降到 0.4。
- **只在末尾编码一次。** 中间步骤都在画布上进行，不会累积 JPEG 压缩损失。

**单独评估某一步**：`tools.corners` 固定第 1 步的结果，用来区分检测问题和渲染问题；`crop: false` 跳过第 5、6 步；`deskew: false` 收窄第 1 步并关闭第 2 步的兜底纠斜和第 3b 步；不传 `clean` / `enhance` 跳过第 7、8 步，把 `cleanParams.params` 原样作为手动参数传回可以固定第 7 步、单独调第 8 步。配合 `timings` 和[诊断事件](#诊断事件)，就能把耗时或效果问题定位到具体步骤。

## 结果元数据

排查时先看 `metadata`。playground 会把它完整显示在“检测调试 → 实际处理参数”中。

| 关注点   | 字段                                                                                                                                | 解读                                                                                                                      |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 实际路径 | `requestedMode`、`processingMode`、`fallbackReason`                                                                                 | 两者不同说明发生了回退，原因按顺序用 `/` 连接                                                                             |
| 方向     | `orientationAvailable`、`orientation`、`orientationConfidence`、`orientationMargin`、`orientationConsistency`、`orientationApplied` | `orientationAvailable: false` 表示模型没有加载成功；`orientationApplied: false` 而 `orientation` 非 0，说明未达到接受阈值 |
| 纠斜     | `deskewAngle`、`deskewConfidence`、`deskewApplied`、`largeAngleVerified`、`verificationAngle`、`legacyDeskew`                       | `legacyDeskew` 非 0 表示未采用任何候选，退回了验证过的小角度旋转                                                          |
| 几何方案 | `geometry`、`perspectiveApplied`、`renderBackend`、`paperPaddingPixels`                                                             | `geometry` 为胜出候选的名称，对应上文候选来源表                                                                           |
| 分割     | `segmentationApplied`、`segmentationConfidence`、`segmentationQuad`                                                                 | 只有开启 `segmentation` 才会出现                                                                                          |
| 裁剪     | `cropKind`、`cropRectangle`、`framePaddingRuns`、`thinEdgePixels`                                                                   | `cropRectangle` 为裁剪前坐标系中的 `[left, top, width, height]`                                                           |
| 清理增强 | `cleanApplied`、`enhanceApplied`、`cleanParams`、`enhanceParams`、`stainsCleaned`                                                   | `*Params.autoFields` 列出自动估算的字段，`*Params.stats` 是估算依据；`stainsCleaned` 异常大时检查 `maxStainSize`          |
| 尺寸     | `originalWidth/Height`、`outputWidth/Height`、`resized`、`degraded`                                                                 | 超过 1600 万像素或设置了 `tools.limit` 时会缩小                                                                           |
| 异常     | `geometryFallbackReason`                                                                                                            | 几何处理抛错后走了基础旋转兜底                                                                                            |
| 耗时     | `timings.*Ms`                                                                                                                       | 依次为 init、decode、skew、orientation、segmentation、scan、render、crop、clean、enhance、encode、total                   |

## 诊断事件

`metadata` 只给出最终结果。想知道每一步为什么这样决定（例如方向由哪种方式确定、哪些候选被拒绝、为什么回退），开启 `diagnostics`：

```ts
// 输出到 console.debug，格式为 "[image-tools] +耗时 来源 · 阶段"
await correctImageFile(file, { diagnostics: true });

// 交给回调，例如上报到日志系统
await correctImageFile(file, { diagnostics: (event) => logs.push(event) });

// 指定详细程度
await correctImageFile(file, {
  diagnostics: { level: "verbose", onEvent: (event) => console.table([event]) },
});

// 附带每一步之后的画面（长边 640px）
await correctImageFile(file, {
  diagnostics: { snapshots: 640, onEvent: (event) => event.snapshot && show(event.snapshot) },
});
```

| 取值                            | 行为                                                                                         |
| ------------------------------- | -------------------------------------------------------------------------------------------- |
| 不传 / `false`                  | 关闭。Worker 不发送任何诊断消息，没有额外开销                                                |
| `true`                          | `basic` 级别，输出到 `console.debug`                                                         |
| 函数                            | `basic` 级别，每个事件调用一次                                                               |
| `{ level, onEvent, snapshots }` | `level` 为 `"basic"`（默认）或 `"verbose"`；`onEvent` 缺省时输出到控制台；`snapshots` 见下文 |

每个事件的结构为 `{ source, stage, details, elapsedMs, snapshot? }`：`source` 是 `client` 或产生事件的路径名，`elapsedMs` 从本次请求开始计时（在调用线程上计算，Worker 内的事件也可以直接比较）。回调抛出的异常会被吞掉，不影响处理结果。`processImageFile` 和 IE11 独立包同样接受这个参数。

**步骤快照**：`snapshots: true`（长边 480px）或一个数字（64～2048）开启后，[核心管线](#核心管线)每完成一步，对应事件都会带上 `snapshot`（`ImageData`），`details.size` 是该步之后的实际画面尺寸。带快照的阶段依次为 `工作分辨率`、`几何方案`（在未变换的画面上用绿框标出选中的四边形）、`透视渲染`、`旋转`、`自动裁剪`、`底色清理`、`清晰度增强`；没有执行的步骤不出现。每一步多一次缩小绘制和像素拷贝，Worker 路径还要把像素传回主线程，只建议排查时开启。

| 来源                           | 阶段                                                                 | `details` 中的关键内容                                                                                       |
| ------------------------------ | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `client`                       | `路由选择`                                                           | 请求模式、选定路径、回退顺序、能力探测结果                                                                   |
| `client`                       | `跳过路径`、`路径失败`                                               | 被跳过或失败的路径及原因，对应 `fallbackReason` 中的每一段                                                   |
| `client`                       | `处理完成`                                                           | 最终路径、`corrected`、总耗时                                                                                |
| `standard`                     | `并行初始化 OpenCV 5.0 与 ONNX 方向模型`、`运行库就绪，开始解码图片` | 初始化耗时、方向模型是否可用                                                                                 |
| `standard`                     | `整页方向预测`                                                       | 整页四视图结果；`input` 指明用的是普通预览图还是大角度预对齐后的预览图                                       |
| 三条路径                       | `方向复核`                                                           | `decision`（整页结果已饱和 / 文字切块投票 / 沿用整页结果 / 兜底细化）、`base`、`result`、每个切块的 `votes`  |
| `standard`                     | `低光照方向重试`、`方向复核失败，沿用整页结果`                       | 重试结果与是否采用；复核异常原因                                                                             |
| `low-memory` / `compatibility` | `主线程方向识别失败`、`方向识别失败`                                 | WebGL 模型加载或推理失败的原因                                                                               |
| 三条路径                       | `纠偏决策`                                                           | 纠斜分析（含增强预览重测 `enhancedSkewRetry`、大角度复测 `verification`）、方向是否接受                      |
| `standard`                     | `文档分割模型跳过`                                                   | 分割模型加载或推理失败的原因                                                                                 |
| 三条路径                       | `文档几何扫描`                                                       | 胜出候选、原因、线条统计、候选数与拒绝数；`verbose` 额外给出前 25 个候选的得分、拒绝原因、质量指标与四角坐标 |
| 三条路径                       | `工作分辨率`                                                         | 原图尺寸、工作尺寸、是否缩放                                                                                 |
| 三条路径                       | `几何方案`                                                           | 是否透视、`legacyDeskew` 是否因无法改善行对齐被放弃（`legacyRejected`）、最终旋转角                          |
| 三条路径                       | `透视渲染`                                                           | 渲染后端、补纸色像素数；只在采用几何变换时出现                                                               |
| 三条路径                       | `分割后残余纠斜`                                                     | 采用分割四角后追加的残余角度                                                                                 |
| 三条路径                       | `旋转`                                                               | 合成后的旋转角；角度为 0 时不出现                                                                            |
| 三条路径                       | `自动裁剪`                                                           | 命中的策略 `candidate`、是否实际裁剪 `applied`（裁剪框等于整图时为 `false`）、裁剪框                         |
| 三条路径                       | `底色清理`、`清晰度增强`                                             | 实际参数 `params`、自动估算的字段 `autoFields`、测量值 `stats`、各子步骤是否生效、清除的污渍数、后端         |
| `compatibility`                | `处理失败，降低输出上限重试`                                         | 失败时的上限、下一档上限与原因                                                                               |
| Worker 路径                    | `核心几何处理失败，回退基础旋转纠偏`                                 | 几何处理抛错的原因                                                                                           |

`basic` 级别的事件都很小，适合在线上按需开启并随日志上报。`verbose` 主要增加扫描候选明细，体积较大，建议只在本地排查时使用。

## 问题排查

### 按现象定位

| 现象                        | 先看                                                                       | 常见原因与对应代码                                                                                              |
| --------------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 文字倒置或横置              | `orientation`、`orientationConfidence`；三种模式的结果是否一致             | 整页中心区域缺少文字或压着印章。看 `方向复核` 事件的 `decision` 和各切块 `votes`，见 `orientation/refine.ts`    |
| 方向完全没有纠正            | `orientationAvailable`、`fallbackReason`；`主线程方向识别失败` 事件        | `models/*.onnx` 或 `wasm/*` 返回 404；置信度未达到接受阈值                                                      |
| 只在生产包出问题            | 浏览器网络面板中模型和 WASM 的请求路径                                     | 资源按模块自身 URL 解析，`dist/` 必须整目录部署；见下文“构建约束”                                               |
| 倾斜没纠正或纠过头          | `deskewAngle`、`deskewConfidence`、`deskewApplied`、`legacyDeskew`         | 线太少或一致性差（`skew.ts`）；大角度未通过复测                                                                 |
| 透视或四角不对              | `geometry`；`verbose` 级别的 `文档几何扫描` 事件中各候选的得分与拒绝原因   | 纸边对比不足、内容可能被裁、拉伸过大（`scanner.ts` 的 `selectBest`）                                            |
| 裁剪过多或过少              | `cropKind`、`cropRectangle`；`自动裁剪` 事件的 `candidate` 与 `applied`    | 命中了不合适的策略（`crop/bounds.ts` 的策略顺序）；用 `crop: false` 对照                                        |
| 边缘残留黑线或阴影          | `thinEdgePixels`、`framePaddingRuns`                                       | `crop/edge-cleanup.ts`                                                                                          |
| 清理后标点丢失或文字变淡    | `cleanParams.params.maxStainSize`、`stainSensitivity`、`stats.strokeWidth` | 手动传入的 `maxStainSize` 大于笔画宽度；淡字页灵敏度过高。见 `clean/auto.ts`、`clean/stain.ts`                  |
| 底色没洗白或洗过头          | `cleanParams.params.backgroundStrength`、`stats.unevenness`、`paperTint`   | 需求度低于 0.25 时不归一化；照片类页面（墨迹占比 > 30%）强度减弱                                                |
| 增强后噪点明显或字边发虚    | `enhanceParams.params`、`enhanceParams.stats.noise`、`sharpness`           | 噪声大时锐化会自动减弱并提高阈值；`strokeWidth` 测为 0 时按无文字处理。见 `enhance/auto.ts`                     |
| 意外落到低内存或兼容模式    | `fallbackReason`；`路由选择`、`跳过路径`、`路径失败` 事件                  | 缺少 SIMD 或 OffscreenCanvas、32 位浏览器、Worker 或模型初始化失败                                              |
| 返回原图（`blob === null`） | `corrected`                                                                | 没有任何步骤产生变化，属于正常结果                                                                              |
| 输出变小                    | `resized`、`degraded`、`tools.limit`                                       | 超过 1600 万像素、设置了输出上限，或兼容路径降级重试                                                            |
| 处理慢                      | `timings`                                                                  | `initMs` 高是首次加载 WASM，可调用 `warmupImageCorrectionWorker()` 预热；`orientationMs` 高说明触发了切块或细化 |

### 缩小范围的方法

1. **固定路径**：分别传 `mode: "standard"`、`"low-memory"`、`"compatibility"`。三者结果不同，说明问题出在各自独有的环节：OpenCV 与投影轮廓法的纠斜差异，或者 WASM 与 WebGL 的方向预处理差异。三者相同，说明问题在共用的 `processor.ts` 或方向投票逻辑。
2. **逐项关闭**：依次传 `orientation: false`、`deskew: false`、`crop: false`，确认问题由哪个步骤引入。
3. **手动四角**：传 `tools.corners` 跳过自动检测，判断是检测问题还是渲染问题。

### 调试工具

- **playground**（`pnpm dev`）：勾选“检测调试”后会显示：
  - 预览区上方的“处理步骤”胶片条：核心管线每一步之后的画面和这一步的关键决策。点击任一步打开与上一步的并排对比，← / → 切换步骤，Esc 关闭。用来判断效果问题是从哪一步开始出现的。
  - 原图上的叠加层：橙色为纸边线，蓝色为结构线，紫色为通过检查的候选，红色为被拒绝的候选，绿色为最终四角。
  - 侧栏按标签页组织：“几何检测”是胜出方案与原因、横线/纵线/文字基线数量、前 25 个候选的得分或拒绝原因；“阶段事件”是以 `verbose` 级别记录的全部[诊断事件](#诊断事件)，可逐条展开查看 `details`；“处理参数”是完整的 `metadata`。

  注意：候选列表和叠加层来自主线程对预览图的独立扫描，便于观察；实际处理的决策以“阶段事件”中的 `文档几何扫描` 和 `metadata` 为准。

  “清晰度增强”和“污渍与底色清理”各有一个“自动参数”开关，默认开启。开启时滑块只读，处理完成后显示实际采用的值；关闭后以这些值为起点手动调整，界面上没有的 `threshold`、`maxStainSize` 仍按图片自动估算。

- **自动化回归**：`pnpm test` 覆盖几何、方向投票、清理与增强的纯函数逻辑。`python tests/image-correction-browser-regression.py --contracts` 在构建产物上验证接入方式、回退链和资源加载，加 `--directory` 可对一批样图跑三种模式并生成对比拼图，详见 [tests/README.md](../../tests/README.md)。

### 构建约束

- `dist/` 必须整目录部署。Worker、模型、WASM 都按模块自身 URL 用相对路径解析（`core/ort.ts` 的 `assetUrl`），不依赖站点根路径。
- `standard.worker.js`、`low-memory.worker.js` 和 WebGL 方向识别 chunk（`webgl-*.js`）必须与 `models/`、`wasm/` 位于同一级目录。`vite.config.ts` 的 `chunkFileNames` 专门把 WebGL chunk 留在根目录；其余 chunk 放在 `chunks/`。新增按 `import.meta.url` 加载资源的模块时，需要同样处理，否则只会在生产包中出现 404。
- 构建完成后 `viteVerifyAssetsPlugin` 会检查 `REQUIRED_ASSETS` 是否齐全。
