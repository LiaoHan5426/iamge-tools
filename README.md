# imageCorrection

浏览器端图片纠偏库和 Vue 3 演示。图片在本地处理。开发工具链为 Node.js 26.15.1、pnpm 12.29.0 和 Vite+ 1.11.0。根命令调用工作区安装的 `vp`。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开终端打印的地址即可使用演示。开发服务启动前会先生成库和类型。修改演示可直接热更新。修改库时，可在另一终端运行 `pnpm --filter image-correction exec vp build --watch`，构建完成后刷新页面。切换回完整构建前停止监听。

| 根命令                                 | 用途                                               |
| -------------------------------------- | -------------------------------------------------- |
| `pnpm check`                           | 生成库，检查 TypeScript、Vue 和测试类型，运行 lint |
| `pnpm test`                            | 运行几何、方向和环境判断单元测试                   |
| `pnpm build`                           | 依次生成库、声明和 Vue 页面                        |
| `pnpm preview`                         | 预览最近一次构建的演示                             |
| `pnpm --filter image-correction build` | 只构建业务库                                       |

## 修改与部署

- [纠偏库](packages/image-correction/README.md)的公开入口在 `packages/image-correction/src/index.ts`，选项、结果和 Worker 协议见 `src/types.ts`。`@techstark/opencv-js` 与 `onnxruntime-web` 通过 `packages/image-correction/package.json` 管理，本地 ONNX 模型位于 `assets/models/`。
- `internal/vite-config` 用 `@vitejs/plugin-legacy` 按 browserslist 生成现代和旧浏览器产物。库构建把 Worker、模型和 WASM 放在同一目录，整目录复制后通过相对路径加载。运行时仍按标准 Worker、低内存 Worker、Canvas 的顺序回退。
- `playground/` 通过 workspace 依赖调用公开入口。内置样图由 Canvas 生成，真实回归图片仅在本机测试时使用。
- 业务部署将 **整个 `packages/image-correction/dist/`** 复制到同源目录，例如 `/static/imageCorrection/`。保留相对路径，WASM 使用 `application/wasm`。打包器接入可参考 `playground/vite.config.ts`，将模块入口作为外部依赖并复制库目录，避免改写 Worker 地址。
- 部署演示使用 `playground/dist/`。`index.html` 通过 HTTP 打开。旧浏览器加载库目录里的 `entry.html`，由 legacy 插件选择可执行的脚本。

浏览器回归在 `pnpm build` 后执行，详见[运行方法与验收记录](tests/README.md)。
