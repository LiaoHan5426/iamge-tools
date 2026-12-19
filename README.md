# image-tools

浏览器端图像处理工具集 Monorepo（单核心包多子路径导出 + Vue 3 功能测试台）。所有图片均在本地浏览器处理，支持现代浏览器的 WASM SIMD 加速与老旧浏览器 / IE11 的 Canvas ES5 降级。

开发工具链：Node.js 26.15.1、pnpm 12.29.0、Vite+ 1.11.0。核心依赖：`@techstark/opencv-js@5.0.0-release.1`、`onnxruntime-web@1.31.1`。

```sh
pnpm install
pnpm dev
```

## 仓库结构

```text
image-tools/
├── packages/
│   └── image-tools/          # 核心工具库（多子目录 + 多子路径导出）
│       ├── src/
│       │   ├── core/         # 画布、解码、能力探测、OpenCV/ORT 封装、零重复编解码管线
│       │   ├── correction/   # 文档纠偏、自动方向识别、多策略裁剪、双后端透视渲染、Workers
│       │   ├── enhance/      # 清晰度增强（USM 锐化、CLAHE / 局部对比度）
│       │   ├── clean/        # 污渍与底色清理（光照归一化去阴影、孤立污渍/黑点清理）
│       │   └── legacy/       # IE11 / 老浏览器独立 ES5 IIFE 入口
│       └── assets/models/    # ONNX 方向识别模型与 DocAligner LCNet100 文档分割模型
├── playground/               # Vue 3 功能测试台（纠偏/增强/去污/组合管线与耗时分析）
├── internal/                 # 共享 lint/format 配置与精简 Vite 构建封装
└── tests/                    # 单元测试与浏览器回归脚本
```

## 常用命令

| 根命令           | 用途                                                                              |
| ---------------- | --------------------------------------------------------------------------------- |
| `pnpm dev`       | 启动 `playground` 功能测试台（源码直连 HMR）                                      |
| `pnpm build:lib` | 仅构建 `packages/image-tools`（现代 ESM + Legacy + 独立 IE11 ES5 IIFE + `.d.ts`） |
| `pnpm build`     | 依次构建 `image-tools` 库与 `playground`                                          |
| `pnpm preview`   | 预览构建后的 `playground`                                                         |
| `pnpm test`      | 运行单元测试                                                                      |
| `pnpm check`     | 运行全部 workspace 类型检查、lint 与代码规范校验                                  |
| `pnpm format`    | 统一格式化代码                                                                    |

## 使用方式

### 1. 现代 ESM / 打包器按需导入

```ts
import { processImageFile } from "image-tools";
// 或按子路径按需导入：
import { correctImageFile } from "image-tools/correction";
import { enhanceImageFile } from "image-tools/enhance";
import { cleanImageFile } from "image-tools/clean";

const result = await processImageFile(file, {
  mode: "auto",
  correction: {
    orientation: true,
    orientationStrategy: "fast",
    deskew: true,
    crop: true,
    // 可选：启用内置 Apache-2.0 DocAligner LCNet100 文档四角分割模型（按需懒加载，不开启零开销）
    // 也支持传入自定义 binary-mask 或 corner-heatmap ONNX 模型配置对象
    segmentation: true,
  },
  clean: { normalizeBackground: true, removeStains: true },
  enhance: { sharpen: 0.7, contrast: 0.3, clahe: true },
});
```

### 2. 开源模型归属声明

- `packages/image-tools/assets/models/docaligner-lcnet100.onnx`（4.77 MB，SHA-256 `f4117b786e3a18470f3865c93f3c2bd69d9b998edd60f385574a5c665e79594e`）来自 [DocsaidLab/DocAligner](https://github.com/DocsaidLab/DocAligner)，按 Apache-2.0 协议分发，详见 `packages/image-tools/assets/models/NOTICE.txt`。

### 3. 老旧浏览器与 IE11 接入

将 `packages/image-tools/dist/` 整目录部署到同源静态路径（例如 `/static/imageTools/`）：

- **IE11 / 传统页面直引**：直接通过 `<script src="/static/imageTools/legacy/image-tools.compat.js"></script>` 引入独立 ES5 兼容包（内置 `core-js` 关键 polyfills，不依赖 Worker / WASM），挂载 `window.ImageTools` 与 `window.imageCorrectionClient`。
- **自动双轨页面入口**：旧浏览器可加载同目录 `entry.html`，由 `@vitejs/plugin-legacy` 自动按浏览器能力选择现代 ESM 或 Legacy 脚本。
