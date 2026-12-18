# 浏览器回归

从仓库根目录运行。实测 Python 3.11.6，Firefox 脚本只使用标准库。Chrome 使用本机浏览器，可通过 `--chrome` 指定可执行文件。

```sh
pnpm build
python -m pip install playwright pillow
python tests/image-correction-browser-regression.py
python tests/image-correction-browser-regression.py --contracts
python tests/image-correction-firefox-regression.py "C:/Program Files/Mozilla Firefox/firefox.exe"
```

- Chrome 批处理默认在本机 HTTP 根路径挂载 `playground/dist`，遍历 `测试图片`。可用 `--site` 指定另一份构建，`--directory` 更换样本目录，`--extra` 追加样本。`BATCH_MODES` 为逗号分隔的模式名。通过 `BATCH_TAG` 区分不同轮次，默认值 `regression`。PNG、拼图和每种模式的 JSON 在系统临时目录的 `image-correction-batch` 下，同名覆盖。输出可能含原图信息，请勿提交。
- `--contracts` 单独运行接入检查，不依赖外部样本。它只允许通过 `/app/demo/` 加载构建文件。此检查不需要 Java 容器。
- Firefox 使用独立临时配置和本机 HTTP 服务，直接从 `packages/image-correction/dist` 加载模块，可传 `--assets` 切换。真实样本为 `测试图片/6035e77f122846e08abd8172dec9582a.jpg`，另有两张内存生成的 2600×2000 测试图。脚本输出包含实际模式和回退原因的 JSON，断言失败时退出码非零。旧 ESR 仅建议隔离用于本地兼容性验证。

## 迁移实测

运行环境为 Windows x64，系统版本 10.0.26300。旧版 Chrome 基线通过把旧测试页临时映射为站点首页取得。旧版普通脚本使用 `imageCorrection.js`、`window.imageCorrectionReady` 和预先定义的 `registerImageCorrectionClient`，模块可直接导入 `imageCorrectionClient.js`，双击旧测试页进入经典 Canvas 流程。

Chrome 158.0.8127.109 无头模式使用 SwiftShader。19 张图片分别指定 standard、low-memory、compatibility，全部命中指定模式。新旧 57 张结果 PNG 和 3 份元数据 JSON 逐字节一致。下表取标准模式的典型结果，裁剪框按 x、y、宽、高排列。两张均应用方向旋转且无回退。

| 样本                  | 方向 | 输出      | 裁剪类型 | 裁剪框            |
| --------------------- | ---- | --------- | -------- | ----------------- |
| 0100007850000020B.jpg | 180° | 1003×1523 | content  | 38, 1, 1003, 1523 |
| 20000154A.jpg         | 90°  | 1080×795  | content  | 0, 363, 1080, 795 |

在同一 Chrome 上单独运行接入检查，得到以下结果。

| 场景                                       | 观测结果                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| JSP 模拟页连续加载两次普通脚本，再导入 ESM | 同一就绪 Promise，注册一次，模块与普通入口的纠偏函数一致                                                     |
| 纯白 2600×2000，关闭方向、裁剪、纠斜       | 原尺寸保留，`corrected === false`，`blob === null`。1080p、720p、480p 分别解码为 1404×1080、936×720、624×480 |
| 子路径内置样图                             | 标准 Worker 成功，ONNX、WASM 请求成功，WASM 为 `application/wasm`                                            |
| 自动模式注入标准 Worker 创建失败           | low-memory，记录注入的失败原因，方向可用                                                                     |
| 自动模式拦截全部模型请求                   | low-memory，方向不可用，报告模型初始化失败，几何处理完成                                                     |
| 双击兼容页，点击内置样图                   | compatibility，无现代模块脚本，正常加载时方向可用，模拟模型加载失败后仍可完成处理                            |

Firefox 162.0 新旧 JSON 一致。自动模式走 standard，真实样本关闭方向识别，输出 2242×1602，frame 裁剪框为 121, 204, 2242, 1602。显式三模式各自命中。缺失 Worker 和 OffscreenCanvas、Worker 构造抛错时均走 compatibility，并记录对应原因。

Firefox 102.15.1 ESR（Mozilla 官方 Win64 存档，校验 SHA-256 后独立解压）新旧 JSON 也一致。默认环境缺少 OffscreenCanvas，自动模式与三种显式请求均实际执行 compatibility。真实样本输出 2242×1602，frame 裁剪框为 121, 204, 2242, 1602。该环境无法运行 Worker，Worker 构造异常注入由 Firefox 162.0 和 Chrome 覆盖。

旧 Firefox 脚本曾把裁剪后宽度低于 1920 视为降采样。黑框合成图实际在 `resized: false` 时裁到 1003×1702。本轮分别验证裁剪图的 `resized` 和解码尺寸、禁用内容裁剪后的输出宽度大于 1920、纯白无操作图完整保留 2600×2000。新旧库均执行同一组修订后的断言。
