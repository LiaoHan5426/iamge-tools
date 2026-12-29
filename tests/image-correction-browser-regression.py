import argparse
import base64
import json
import os
import platform
import tempfile
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from PIL import Image, ImageDraw, ImageOps
from playwright.sync_api import sync_playwright

parser = argparse.ArgumentParser(
    description="Run local image correction in three Chrome modes"
)
parser.add_argument(
    "--chrome", default=r"C:\Program Files\Google\Chrome\Application\chrome.exe"
)
parser.add_argument("--extra", nargs="*", type=Path, default=[])
parser.add_argument("--directory", type=Path, help="Test only images in this directory")
parser.add_argument("--site", type=Path, help="Static playground site")
parser.add_argument(
    "--contracts",
    action="store_true",
    help="Run deployment and fallback checks instead of the batch",
)
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
args.extra = [path.resolve() for path in args.extra]
if args.directory:
    args.directory = args.directory.resolve()
site = (args.site or root / "playground" / "dist").resolve()
if not (site / "index.html").is_file():
    parser.error(f"Run pnpm build first. Missing index.html in {site}")
if not args.contracts:
    samples = args.directory or root / "测试图片"
    paths = sorted(
        p for p in samples.glob("*") if p.suffix.lower() in (".jpg", ".jpeg", ".png")
    )
    paths.extend(args.extra)
    if not paths:
        parser.error("No images to test. Pass --directory or --extra.")
dest = Path(tempfile.gettempdir()) / "image-correction-batch"
dest.mkdir(exist_ok=True)
label = os.getenv("BATCH_TAG", "regression")


class Quiet(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(site), **kwargs)

    def log_message(self, *args):
        pass

    def do_GET(self):
        if args.contracts and not self.path.startswith("/app/demo/"):
            self.send_error(404)
            return
        if args.contracts:
            self.path = self.path[len("/app/demo") :]
        super().do_GET()


def contracts(browser, origin):
    prefix = origin + "/app/demo/"
    errors = []
    responses = {}
    page = browser.new_page()
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script(
        "window.calls=[];window.registerImageCorrectionClient=c=>window.calls.push(c)"
    )
    page.goto(prefix + "imageTools/entry.html")
    page.wait_for_function("window.imageCorrectionClient")
    assert page.evaluate("""async()=>{
      const api=window.imageCorrectionClient;
      const esm=await import('/app/demo/imageTools/index.js');
      return calls.length===1 && calls[0]===api &&
        esm.correctImageFile===api.correctImageFile;
    }""")
    sizes = page.evaluate("""async()=>{
      const c=document.createElement('canvas');c.width=2600;c.height=2000;
      const g=c.getContext('2d');g.fillStyle='white';g.fillRect(0,0,c.width,c.height);
      const file=await new Promise(ok=>c.toBlob(ok));
      const sizes=[];
      for(const limit of [0,1080,720,480]){
        const r=await calls[0].correctImageFile(file,{mode:'compatibility',crop:false,
          deskew:false,orientation:false,tools:{limit}});
        if(!limit && (r.corrected || r.blob!==null))throw Error('unexpected correction');
        const image=await createImageBitmap(r.blob||file);
        sizes.push([image.width,image.height]);image.close();
      }
      return sizes;
    }""")
    print("entry, ESM, register, noop and limits", sizes, flush=True)
    assert sizes == [[2600, 2000], [1404, 1080], [936, 720], [624, 480]]
    page.close()

    for case in ["standard", "worker", "model", "compatibility"]:
        page = browser.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        responses.clear()
        page.on(
            "response",
            lambda r: (
                responses.update({r.url: r.headers.get("content-type")})
                if r.ok
                else None
            ),
        )
        blocked = []
        if case == "worker":
            page.add_init_script("""const NativeWorker=window.Worker;window.Worker=function(url,opts){
              if(opts?.type==='module')throw Error('injected standard worker failure');
              return new NativeWorker(url,opts);
            }""")
        if case == "model":

            def block_model(route, request, blocked=blocked):
                blocked.append(request.url)
                route.abort()

            page.context.route("**/models/**", block_model)
        page.goto(prefix)
        page.locator("#mode").select_option(
            "standard" if case == "standard" else "compatibility" if case == "compatibility" else "auto"
        )
        page.locator("#sample").click()
        page.wait_for_function(
            "!document.querySelector('#apply').disabled && document.querySelector('#details').textContent.includes('processingMode')",
            timeout=90000,
        )
        raw = page.locator("#details").text_content()
        m = json.loads(raw[raw.index("{") :])
        print(
            case,
            m["processingMode"],
            m["orientationAvailable"],
            m["fallbackReason"],
            flush=True,
        )
        assert page.locator("#result").evaluate("c=>[c.width,c.height]") == [
            m["outputWidth"],
            m["outputHeight"],
        ]
        if case == "standard":
            assert m["processingMode"] == "standard" and m["orientationAvailable"]
            for ext in [".worker.js", ".wasm", ".onnx"]:
                assert any(
                    u.startswith(prefix) and u.endswith(ext) for u in responses
                ), responses
            assert all(
                t == "application/wasm"
                for u, t in responses.items()
                if u.endswith(".wasm")
            )
        elif case == "worker":
            assert (
                m["processingMode"] == "low-memory"
                and "injected" in m["fallbackReason"]
                and m["orientationAvailable"]
            ), m
        elif case == "model":
            assert blocked and not m["orientationAvailable"] and m["fallbackReason"], (
                blocked,
                m,
            )
        else:
            assert m["processingMode"] == "compatibility" and m["orientationAvailable"], m
        assert not errors, errors
        page.close()


srv = ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(
        executable_path=args.chrome,
        args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    )
    print(platform.platform(), "Chrome", b.version, flush=True)
    if args.contracts:
        contracts(b, f"http://127.0.0.1:{srv.server_port}")
        srv.shutdown()
        raise SystemExit(0)
    for mode in os.getenv("BATCH_MODES", "standard,low-memory,compatibility").split(
        ","
    ):
        page = b.new_page()
        errs = []
        page.on("pageerror", lambda e, errs=errs: errs.append(str(e)))
        page.goto(f"http://127.0.0.1:{srv.server_port}/")
        page.locator("#mode").select_option(mode)
        out = []
        for i, f in enumerate(paths, 1):
            page.locator("#image").set_input_files(f, timeout=90000)
            page.wait_for_function(
                "!document.querySelector('#apply').disabled && document.querySelector('#details').textContent.includes('processingMode')",
                timeout=130000,
            )
            status = page.locator("#status").text_content()
            if not ("处理完成" in status or "已使用原图" in status):
                raise RuntimeError(status)
            raw = page.locator("#details").text_content()
            row = {"id": i, "name": f.name, **json.loads(raw[raw.index("{") :])}
            assert row["processingMode"] == mode, (f.name, row)
            d = page.locator("#result").evaluate("c=>c.toDataURL()")
            png = dest / f"{label}-{mode}-{i:02}.png"
            png.write_bytes(base64.b64decode(d.split(",")[1]))
            with Image.open(png) as result:
                result.load()
                assert result.size == (row["outputWidth"], row["outputHeight"]), (
                    f.name,
                    row,
                )
            out.append(row)
            print(
                mode,
                i,
                row["orientation"],
                row["orientationApplied"],
                row["cropKind"],
                row["outputWidth"],
                row["outputHeight"],
                flush=True,
            )
        (dest / f"{label}-{mode}.json").write_text(
            json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        assert not errs, errs
        page.close()
for mode in ["original"] + os.getenv(
    "BATCH_MODES", "standard,low-memory,compatibility"
).split(","):
    for part in range((len(paths) + 9) // 10):
        group = list(enumerate(paths, 1))[10 * part : 10 * (part + 1)]
        sheet = Image.new("RGB", (1325, 380 * ((len(group) + 4) // 5)), "#d4dde5")
        draw = ImageDraw.Draw(sheet)
        for j, (i, f) in enumerate(group):
            src = f if mode == "original" else dest / f"{label}-{mode}-{i:02}.png"
            im = ImageOps.exif_transpose(Image.open(src))
            im.thumbnail((251, 345))
            x = j % 5 * 265
            y = j // 5 * 380
            sheet.paste(im, (x + (265 - im.width) // 2, y + 20))
            draw.text((x + 9, y + 3), str(i), fill="black")
        sheet.save(dest / f"{label}-{mode}-sheet-{part}.png")
srv.shutdown()
