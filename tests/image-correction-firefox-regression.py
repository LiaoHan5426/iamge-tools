"""Run the JS component in a real Firefox binary over loopback."""

import argparse
import json
import platform
import subprocess
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event, Thread

parser = argparse.ArgumentParser()
parser.add_argument("firefox")
parser.add_argument(
    "--assets",
    type=Path,
    help="Directory containing the built library (default: packages/image-correction/dist)",
)
args = parser.parse_args()
root = Path(__file__).resolve().parents[1]
assets = (args.assets or root / "packages" / "image-correction" / "dist").resolve()
if not (assets / "entry.html").is_file() or not (assets / "index.js").is_file():
    parser.error(f"No built library at {assets}. Run pnpm build or pass --assets.")
done = Event()
report = {}
page = (assets / "entry.html").read_text(encoding="utf-8").replace(
    "</body>",
    """<script>
async function run(){
 const output = {ua:navigator.userAgent, cases:[]};
 function check(test, message){if(!test)throw Error(message);}
 const started = Date.now();
 while(!window.imageCorrectionClient){
  if(Date.now()-started>10000)throw Error('图片纠偏组件未就绪');
  await new Promise(ok=>setTimeout(ok,50));
 }
 const {correctImageFile, browserImageCorrectionCapability, disposeImageCorrectionWorker: dispose} = window.imageCorrectionClient;
 output.capability = browserImageCorrectionCapability();
 try{
  const photo = await fetch('/fixture').then(r=>r.blob());
  const input = new File([photo], 'photo.jpg', {type:'image/jpeg'});
  const full = await createFixture();
  async function createFixture(){
   const c=document.createElement('canvas');c.width=2600;c.height=2000;
   const g=c.getContext('2d');g.fillStyle='#111111';g.fillRect(0,0,c.width,c.height);
   g.fillStyle='#ededed';g.fillRect(160,140,2290,1700);
   g.fillStyle='#151515';g.font='36px sans-serif';
   for(let y=300;y<1600;y+=70)g.fillText('High resolution document test 1234567890',300,y);
   return await new Promise(ok=>c.toBlob(ok,'image/png'));
  }
  async function verify(name, file, mode, crop, expected){
   const result=await correctImageFile(file,{mode,crop,orientation:false});
   const m=result.metadata;
   output.cases.push({name,corrected:result.corrected,...m});
   check(!expected||m.processingMode===expected,name+' wrong route: '+m.processingMode);
   if(file===full) check(!m.resized,name+' reduced unexpectedly');
   if(crop){
    check(result.corrected&&result.blob&&(m.cropKind==='frame'||m.perspectiveApplied),name+' did not crop dark exterior');
    const url=URL.createObjectURL(result.blob);
    try{
     const image=new Image();
     await new Promise((ok,fail)=>{image.onload=ok;image.onerror=fail;image.src=url;});
     check(image.naturalWidth===m.outputWidth&&image.naturalHeight===m.outputHeight,name+' output dimensions mismatch');
    }finally{URL.revokeObjectURL(url);}
   }else {
    check(!m.cropKind,name+' crop was enabled unexpectedly');
    check(m.outputWidth>1920,name+' full dimensions reduced unexpectedly');
   }
  }
  await verify('automatic',input,'auto',true,output.capability.workerSupported?null:'compatibility');
  for(const mode of ['standard','low-memory','compatibility']){
   const supported=output.capability.workerSupported;
   const expected=!supported?'compatibility':mode==='standard'&&!output.capability.simdSupported?'low-memory':mode;
   await verify(mode,input,mode,true,expected);
  }
  await verify('high-resolution compatibility',full,'compatibility',true,'compatibility');
  await verify('crop disabled',full,'compatibility',false,'compatibility');
  const blank=document.createElement('canvas');blank.width=2600;blank.height=2000;
  const ctx=blank.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,2600,2000);
  const plain=await new Promise(ok=>blank.toBlob(ok));
  const noop=await correctImageFile(plain,{mode:'compatibility',orientation:false,crop:false,deskew:false});
  check(!noop.corrected&&noop.blob===null,'noop must return null blob');
  check(noop.metadata.outputWidth===2600&&noop.metadata.outputHeight===2000,'noop dimensions changed');
  dispose();
  const offscreen=window.OffscreenCanvas;
  window.Worker=undefined;
  window.OffscreenCanvas=undefined;
  await verify('missing Worker and OffscreenCanvas',full,'auto',true,'compatibility');
  if(output.capability.workerSupported){
   window.Worker=function(){throw Error('injected Worker creation failure');};
   window.OffscreenCanvas=offscreen;
   await verify('Worker construction failure',full,'auto',true,'compatibility');
  }
  output.ok=true;
 }catch(e){output.error=String(e);}
 document.body.insertAdjacentHTML('beforeend','<pre></pre>');
 document.querySelector('pre').textContent=JSON.stringify(output,null,2);
 await fetch('/result',{method:'POST',body:JSON.stringify(output)});
}
run();
</script>
</body>""",
)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(assets), **kwargs)

    def do_GET(self):
        if self.path in ("/", "/fixture"):
            fixture = root / "测试图片" / "6035e77f122846e08abd8172dec9582a.jpg"
            body = page.encode("utf-8") if self.path == "/" else fixture.read_bytes()
            self.send_response(200)
            self.send_header(
                "Content-Type",
                "text/html; charset=utf-8" if self.path == "/" else "image/jpeg",
            )
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            super().do_GET()

    def do_POST(self):
        if self.path != "/result":
            self.send_error(404)
            return
        report.update(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        self.send_response(204)
        self.end_headers()
        done.set()

    def log_message(self, *args):
        pass


with TemporaryDirectory(
    prefix="image-correction-firefox-", ignore_cleanup_errors=True
) as profile:
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    Thread(target=server.serve_forever, daemon=True).start()
    with TemporaryDirectory(prefix="image-correction-log-") as log_dir:
        log = Path(log_dir) / "firefox.log"
        with log.open("wb") as stream:
            process = subprocess.Popen(
                [
                    args.firefox,
                    "-headless",
                    "-no-remote",
                    "-profile",
                    profile,
                    f"http://127.0.0.1:{server.server_port}/",
                ],
                stdout=stream,
                stderr=subprocess.STDOUT,
            )
            try:
                if not done.wait(170):
                    raise TimeoutError(log.read_text(errors="replace"))
            finally:
                process.terminate()
                process.wait(timeout=20)
                server.shutdown()
report["platform"] = platform.platform()
print(json.dumps(report, indent=2))
assert report.get("ok"), report.get("error")
