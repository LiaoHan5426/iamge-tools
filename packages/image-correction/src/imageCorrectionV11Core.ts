/* Shared V11 geometry and rendering for the JSP client and Workers. */
(function (scope) {
  "use strict";
  type Surface = {
    getContext(id: "2d"): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  } & (HTMLCanvasElement | OffscreenCanvas);
  type Source = (HTMLImageElement | ImageBitmap | Surface) & {
    naturalWidth?: number;
    naturalHeight?: number;
  };
  interface Candidate {
    name: string;
    p: number[][];
    paper?: boolean;
    edge?: number;
    score?: number;
    rejected?: string;
    q?: Record<string, number>;
  }
  interface Diagnostic {
    ranked: Candidate[];
    best: Candidate;
    reason: string;
    ms: number;
  }
  interface Direction {
    orientation: number;
    confidence: number;
    margin: number;
    consistency: number;
    local?: boolean;
  }
  type DirectionCallback = (error: unknown, result?: Direction) => void;
  interface Options {
    maxPixels?: number;
    maxSide?: number;
    deskew?: boolean;
    fallbackDeskew?: number;
    rotation?: number;
    crop?: boolean;
    mimeType?: string;
    tools?: {
      limit?: number;
      padding?: number;
      turn?: number;
      fine?: number;
      corners?: number[][];
      keepCropSource?: boolean;
    };
  }
  interface Crop {
    box: number[];
    width: number;
    height: number;
    kind: string;
    framePadding?: [number, number, number, number, string, boolean, boolean][];
  }
  function createSurface(width: number, height: number): Surface {
    if (typeof document === "undefined") return new OffscreenCanvas(width, height);
    var surface = document.createElement("canvas");
    surface.width = width;
    surface.height = height;
    return surface;
  }
  function cross(a, b, c) {
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  }
  function area(p) {
    var a = 0,
      i,
      j;
    for (i = 0; i < 4; i++) {
      j = (i + 1) % 4;
      a += p[i][0] * p[j][1] - p[j][0] * p[i][1];
    }
    return a / 2;
  }
  function valid(p) {
    var i;
    for (i = 0; i < 4; i++) if (cross(p[i], p[(i + 1) % 4], p[(i + 2) % 4]) <= 1) return false;
    return area(p) > 100;
  }
  function dist(a, b) {
    return Math.sqrt(Math.pow(a[0] - b[0], 2) + Math.pow(a[1] - b[1], 2));
  }
  // Unit square -> source quadrilateral projective mapping.
  function matrix(p) {
    var x0 = p[0][0],
      y0 = p[0][1],
      x1 = p[1][0],
      y1 = p[1][1],
      x2 = p[2][0],
      y2 = p[2][1],
      x3 = p[3][0],
      y3 = p[3][1],
      dx1 = x1 - x2,
      dx2 = x3 - x2,
      dx3 = x0 - x1 + x2 - x3,
      dy1 = y1 - y2,
      dy2 = y3 - y2,
      dy3 = y0 - y1 + y2 - y3,
      den = dx1 * dy2 - dx2 * dy1,
      g = 0,
      h = 0;
    if (Math.abs(dx3) + Math.abs(dy3) > 1e-8) {
      if (Math.abs(den) < 1e-8) throw Error("四角退化");
      g = (dx3 * dy2 - dx2 * dy3) / den;
      h = (dx1 * dy3 - dx3 * dy1) / den;
    }
    return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
  }

  function scanDocument(
    src: Source,
    deskew: boolean,
    done: (error: unknown, points?: number[][], diagnostic?: Diagnostic) => void,
  ) {
    var start = +new Date(),
      canvas = createSurface(1, 1);
    var k = Math.min(1, 560 / Math.max(src.width, src.height)),
      w = Math.max(2, Math.round(src.width * k)),
      h = Math.max(2, Math.round(src.height * k));
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext("2d");
    ctx.drawImage(src, 0, 0, w, h);
    var pixels = ctx.getImageData(0, 0, w, h).data,
      g = new Uint8Array(w * h),
      ink = [],
      hist = new Uint32Array(256);
    var x, y, i, j, l, r, up, down, v, min, max, chroma;
    for (i = 0; i < g.length; i++) {
      j = i * 4;
      v = (77 * pixels[j] + 150 * pixels[j + 1] + 29 * pixels[j + 2]) >> 8;
      g[i] = v;
      hist[v]++;
    }
    // Sparse source-coordinate witnesses include colored and isolated marks, even near page edges.
    for (y = 2; y < h - 2; y++)
      for (x = 2; x < w - 2; x++) {
        i = y * w + x;
        j = i * 4;
        v = g[i];
        l = g[i - 2];
        r = g[i + 2];
        up = g[i - 2 * w];
        down = g[i + 2 * w];
        min = Math.min(pixels[j], pixels[j + 1], pixels[j + 2]);
        max = Math.max(pixels[j], pixels[j + 1], pixels[j + 2]);
        chroma = max - min;
        if (
          Math.max(Math.min(l, r), Math.min(up, down)) - v >= 12 ||
          (chroma >= 18 &&
            Math.max(l, r, up, down) - v >= 5 &&
            chroma - Math.min(sat(j - 8), sat(j + 8), sat(j - 8 * w), sat(j + 8 * w)) >= 7)
        ) {
          if ((x + y * 3) % 5 === 0) ink.push([x, y, chroma >= 18]);
        }
      }
    function sat(j) {
      return (
        Math.max(pixels[j], pixels[j + 1], pixels[j + 2]) -
        Math.min(pixels[j], pixels[j + 1], pixels[j + 2])
      );
    }
    pixels = null;
    canvas.width = canvas.height = 1;
    var full = [
        [0, 0],
        [w - 1, 0],
        [w - 1, h - 1],
        [0, h - 1],
      ],
      candidates: Candidate[] = [{ name: "保留原图 / 仅阅读方向", p: full }],
      lines = [];
    function stage(fn) {
      setTimeout(function () {
        try {
          fn();
        } catch (e) {
          done(e);
        }
      }, 0);
    }
    // Separate narrow strokes from broad, signed intensity steps. Quantize only the voting phase.
    function hough(vertical, paper, next) {
      var L = vertical ? h : w,
        D = vertical ? w : h,
        ts = [],
        zs = [],
        signs = [],
        step,
        bins = D + L + 8,
        off = (L >> 1) + 4;
      function at(t, z) {
        return vertical ? g[t * w + z] : g[z * w + t];
      }
      for (var t = 6; t < L - 6; t++)
        for (var z = 6; z < D - 6; z++) {
          var c = at(t, z),
            a1 = at(t, z - 2),
            a2 = at(t, z + 2),
            a3 = at(t, z - 5),
            a4 = at(t, z + 5);
          if (paper) {
            step = a2 - a1;
            if (
              Math.abs(step) < 8 ||
              Math.abs(a3 - a1) > Math.abs(step) * 0.65 ||
              Math.abs(a4 - a2) > Math.abs(step) * 0.65 ||
              Math.max(a1, a2) < 115 ||
              Math.abs(at(t - 2, z) - at(t + 2, z)) > Math.abs(step) * 0.85
            )
              continue;
          } else {
            step = 1;
            if (Math.min(a1, a2) - c < 16 || Math.min(at(t - 2, z), at(t + 2, z)) - c > 13)
              continue;
          }
          ts.push(t);
          zs.push(z);
          signs.push(step < 0 ? 1 : 0);
        }
      var angle = -24,
        peaks = [],
        acc = new Uint16Array(bins * 2);
      function vote() {
        var began = +new Date(),
          m,
          b,
          j,
          s,
          base;
        do {
          if (acc.fill) acc.fill(0);
          else clear();
          m = Math.tan((angle * Math.PI) / 180);
          for (j = 0; j < ts.length; j++) {
            b = Math.round(zs[j] - m * (ts[j] - L / 2)) + off;
            acc[b + signs[j] * bins]++;
          }
          for (s = 0; s < (paper ? 2 : 1); s++) {
            base = s * bins;
            for (b = 2; b < bins - 2; b++)
              if (
                acc[base + b] >= Math.max(12, L * (paper ? 0.12 : 0.085)) &&
                acc[base + b] >= acc[base + b - 1] &&
                acc[base + b] > acc[base + b + 1]
              )
                peaks.push([m, b - off, acc[base + b], s]);
          }
          angle += 1;
        } while (angle <= 24 && +new Date() - began < 9);
        if (angle <= 24) {
          stage(vote);
          return;
        }
        peaks.sort(function (a, b) {
          return b[2] - a[2];
        });
        refine(0, []);
      }
      function clear() {
        for (var i = 0; i < acc.length; i++) acc[i] = 0;
      }
      function refine(index, found) {
        var began = +new Date();
        for (; index < Math.min(peaks.length, 180) && found.length < (paper ? 18 : 25); index++) {
          var p = peaks[index],
            m = p[0],
            b = p[1],
            j,
            t,
            z,
            coord,
            tx = 0,
            zx = 0,
            tt = 0,
            tz = 0,
            count = 0;
          var first = L,
            last = 0,
            previous = -1,
            distinct = 0,
            occupied = new Uint8Array(32),
            used = 0;
          if (
            found.some(function (f) {
              return f.sign === p[3] && Math.abs(f.b0 - b) < 5 && Math.abs(f.m - m) < 0.045;
            })
          )
            continue;
          for (j = 0; j < ts.length; j++) {
            t = ts[j];
            z = zs[j];
            coord = t - L / 2;
            if (signs[j] !== p[3] || Math.abs(z - b - m * coord) > 1.55) continue;
            tx += coord;
            zx += z;
            tt += coord * coord;
            tz += coord * z;
            count++;
            if (t !== previous) {
              distinct++;
              previous = t;
            }
            first = Math.min(first, t);
            last = Math.max(last, t);
            occupied[Math.floor((t * 32) / L)] = 1;
          }
          for (j = 0; j < 32; j++) used += occupied[j];
          if (last - first >= L * (paper ? 0.23 : 0.2) && used >= 7 && count * tt - tx * tx > 0) {
            m = (count * tz - tx * zx) / (count * tt - tx * tx);
            b = (zx - m * tx) / count;
            function point(t) {
              var z = b + m * (t - L / 2);
              return vertical ? [z, t] : [t, z];
            }
            found.push({
              a: point(first),
              b: point(last),
              m: m,
              b0: b,
              support: Math.min(1, used / Math.max(1, ((last - first) * 32) / L)),
              vertical: vertical,
              paper: paper,
              sign: p[3],
              density: distinct / (last - first + 1),
              weight: Math.min(L, last - first) * Math.pow(distinct / (last - first + 1), 2),
              span: [first, last],
            });
          }
          if (+new Date() - began >= 9) {
            stage(function () {
              refine(index + 1, found);
            });
            return;
          }
        }
        lines = lines.concat(found);
        next(found);
      }
      stage(vote);
    }
    function meet(a, b) {
      var A = a.b0 - (a.m * w) / 2,
        B = b.b0 - (b.m * h) / 2,
        D = 1 - a.m * b.m,
        X = (B + b.m * A) / D;
      return [X, A + a.m * X];
    }
    function push(p, name, paper) {
      if (
        !p.every(function (q) {
          return isFinite(q[0] + q[1]);
        }) ||
        !valid(p) ||
        area(p) < w * h * 0.11
      )
        return;
      if (
        candidates.some(function (c) {
          return p.every(function (q, i) {
            return dist(q, c.p[i]) < 4;
          });
        })
      )
        return;
      candidates.push({ p: p, name: name, paper: paper });
    }
    function contours() {
      var score = -1,
        split = 0,
        total = 0,
        sum = 0,
        left = 0,
        s = 0;
      for (var t = 0; t < 256; t++) {
        total += hist[t];
        sum += t * hist[t];
      }
      for (t = 0; t < 256; t++) {
        left += hist[t];
        s += t * hist[t];
        if (!left || left === total) continue;
        var v = left * (total - left) * Math.pow(s / left - (sum - s) / (total - left), 2);
        if (v > score) {
          score = v;
          split = t;
        }
      }
      var thresholds = [split, Math.round((split + 255) * 0.5)],
        pass = 0,
        queue = new Int32Array(w * h),
        visited = new Uint8Array(w * h);
      function trace() {
        var level = thresholds[pass],
          components = [],
          id = pass + 1;
        for (var i = 0; i < g.length; i++) {
          if (g[i] <= level || visited[i] === id) continue;
          var head = 0,
            tail = 1,
            corners = [],
            ext = [Infinity, Infinity, Infinity, Infinity];
          queue[0] = i;
          visited[i] = id;
          while (head < tail) {
            var idx = queue[head++],
              y = (idx / w) | 0,
              x = idx - y * w;
            var a = x + y,
              b = y - x;
            if (a < ext[0]) {
              ext[0] = a;
              corners[0] = [x, y];
            }
            if (b < ext[1]) {
              ext[1] = b;
              corners[1] = [x, y];
            }
            if (-a < ext[2]) {
              ext[2] = -a;
              corners[2] = [x, y];
            }
            if (-b < ext[3]) {
              ext[3] = -b;
              corners[3] = [x, y];
            }
            if (x > 0) add(idx - 1);
            if (x < w - 1) add(idx + 1);
            if (y > 0) add(idx - w);
            if (y < h - 1) add(idx + w);
          }
          if (tail > w * h * 0.085) components.push({ p: corners, n: tail });
        }
        components
          .sort(function (a, b) {
            return b.n - a.n;
          })
          .slice(0, 7)
          .forEach(function (c) {
            if (c.n / Math.max(1, area(c.p)) > 0.52 && area(c.p) < w * h * 0.97)
              push(c.p, "亮区轮廓", true);
          });
        if (++pass < thresholds.length) stage(trace);
        else stage(internal);
        function add(i) {
          if (g[i] > level && visited[i] !== id) {
            visited[i] = id;
            queue[tail++] = i;
          }
        }
      }
      stage(trace);
    }
    function internal() {
      var edge = lines.filter(function (l) {
        return l.paper && l.support >= 0.5;
      });
      function sides(vertical, sign) {
        return edge
          .filter(function (l) {
            return l.vertical === vertical && l.sign === sign;
          })
          .slice(0, 5);
      }
      var T = sides(false, 0),
        B = sides(false, 1),
        L = sides(true, 0),
        R = sides(true, 1);
      function make(A, B, C, D, inferred) {
        if (B.b0 - A.b0 < h * 0.24 || D.b0 - C.b0 < w * 0.24) return;
        push(
          [meet(A, C), meet(A, D), meet(B, D), meet(B, C)],
          inferred ? "三边与安全外沿" : "内部纸边组合",
          true,
        );
      }
      for (var t = 0; t <= T.length; t++)
        for (var b = 0; b <= B.length; b++)
          for (var l = 0; l <= L.length; l++)
            for (var r = 0; r <= R.length; r++) {
              var missing =
                (t === T.length ? 1 : 0) +
                (b === B.length ? 1 : 0) +
                (l === L.length ? 1 : 0) +
                (r === R.length ? 1 : 0);
              if (missing > 1) continue;
              make(
                T[t] || { m: 0, b0: 0 },
                B[b] || { m: 0, b0: h - 1 },
                L[l] || { m: 0, b0: 0 },
                R[r] || { m: 0, b0: w - 1 },
                missing,
              );
            }
      stage(baselines);
    }
    function baselines() {
      // Local ink components supply independent baseline witnesses on pages without printed rules.
      var mask = new Uint8Array(w * h),
        queue = new Int32Array(w * h),
        glyphs = [],
        x,
        y,
        i;
      for (y = 4; y < h - 4; y++)
        for (x = 4; x < w - 4; x++) {
          i = y * w + x;
          if (g[i] < 215 && Math.max(g[i - 4], g[i + 4], g[i - 4 * w], g[i + 4 * w]) - g[i] > 24)
            mask[i] = 1;
        }
      for (i = 0; i < mask.length; i++) {
        if (!mask[i]) continue;
        var head = 0,
          tail = 1,
          x0 = w,
          x1 = 0,
          y0 = h,
          y1 = 0;
        queue[0] = i;
        mask[i] = 0;
        while (head < tail) {
          var q = queue[head++];
          y = (q / w) | 0;
          x = q - y * w;
          x0 = Math.min(x0, x);
          x1 = Math.max(x1, x);
          y0 = Math.min(y0, y);
          y1 = Math.max(y1, y);
          add(q - 1);
          add(q + 1);
          add(q - w);
          add(q + w);
        }
        var height = y1 - y0 + 1,
          width = x1 - x0 + 1;
        if (
          tail >= 6 &&
          width >= 2 &&
          height >= 4 &&
          height <= Math.min(28, h * 0.085) &&
          width <= height * 1.8
        )
          glyphs.push([(x0 + x1) / 2, y1]);
      }
      if (glyphs.length < 20) {
        stage(select);
        return;
      }
      var angle = -15,
        solutions = [],
        bins = h + w + 6,
        off = (w >> 1) + 3;
      function scan() {
        var began = +new Date();
        do {
          var m = Math.tan((angle * Math.PI) / 180),
            votes = new Uint16Array(bins),
            j,
            b;
          for (j = 0; j < glyphs.length; j++) {
            var p = glyphs[j];
            b = Math.round((p[1] - m * (p[0] - w / 2)) / 2) + off;
            votes[b]++;
          }
          var score = 0;
          for (j = 1; j < bins - 1; j++)
            if (votes[j] >= 6 && votes[j] >= votes[j - 1] && votes[j] > votes[j + 1])
              score += votes[j] * votes[j];
          solutions.push({ s: score, m: m, votes: votes });
          angle += 0.5;
        } while (angle <= 15 && +new Date() - began < 8);
        if (angle <= 15) {
          stage(scan);
          return;
        }
        solutions.sort(function (a, b) {
          return b.s - a.s;
        });
        var best = solutions[0],
          median = solutions[solutions.length >> 1].s;
        if (best.s < Math.max(90, median * 1.35)) {
          stage(select);
          return;
        }
        var tracks = [];
        for (var k = 1; k < bins - 1; k++)
          if (
            best.votes[k] >= 6 &&
            best.votes[k] >= best.votes[k - 1] &&
            best.votes[k] > best.votes[k + 1]
          ) {
            var xs = 0,
              ys = 0,
              xx = 0,
              xy = 0,
              n = 0,
              left = w,
              right = 0,
              b0 = (k - off) * 2;
            for (var i = 0; i < glyphs.length; i++) {
              var p = glyphs[i],
                x = p[0] - w / 2;
              if (Math.abs(p[1] - best.m * x - b0) > 1.2) continue;
              xs += x;
              ys += p[1];
              xx += x * x;
              xy += x * p[1];
              n++;
              left = Math.min(left, p[0]);
              right = Math.max(right, p[0]);
            }
            if (n < 6 || right - left < w * 0.21 || n * xx - xs * xs <= 0) continue;
            var m = (n * xy - xs * ys) / (n * xx - xs * xs);
            b = (ys - m * xs) / n;
            if (
              Math.abs(m - best.m) > 0.012 ||
              tracks.some(function (l) {
                return Math.abs(l.b0 - b) < 6;
              })
            )
              continue;
            tracks.push({
              a: [left, b + m * (left - w / 2)],
              b: [right, b + m * (right - w / 2)],
              m: m,
              b0: b,
              vertical: false,
              paper: false,
              text: true,
              weight: (right - left) * 0.65,
            });
          }
        if (tracks.length >= 3) lines = lines.concat(tracks.slice(0, 24));
        stage(select);
      }
      stage(scan);
      function add(idx) {
        if (mask[idx]) {
          mask[idx] = 0;
          queue[tail++] = idx;
        }
      }
    }
    function family(ls) {
      // Robust slope-versus-intercept fit: a concurrent family satisfies m = s*b + c.
      var best = null;
      for (var i = 0; i < ls.length; i++)
        for (var j = i + 1; j < ls.length; j++) {
          var gap = ls[j].b0 - ls[i].b0;
          if (Math.abs(gap) < Math.min(w, h) * 0.18) continue;
          var s = (ls[j].m - ls[i].m) / gap,
            c = ls[i].m - s * (ls[i].b0 - (ls[i].vertical ? w : h) / 2);
          var members = ls.filter(function (l) {
            return Math.abs(l.m - c - s * (l.b0 - (l.vertical ? w : h) / 2)) < 0.014;
          });
          if (members.length >= 3 && (!best || members.length > best.members.length))
            best = { s: s, c: c, members: members };
        }
      if (!best || best.members.length < ls.length * 0.6) return null;
      var x = 0,
        y = 0,
        xx = 0,
        xy = 0,
        n = best.members.length;
      best.members.forEach(function (l) {
        var b = l.b0 - (l.vertical ? w : h) / 2;
        x += b;
        y += l.m;
        xx += b * b;
        xy += b * l.m;
      });
      best.s = (n * xy - x * y) / (n * xx - x * x);
      best.c = (y - best.s * x) / n;
      return best;
    }
    function padFrame(frame, name) {
      if (!valid(frame)) return;
      var m = matrix(frame),
        uv = full.map(function (q) {
          return inverse(m, q);
        });
      if (
        !uv.every(function (q) {
          return q && isFinite(q[0] + q[1]);
        })
      )
        return;
      var xs = uv.map(function (q) {
          return q[0];
        }),
        ys = uv.map(function (q) {
          return q[1];
        });
      var a = Math.min.apply(null, xs),
        b = Math.max.apply(null, xs),
        c = Math.min.apply(null, ys),
        d = Math.max.apply(null, ys);
      push([forward(m, a, c), forward(m, b, c), forward(m, b, d), forward(m, a, d)], name, false);
    }
    function forward(m, u, v) {
      var z = 1 + m[6] * u + m[7] * v;
      return [(m[0] * u + m[1] * v + m[2]) / z, (m[3] * u + m[4] * v + m[5]) / z];
    }
    function inverse(m, p) {
      var x = p[0],
        y = p[1],
        a = m[0] - x * m[6],
        b = m[1] - x * m[7],
        c = m[3] - y * m[6],
        d = m[4] - y * m[7],
        det = a * d - b * c;
      if (Math.abs(det) < 1e-7) return null;
      return [((x - m[2]) * d - b * (y - m[5])) / det, (a * (y - m[5]) - c * (x - m[2])) / det];
    }
    function dimensions(p) {
      return [
        Math.max(dist(p[0], p[1]), dist(p[3], p[2])),
        Math.max(dist(p[0], p[3]), dist(p[1], p[2])),
      ];
    }
    function boundary(a, b) {
      var length = dist(a, b),
        nx = (b[1] - a[1]) / length,
        ny = (a[0] - b[0]) / length,
        hits = 0,
        count = 0,
        frame = 0;
      for (var i = 2; i <= 23; i++) {
        var x = a[0] + ((b[0] - a[0]) * i) / 25,
          y = a[1] + ((b[1] - a[1]) * i) / 25;
        if (x < 4 || x > w - 5 || y < 4 || y > h - 5) {
          frame++;
          continue;
        }
        count++;
        if (
          sample(x - nx * 3, y - ny * 3) - sample(x + nx * 3, y + ny * 3) >= 7 &&
          sample(x - nx * 3, y - ny * 3) >= 115
        )
          hits++;
      }
      return count >= 12 ? hits / count : frame >= 16 ? -1 : 0;
    }
    function sample(x, y) {
      return g[Math.round(y) * w + Math.round(x)];
    }
    function edgeQuality(c) {
      var support = 0,
        seen = 0,
        p = c.p,
        s;
      if (
        p.some(function (q) {
          return q[0] < -2 || q[1] < -2 || q[0] > w + 1 || q[1] > h + 1;
        })
      )
        return 0;
      for (var j = 0; j < 4; j++) {
        s = boundary(p[j], p[(j + 1) % 4]);
        if (s >= 0.53) {
          seen++;
          support += s;
        } else if (s >= 0) return 0;
      }
      return seen >= 3 ? support / 4 : 0;
    }
    function select() {
      var hs = lines.filter(function (l) {
          return !l.paper && !l.vertical;
        }),
        vs = lines.filter(function (l) {
          return !l.paper && l.vertical;
        });
      var structure = hs.concat(vs),
        hf =
          family(
            hs.filter(function (l) {
              return l.density >= 0.7;
            }),
          ) ||
          family(
            hs.filter(function (l) {
              return l.text;
            }),
          ),
        vf = family(
          vs.filter(function (l) {
            return l.density >= 0.7;
          }),
        );
      var reliable = structure.filter(function (l) {
          return l.text || l.density >= 0.63;
        }),
        angles = (reliable.length >= 3 ? reliable : structure)
          .map(function (l) {
            return Math.atan(l.m) * (l.vertical ? -1 : 1);
          })
          .sort(function (a, b) {
            return a - b;
          });
      var theta = angles[Math.floor(angles.length / 2)] || 0;
      var cx = (w - 1) / 2,
        cy = (h - 1) / 2;
      if (deskew && angles.length >= 3 && Math.abs(theta) > 0.006 && Math.abs(theta) < 0.26) {
        var co = Math.cos(theta),
          si = Math.sin(theta);
        padFrame(
          full.map(function (p) {
            var x = p[0] - cx,
              y = p[1] - cy;
            return [cx + co * x - si * y, cy + si * x + co * y];
          }),
          "仅小角度纠偏",
        );
      }
      if (deskew && hf && vf) {
        var denom = 1 - hf.c * vf.c,
          gx = (hf.s - hf.c * vf.s) / denom,
          gy = (vf.s - vf.c * hf.s) / denom;
        var perspective = Math.abs(gx) * w + Math.abs(gy) * h;
        if (perspective > 0.028 && perspective < 0.39 && Math.abs(hf.c + vf.c) < 0.23) {
          // Invert affine axis change, then invert the projective denominator.
          [1, 0.7, 0.45].forEach(function (strength) {
            padFrame(
              full.map(function (p) {
                var u = p[0] - cx,
                  v = p[1] - cy,
                  x = u + vf.c * v * strength,
                  y = hf.c * u * strength + v,
                  z = 1 - strength * (gx * x + gy * y);
                return [cx + x / z, cy + y / z];
              }),
              "结构消失点透视 " + Math.round(strength * 100) + "%",
            );
          });
        }
      }
      candidates.forEach(function (c) {
        if (c.paper) c.edge = edgeQuality(c);
      });
      var papers = candidates.filter(function (c) {
        return c.edge > 0;
      });
      papers.sort(function (a, b) {
        return b.edge - a.edge;
      });
      // Only score the strongest distinct proposals with the full set of witnesses.
      var ranked = [candidates[0]].concat(
        candidates.filter(function (c, i) {
          return i && !c.paper;
        }),
        papers.slice(0, 30),
      );
      var base = null,
        best = null,
        index = 0;
      function quality(c) {
        var m = matrix(c.p),
          d = dimensions(c.p),
          retain = 0,
          blank = 0,
          small = Infinity,
          big = 0,
          stretch = 1,
          cluster = 0,
          colored = 0,
          lossTiles = {};
        var weight = 0,
          error = 0,
          excluded = 0,
          bands = [[], []],
          textAngles = [];
        function inside(p, e) {
          return p && p[0] >= -e && p[1] >= -e && p[0] <= 1 + e && p[1] <= 1 + e;
        }
        for (var j = 0; j < ink.length; j++) {
          var point = ink[j];
          if (inside(inverse(m, point), 0.001)) {
            retain++;
            continue;
          }
          var key = Math.floor(point[0] / 14) + "/" + Math.floor(point[1] / 14);
          lossTiles[key] = (lossTiles[key] || 0) + 1;
          cluster = Math.max(cluster, lossTiles[key]);
          if (point[2]) colored++;
        }
        structure.forEach(function (l) {
          var a = inverse(m, l.a),
            b = inverse(m, l.b);
          if (!inside(a, 0.015) || !inside(b, 0.015)) {
            excluded += l.weight;
            return;
          }
          var dx = (b[0] - a[0]) * d[0],
            dy = (b[1] - a[1]) * d[1];
          var angle = l.vertical ? Math.atan2(dx, Math.abs(dy)) : Math.atan2(dy, Math.abs(dx));
          error += Math.abs(angle) * l.weight;
          weight += l.weight;
          bands[l.vertical ? 1 : 0].push(angle);
          if (l.text) textAngles.push(angle);
        });
        function dispersion(values) {
          if (values.length < 2) return 0;
          values.sort(function (a, b) {
            return a - b;
          });
          var m = values[values.length >> 1],
            sum = 0;
          for (var j = 0; j < values.length; j++) sum += Math.abs(values[j] - m);
          return sum / values.length;
        }
        for (var y = 0; y < 11; y++)
          for (var x = 0; x < 11; x++) {
            var u = (x + 0.5) / 11,
              v = (y + 0.5) / 11,
              p = forward(m, u, v);
            if (p[0] < -0.5 || p[1] < -0.5 || p[0] > w - 0.5 || p[1] > h - 0.5) blank++;
            var a = forward(m, u + 0.001, v),
              b = forward(m, u, v + 0.001);
            var scale = Math.abs(cross(p, a, b));
            small = Math.min(small, scale);
            big = Math.max(big, scale);
            var e = ((a[0] - p[0]) * (a[0] - p[0]) + (a[1] - p[1]) * (a[1] - p[1])) / (d[0] * d[0]);
            var f = ((b[0] - p[0]) * (b[0] - p[0]) + (b[1] - p[1]) * (b[1] - p[1])) / (d[1] * d[1]);
            var determinant = scale / (d[0] * d[1]),
              trace = e + f;
            stretch = Math.max(
              stretch,
              (trace + Math.sqrt(Math.max(0, trace * trace - 4 * determinant * determinant))) /
                (2 * determinant),
            );
          }
        return {
          cluster: cluster,
          colored: colored,
          retain: ink.length ? retain / ink.length : 1,
          residual: error / Math.max(1, weight),
          parallel: (dispersion(bands[0]) + dispersion(bands[1])) / 2,
          baseline: dispersion(textAngles),
          lost: excluded / Math.max(1, excluded + weight),
          blank: blank / 121,
          scale: big / small,
          stretch: stretch,
        };
      }
      function merit(q) {
        return q.residual + q.parallel * 0.35 + q.baseline * 0.15;
      }
      function evaluate() {
        var began = +new Date();
        for (; index < ranked.length; index++) {
          var c = ranked[index],
            q = (c.q = quality(c)),
            loss = 1 - q.retain;
          if (!index) {
            base = best = c;
            c.score = 0;
            continue;
          }
          var gain = merit(base.q) - merit(q);
          if (
            !isFinite(q.scale) ||
            q.scale > 2.6 ||
            !isFinite(q.stretch) ||
            q.stretch > 1.75 ||
            q.blank > 0.3
          )
            c.rejected = "拉伸或白边过大";
          else if (loss > 0.012 || q.lost > 0.12 || q.cluster >= 4 || q.colored >= 2)
            c.rejected = "有内容或结构线可能被切掉";
          else if (c.paper) {
            if (gain < -0.012) c.rejected = "纸边变换使结构变差";
            else
              c.score =
                gain +
                0.032 * c.edge +
                0.01 * (1 - area(c.p) / (w * h)) -
                0.34 * loss -
                0.035 * q.blank -
                0.009 * (q.scale - 1) -
                0.012 * (q.stretch - 1);
          } else if (structure.length < 3 || gain < Math.max(0.005, merit(base.q) * 0.15))
            c.rejected = "结构改善不足";
          else c.score = gain - 0.045 * q.blank - 0.012 * (q.scale - 1) - 0.012 * (q.stretch - 1);
          if (!c.rejected && c.score > best.score + 0.001) best = c;
          if (+new Date() - began >= 9) {
            index++;
            stage(evaluate);
            return;
          }
        }
        var rejected = candidates.filter(function (c) {
          return c.paper && !c.edge;
        });
        rejected.slice(0, 12).forEach(function (c) {
          c.rejected = "连续纸边证据不足";
          ranked.push(c);
        });
        var diagnostic = {
          w: w,
          h: h,
          lines: lines,
          counts:
            [
              hs.length,
              vs.length,
              hs.filter(function (l) {
                return l.text;
              }).length,
            ].join("/") +
            "（连续 " +
            hs.filter(function (l) {
              return l.density >= 0.7;
            }).length +
            "/" +
            vs.filter(function (l) {
              return l.density >= 0.7;
            }).length +
            "）",
          families: [hf, vf]
            .map(function (f) {
              return f ? f.members.length + "@" + f.s.toFixed(6) : "—";
            })
            .join("/"),
          ranked: ranked,
          best: best,
          ms: +new Date() - start,
          reason:
            best === base
              ? "缺少可安全采用的几何改善"
              : best.paper
                ? "纸边成立，内容保留与结构残差通过检查"
                : "结构残差改善，内容保留与拉伸检查通过",
        };
        done(
          null,
          best.p.map(function (q) {
            return [(q[0] * (src.width - 1)) / (w - 1), (q[1] * (src.height - 1)) / (h - 1)];
          }),
          diagnostic,
        );
      }
      evaluate();
    }
    hough(false, true, function () {
      hough(true, true, function () {
        hough(false, false, function () {
          hough(true, false, contours);
        });
      });
    });
  }

  function contentBounds(g, w, h, padding) {
    // Local dark-ink contrast, excluding peripheral paper edges and isolated marks.
    var step = 12,
      nx = Math.ceil(w / step),
      ny = Math.ceil(h / step),
      tiles = new Uint16Array(nx * ny),
      active = new Uint8Array(nx * ny),
      x,
      y,
      i,
      v,
      contrast,
      xx,
      yy;
    var mx = Math.max(4, Math.round(w * 0.045)),
      my = Math.max(4, Math.round(h * 0.045));
    for (y = my; y < h - my; y++)
      for (x = mx; x < w - mx; x++) {
        i = y * w + x;
        v = g[i];
        contrast = Math.max(g[i - 4], g[i + 4], g[i - 4 * w], g[i + 4 * w]) - v;
        if (contrast >= 19 && v < 225) tiles[Math.floor(y / step) * nx + Math.floor(x / step)]++;
      }
    for (y = 0; y < ny; y++)
      for (x = 0; x < nx; x++) {
        i = y * nx + x;
        if (tiles[i] < 5) continue;
        var neighbors = 0;
        for (yy = Math.max(0, y - 1); yy <= Math.min(ny - 1, y + 1); yy++)
          for (xx = Math.max(0, x - 1); xx <= Math.min(nx - 1, x + 1); xx++)
            if (tiles[yy * nx + xx] >= 5) neighbors++;
        if (neighbors >= 3) active[i] = 1;
      }
    // Require sustained support across multiple tiles, not a single long edge.
    var rows = new Int32Array(ny),
      cols = new Int32Array(nx);
    for (y = 0; y < ny; y++)
      for (x = 0; x < nx; x++)
        if (active[y * nx + x]) {
          rows[y]++;
          cols[x]++;
        }
    var l = nx,
      r = -1,
      t = ny,
      b = -1;
    for (y = 0; y < ny; y++)
      if (rows[y] >= Math.max(3, Math.ceil(nx * 0.055))) {
        t = Math.min(t, y);
        b = y;
      }
    for (x = 0; x < nx; x++)
      if (cols[x] >= Math.max(3, Math.ceil(ny * 0.035))) {
        l = Math.min(l, x);
        r = x;
      }
    if (r - l < 3 || b - t < 2) return null;
    // Include nearby marks (stamps, QR codes, footer text), but not remote specks.
    var L = l,
      R = r,
      T = t,
      B = b;
    for (y = Math.max(0, t - 3); y <= Math.min(ny - 1, b + 3); y++)
      for (x = Math.max(0, l - 3); x <= Math.min(nx - 1, r + 3); x++)
        if (active[y * nx + x]) {
          L = Math.min(L, x);
          R = Math.max(R, x);
          T = Math.min(T, y);
          B = Math.max(B, y);
        }
    var pad = Math.max(8, Math.round(Math.min(w, h) * padding));
    return [
      Math.max(0, L * step - pad),
      Math.max(0, T * step - pad),
      Math.min(w, (R + 1) * step + pad),
      Math.min(h, (B + 1) * step + pad),
    ];
  }
  function darkFrameBounds(g, w, h, rgba) {
    // Find the paper-facing edge of a broad dark strip, even behind a white scanner margin.
    var sides = [],
      box = [0, 0, w, h],
      supported = 0,
      broad = 0,
      side;
    for (side = 0; side < 4; side++) {
      var vertical = side === 0 || side === 2,
        reverse = side >= 2,
        D = vertical ? w : h,
        L = vertical ? h : w;
      var start = Math.round(L * 0.13),
        end = Math.round(L * 0.87),
        limit = Math.floor(D * 0.23);
      var step = Math.max(2, Math.round(L / 210)),
        band = Math.max(3, Math.round(D * 0.007));
      var look = Math.max(6, Math.round(D * 0.013)),
        prefix = new Uint16Array(limit + look + 4);
      var sum = new Uint32Array(prefix.length),
        nearBlack = new Uint16Array(prefix.length),
        hits = [],
        samples = 0,
        t,
        z;
      for (t = start; t < end; t += step) {
        samples++;
        for (z = 0; z < prefix.length - 1; z++) {
          var n = reverse ? D - 1 - z : z,
            v = vertical ? g[t * w + n] : g[n * w + t];
          sum[z + 1] = sum[z] + v;
          prefix[z + 1] = prefix[z] + (v < 92 ? 1 : 0);
          nearBlack[z + 1] = nearBlack[z] + (v < 40 ? 1 : 0);
        }
        for (z = band; z <= limit; z++) {
          if (prefix[z] - prefix[z - band] < Math.ceil(band * 0.8)) continue;
          var inner = (sum[z + look] - sum[z]) / look,
            outer = (sum[z] - sum[z - band]) / band;
          var edgePixel = sum[z + 1] - sum[z];
          var scannerEdge = inner >= 108 && inner - outer >= 48 && edgePixel >= 86;
          // A dark tabletop can meet a shadowed sheet well below scanner-white levels.
          // Require the near-black band to extend all the way from the frame exterior.
          var photographedEdge =
            nearBlack[z] >= z * 0.86 &&
            sum[Math.min(4, z)] <= Math.min(4, z) * 30 &&
            inner >= 62 &&
            inner - outer >= 43 &&
            edgePixel >= Math.max(48, outer + 28);
          if (!scannerEdge && !photographedEdge) continue;
          var longBand = Math.max(band, Math.round(D * 0.016)),
            a = Math.max(0, z - longBand);
          hits.push({
            z: z,
            t: t,
            broad: z - a === longBand && prefix[z] - prefix[a] >= longBand * 0.87,
          });
          break;
        }
      }
      if (hits.length < samples * 0.44) continue;
      var sorted = hits
        .map(function (hit) {
          return hit.z;
        })
        .sort(function (a, b) {
          return a - b;
        });
      var median = sorted[sorted.length >> 1],
        tolerance = Math.max(5, D * 0.065);
      hits = hits.filter(function (hit) {
        return Math.abs(hit.z - median) <= tolerance;
      });
      if (hits.length < samples * 0.44 || hits[hits.length - 1].t - hits[0].t < L * 0.43) continue;
      sorted = hits
        .map(function (hit) {
          return hit.z;
        })
        .sort(function (a, b) {
          return a - b;
        });
      var cut = sorted[Math.floor((sorted.length - 1) * 0.91)] + 1;
      if (cut < 3) continue;
      var strong =
        hits.filter(function (hit) {
          return hit.broad;
        }).length >=
        hits.length * 0.53;
      if (strong) broad++;
      sides[side] = { cut: cut, hits: hits };
      supported++;
      box[side] = reverse ? D - cut : cut;
    }
    if (supported < 3 || broad < 2 || (box[2] - box[0]) * (box[3] - box[1]) < w * h * 0.48)
      return null;

    // A rectangular inset is preferable where the paper margin contains no writing.
    // Widen only those sides on which real ink approaches the proposed boundary.
    for (side = 0; side < 4; side++) {
      var frame = sides[side];
      if (!frame) continue;
      var vertical = side === 0 || side === 2,
        reverse = side >= 2,
        D = vertical ? w : h;
      var lo = box[vertical ? 1 : 0],
        hi = box[vertical ? 3 : 2],
        neighbor = 0;
      var depths = frame.hits
        .map(function (hit) {
          return hit.z;
        })
        .sort(function (a, b) {
          return a - b;
        });
      var outerDepth = depths[Math.floor((depths.length - 1) * 0.12)];
      var inset = Math.min(
        Math.floor(D * 0.23),
        depths[Math.floor((depths.length - 1) * 0.98)] + 2,
      );
      var nearestInk = inset + 4,
        foundInk = false;
      for (let t = Math.max(3, lo + 3); t < hi - 3; t++) {
        while (neighbor + 1 < frame.hits.length && frame.hits[neighbor + 1].t <= t) neighbor++;
        var hit = frame.hits[neighbor];
        if (
          neighbor + 1 < frame.hits.length &&
          Math.abs(frame.hits[neighbor + 1].t - t) < Math.abs(hit.t - t)
        )
          hit = frame.hits[neighbor + 1];
        if (Math.abs(hit.t - t) > 8) continue;
        for (var z = hit.z + 3; z < Math.min(D - 3, inset + 5); z++) {
          var cross = reverse ? D - 1 - z : z,
            x = vertical ? cross : t,
            y = vertical ? t : cross;
          if (x < 3 || x >= w - 3 || y < 3 || y >= h - 3) continue;
          var i = y * w + x,
            v = g[i],
            j = i * 4;
          var along = vertical ? w : 1;
          var across = vertical ? 1 : w;
          var contrastAlong = Math.min(g[i - along * 3], g[i + along * 3]) - v;
          var contrastAcross = Math.min(g[i - across * 3], g[i + across * 3]) - v;
          var red = rgba[j] - rgba[j + 1] >= 18 && rgba[j] - rgba[j + 2] >= 14;
          // The across-edge step alone is not ink. Require a stroke along the paper edge.
          if (red || (contrastAlong >= 26 && contrastAcross >= 9)) {
            nearestInk = Math.min(nearestInk, z);
            foundInk = true;
          }
        }
      }
      const cut = foundInk
        ? Math.min(inset, Math.max(0, Math.min(outerDepth - 2, nearestInk - 4)))
        : inset;
      box[side] = reverse ? D - cut : cut;
    }
    // A side with no dark strip can still have a plain white scanner margin.
    for (side = 0; side < 4; side++) {
      if (sides[side]) continue;
      var vertical = side === 0 || side === 2,
        reverse = side >= 2,
        D = vertical ? w : h;
      var lo = box[vertical ? 1 : 0],
        hi = box[vertical ? 3 : 2],
        z,
        t;
      for (z = 0; z < D * 0.14; z++) {
        var n = reverse ? D - 1 - z : z,
          dark = 0;
        for (t = lo; t < hi; t++) if ((vertical ? g[t * w + n] : g[n * w + t]) < 240) dark++;
        if (dark > Math.max(1, (hi - lo) * 0.009)) break;
      }
      if (z >= 9) box[side] = reverse ? D - z + 3 : z - 3;
    }
    var padding = [];
    for (side = 0; side < 4; side++) {
      var frameSide = sides[side];
      if (!frameSide) continue;
      var verticalSide = side === 0 || side === 2,
        reverseSide = side >= 2;
      var depth = verticalSide ? w : h,
        length = verticalSide ? h : w;
      var cropDepth = reverseSide ? depth - box[side] : box[side];
      var from = box[verticalSide ? 1 : 0],
        to = box[verticalSide ? 3 : 2],
        cursor = 0;
      function indexAt(inset, along) {
        var cross = reverseSide ? depth - 1 - inset : inset;
        return verticalSide ? along * w + cross : cross * w + along;
      }
      function measureExterior(line) {
        if (cropDepth < 3 || line < 0 || line >= length) return -1;
        var before = 0;
        for (var d = 1; d <= 3; d++) if (g[indexAt(cropDepth - d, line)] < 96) before++;
        if (before < 3) return -1;
        var z = cropDepth,
          limit = Math.min(depth - 5, cropDepth + Math.ceil(depth * 0.035));
        var threshold = g[indexAt(cropDepth - 1, line)] < 35 ? 62 : 108;
        while (z < limit && g[indexAt(z, line)] < threshold) z++;
        if (z === cropDepth || z === limit) return -1;
        var light = 0;
        for (var d = 0; d < 5; d++) if (g[indexAt(z + d, line)] >= threshold) light++;
        return light >= 4 ? z : -1;
      }
      for (var line = from; line < to; line++) {
        while (cursor + 1 < frameSide.hits.length && frameSide.hits[cursor + 1].t <= line) cursor++;
        const hits = frameSide.hits;
        var first = hits[cursor],
          second = hits[cursor + 1];
        var predicted = measureExterior(line);
        if (predicted >= 0) {
          var previous = measureExterior(line - 2),
            next = measureExterior(line + 2);
          if (
            previous < 0 ||
            next < 0 ||
            Math.abs(previous - predicted) > 3 ||
            Math.abs(next - predicted) > 3
          )
            predicted = -1;
        }
        if (predicted < 0) {
          if (second && first.t <= line && second.t >= line && second.t - first.t <= 12) {
            predicted = first.z + ((second.z - first.z) * (line - first.t)) / (second.t - first.t);
          } else if (line < hits[0].t || line > hits[hits.length - 1].t) {
            var endpoint = line < hits[0].t ? 0 : hits.length - 1;
            var neighbor =
              line < hits[0].t ? Math.min(15, hits.length - 1) : Math.max(0, hits.length - 16);
            first = hits[endpoint];
            second = hits[neighbor];
            if (Math.abs(line - first.t) > length * 0.16 || first.t === second.t) continue;
            var slope = Math.max(
              -0.18,
              Math.min(0.18, (second.z - first.z) / (second.t - first.t)),
            );
            predicted = first.z + slope * (line - first.t);
          } else continue;
        }
        var boundary = Math.min(depth - 1, Math.max(0, Math.floor(predicted) + 2));
        if (boundary <= cropDepth) continue;
        // Require a traceable dark-to-paper transition close to the fitted exterior.
        var stop = cropDepth;
        while (stop < boundary && g[indexAt(stop, line)] < 96) stop++;
        if (stop <= cropDepth) continue;
        var transition = stop;
        while (transition < Math.min(depth - 5, boundary + 4) && g[indexAt(transition, line)] < 108)
          transition++;
        if (Math.abs(transition - predicted) > 6 || transition >= depth - 5) continue;
        var light = 0;
        for (var look = 0; look < 5; look++)
          if (g[indexAt(transition + look, line)] >= 108) light++;
        if (light < 4) continue;
        // A downsampled border cell may contain real paper: retain its inner pixel.
        stop = Math.min(stop, Math.max(cropDepth, transition - 1));
        if (stop <= cropDepth) continue;
        const samples: number[] = [];
        for (var dt = -4; dt <= 4; dt += 2)
          for (var dz = 3; dz <= 11; dz += 4) {
            var t = line + dt,
              z = transition + dz;
            if (t < 0 || t >= length || z >= depth) continue;
            var i = indexAt(z, t);
            if (g[i] >= 108) samples.push(i);
          }
        if (samples.length < 7) continue;
        samples.sort(function (a, b) {
          return g[a] - g[b];
        });
        var j = samples[samples.length >> 1] * 4;
        var color = "rgb(" + rgba[j] + "," + rgba[j + 1] + "," + rgba[j + 2] + ")";
        var near = reverseSide ? depth - stop : cropDepth;
        padding.push(
          verticalSide
            ? [near, line, stop - cropDepth, 1, color, true, reverseSide]
            : [line, near, 1, stop - cropDepth, color, false, reverseSide],
        );
      }
    }
    return { box: box, padding: padding };
  }

  function blankSheetBounds(g, w, h, rgba) {
    // A large empty slab is removable only with a coherent paper seam and print on the other side.
    var best = null,
      axis;
    function at(t, z) {
      return axis ? g[z * w + t] : g[t * w + z];
    }
    for (axis = 0; axis < 2; axis++) {
      var L = axis ? w : h,
        D = axis ? h : w;
      var stride = Math.max(3, Math.round(D / 115)),
        x0 = Math.round(D * 0.1),
        x1 = Math.round(D * 0.9);
      var step = Math.max(1, Math.round(L / 490)),
        offset = Math.max(4, Math.round(L * 0.007));
      var seam = null;
      for (var slope = -0.072; slope < 0.073; slope += 0.012)
        for (var y = Math.round(L * 0.25); y < L * 0.75; y += step) {
          var strong = 0,
            wide = 0,
            n = 0;
          for (var x = x0; x < x1; x += stride) {
            var t = Math.round(y + slope * (x - D / 2)),
              v = at(t, x);
            var surround = Math.max(at(t - offset, x), at(t + offset, x));
            if (v >= 65 && surround - v >= 14) {
              strong++;
              if (surround - Math.max(at(t - 1, x), at(t + 1, x)) >= 8) wide++;
            }
            n++;
          }
          var score = strong / n;
          if (score >= 0.61 && wide / n >= 0.39 && (!seam || score > seam.score))
            seam = { y: y, slope: slope, score: score };
        }
      if (!seam) continue;
      var swing = (Math.abs(seam.slope) * D) / 2,
        buffer = Math.max(8, Math.round(L * 0.014));
      var low = Math.floor(seam.y - swing - buffer),
        high = Math.ceil(seam.y + swing + buffer);
      var counts = [0, 0],
        pixels = [0, 0],
        red = [0, 0],
        tiles = [{}, {}],
        peak = [0, 0],
        tile = Math.max(9, Math.round(D * 0.025));
      var margin = Math.max(4, Math.round(D * 0.036));
      for (var t = 4; t < L - 4; t++) {
        if (t >= low && t <= high) continue;
        var side = t < low ? 0 : 1;
        for (var z = margin; z < D - margin; z++) {
          var v = at(t, z);
          var around = Math.max(
            Math.min(at(t - 3, z), at(t + 3, z)),
            Math.min(at(t, z - 3), at(t, z + 3)),
          );
          pixels[side]++;
          var i = (axis ? z * w + t : t * w + z) * 4;
          if (rgba[i] - rgba[i + 1] > 18 && rgba[i] - rgba[i + 2] > 12) red[side]++;
          if (v < 45 || around - v < 9) continue;
          counts[side]++;
          var key = Math.floor(t / tile) + "/" + Math.floor(z / tile);
          var amount = (tiles[side][key] || 0) + 1;
          // Scan borders can produce isolated high-contrast clusters after rotation.
          // The wider region still counts for overall ink density and colored marks.
          tiles[side][key] = amount;
          if (z > D * 0.09 && z < D * 0.91 && t > L * 0.027 && t < L * 0.973)
            peak[side] = Math.max(peak[side], amount);
        }
      }
      var d0 = counts[0] / Math.max(1, pixels[0]),
        d1 = counts[1] / Math.max(1, pixels[1]),
        empty = d0 < d1 ? 0 : 1;
      var density = Math.min(d0, d1),
        printed = Math.max(d0, d1);
      if (
        red[empty] > 12 ||
        density > 0.0028 ||
        printed < 0.012 ||
        printed < density * 12 ||
        peak[empty] > tile * tile * 0.075
      )
        continue;
      var box = [0, 0, w, h];
      box[empty ? (axis ? 2 : 3) : axis ? 0 : 1] = empty ? high : low;
      if (!best || seam.score > best.score) best = { box: box, score: seam.score };
    }
    return best && best.box;
  }

  function wideMarginBounds(g, rgba, w, h, padding, initial) {
    var box = initial.slice(),
      changed = false,
      bins = 40;
    var inset = Math.max(8, Math.round(Math.min(w, h) * padding));
    for (var axis = 0; axis < 2; axis++) {
      var length = axis ? w : h,
        depth = axis ? h : w;
      var start = initial[axis ? 0 : 1],
        end = initial[axis ? 2 : 3],
        acrossStart = initial[axis ? 1 : 0],
        acrossEnd = initial[axis ? 3 : 2];
      var extent = end - start,
        breadth = acrossEnd - acrossStart;
      if (extent < 110 || breadth < 100) continue;
      var ink = new Uint32Array(bins),
        middle = new Uint32Array(bins),
        red = new Uint32Array(bins);
      var samples = new Uint32Array(bins),
        midSamples = new Uint32Array(bins);
      var tilesAcross = Math.ceil(breadth / 16);
      var compact = new Uint16Array(bins * tilesAcross);
      var alongSide = new Uint32Array(bins),
        crossSide = new Uint32Array(bins),
        darkSide = new Uint32Array(bins);
      var edge = Math.max(4, Math.round(breadth * 0.035)),
        mid = Math.round(breadth * 0.22);
      for (var t = Math.max(start + 4, 4); t < Math.min(end - 4, length - 4); t++) {
        var bin = Math.min(bins - 1, Math.floor(((t - start) * bins) / extent));
        for (var z = Math.max(acrossStart + 4, 4); z < Math.min(acrossEnd - 4, depth - 4); z++) {
          var index = axis ? z * w + t : t * w + z,
            color = index * 4,
            value = g[index];
          if (rgba[color] - rgba[color + 1] >= 18 && rgba[color] - rgba[color + 2] >= 14)
            red[bin]++;
          var alongStep = axis ? 4 : 4 * w,
            crossStep = axis ? 4 * w : 4;
          var along = Math.min(g[index - alongStep], g[index + alongStep]) - value;
          var cross = Math.min(g[index - crossStep], g[index + crossStep]) - value;
          // Check fine strokes in both directions, including colored ink on an uneven background.
          var stroke = along >= 12 && (cross >= 5 || along >= 22);
          if (Math.min(along, cross) >= 8 && (Math.max(along, cross) >= 20 || value <= 150)) {
            compact[bin * tilesAcross + Math.floor((z - acrossStart) / 16)]++;
          }
          var center = z >= acrossStart + mid && z < acrossEnd - mid;
          if (center) {
            midSamples[bin]++;
            if (stroke) middle[bin]++;
          }
          if (z < acrossStart + edge || z >= acrossEnd - edge) continue;
          samples[bin]++;
          if (stroke) ink[bin]++;
          if (!center) {
            if (along >= 12) alongSide[bin]++;
            if (cross >= 12) crossSide[bin]++;
            if (value < 170) darkSide[bin]++;
          }
        }
      }
      var peak = 0;
      for (var b = 0; b < bins; b++) peak = Math.max(peak, ink[b] / Math.max(1, samples[b]));
      if (peak < 0.014) continue;
      function boundary(reversed) {
        var empty = 0,
          band;
        for (var j = 0; j < bins * 0.68; j++) {
          band = reversed ? bins - 1 - j : j;
          if (red[band] >= 14) break;
          var n = Math.max(1, samples[band]);
          var clearMiddle = middle[band] < Math.max(3, midSamples[band] * 0.0014);
          var concentrated = false;
          for (var tile = 0; tile < tilesAcross; tile++)
            if (compact[band * tilesAcross + tile] >= 10) {
              concentrated = true;
              break;
            }
          var quiet = !concentrated && ink[band] < Math.max(4, n * 0.0024) && clearMiddle;
          // A narrow scanner rim can have a long edge without the two-dimensional pattern of print.
          var outerRim = j < 2 && !concentrated && (reversed ? end === length : start === 0);
          // Scan streaks are concentrated outside the center and repeat in the cross direction.
          var streaks =
            clearMiddle &&
            crossSide[band] > Math.max(12, alongSide[band] * 1.65) &&
            darkSide[band] < n * 0.008;
          if (!quiet && !streaks && !outerRim) break;
          empty++;
        }
        return empty;
      }
      var near = boundary(false),
        far = boundary(true);
      var nearTrim = Math.max(0, Math.floor((near * extent) / bins) - inset);
      var farTrim = Math.max(0, Math.floor((far * extent) / bins) - inset);
      if (near + far >= bins - 4) continue;
      if (nearTrim >= extent * 0.145) {
        box[axis ? 0 : 1] += nearTrim;
        changed = true;
      }
      if (farTrim >= extent * 0.145) {
        box[axis ? 2 : 3] -= farTrim;
        changed = true;
      }
    }
    return changed ? box : null;
  }

  // A small warm-toned receipt on neutral backing needs its own paper region.
  function insetReceiptBounds(g, rgba, w, h, padding) {
    var step = 12,
      nx = Math.ceil(w / step),
      ny = Math.ceil(h / step),
      mask = new Uint8Array(nx * ny),
      queue = new Int32Array(nx * ny),
      x,
      y,
      i,
      j;
    for (y = 0; y < ny; y++)
      for (x = 0; x < nx; x++) {
        var warm = 0,
          n = 0;
        for (var yy = y * step; yy < Math.min(h, (y + 1) * step); yy++)
          for (var xx = x * step; xx < Math.min(w, (x + 1) * step); xx++) {
            i = yy * w + xx;
            j = i * 4;
            n++;
            if (g[i] > 90 && rgba[j] - rgba[j + 2] >= 10 && rgba[j] - rgba[j + 1] >= 2) warm++;
          }
        if (warm >= n * 0.5) mask[y * nx + x] = 1;
      }
    var best = null;
    for (i = 0; i < mask.length; i++)
      if (mask[i] === 1) {
        var head = 0,
          tail = 1,
          l = nx,
          r = 0,
          t = ny,
          b = 0;
        queue[0] = i;
        mask[i] = 2;
        while (head < tail) {
          var k = queue[head++];
          x = k % nx;
          y = Math.floor(k / nx);
          l = Math.min(l, x);
          r = Math.max(r, x);
          t = Math.min(t, y);
          b = Math.max(b, y);
          for (var dy = -1; dy <= 1; dy++)
            for (var dx = -1; dx <= 1; dx++) {
              var u = x + dx,
                v = y + dy;
              if (u < 0 || v < 0 || u >= nx || v >= ny) continue;
              var q = v * nx + u;
              if (mask[q] !== 1) continue;
              mask[q] = 2;
              queue[tail++] = q;
            }
        }
        var area = (r - l + 1) * (b - t + 1);
        if (
          area < nx * ny * 0.055 ||
          area > nx * ny * 0.48 ||
          tail < area * 0.53 ||
          r - l < 5 ||
          b - t < 5
        )
          continue;
        if (!best || tail > best.count)
          best = {
            box: [l * step, t * step, Math.min(w, (r + 1) * step), Math.min(h, (b + 1) * step)],
            count: tail,
          };
      }
    if (!best) return null;
    var box = best.box,
      margin = Math.max(step * 2, Math.round(Math.min(w, h) * padding));
    box = [
      Math.max(0, box[0] - margin),
      Math.max(0, box[1] - margin),
      Math.min(w, box[2] + margin),
      Math.min(h, box[3] + margin),
    ];
    var red = 0,
      ink = 0,
      external = new Uint16Array(nx * ny);
    for (y = 4; y < h - 4; y++)
      for (x = 4; x < w - 4; x++) {
        i = y * w + x;
        j = i * 4;
        var v = g[i];
        var a = Math.min(g[i - 3], g[i + 3]) - v,
          b = Math.min(g[i - 3 * w], g[i + 3 * w]) - v;
        var colored = rgba[j] - rgba[j + 1] >= 22 && rgba[j] - rgba[j + 2] >= 18;
        if (x >= box[0] && x < box[2] && y >= box[1] && y < box[3]) {
          if (colored) red++;
          if (Math.min(a, b) >= 8 && Math.max(a, b) >= 20) ink++;
        } else if (colored || (Math.min(a, b) >= 9 && Math.max(a, b) >= 24)) {
          var tile = Math.floor(y / step) * nx + Math.floor(x / step);
          external[tile]++;
        }
      }
    if (red < 60 || ink < 70) return null;
    // Reject when coherent printed strokes exist elsewhere; isolated folds and edges are tolerated.
    var outside = 0;
    for (y = 1; y < ny - 1; y++)
      for (x = 1; x < nx - 1; x++) {
        i = y * nx + x;
        if (external[i] < 7) continue;
        var neighbors = 0;
        for (var dy = -1; dy <= 1; dy++)
          for (var dx = -1; dx <= 1; dx++) if (external[i + dy * nx + dx] >= 7) neighbors++;
        if (neighbors >= 3) outside++;
      }
    return outside <= 2 ? box : null;
  }
  // Trim a narrow mixed white/black geometric rim when a gray paper interior is visible.
  function narrowRimBounds(g, w, h, rgba) {
    var box = [0, 0, w, h],
      fallback = [0, 0, w, h],
      changed = false,
      blackEvidence = false,
      fallbackEvidence = false;
    for (var side = 0; side < 4; side++) {
      var vertical = side === 0 || side === 2,
        reverse = side >= 2,
        D = vertical ? w : h,
        L = vertical ? h : w;
      var limit = Math.max(5, Math.floor(D * 0.065)),
        depths = [],
        trace = new Int32Array(L),
        dark = 0,
        white = 0;
      for (var t = 0; t < L; t++) trace[t] = -1;
      for (var t = Math.floor(L * 0.05); t < L * 0.95; t += 2) {
        var z = 0,
          black = false,
          bright = false;
        for (; z < limit; z++) {
          var n = reverse ? D - 1 - z : z,
            v = vertical ? g[t * w + n] : g[n * w + t];
          if (v < 60) black = true;
          if (v >= 247) bright = true;
          if (v >= 65 && v <= 235) {
            var run = 0;
            for (var k = 0; k < 5; k++) {
              var m = reverse ? D - 1 - z - k : z + k,
                p = vertical ? g[t * w + m] : g[m * w + t];
              if (p >= 65 && p <= 235) run++;
            }
            if (run >= 4) break;
          }
        }
        if (z < limit) {
          depths.push(z);
          trace[t] = z;
          if (black) dark++;
          if (bright) white++;
        }
      }
      if (depths.length < L * 0.38 || (dark < L * 0.075 && white < L * 0.12)) continue;
      depths.sort(function (a, b) {
        return a - b;
      });
      var cut = depths[Math.floor((depths.length - 1) * 0.99)] + 1;
      if (cut < 3 || cut >= limit) continue;
      // Retain the established conservative fallback independently from the stricter intersection.
      var priorStrokes = 0;
      for (var t = 4; t < L - 4; t++)
        for (var z = 3; z < cut; z++) {
          var n = reverse ? D - 1 - z : z,
            x = vertical ? n : t,
            y = vertical ? t : n;
          if (x < 3 || x >= w - 3 || y < 3 || y >= h - 3) continue;
          var i = y * w + x,
            v = g[i];
          if (v >= 60 && Math.min(g[i - 3], g[i + 3], g[i - 3 * w], g[i + 3 * w]) - v >= 16)
            priorStrokes++;
        }
      if (priorStrokes <= Math.max(8, L * 0.025)) {
        fallback[side] = reverse ? D - cut : cut;
        if (dark >= L * 0.075) fallbackEvidence = true;
      }
      // Additional cropping must also pass the stronger compact-ink safeguard.
      var strokes = 0,
        inkTiles = new Uint16Array(Math.ceil(L / 12)),
        coloredInk = false,
        compactInk = false;
      for (var t = 4; t < L - 4; t++) {
        var edge = trace[t];
        if (edge < 0 && t > 0 && trace[t - 1] >= 0) edge = trace[t - 1];
        if (edge < 0 && t + 1 < L && trace[t + 1] >= 0) edge = trace[t + 1];
        if (edge < 0) continue;
        for (var z = Math.max(3, edge + 2); z < cut; z++) {
          var n = reverse ? D - 1 - z : z,
            x = vertical ? n : t,
            y = vertical ? t : n;
          if (x < 3 || x >= w - 3 || y < 3 || y >= h - 3) continue;
          var i = y * w + x,
            v = g[i],
            j = i * 4;
          var along = Math.min(g[i - (vertical ? w : 1) * 3], g[i + (vertical ? w : 1) * 3]) - v;
          var across = Math.min(g[i - (vertical ? 1 : w) * 3], g[i + (vertical ? 1 : w) * 3]) - v;
          if (rgba[j] - rgba[j + 1] >= 18 && rgba[j] - rgba[j + 2] >= 14) coloredInk = true;
          if (along >= 16 && across >= 8) {
            strokes++;
            if (++inkTiles[Math.floor(t / 12)] >= 5) compactInk = true;
          }
        }
      }
      if (
        priorStrokes > Math.max(8, L * 0.025) ||
        coloredInk ||
        strokes > Math.max(8, L * 0.025) ||
        compactInk
      )
        continue;
      box[side] = reverse ? D - cut : cut;
      changed = true;
      if (dark >= L * 0.075) blackEvidence = true;
    }
    return {
      intersection: changed && blackEvidence ? box : null,
      fallback: fallbackEvidence ? fallback : null,
    };
  }
  // A scanner strip can occur on just one side, behind a white rotation wedge.
  function scannerInsets(g, w, h) {
    var box = [0, 0, w, h],
      changed = false;
    for (var side = 0; side < 4; side++) {
      var vertical = side % 2 === 0,
        reverse = side >= 2;
      var length = vertical ? h : w,
        depth = vertical ? w : h,
        limit = Math.floor(depth * 0.22);
      var ends = [],
        widths = [],
        first = length,
        last = 0,
        trace = new Uint16Array(length);
      for (var t = 0; t < length; t++) {
        var origin = vertical ? t * w : t,
          stride = vertical ? 1 : w;
        if (reverse) {
          origin += (depth - 1) * stride;
          stride = -stride;
        }
        var z = 0;
        while (z < limit && g[origin + z * stride] >= 240) z++;
        if (z > depth * 0.09) continue;
        if (g[origin + z * stride] > 65) z++;
        var start = z;
        while (z < limit && g[origin + z * stride] < 65) z++;
        if (z - start < 3 || z >= limit) continue;
        var paper = 0;
        for (var k = 1; k <= 6; k++) if (g[origin + (z + k) * stride] > 130) paper++;
        if (paper < 5) continue;
        trace[t] = z;
        ends.push(z);
        widths.push(z - start);
        first = Math.min(first, t);
        last = t;
      }
      if (ends.length < length * 0.72 || last - first < length * 0.85) continue;
      ends.sort(function (a, b) {
        return a - b;
      });
      widths.sort(function (a, b) {
        return a - b;
      });
      var cut = ends[Math.floor(ends.length * 0.99)] + 1;
      if (widths[widths.length >> 1] < Math.max(5, depth * 0.011) || cut >= limit) continue;
      // Bound the inset by the first stroke after each observed strip.
      var safe = cut;
      for (var t = 0; t < length; t++) {
        var origin = vertical ? t * w : t,
          stride = vertical ? 1 : w;
        if (reverse) {
          origin += (depth - 1) * stride;
          stride = -stride;
        }
        var z = trace[t];
        if (!z) {
          // Antialiasing can span several pixels between the white wedge and the black strip.
          var run = 0,
            transition = 0;
          for (var pos = 0; pos < cut; pos++) {
            var value = g[origin + pos * stride];
            if (value < 80) run++;
            else if (run >= 3) {
              z = pos;
              break;
            } else if (run || (value < 220 && ++transition > 3)) {
              run = 0;
              break;
            }
          }
          if (!z && run >= 3) z = cut;
        }
        for (z = z ? z + 2 : 0; z < safe; z++) {
          var v = g[origin + z * stride];
          if (v < 110 || v + 35 < g[origin + (z + 2) * stride]) {
            safe = Math.max(0, z - 3);
            break;
          }
        }
      }
      cut = safe;
      if (cut < 3) continue;
      box[side] = reverse ? depth - cut : cut;
      changed = true;
    }
    return changed ? box : null;
  }
  // Trace a gray sheet inside an outer rotation wedge and a dark scanner strip.
  function graySheetInsets(g, rgba, w, h) {
    var box = [0, 0, w, h],
      supported = 0,
      darkLines = 0;
    var grayCount = 0,
      samples = 0;
    for (var y = Math.floor(h * 0.15); y < h * 0.85; y += 5)
      for (var x = Math.floor(w * 0.15); x < w * 0.85; x += 5) {
        var gray = g[y * w + x];
        samples++;
        if (gray >= 75 && gray <= 225) grayCount++;
      }
    if (grayCount < samples * 0.65) return null;
    var order = [1, 3, 0, 2];
    for (var sideIndex = 0; sideIndex < 4; sideIndex++) {
      var side = order[sideIndex];
      var vertical = side % 2 === 0,
        reverse = side >= 2,
        length = vertical ? h : w,
        depth = vertical ? w : h;
      var limit = Math.floor(depth * 0.115),
        trace = new Uint16Array(length),
        ends = [],
        dark = 0;
      var stride = (vertical ? 1 : w) * (reverse ? -1 : 1);
      for (var t = 0; t < length; t++) {
        var origin = (vertical ? t * w : t) + (reverse ? (depth - 1) * (vertical ? 1 : w) : 0);
        var z = 0,
          black = 0;
        for (; z < limit; z++) {
          var value = g[origin + z * stride];
          if (value < 60) black++;
          if (value < 77 || value > 222) continue;
          var stable = 0;
          for (var k = 1; k <= 8; k++) {
            var next = g[origin + (z + k) * stride];
            if (next >= 75 && next <= 225 && Math.abs(next - value) < 38) stable++;
          }
          if (stable >= 6) break;
        }
        if (z === limit) continue;
        trace[t] = z + 1;
        if (t < length * 0.035 || t > length * 0.965) continue;
        ends.push(z);
        if (black >= 2) dark++;
      }
      if (ends.length < length * 0.79) continue;
      ends.sort(function (a, b) {
        return a - b;
      });
      var inset = ends[Math.floor(ends.length * 0.995)] + 3;
      if (inset < 4 || inset >= limit) continue;
      if (!dark) inset = Math.max(0, inset - 6);
      // Evaluate end bands first so corner background cannot veto the lateral paper edges.
      // Keep strokes, stamps and table lines between the local edge and the proposed rectangle.
      for (var t = 2; t < length - 2; t++) {
        if (!trace[t] || (vertical && (t < box[1] || t >= box[3]))) continue;
        var origin = (vertical ? t * w : t) + (reverse ? (depth - 1) * (vertical ? 1 : w) : 0);
        for (var z = trace[t] + 1; z < inset; z++) {
          var i = origin + z * stride,
            j = i * 4,
            v = g[i];
          var along = vertical ? w : 1;
          var contrast = Math.min(g[i - 2 * along], g[i + 2 * along]) - v;
          var colored = rgba[j] - rgba[j + 1] > 22 && rgba[j] - rgba[j + 2] > 15;
          var stroke = contrast > 40 && g[i + 2 * stride] - v > 18;
          var across = Math.min(g[i - stride * 2], g[i + stride * 2]) - v;
          var adjacent = Math.min(g[i - along], g[i + along]) < 80;
          var onPaper =
            z >= 6 && g[i - 2 * stride] < 220 && g[i - 4 * stride] < 220 && g[i - 6 * stride] < 220;
          if (
            colored ||
            (t >= length * 0.035 &&
              t <= length * 0.965 &&
              (stroke || (z > trace[t] + 5 && v < 60 && across > 45 && adjacent && onPaper)))
          ) {
            inset = Math.max(0, z - 8);
            break;
          }
        }
      }
      if (inset < 4) continue;
      box[side] = reverse ? depth - inset : inset;
      supported++;
      darkLines += dark / length;
    }
    return supported >= 2 && darkLines > 0.08 ? box : null;
  }

  // Compare the fallback rotation with the original horizontal projection of ink.
  function improvesAlignment(surface, angle) {
    var scale = Math.min(1, 900 / Math.max(surface.width, surface.height));
    var w = Math.round(surface.width * scale),
      h = Math.round(surface.height * scale);
    if (w < 40 || h < 40) return false;
    var sample = createSurface(w, h),
      ctx = sample.getContext("2d");
    ctx.drawImage(surface, 0, 0, w, h);
    var data = ctx.getImageData(0, 0, w, h).data;
    sample.width = sample.height = 1;
    var slope = Math.tan((angle * Math.PI) / 180);
    if (!isFinite(slope) || Math.abs(slope) > 1) return false;
    var rows = new Uint32Array(h + 2 * w),
      tilted = new Uint32Array(rows.length);
    for (var y = Math.floor(h * 0.08); y < h * 0.92; y++)
      for (var x = Math.floor(w * 0.08); x < w * 0.92; x++) {
        var i = (y * w + x) * 4 + 1;
        if (Math.max(data[i - 3 * w * 4], data[i + 3 * w * 4]) - data[i] < 35) continue;
        rows[y + w]++;
        tilted[y + w - Math.round((x - w / 2) * slope)]++;
      }
    var before = 0,
      after = 0;
    for (var i = 0; i < rows.length; i++) {
      before += rows[i] * rows[i];
      after += tilted[i] * tilted[i];
    }
    return after > before * 1.015;
  }
  // A continuous black rim against uneven illumination is safer to remove in one cut.
  function uniformRim(g, w, h) {
    var box = [0, 0, w, h],
      changed = false;
    for (var side = 0; side < 4; side++) {
      var vertical = side % 2 === 0,
        reverse = side >= 2,
        length = vertical ? h : w,
        depth = vertical ? w : h;
      var limit = Math.floor(depth * 0.026),
        widths = [],
        stride = (vertical ? 1 : w) * (reverse ? -1 : 1);
      for (var t = 0; t < length; t++) {
        var origin = (vertical ? t * w : t) + (reverse ? (depth - 1) * (vertical ? 1 : w) : 0);
        var z = 0;
        while (z < limit && g[origin + stride * z] < 45) z++;
        if (z >= 2 && z < limit && g[origin + stride * (z + 2)] >= 50) widths.push(z);
      }
      if (widths.length < length * 0.94) continue;
      widths.sort(function (a, b) {
        return a - b;
      });
      var lower = widths[Math.floor(widths.length * 0.02)],
        upper = widths[Math.floor(widths.length * 0.98)];
      if (upper - lower > Math.max(5, depth * 0.009)) continue;
      var cut = upper + 1,
        safe = true;
      for (var t = 0; t < length && safe; t++) {
        var origin = (vertical ? t * w : t) + (reverse ? (depth - 1) * (vertical ? 1 : w) : 0);
        var paper = false;
        for (var z = 0; z < cut; z++) {
          var v = g[origin + stride * z];
          if (v >= 60) paper = true;
          if (paper && v < 45) {
            safe = false;
            break;
          }
        }
      }
      if (safe) {
        box[side] = reverse ? depth - cut : cut;
        changed = true;
      }
    }
    return changed ? box : null;
  }
  function cropBounds(out: Source, padding: number): Crop | false {
    var c = createSurface(1, 1),
      k = Math.min(1, 1000 / Math.max(out.width, out.height)),
      w = Math.max(1, Math.round(out.width * k)),
      h = Math.max(1, Math.round(out.height * k));
    c.width = w;
    c.height = h;
    var ctx = c.getContext("2d");
    ctx.drawImage(out, 0, 0, w, h);
    var a = ctx.getImageData(0, 0, w, h).data,
      g = new Uint8Array(w * h),
      i;
    for (i = 0; i < g.length; i++)
      g[i] = (a[i * 4] * 77 + a[i * 4 + 1] * 150 + a[i * 4 + 2] * 29) >> 8;
    c.width = c.height = 1;
    if (w < 80 || h < 80) return false;
    var frame = darkFrameBounds(g, w, h, a);
    var receipt = insetReceiptBounds(g, a, w, h, padding);
    if (receipt) return { box: receipt, kind: "insetReceipt", width: w, height: h };
    if (frame)
      return { box: frame.box, framePadding: frame.padding, kind: "frame", width: w, height: h };
    var rims = narrowRimBounds(g, w, h, a),
      rim = rims.intersection;
    var scanner = scannerInsets(g, w, h) || graySheetInsets(g, a, w, h) || uniformRim(g, w, h);
    function intersectScanner(box) {
      if (!scanner) return box;
      var clipped = [
        Math.max(box[0], scanner[0]),
        Math.max(box[1], scanner[1]),
        Math.min(box[2], scanner[2]),
        Math.min(box[3], scanner[3]),
      ];
      return clipped[2] - clipped[0] >= 8 && clipped[3] - clipped[1] >= 8 ? clipped : box;
    }
    function combineRim(box) {
      box = intersectScanner(box);
      if (!rim) return box;
      return [
        Math.max(box[0], rim[0]),
        Math.max(box[1], rim[1]),
        Math.min(box[2], rim[2]),
        Math.min(box[3], rim[3]),
      ];
    }
    function rimFallback(): Crop | false {
      if (rims.fallback)
        return { box: intersectScanner(rims.fallback), kind: "narrowRim", width: w, height: h };
      return scanner ? { box: scanner, kind: "scanner", width: w, height: h } : false;
    }
    var sheet = blankSheetBounds(g, w, h, a);
    if (sheet)
      return {
        box: combineRim(wideMarginBounds(g, a, w, h, padding, sheet) || sheet),
        kind: "blankSheet",
        width: w,
        height: h,
      };
    var wide = wideMarginBounds(g, a, w, h, padding, [0, 0, w, h]);
    var q = contentBounds(g, w, h, padding);
    if (!q)
      return wide ? { box: combineRim(wide), kind: "content", width: w, height: h } : rimFallback();
    function saturation(j) {
      return Math.max(a[j], a[j + 1], a[j + 2]) - Math.min(a[j], a[j + 1], a[j + 2]);
    }
    var l = q[0],
      t = q[1],
      r = q[2],
      b = q[3],
      x,
      y,
      v,
      j,
      pad = Math.max(4, Math.round(Math.min(w, h) * 0.018));
    var witnesses = new Uint8Array(w * h);
    for (y = 0; y < h; y++)
      for (x = 0; x < w; x++) {
        if (x >= q[0] && x < q[2] && y >= q[1] && y < q[3]) continue;
        i = y * w + x;
        j = i * 4;
        v = g[i];
        var chroma = saturation(j);
        var horizontal = x >= 2 && x < w - 2 ? Math.min(g[i - 2], g[i + 2]) - v : 0;
        var vertical = y >= 2 && y < h - 2 ? Math.min(g[i - w * 2], g[i + w * 2]) - v : 0;
        var contrast = Math.max(horizontal, vertical);
        var nearbyChroma = chroma;
        if (x >= 2 && x < w - 2 && y >= 2 && y < h - 2)
          nearbyChroma = Math.min(
            saturation(j - 8),
            saturation(j + 8),
            saturation(j - w * 8),
            saturation(j + w * 8),
          );
        var redInk = a[j] - a[j + 1] >= 14 && a[j] - a[j + 2] >= 12;
        var colored = chroma >= 15 && (chroma - nearbyChroma >= 7 || contrast >= 4);
        // Pale cool tint from a scan can vary in saturation without forming a stroke.
        if (v >= 225 && a[j + 2] > a[j] && !redInk && contrast < 18) continue;
        if (redInk && colored) witnesses[i] = 2;
        else if (colored || contrast >= 8) witnesses[i] = 1;
        else if ((x < 2 || x >= w - 2 || y < 2 || y >= h - 2) && v < 135) witnesses[i] = 2;
      }
    for (y = 0; y < h; y++)
      for (x = 0; x < w; x++) {
        var weight = witnesses[y * w + x];
        if (!weight) continue;
        if (weight === 1) {
          var gap = Math.max(q[0] - x, x - q[2] + 1, q[1] - y, y - q[3] + 1);
          if (gap > pad) {
            var count = 0;
            for (var yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++)
              for (var xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++)
                if (witnesses[yy * w + xx]) count++;
            if (count < 4) continue;
          }
        }
        l = Math.min(l, x - pad);
        t = Math.min(t, y - pad);
        r = Math.max(r, x + pad + 1);
        b = Math.max(b, y + pad + 1);
      }
    l = Math.max(0, l);
    t = Math.max(0, t);
    r = Math.min(w, r);
    b = Math.min(h, b);
    if (wide) {
      l = Math.max(l, wide[0]);
      t = Math.max(t, wide[1]);
      r = Math.min(r, wide[2]);
      b = Math.min(b, wide[3]);
    }
    if ((r - l) * (b - t) > w * h * 0.97 || r - l < 8 || b - t < 8) return rimFallback();
    return { box: combineRim([l, t, r, b]), kind: "content", width: w, height: h };
  }

  function paintFramePadding(
    target: Surface,
    crop: Crop,
    left: number,
    top: number,
    width: number,
    height: number,
  ) {
    if (!crop.framePadding || !crop.framePadding.length) return;
    var context = target.getContext("2d"),
      sx = width / crop.width,
      sy = height / crop.height;
    for (var side = 0; side < 4; side++) {
      var vertical = side === 0 || side === 2,
        reverse = side >= 2;
      var length = vertical ? target.height : target.width,
        depth = vertical ? target.width : target.height;
      var alongScale = vertical ? sy : sx,
        crossScale = vertical ? sx : sy;
      var alongOffset = vertical ? top : left,
        crossOffset = vertical ? left : top;
      var limits = new Uint16Array(length),
        colors = [],
        maxDepth = 0;
      crop.framePadding.forEach(function (run) {
        if (run[5] !== vertical || run[6] !== reverse) return;
        var along = vertical ? run[1] : run[0],
          cross = vertical ? run[0] : run[1];
        var span = vertical ? run[2] : run[3];
        var from = Math.max(0, Math.floor(along * alongScale) - alongOffset);
        var end = Math.min(length, Math.floor((along + 1) * alongScale) - alongOffset);
        var inner = reverse
          ? Math.ceil(cross * crossScale) - crossOffset
          : Math.floor((cross + span) * crossScale) - crossOffset;
        var extent = Math.max(0, reverse ? depth - inner : inner);
        // Allow a tiny transition search around the conservative analysis boundary.
        var limit = Math.min(depth - 5, extent + Math.ceil(crossScale * 3));
        if (limit <= 0) return;
        var color = run[4].slice(4, -1).split(",").map(Number);
        for (var t = from; t < end; t++) {
          limits[t] = limit;
          colors[t] = color;
        }
        maxDepth = Math.max(maxDepth, limit);
      });
      if (!maxDepth) continue;
      // Only interpolate short gaps between matching exterior estimates.
      for (var t = 1; t < length - 1; t++) {
        if (limits[t]) continue;
        var before = t - 1,
          after = t + 1;
        while (before >= 0 && t - before <= Math.ceil(alongScale * 5) && !limits[before]) before--;
        while (after < length && after - t <= Math.ceil(alongScale * 5) && !limits[after]) after++;
        if (
          before < 0 ||
          after >= length ||
          !limits[before] ||
          !limits[after] ||
          Math.abs(limits[before] - limits[after]) > crossScale * 4
        )
          continue;
        if (t - before > alongScale * 5 || after - t > alongScale * 5) continue;
        limits[t] = Math.min(limits[before], limits[after]);
        colors[t] = colors[before];
      }
      var band = Math.min(depth, maxDepth + 5);
      var x = vertical && reverse ? target.width - band : 0,
        y = !vertical && reverse ? target.height - band : 0;
      var bandWidth = vertical ? band : target.width,
        bandHeight = vertical ? target.height : band;
      var raster = context.getImageData(x, y, bandWidth, bandHeight),
        pixels = raster.data;
      function index(inset, along) {
        var cross = reverse ? band - 1 - inset : inset;
        return (vertical ? along * bandWidth + cross : cross * bandWidth + along) * 4;
      }
      function gray(i) {
        return (pixels[i] * 77 + pixels[i + 1] * 150 + pixels[i + 2] * 29) >> 8;
      }
      for (var along = 0; along < length; along++) {
        var limit = limits[along],
          color = colors[along];
        if (!limit || !color) continue;
        var paper = (color[0] * 77 + color[1] * 150 + color[2] * 29) >> 8;
        var threshold = Math.min(128, Math.max(100, paper - 30));
        if (gray(index(0, along)) >= threshold) continue;
        var stop = 0;
        while (stop < limit && gray(index(stop, along)) < threshold) stop++;
        // If the real transition cannot be established, preserve the original pixels.
        if (stop === limit || stop + 4 >= band) continue;
        var light = 0;
        for (var k = 0; k < 4; k++) if (gray(index(stop + k, along)) >= threshold) light++;
        if (light < 3) continue;
        for (var z = 0; z < stop; z++) {
          var i = index(z, along);
          pixels[i] = color[0];
          pixels[i + 1] = color[1];
          pixels[i + 2] = color[2];
          pixels[i + 3] = 255;
        }
      }
      context.putImageData(raster, x, y);
    }
  }

  function cleanThinEdges(surface: Surface, onChange?: () => void) {
    var short = Math.min(surface.width, surface.height),
      notified = false;
    function notify() {
      if (!notified && onChange) onChange();
      notified = true;
    }
    if (short < 64) return 0;
    var small = Math.min(8, Math.max(2, Math.round(short * 0.005)));
    var large = Math.min(16, Math.max(2, Math.round(short * 0.014)));
    // Broad exterior remnants: an unlit backdrop strip left beside tilted paper.
    // Deep enough to reach real content, so it runs first and carries extra guards.
    var deep = Math.min(320, Math.round(short * 0.18));
    return (
      cleanThinEdgeBand(surface, notify, deep, 160, 64, false, true) +
      cleanThinEdgeBand(surface, notify, Math.min(240, Math.round(short * 0.17)), 205, 50, true) +
      cleanThinEdgeBand(surface, notify, small, 76, 70) +
      cleanThinEdgeBand(surface, notify, large, 68, 65)
    );
  }
  function cleanThinEdgeBand(
    surface: Surface,
    onChange: () => void,
    maxDepth: number,
    minReference: number,
    maxEdge: number,
    scanner?: boolean,
    deep?: boolean,
  ) {
    var width = surface.width,
      height = surface.height,
      context = surface.getContext("2d");
    if (Math.min(width, height) < 64) return 0;
    var band = maxDepth + 12,
      painted = 0,
      notified = false;
    for (var side = 0; side < 4; side++) {
      var vertical = side === 0 || side === 2,
        reverse = side >= 2;
      var length = vertical ? height : width;
      var x = vertical && reverse ? width - band : 0,
        y = !vertical && reverse ? height - band : 0;
      var bw = vertical ? band : width,
        bh = vertical ? height : band;
      var raster = context.getImageData(x, y, bw, bh),
        pixels = raster.data;
      var depths = new Uint16Array(length),
        thresholds = new Uint8Array(length);
      function index(z, t) {
        var across = reverse ? band - 1 - z : z;
        return (vertical ? t * bw + across : across * bw + t) * 4;
      }
      function gray(i) {
        return (pixels[i] * 77 + pixels[i + 1] * 150 + pixels[i + 2] * 29) >> 8;
      }
      var prefixes = scanner ? new Uint16Array(length) : null;
      var first = scanner ? 0 : 3,
        last = scanner ? length : length - 3;
      for (var t = first; t < last; t++) {
        if (scanner) {
          // The exterior wedge left by rotation can be slightly duller than scanner white.
          var depth = 0;
          while (depth < maxDepth && gray(index(depth, t)) >= 235) depth++;
          var prefix = depth;
          while (depth < maxDepth && depth - prefix < 2 && gray(index(depth, t)) >= 65) depth++;
          var darkStart = depth;
          while (depth < maxDepth && gray(index(depth, t)) < 65) depth++;
          if (depth === maxDepth || depth === darkStart || (darkStart && depth - darkStart < 4))
            continue;
          prefixes[t] = darkStart;
          var paper = 0,
            tinted = 0;
          // Sample past the ragged resampling fringe: the strip can fade into paper over 10+ noisy pixels.
          for (var k = 1; k <= 14; k++) {
            var sample = index(Math.min(band - 1, depth + k), t);
            if (gray(sample) >= minReference) paper++;
            // A light colored sheet can have a lower luminance than neutral white paper.
            var high = Math.max(pixels[sample], pixels[sample + 1], pixels[sample + 2]);
            var low = Math.min(pixels[sample], pixels[sample + 1], pixels[sample + 2]);
            if (high >= 200 && high - low >= 40 && gray(sample) >= 160) tinted++;
          }
          if (paper >= 8 || tinted >= 8) {
            depths[t] = depth;
            thresholds[t] = tinted >= 8 ? 150 : minReference;
          }
          continue;
        }
        var refs = [];
        for (var dt = -2; dt <= 2; dt++)
          for (var z = maxDepth + 3; z < band; z += 2) refs.push(gray(index(z, t + dt)));
        refs.sort(function (a, b) {
          return a - b;
        });
        var reference = refs[refs.length >> 1],
          edge = gray(index(0, t));
        // A shadow can be dark throughout; a thin exterior has a sudden transition into the sheet.
        if (reference < minReference || edge > maxEdge || reference - edge < 34) continue;
        var threshold = Math.max(45, Math.round(reference - 24)),
          depth = 0;
        while (depth < maxDepth && gray(index(depth, t)) < threshold) depth++;
        if (!depth || (depth === maxDepth && gray(index(depth, t)) < threshold)) continue;
        // A backdrop strip is neutral dark paper or cloth; colorful exterior content must survive.
        if (deep) {
          var tinted = 0;
          for (let z = 0; z < depth; z++) {
            var i = index(z, t);
            if (
              Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) -
                Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) >
              85
            )
              tinted++;
          }
          if (tinted > depth * 0.35) continue;
        }
        var light = 0;
        for (var look = 0; look < 5; look++) if (gray(index(depth + look, t)) >= threshold) light++;
        if (light < 4 || gray(index(depth, t)) - edge < 26) continue;
        depths[t] = depth;
        thresholds[t] = threshold;
      }
      var count = 0,
        near = Math.max(16, Math.round(length * 0.024));
      // Require a long continuous exterior trace, preserving isolated handwritten ink near an edge.
      var plannedTotal = 0;
      for (var start = first; start < last;) {
        if (!depths[start]) {
          start++;
          continue;
        }
        var end = start + 1;
        // A backdrop strip seen at an angle shifts depth gradually along the side.
        var slop = deep ? 5 : 2;
        while (end < last && depths[end] && Math.abs(depths[end] - depths[end - 1]) <= slop) end++;
        var widest = 0,
          prefixed = 0;
        if (scanner)
          for (var t = start; t < end; t++) {
            widest = Math.max(widest, depths[t] - prefixes[t]);
            if (prefixes[t]) prefixed++;
          }
        // Interior rules and text have short runs or lack a thick exterior band.
        var required = deep
          ? Math.max(40, Math.round(length * 0.12))
          : prefixed
            ? Math.max(near, length * 0.04)
            : near;
        if (deep) {
          var band2 = [];
          for (var t = start; t < end; t++) band2.push(depths[t]);
          band2.sort(function (a, b) {
            return a - b;
          });
          if (band2[band2.length >> 1] < Math.max(12, Math.round(Math.min(width, height) * 0.01))) {
            start = end;
            continue;
          }
        }
        if (
          end - start >= required &&
          (!scanner || widest >= Math.max(prefixed ? 12 : 5, Math.min(width, height) * 0.005))
        ) {
          for (var t = start; t < end; t++) plannedTotal += depths[t];
          for (var t = start; t < end; t++) {
            var depth = depths[t],
              threshold = thresholds[t],
              colors = [];
            for (var dt = -2; dt <= 2; dt++)
              for (var dz = 1; dz <= 10; dz++) {
                var i = index(
                  Math.min(band - 1, depth + dz),
                  Math.max(0, Math.min(length - 1, t + dt)),
                );
                // Match the adjacent paper, including its shadow, while excluding darker ink.
                if (gray(i) >= threshold) colors.push(i);
              }
            if (colors.length < 10) continue;
            colors.sort(function (a, b) {
              return gray(a) - gray(b);
            });
            var source = colors[colors.length >> 1];
            for (let z = 0; z < depth; z++) {
              var i = index(z, t);
              pixels[i] = pixels[source];
              pixels[i + 1] = pixels[source + 1];
              pixels[i + 2] = pixels[source + 2];
              count++;
            }
          }
        }
        start = end;
      }
      // Flattening a broad photographed area into paper color would destroy real content.
      if (deep && (plannedTotal > length * maxDepth * 0.45 || count !== plannedTotal)) count = 0;
      if (count) {
        if (!notified && onChange) {
          onChange();
          notified = true;
        }
        context.putImageData(raster, x, y);
        painted += count;
      }
    }
    return painted;
  }

  function scaleToLimit(w, h, maxPixels, maxSide, shortSide) {
    var ratio = Math.min(
      1,
      Math.sqrt(maxPixels / (w * h)),
      maxSide / Math.max(w, h),
      (shortSide || Infinity) / Math.min(w, h),
    );
    return [Math.max(1, Math.floor(w * ratio)), Math.max(1, Math.floor(h * ratio))];
  }
  function paperEdgeColors(pixels, width, height) {
    var step = 16,
      offsets = [3, 7, 13];
    function edge(vertical, reverse) {
      var length = vertical ? height : width,
        depth = vertical ? width : height,
        colors = [];
      for (var position = 0; position <= length + step; position += step) {
        var red = [],
          green = [],
          blue = [];
        for (var delta = -16; delta <= 16; delta += 4)
          for (var j = 0; j < offsets.length; j++) {
            var along = Math.max(0, Math.min(length - 1, position + delta));
            var across = reverse ? depth - 1 - offsets[j] : offsets[j];
            var i = (vertical ? along * width + across : across * width + along) * 4;
            var r = pixels[i],
              g = pixels[i + 1],
              b = pixels[i + 2];
            var edgeCross = reverse ? depth - 1 : 0;
            var border = (vertical ? along * width + edgeCross : edgeCross * width + along) * 4;
            // Extrapolation is permitted only when the photographed paper actually reaches the source edge.
            if (
              Math.max(
                Math.abs(r - pixels[border]),
                Math.abs(g - pixels[border + 1]),
                Math.abs(b - pixels[border + 2]),
              ) > 28
            )
              continue;
            // Only light paper samples contribute. Ink, stamps, and dark backgrounds are excluded.
            if (Math.min(r, g, b) < 110 || Math.max(r, g, b) - Math.min(r, g, b) > 48) continue;
            red.push(r);
            green.push(g);
            blue.push(b);
          }
        function median(values) {
          values.sort(function (a, b) {
            return a - b;
          });
          return values[values.length >> 1];
        }
        var color = red.length >= 14 ? [median(red), median(green), median(blue)] : null;
        if (color && color[0] < 190) {
          var low = Math.floor(red.length * 0.15),
            high = Math.floor(red.length * 0.85);
          if (
            red[high] - red[low] > 24 ||
            green[high] - green[low] > 24 ||
            blue[high] - blue[low] > 24
          )
            color = null;
        }
        colors.push(color);
      }
      var measured = colors.slice();
      var valid = 0;
      for (var k = 0; k < measured.length; k++) if (measured[k]) valid++;
      if (valid < measured.length * 0.9)
        return measured.map(function () {
          return null;
        });
      for (var k = 1; k < colors.length - 1; k++) {
        if (measured[k]) continue;
        var before = k - 1,
          after = k + 1;
        while (before >= 0 && k - before <= 4 && !measured[before]) before--;
        while (after < measured.length && after - k <= 4 && !measured[after]) after++;
        if (before < 0 || after >= measured.length || k - before > 4 || after - k > 4) continue;
        var first = measured[before],
          last = measured[after];
        if (
          Math.max(
            Math.abs(first[0] - last[0]),
            Math.abs(first[1] - last[1]),
            Math.abs(first[2] - last[2]),
          ) > 15
        )
          continue;
        var blend = (k - before) / (after - before);
        colors[k] = first.map(function (value, channel) {
          return value + (last[channel] - value) * blend;
        });
      }
      return colors;
    }
    var left = edge(true, false),
      right = edge(true, true),
      top = edge(false, false),
      bottom = edge(false, true);
    return function (x, y) {
      var dx = Math.max(0, -x, x - (width - 1)),
        dy = Math.max(0, -y, y - (height - 1));
      var position = dx > dy ? y : x,
        length = dx > dy ? height : width;
      var colors = dx > dy ? (x < 0 ? left : right) : y < 0 ? top : bottom;
      position = Math.max(0, Math.min(length - 1, position)) / step;
      var index = Math.floor(position),
        fraction = position - index,
        a = colors[index],
        b = colors[index + 1];
      if (!a || !b) return a || b;
      return [
        a[0] + (b[0] - a[0]) * fraction,
        a[1] + (b[1] - a[1]) * fraction,
        a[2] + (b[2] - a[2]) * fraction,
      ];
    };
  }

  function render(
    source: Surface,
    points: number[][],
    limit: number,
    maxSide: number,
    shortSide: number,
    padPaper: boolean,
  ) {
    var width = Math.max(dist(points[0], points[1]), dist(points[2], points[3])) + 1;
    var height = Math.max(dist(points[0], points[3]), dist(points[1], points[2])) + 1;
    var size = scaleToLimit(Math.round(width), Math.round(height), limit, maxSide, shortSide);
    var w = size[0],
      h = size[1],
      result = createSurface(w, h),
      ctx = result.getContext("2d");
    var W = source.width,
      H = source.height,
      m = matrix(points),
      sourcePixels = source.getContext("2d").getImageData(0, 0, W, H).data;
    var colorAt = padPaper && W >= 32 && H >= 32 ? paperEdgeColors(sourcePixels, W, H) : null;
    var strip = ctx.createImageData(w, Math.min(16, h)),
      y = 0,
      paperPaddingPixels = 0;
    return new Promise<{ surface: Surface; paperPaddingPixels: number }>(
      function (resolve, reject) {
        function step() {
          try {
            var rows = Math.min(16, h - y),
              data = strip.data;
            for (var row = 0; row < rows; row++)
              for (var x = 0; x < w; x++) {
                var u = x / Math.max(1, w - 1),
                  v = (y + row) / Math.max(1, h - 1),
                  z = 1 + m[6] * u + m[7] * v;
                var sx = (m[0] * u + m[1] * v + m[2]) / z,
                  sy = (m[3] * u + m[4] * v + m[5]) / z,
                  i = (row * w + x) * 4;
                if (
                  sx < -0.00001 ||
                  sy < -0.00001 ||
                  sx > W - 1 + 0.00001 ||
                  sy > H - 1 + 0.00001
                ) {
                  var color = colorAt && colorAt(sx, sy);
                  if (color) {
                    data[i] = color[0];
                    data[i + 1] = color[1];
                    data[i + 2] = color[2];
                    paperPaddingPixels++;
                  } else data[i] = data[i + 1] = data[i + 2] = 255;
                  data[i + 3] = 255;
                  continue;
                }
                sx = Math.max(0, Math.min(W - 1, sx));
                sy = Math.max(0, Math.min(H - 1, sy));
                var ix = Math.floor(sx),
                  iy = Math.floor(sy),
                  fx = sx - ix,
                  fy = sy - iy;
                var a = (iy * W + ix) * 4,
                  b = (iy * W + Math.min(ix + 1, W - 1)) * 4;
                var c = (Math.min(iy + 1, H - 1) * W + ix) * 4,
                  d = (Math.min(iy + 1, H - 1) * W + Math.min(ix + 1, W - 1)) * 4;
                for (var channel = 0; channel < 4; channel++) {
                  data[i + channel] =
                    (sourcePixels[a + channel] * (1 - fx) + sourcePixels[b + channel] * fx) *
                      (1 - fy) +
                    (sourcePixels[c + channel] * (1 - fx) + sourcePixels[d + channel] * fx) * fy;
                }
              }
            ctx.putImageData(strip, 0, y, 0, 0, w, rows);
            y += rows;
            if (y < h) setTimeout(step, 0);
            else resolve({ surface: result, paperPaddingPixels: paperPaddingPixels });
          } catch (error) {
            result.width = result.height = 1;
            reject(error);
          }
        }
        step();
      },
    );
  }
  function encode(surface: Surface, type: string): Promise<Blob> {
    if ("convertToBlob" in surface) return surface.convertToBlob({ type: type, quality: 0.92 });
    return new Promise<Blob>(function (resolve, reject) {
      function complete(blob: Blob | null) {
        if (blob) resolve(blob);
        else reject(new Error("图片编码失败"));
      }
      if (surface.toBlob) {
        surface.toBlob(complete, type, 0.92);
        return;
      }
      var data = atob(surface.toDataURL(type, 0.92).split(",")[1]),
        bytes = new Uint8Array(data.length);
      for (var i = 0; i < data.length; i++) bytes[i] = data.charCodeAt(i);
      complete(new Blob([bytes], { type: type }));
    });
  }
  function directionAccepted(result: Direction) {
    return result.confidence >= 0.6 && result.margin >= 0.3 && result.consistency >= 0.75;
  }
  function directionDetail(
    canvas: Source,
    predictDirection: (surface: Source, done: DirectionCallback) => void,
    done: DirectionCallback,
  ) {
    predictDirection(canvas, function (error, base) {
      if (error || directionAccepted(base)) {
        done(error, base);
        return;
      }
      var w = canvas.naturalWidth || canvas.width,
        h = canvas.naturalHeight || canvas.height,
        long = Math.max(w, h),
        short = Math.min(w, h);
      if (long < short * 1.18) {
        done(null, base);
        return;
      }
      var c = createSurface(1, 1),
        k = Math.min(1, 320 / long);
      c.width = Math.max(1, Math.round(w * k));
      c.height = Math.max(1, Math.round(h * k));
      var ctx = c.getContext("2d");
      ctx.drawImage(canvas, 0, 0, c.width, c.height);
      var a = ctx.getImageData(0, 0, c.width, c.height).data,
        W = c.width,
        H = c.height;
      var g = new Uint8Array(W * H),
        i,
        x,
        y,
        weight = [0, 0],
        horizontal = w > h;
      for (i = 0; i < g.length; i++)
        g[i] = (a[i * 4] * 77 + a[i * 4 + 1] * 150 + a[i * 4 + 2] * 29) >> 8;
      c.width = c.height = 1;
      for (y = Math.max(3, Math.round(H * 0.06)); y < H * 0.94; y++)
        for (x = Math.max(3, Math.round(W * 0.06)); x < W * 0.94; x++) {
          if (x >= W - 3 || y >= H - 3) continue;
          i = y * W + x;
          var along = horizontal ? x / W : y / H;
          if (along > 0.43 && along < 0.57) continue;
          var local =
            Math.max(Math.min(g[i - 2], g[i + 2]), Math.min(g[i - W * 2], g[i + W * 2])) - g[i];
          if (local >= 24 && g[i] < 198) weight[along < 0.5 ? 0 : 1] += Math.min(60, local);
        }
      if (
        Math.max(weight[0], weight[1]) < 3000 ||
        Math.max(weight[0], weight[1]) < Math.min(weight[0], weight[1]) * 1.7
      ) {
        done(null, base);
        return;
      }
      var center = weight[0] > weight[1] ? 0.25 : 0.75,
        first = null;
      function verify(scale) {
        var tile = createSurface(1, 1),
          size = Math.round(short * scale);
        var left = horizontal ? w * center - size / 2 : (w - size) / 2,
          top = horizontal ? (h - size) / 2 : h * center - size / 2;
        tile.width = tile.height = Math.min(384, size);
        tile
          .getContext("2d")
          .drawImage(
            canvas,
            Math.max(0, Math.min(w - size, left)),
            Math.max(0, Math.min(h - size, top)),
            size,
            size,
            0,
            0,
            tile.width,
            tile.height,
          );
        predictDirection(tile, function (err, r) {
          tile.width = tile.height = 1;
          if (err || !directionAccepted(r)) {
            done(null, base);
            return;
          }
          if (!first) {
            first = r;
            verify(0.67);
            return;
          }
          if (first.orientation !== r.orientation) {
            done(null, base);
            return;
          }
          r.local = true;
          done(null, r);
        });
      }
      verify(0.78);
    });
  }

  function refineDirection(
    image: Source,
    predict: (surface: Source) => Promise<Direction>,
    initial?: Direction,
  ) {
    return new Promise<Direction>(function (resolve, reject) {
      function run(surface: Source, done: DirectionCallback) {
        if (initial) {
          var first = initial;
          initial = null;
          done(null, first);
          return;
        }
        Promise.resolve()
          .then(function () {
            return predict(surface);
          })
          .then(function (result) {
            done(null, result);
          }, done)
          .catch(reject);
      }
      directionDetail(image, run, function (error, result) {
        if (error) {
          reject(error);
          return;
        }
        if (directionAccepted(result)) {
          resolve(result);
          return;
        }
        var w = image.naturalWidth || image.width,
          h = image.naturalHeight || image.height;
        var scale = Math.min(1, 1000 / Math.max(w, h)),
          sample = createSurface(
            Math.max(1, Math.round(w * scale)),
            Math.max(1, Math.round(h * scale)),
          );
        var ctx = sample.getContext("2d");
        ctx.drawImage(image, 0, 0, sample.width, sample.height);
        var data = ctx.getImageData(0, 0, sample.width, sample.height).data,
          g = new Uint8Array(sample.width * sample.height);
        for (var i = 0; i < g.length; i++)
          g[i] = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
        var box = insetReceiptBounds(g, data, sample.width, sample.height, 0.025);
        if (!box) {
          sample.width = sample.height = 1;
          resolve(result);
          return;
        }
        var tile = createSurface(box[2] - box[0], box[3] - box[1]);
        tile
          .getContext("2d")
          .drawImage(
            sample,
            box[0],
            box[1],
            tile.width,
            tile.height,
            0,
            0,
            tile.width,
            tile.height,
          );
        sample.width = sample.height = 1;
        run(tile, function (err, local) {
          tile.width = tile.height = 1;
          if (!err && directionAccepted(local)) {
            local.local = true;
            resolve(local);
          } else resolve(result);
        });
      });
    });
  }

  function ownProcess(image: Source, options: Options) {
    var originalWidth = image.naturalWidth || image.width,
      originalHeight = image.naturalHeight || image.height;
    var tools = options.tools || {},
      limit = Number(tools.limit),
      padding = Number(tools.padding);
    var maxPixels = options.maxPixels || 16000000,
      maxSide = options.maxSide || 8192,
      surfaces: Surface[] = [];
    if (limit === 1080 || limit === 720 || limit === 480) {
      maxPixels = Math.min(maxPixels, Math.floor((limit * limit * 16) / 9));
      maxSide = Math.min(maxSide, Math.floor((limit * 16) / 9));
    } else limit = 0;
    if (!isFinite(padding) || padding < 0 || padding > 0.2) padding = 0.05;
    function allocate(w, h) {
      var result = createSurface(w, h);
      surfaces.push(result);
      return result;
    }
    function finish() {
      surfaces.forEach(function (surface) {
        surface.width = surface.height = 1;
      });
    }
    return Promise.resolve()
      .then(function () {
        var reduced = scaleToLimit(originalWidth, originalHeight, maxPixels, maxSide, limit);
        var w = reduced[0],
          h = reduced[1],
          angle =
            -(options.rotation || 0) +
            (Number(tools.turn) || 0) +
            Math.max(-30, Math.min(30, Number(tools.fine) || 0));
        var source = allocate(w, h),
          ctx = source.getContext("2d");
        ctx.fillStyle = "#fff";
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(image, 0, 0, w, h);
        var resized = w !== originalWidth || h !== originalHeight;
        return new Promise<{
          points: number[][];
          diagnostic?: Diagnostic;
          manual?: boolean;
        } | null>(function (resolve, reject) {
          if (tools.corners) {
            var corners = tools.corners;
            if (
              !Array.isArray(corners) ||
              corners.length !== 4 ||
              !corners.every(function (point) {
                return (
                  Array.isArray(point) &&
                  point.length === 2 &&
                  point.every(function (n) {
                    return typeof n === "number" && n >= 0 && n <= 1;
                  })
                );
              })
            ) {
              reject(new Error("四角坐标无效"));
              return;
            }
            var points = corners.map(function (point) {
              return [point[0] * (w - 1), point[1] * (h - 1)];
            });
            if (!valid(points)) {
              reject(new Error("四角必须构成有效凸四边形"));
              return;
            }
            resolve({ points: points, manual: true });
            return;
          }
          if (source.width < 24 || source.height < 24) {
            resolve(null);
            return;
          }
          scanDocument(source, options.deskew !== false, function (error, points, diagnostic) {
            if (error) reject(error);
            else resolve({ points: points, diagnostic: diagnostic });
          });
        }).then(function (plan) {
          var changed = plan && (plan.manual || plan.diagnostic.ranked[0] !== plan.diagnostic.best);
          var legacyDeskew =
            !changed && options.deskew !== false ? Number(options.fallbackDeskew) || 0 : 0;
          if (legacyDeskew && !improvesAlignment(source, legacyDeskew)) legacyDeskew = 0;
          angle -= legacyDeskew;
          var paperPaddingPixels = 0;
          var padPaper = changed && !plan.manual && plan.diagnostic.best.name === "仅小角度纠偏";
          var output = changed
            ? render(source, plan.points, maxPixels, maxSide, limit, padPaper).then(
                function (rendered) {
                  paperPaddingPixels = rendered.paperPaddingPixels;
                  surfaces.push(rendered.surface);
                  source.width = source.height = 1;
                  return rendered.surface;
                },
              )
            : Promise.resolve(source);
          return output.then(function (surface) {
            if (angle) {
              var radians = (angle * Math.PI) / 180,
                cos = Math.abs(Math.cos(radians)),
                sin = Math.abs(Math.sin(radians));
              var rotatedWidth = Math.ceil(surface.width * cos + surface.height * sin - 1e-8);
              var rotatedHeight = Math.ceil(surface.width * sin + surface.height * cos - 1e-8);
              var size = scaleToLimit(rotatedWidth, rotatedHeight, maxPixels, maxSide, limit);
              var rotated = allocate(size[0], size[1]),
                rotationContext = rotated.getContext("2d");
              rotationContext.fillStyle = "#fff";
              rotationContext.fillRect(0, 0, rotated.width, rotated.height);
              rotationContext.translate(rotated.width / 2, rotated.height / 2);
              rotationContext.scale(size[0] / rotatedWidth, size[1] / rotatedHeight);
              rotationContext.rotate(radians);
              rotationContext.drawImage(surface, -surface.width / 2, -surface.height / 2);
              resized = resized || size[0] !== rotatedWidth || size[1] !== rotatedHeight;
              surface.width = surface.height = 1;
              surface = rotated;
            }
            var crop = options.crop === false ? null : cropBounds(surface, padding);
            var cropRectangle: number[] | null = null,
              cropSource: Surface | null = null;
            if (crop) {
              var box = crop.box,
                left = Math.floor((box[0] * surface.width) / crop.width),
                top = Math.floor((box[1] * surface.height) / crop.height);
              var right = Math.ceil((box[2] * surface.width) / crop.width),
                bottom = Math.ceil((box[3] * surface.height) / crop.height);
              if (
                right - left < 8 ||
                bottom - top < 8 ||
                (right - left === surface.width && bottom - top === surface.height)
              )
                crop = null;
              else {
                cropRectangle = [left, top, right - left, bottom - top];
                var clipped = allocate(right - left, bottom - top);
                clipped
                  .getContext("2d")
                  .drawImage(
                    surface,
                    left,
                    top,
                    clipped.width,
                    clipped.height,
                    0,
                    0,
                    clipped.width,
                    clipped.height,
                  );
                paintFramePadding(clipped, crop, left, top, surface.width, surface.height);
                if (tools.keepCropSource) cropSource = surface;
                else surface.width = surface.height = 1;
                surface = clipped;
              }
            }
            var thinEdgePixels =
              options.crop === false
                ? 0
                : cleanThinEdges(surface, function () {
                    if (tools.keepCropSource && !cropSource) {
                      cropSource = allocate(surface.width, surface.height);
                      cropSource.getContext("2d").drawImage(surface, 0, 0);
                    }
                  });
            var corrected = Boolean(angle || resized || changed || crop || thinEdgePixels);
            var metadata = {
              originalWidth: originalWidth,
              originalHeight: originalHeight,
              outputWidth: surface.width,
              outputHeight: surface.height,
              resized: resized,
              perspectiveApplied: Boolean(changed),
              legacyDeskew: legacyDeskew,
              paperPaddingPixels: paperPaddingPixels,
              geometry: legacyDeskew
                ? "已验证的小角度纠偏"
                : plan && (plan.manual ? "手动四角" : plan.diagnostic.best.name),
              cropKind: crop ? crop.kind : null,
              framePaddingRuns: crop && crop.framePadding ? crop.framePadding.length : 0,
              thinEdgePixels: thinEdgePixels,
              cropRectangle: cropRectangle,
            };
            if (!corrected) return { corrected: false, blob: null, metadata: metadata };
            var type = options.mimeType === "image/png" ? "image/png" : "image/jpeg";
            return encode(surface, type).then(function (blob) {
              var output: {
                corrected: boolean;
                blob: Blob;
                metadata: typeof metadata;
                cropSource?: Blob;
              } = { corrected: true, blob: blob, metadata: metadata };
              if (!cropSource) return output;
              return encode(cropSource, "image/png").then(function (before) {
                output.cropSource = before;
                return output;
              });
            });
          });
        });
      })
      .then(
        function (result) {
          finish();
          return result;
        },
        function (error) {
          finish();
          throw error;
        },
      );
  }
  const core = {
    process: ownProcess,
    refineDirection: refineDirection,
    detect: scanDocument,
    cropBounds: cropBounds,
    paintFramePadding: paintFramePadding,
    cleanThinEdges: cleanThinEdges,
    encode: encode,
  };
  (scope as typeof scope & { imageCorrectionV11Core: typeof core }).imageCorrectionV11Core = core;
})(typeof self !== "undefined" ? self : window);
