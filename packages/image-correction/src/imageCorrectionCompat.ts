/* Canvas compatibility entry for pages without the Worker image APIs. */
import type { BrowserScope, CanvasOptions } from "./browser.js";
import type {
  ImageCorrectionCapability,
  ImageCorrectionResult,
  OrientationPrediction,
} from "./types.js";
(function (scope: BrowserScope) {
  "use strict";
  function capability(): ImageCorrectionCapability {
    var canvas = document.createElement("canvas");
    var supported = Boolean(
      scope.Promise &&
      scope.Uint8Array &&
      scope.Blob &&
      canvas.getContext &&
      canvas.getContext("2d") &&
      (scope.FileReader ||
        ((scope.URL || scope.webkitURL) && (scope.URL || scope.webkitURL).createObjectURL)),
    );
    return {
      supported: supported,
      simdSupported: false,
      mode: "compatibility",
      reason: supported ? "" : "浏览器缺少 Canvas 2D、Promise 或图片读取能力",
    };
  }
  function decode(file: Blob) {
    return new Promise<HTMLImageElement>(function (resolve, reject) {
      var urlApi = scope.URL || scope.webkitURL,
        image = new Image(),
        url;
      function release() {
        if (url) {
          urlApi.revokeObjectURL(url);
          url = null;
        }
      }
      function fail() {
        release();
        reject(new Error("图片解码失败"));
      }
      function read() {
        release();
        if (!scope.FileReader) {
          fail();
          return;
        }
        var reader = new FileReader();
        image.onerror = fail;
        reader.onload = function () {
          image.src = reader.result as string;
        };
        reader.onerror = reader.onabort = fail;
        reader.readAsDataURL(file);
      }
      image.onload = function () {
        release();
        resolve(image);
      };
      if (urlApi && urlApi.createObjectURL) {
        try {
          url = urlApi.createObjectURL(file);
          image.onerror = read;
          image.src = url;
        } catch {
          read();
        }
      } else read();
    });
  }
  function correctImageFile(file: Blob, options?: CanvasOptions) {
    options = options || {};
    return decode(file).then(function (image) {
      var recognize = options.predictOrientation;
      function render(prediction: OrientationPrediction | null) {
        var accepted =
          prediction &&
          prediction.confidence >= 0.6 &&
          prediction.margin >= 0.3 &&
          prediction.consistency >= 0.75;
        var tools = options.tools || {},
          requested = Number(tools.limit) || 0;
        var limits = [requested];
        [1080, 720, 480].forEach(function (cap) {
          if (!requested || cap < requested) limits.push(cap);
        });
        function attempt(index: number): Promise<ImageCorrectionResult> {
          return scope.imageCorrectionV11Core
            .process(image, {
              mimeType: file.type,
              crop: options.crop,
              deskew: options.deskew,
              tools: {
                limit: limits[index],
                padding: tools.padding,
                turn: tools.turn,
                fine: tools.fine,
                corners: tools.corners,
                keepCropSource: tools.keepCropSource,
              },
              rotation: accepted ? prediction.orientation : 0,
            })
            .then(
              function (result) {
                result.metadata.processingMode = "compatibility";
                result.metadata.lowMemoryMode = true;
                result.metadata.orientation = prediction ? prediction.orientation : 0;
                result.metadata.orientationConfidence = prediction ? prediction.confidence : 0;
                result.metadata.orientationMargin = prediction ? prediction.margin : 0;
                result.metadata.orientationConsistency = prediction ? prediction.consistency : 0;
                result.metadata.orientationAvailable = Boolean(prediction);
                result.metadata.orientationApplied = Boolean(accepted && prediction.orientation);
                result.metadata.deskewApplied = Boolean(result.metadata.perspectiveApplied);
                result.metadata.degraded = index > 0;
                if (options.fallbackReason) result.metadata.fallbackReason = options.fallbackReason;
                return result;
              },
              function (error) {
                if (index + 1 < limits.length) return attempt(index + 1);
                throw error;
              },
            );
        }
        return attempt(0);
      }
      return recognize
        ? Promise.resolve()
            .then(function () {
              return recognize(image);
            })
            .then(render, function () {
              return render(null);
            })
        : render(null);
    });
  }
  scope.imageCorrectionCompat = {
    browserImageCorrectionCapability: capability,
    correctImageFile: correctImageFile,
  };
})(window as BrowserScope);
