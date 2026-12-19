export interface OpenCvModule {
  Mat?: Function;
  then?: (
    onFulfilled: (runtime?: OpenCvModule) => void,
    onRejected?: (reason: unknown) => void,
  ) => void;
  onRuntimeInitialized?: () => void;
}

export type OpenCvModuleInput<T extends OpenCvModule = OpenCvModule> =
  | T
  | PromiseLike<T>
  | (() => T | PromiseLike<T>);

export function initializeOpenCvModule<T extends OpenCvModule>(
  cvModule: OpenCvModuleInput<T>,
): Promise<Omit<T, "then">> {
  return new Promise<Omit<T, "then">>((resolve, reject) => {
    const finish = (initializedModule?: OpenCvModule) => {
      const runtime = (initializedModule ||
        (typeof cvModule === "function" ? undefined : cvModule)) as T | undefined;
      try {
        if (!runtime || typeof runtime.Mat !== "function") {
          throw new Error("OpenCV 初始化结果无效");
        }
        // OpenCV.js 的 then 会再次返回自身；交给原生 Promise 会形成无限 thenable 解析。
        // oxlint-disable-next-line unicorn/no-thenable
        if (typeof runtime.then === "function") runtime.then = undefined;
        resolve(runtime);
      } catch (error) {
        reject(error);
      }
    };
    const attach = (candidate: unknown) => {
      if (!candidate) {
        reject(new Error("OpenCV 模块加载失败"));
        return;
      }
      if (typeof candidate === "function") {
        try {
          attach((candidate as () => unknown)());
        } catch (error) {
          reject(error);
        }
        return;
      }
      const mod = candidate as OpenCvModule;
      if (typeof mod.Mat === "function") {
        finish(mod);
      } else if (typeof mod.then === "function") {
        mod.then(finish, reject);
      } else {
        mod.onRuntimeInitialized = () => finish(mod);
      }
    };
    attach(cvModule);
  });
}
