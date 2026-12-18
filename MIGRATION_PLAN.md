# imageCorrection Monorepo 迁移规划

本文保留迁移时的目标和验收范围。当前启动和部署方法见[工作区说明](README.md)，浏览器验证见[回归记录](tests/README.md)。

## 目标与现状

- 使用 pnpm workspace 管理 Monorepo，统一通过 Vite+ CLI（`vp`）执行开发、检查、测试和构建。实施第一步确认并锁定 Node.js、pnpm 和 Vite+ 版本。
- 将项目自有纠偏源码迁移至 TypeScript，保留处理行为和浏览器接入接口。OpenCV、ONNX Runtime、WASM 和 ONNX 模型按第三方静态资源管理。
- 使用 Vue 3 和 TypeScript 重建演示与手工测试界面，放入仓库根目录的 `playground/` 包。现有 Python 浏览器脚本作为迁移前后的回归基线。
- 当前库通过 `correctImageFile(file, options)` 返回 `{ corrected, blob, metadata }`。把构建目录整份复制后，现代浏览器导入 `index.js`，旧浏览器打开同目录的 `entry.html`。运行时按标准 Worker、低内存 Worker、主线程 Canvas 回退。参见[接入文档](packages/image-correction/README.md)。

## 目录与依赖

```text
imageCorrection/
├── package.json
├── pnpm-workspace.yaml
├── pnpm-lock.yaml
├── internal/
│   └── vite-config/          # 共享 Vite 配置与 @vitejs/plugin-legacy
├── packages/
│   └── image-correction/     # TS 库、Worker、模型与浏览器运行资源
└── playground/               # Vue 演示与手工测试
```

`pnpm-workspace.yaml` 将 `internal/*`、`packages/*` 和根目录的 `playground` 都纳入 workspace。`playground` 通过 workspace 依赖调用纠偏库的公开入口。旧浏览器语法和 polyfill 由 `@internal/vite-config` 里的 `@vitejs/plugin-legacy` 处理。库产物单独发布，Vue 演示留在 `playground`。

## 兼容产物

| 入口          | 产物与行为                                                                                                                 |
| ------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 现代模块接入  | 输出 ESM 库、TypeScript 声明与模块 Worker，供业务模块和 Vue 演示导入。                                                     |
| 旧浏览器页面  | `@vitejs/plugin-legacy` 按 browserslist 生成 legacy 脚本和 polyfill，由 `entry.html` 按浏览器选择加载。                    |
| Worker 与降级 | 生成标准模块 Worker 和低内存 Worker。自动模式保持标准 Worker → 低内存 Worker → Canvas 的回退顺序，并按能力跳过不可用路径。 |
| 本地静态资源  | 构建保留模型、WASM 和 Worker 的相对目录结构，校验构建输出引用完整。复制整个 `dist` 后从入口所在路径解析资源。              |

旧浏览器脚本由 `@vitejs/plugin-legacy` 生成。运行时继续按实际能力选择处理路径。Promise、TypedArray、Blob、Canvas 2D、图片解码接口和 WebGL 等要求以现有接入契约为基线。

## 实施顺序

1. 建立回归基线。使用现有 Chrome 和 Firefox 脚本记录典型样图的实际处理模式、方向、输出尺寸、裁剪区域与回退原因。记录当前 JSP 普通脚本、模块接入和双击 HTML 的使用方式。
2. 创建 workspace 与包配置。锁定工具链版本，提供根目录的开发、检查、测试、构建和预览入口，由根命令调度相应包内的 `vp` 任务。
3. 分批迁移自有源码。先定义公开选项、结果元数据和 Worker 消息协议，再迁移几何、裁剪、位图、方向识别、运行时及引导代码。每批与基线对比，保持 Worker 消息和公开接口兼容。
4. 实现和接入兼容构建插件。生成现代与经典入口，整理 Worker、模型和 WASM 的产物路径。以实际 `dist` 静态服务验证根路径、子路径和兼容回退。
5. 将现有测试页迁入 Vue `playground`。迁移拖拽、内置样图、自动处理、四角拖动、调试视图、模式和分辨率选择、方向和裁剪控制、撤销及下载。浏览器回归脚本切换到新的开发或产物入口。
6. 切换文档和启动方式。确认 `pnpm dev` 可打开演示、`pnpm build` 和 `pnpm preview` 可验证构建结果后，移除旧启动脚本并清理引用。更新 README 中的启动、部署和回归命令。

## 验收清单

- [x] 从锁文件安装依赖后，根命令可启动 Vue Playground、完成类型检查与测试并构建全部包。
- [x] ESM 导入、模拟 JSP 普通脚本、重复加载和注册回调均通过。如无需输出新图，结果保持 `blob === null`。
- [x] Windows x64 上完成 Chrome 158、Firefox 162 和 Firefox 102.15.1 ESR 回归。前两者覆盖三种显式处理模式，ESR 缺少 OffscreenCanvas，验证了 Canvas 回退。Worker 初始化失败和模型加载失败的结果见[回归记录](tests/README.md)。
- [x] 典型样图可解码，方向、尺寸和裁剪结果符合基线。对有差异的样图记录输入、模式与差异原因。验证高分辨率输出与 1080p、720p、480p 限制。
- [x] 构建产物可部署到同源子路径，Worker、WASM 和模型资源加载成功。双击 `playground` 兼容测试入口可完成 Canvas 纠偏。
- [x] Vue 演示交互可用，旧启动脚本已移除，文档和回归入口均指向新命令。
