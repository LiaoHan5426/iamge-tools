# 图片纠偏 JS 组件

业务入口为 `correctImageFile(file)`，返回 Promise，结果包含 `corrected`、`blob` 和 `metadata`。当无需输出新文件时，`blob` 为 `null`，调用方可继续使用原文件。加载 `index.js` 时，若页面已定义 `registerImageCorrectionClient`，会用同一客户端调用它。组件只在浏览器处理图片，上传继续由调用方处理。

## 页面接入

在工作区根目录执行 `pnpm build`，将 `packages/image-correction/dist/` 中的所有文件按原结构放入同源静态资源目录，例如 `/static/imageCorrection/`。服务器需以 JavaScript 类型提供模块和 Worker，以 `application/wasm` 提供 WASM，并允许读取本地模型文件。现代页面导入 `index.js`。更旧的浏览器打开同目录的 `entry.html`，由构建插件加载 legacy 脚本。运行时缺少 Worker、OffscreenCanvas 或 WASM 时，会回退到主线程 Canvas。

```js
import { correctImageFile } from "./imageCorrection/index.js";

const result = await correctImageFile(file, {
  mode: "auto",
  orientation: true,
  deskew: true,
  crop: true,
});
const fileForUpload = result.blob || file;
```

将文件选择器取得的 File 传给 `correctImageFile`，在 Promise 成功后使用返回的 Blob 或原文件。接入现有 FormData 时可用 `formData.append('file', blob, file.name)`，若输出 MIME 类型改变，请同步修改扩展名。组件不会发起上传。需要检查处理结果时直接读取 `correctImageFile` 返回值中的 `metadata.processingMode`、`fallbackReason`、`orientationAvailable`、`orientationApplied` 和 `cropRectangle`。

- 默认保持高分辨率输出，受 1600 万像素、最长边 8192 和浏览器资源限制。限制处理分辨率时可传 `tools: { limit: 1080 }`，也支持 720 和 480。
- 同一页面多次调用会排队处理。页面组件销毁时可调用 `client.disposeImageCorrectionWorker()`，终止 Worker 并使旧请求失效。正在执行的 Canvas 运算可能在完成后才返回终止错误。后续调用可以重新建立 Worker。
- 兼容路径需要 Promise、TypedArray、Blob、Canvas 2D 和图片解码。Promise 由 legacy 插件在旧浏览器中补齐。缺少 Worker 或 WASM 时走 Canvas，方向模型不可用时仍完成几何与裁剪。注册回调须在加载入口前定义。

在根目录执行 `pnpm dev` 可使用 Vue 测试页。支持拖拽、内置样图、载入后自动处理、四角拖动与重置、候选边界和结构线调试、方向微调、裁剪边距、结果旋转、选区裁剪和撤销下载。默认自动调整到 1080p 范围，兼容路径遇到处理异常可依次降到 720p、480p，也可显式选择高分辨率。通过同源 HTTP 服务加载，可切换标准 Worker、低内存 Worker、Canvas 和自动模式，并测试自动方向。

## 处理与回退

- 标准 Worker 继续使用 WASM 方向模型和 OpenCV 分析。低内存 Worker 使用原纯 JS 路径和可选 WebGL 方向模型。两条路径调用同一套 V11 纸边、结构透视及裁剪代码，先计算几何，再做阅读方向旋转，最后裁剪。
- 几何分析预览与成品分辨率独立。常规成品按原目录的 1600 万像素上限渲染，纸面裁剪不以 1080p 预览作为成品。仅在兼容路径的处理或编码失败时，才依次降低长边到 1920、1280、853。结果元数据给出实际路径、输出尺寸、裁剪类型和回退原因。
- 自动模式检查浏览器能力和低内存环境。标准 Worker 不可用或失败时尝试低内存 Worker，随后尝试 Canvas。缺少 Worker、OffscreenCanvas 或 createImageBitmap 时直接进入主线程 Canvas 路径，图片由普通 Image 解码。WebGL 方向模型可用时仍可识别方向，模型不可用时保留阅读方向并完成几何与裁剪。旧浏览器的语法和 Promise 由 `@vitejs/plugin-legacy` 处理。

## 迁移前的浏览器验证记录

迁移后的运行命令和验证结果见[回归说明](../../tests/README.md)。

- Windows x64 Chrome 运行了标准 Worker、低内存 Worker、显式 Canvas、缺少 Worker 和 OffscreenCanvas 的自动模式，以及 Worker 构造失败的回退。实际黑底原图为 2524×1853。标准 Worker 识别 90° 后输出 1592×2249，其余测试关闭方向识别，裁剪输出 2249×1592。
- 现有快捷方式指向 Ubuntu 22.04 WSL 的 Firefox 102.13.0 ESR。直接运行该实际二进制执行回归，浏览器报告缺少 OffscreenCanvas，自动进入兼容路径。真实黑底样本输出 2249×1592。2600×2000 合成图的纸面结果为 2293×1702，并验证可解码成品、裁剪开关和同时禁用 Worker、OffscreenCanvas 的路径。

Firefox 回归脚本以回环 HTTP 服务加载代码和本地样本，不需要浏览器自动化插件。运行时把实际 Firefox 可执行文件作为参数。

Windows 端另用 Mozilla 发布的 Firefox 102.13 ESR Win32 版运行同一回归。已检查浏览器 PE Machine 字段为 0x014C，确认是 x86 进程。实际自动模式、缺少 Worker 和 OffscreenCanvas、裁剪开关及高分辨率成品验证通过。黑底实图输出 2249×1592，合成图纸面结果为 2293×1702。该进程运行在 64 位 Windows 的兼容层上。32 位 Windows 操作系统实机尚无可用环境验证。

Win32 测试二进制来自 [Mozilla ESR 102.13 Win32 发布包](https://ftp.mozilla.org/pub/firefox/releases/102.13.0esr/win32/en-US/Firefox%20Setup%20102.13.0esr.exe)。

测试页扩展功能修订使用 `测试图片` 内 19 张照片分别运行 HTTP Worker 和直接打开 HTML 的自动流程。默认输出均满足 1080p 范围。浅色出院证明通过清晰区域双尺度复验恢复正向，阴影黑底票据保留原来转正和去框结果，空白叠纸样例继续裁掉上半页。Worker 在 V11 没有采用几何候选时，才使用已通过原置信度和线数条件的小角度分析。

`20000154A.jpg` 的浅蓝扫描底色和零散噪点曾把内容裁剪框撑大。共享裁剪核心现在检查浅色冷调像素是否具有笔画对比度，并要求远离正文的弱证据获得邻近像素支持。红色印迹继续参与裁剪保护。标准 Worker、低内存 Worker 和 Canvas 兼容模式均实测转正后输出 1080×823，表格、二维码、印章、手写标记及页脚可见。扫描黑框和空白叠纸样本也通过本轮回归。

## 打印内容与纸边方向不一致

`10002007A.jpg` 的打印内容倾斜，自动小角度纠偏以表格与正文为基准。旋转后，斜出的白楔位于原图范围之外。新版只为这些补边像素匹配附近浅色纸底，跳过深色背景与印墨采样。源图内部继续使用原有几何取样，贴近边缘的印章无需为了去白楔而裁掉。

三种模式复测均输出 1375×1055，保留原图可见的表格、二维码、水印和印章。标准模式输出的外围 45 像素带中，RGB 各通道至少 250 的近白像素占比由 29.53% 降至 0%。黑底样本仍转正并裁到 928×1312。

## 弯曲纸边与背景填补

`10000348A.jpg` 的纸边位置沿不同高度变化，固定矩形裁剪会留下窄暗边，或者切到左侧贴纸。现在在确认深色外围框后保守放宽起伏的纸边裁剪，再根据连续纸边及外侧深色证据建立逐行候选。高分辨率裁剪结果只在候选带内查找连通暗背景及真实暗到亮的过渡，使用邻近纸面颜色填补确定的背景像素。无法确认边界的像素继续保留。测试页的重新自动裁剪也复用该处理。

三种模式均将该图片输出为 854×1205（旧结果 813×1172），贴近左边的标签和图案目视更完整。标准模式结果的外围 12 像素带内灰度低于 90 的比例由 28.19% 下降到 5.51%。该指标包含贴边内容和残余深色背景。边角仍可能有细暗边及补纸色与原纸面的轻微色差。三种模式重新测试了 `10000347A.jpg` 及黑底费用清单，确认深色外围裁剪仍执行。

## 仅部分画边出现细黑线

`1785830195083.jpg` 与 `1785830224352.jpg` 的原始拍摄图像有局部细暗边及底部阴影。已有的深色框检测需要多边支持，这类局部边缘可能未进入裁剪。增加独立的窄边处理，以输出像素的局部参考亮度判断连续深色带及纸面跃迁。通过连续长度检查后才用附近纸色替换黑线，最大搜索深度为 16 像素，持续低亮度的阴影仍保留。测试页重新自动裁剪支持此清理，并可撤销。

截图对应的 1785830195083.jpg 保持 1080×1500，标准模式最左一列极暗像素（灰度低于 35）占比从 8.1% 降到 0%，最底一行从 30.6% 降到 1.1%。1785830224352.jpg 保持 1080×1510，左列极暗占比从 77.8% 降到 4.7%，底行从 96.9% 降到 44.4%，底部阴影附近仍留有少量深色边。目视核对页码、印章和手写标记可见。两张图片及此前纸边填补样本、打印倾斜样本进入三模式定向回归。
