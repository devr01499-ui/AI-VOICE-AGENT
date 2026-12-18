// ── Home page Lottie animations ──────────────────────────────────────────────
// Built in code (bodymovin 5.7 format) instead of hand-typed JSON: the earlier hand-written file had
// incomplete layers and never drew. Each builder returns a complete, valid animation; the home e2e
// test checks that every one of them actually paints shapes in the browser.

type Vec = number[];
type Kf = { t: number; s: Vec; i?: { x: number[]; y: number[] }; o?: { x: number[]; y: number[] }; h?: 1 };

const rgb = (hex: string): Vec => {
  const n = parseInt(hex.replace("#", ""), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
};

// Keyframes with a smooth ease in and out on every dimension; the last one has no easing.
const anim = (frames: [number, Vec][]) => ({
  a: 1,
  k: frames.map(([t, s], idx): Kf => {
    if (idx === frames.length - 1) return { t, s };
    const d = s.length;
    return { t, s, i: { x: Array(d).fill(0.45), y: Array(d).fill(1) }, o: { x: Array(d).fill(0.55), y: Array(d).fill(0) } };
  }),
});
const still = (k: unknown) => ({ a: 0, k });

const groupTransform = () => ({
  ty: "tr", nm: "Transform",
  p: still([0, 0]), a: still([0, 0]), s: still([100, 100]), r: still(0), o: still(100), sk: still(0), sa: still(0),
});

const fill = (hex: string) => ({ ty: "fl", nm: "Fill", c: still(rgb(hex)), o: still(100), r: 1, bm: 0 });
const stroke = (hex: string, w: number) => ({ ty: "st", nm: "Stroke", c: still(rgb(hex)), o: still(100), w: still(w), lc: 2, lj: 2, ml: 4, bm: 0 });

interface LayerOpts {
  ind: number; nm: string; pos: Vec; shapes: unknown[];
  scale?: unknown; opacity?: unknown; ip: number; op: number; st?: number;
}
const shapeLayer = ({ ind, nm, pos, shapes, scale, opacity, ip, op, st = 0 }: LayerOpts) => ({
  ddd: 0, ind, ty: 4, nm, sr: 1, ao: 0, bm: 0,
  ks: { o: opacity ?? still(100), r: still(0), p: still([...pos, 0]), a: still([0, 0, 0]), s: scale ?? still([100, 100, 100]) },
  shapes, ip, op, st,
});

const comp = (nm: string, w: number, h: number, op: number, layers: unknown[]) => ({
  v: "5.7.4", fr: 60, ip: 0, op, w, h, nm, ddd: 0, assets: [], layers,
});

/** Five rounded bars that rise and fall like a voice: the "agent is speaking" mark. 1 s loop. */
export function voiceBarsLottie(color = "#10B981") {
  const heights = [
    [30, 100, 45, 80, 30],
    [55, 40, 100, 50, 55],
    [100, 60, 35, 90, 100],
    [45, 95, 60, 30, 45],
    [70, 35, 85, 55, 70],
  ];
  const layers = heights.map((seq, k) => shapeLayer({
    ind: k + 1, nm: `Bar ${k + 1}`, pos: [16 + k * 22, 40], ip: 0, op: 60,
    scale: anim(seq.map((h, j): [number, Vec] => [j * 15, [100, h, 100]])),
    shapes: [{ ty: "gr", nm: "Bar", it: [{ ty: "rc", nm: "Rect", d: 1, s: still([12, 64]), p: still([0, 0]), r: still(6) }, fill(color), groupTransform()] }],
  }));
  return comp("Voice bars", 120, 80, 60, layers);
}

/** Rings that widen and fade from a glowing dot: an incoming call. 2 s loop, seamless. */
export function pulseRingsLottie(color = "#10B981") {
  const OP = 120, GAP = 40;
  const ring = (ind: number, st: number, ip: number, op: number) => shapeLayer({
    ind, nm: `Ring ${ind}`, pos: [100, 100], ip, op, st,
    scale: anim([[0, [30, 30, 100]], [120, [100, 100, 100]]]),
    opacity: anim([[0, [75]], [120, [0]]]),
    shapes: [{ ty: "gr", nm: "Ring", it: [{ ty: "el", nm: "Ellipse", d: 1, s: still([180, 180]), p: still([0, 0]) }, stroke(color, 3), groupTransform()] }],
  });
  const layers: unknown[] = [
    shapeLayer({
      ind: 1, nm: "Core", pos: [100, 100], ip: 0, op: OP,
      scale: anim([[0, [100, 100, 100]], [60, [112, 112, 100]], [120, [100, 100, 100]]]),
      shapes: [{ ty: "gr", nm: "Dot", it: [{ ty: "el", nm: "Ellipse", d: 1, s: still([56, 56]), p: still([0, 0]) }, fill(color), groupTransform()] }],
    }),
  ];
  let ind = 2;
  for (let k = 0; k < 3; k++) {
    const st = -k * GAP;
    layers.push(ring(ind++, st, 0, OP + st)); // already part-way through at frame 0
    if (k > 0) layers.push(ring(ind++, OP + st, OP + st, OP)); // the next cycle, starting before the loop ends
  }
  return comp("Pulse rings", 200, 200, OP, layers);
}

/** A circle that draws itself, then a tick: an outcome saved. Plays once (about 0.7 s). */
export function checkDrawLottie(color = "#10B981") {
  const trim = (from: number, to: number) => ({ ty: "tm", nm: "Trim", s: still(0), e: anim([[from, [0]], [to, [100]]]), o: still(0), m: 1 });
  const tick = {
    ty: "sh", nm: "Tick", ks: still({ i: [[0, 0], [0, 0], [0, 0]], o: [[0, 0], [0, 0], [0, 0]], v: [[-16, 1], [-5, 12], [17, -11]], c: false }),
  };
  return comp("Check", 80, 80, 44, [
    shapeLayer({
      ind: 1, nm: "Tick", pos: [40, 40], ip: 0, op: 44,
      shapes: [{ ty: "gr", nm: "Tick", it: [tick, stroke(color, 6), trim(14, 34), groupTransform()] }],
    }),
    shapeLayer({
      ind: 2, nm: "Circle", pos: [40, 40], ip: 0, op: 44,
      shapes: [{ ty: "gr", nm: "Circle", it: [{ ty: "el", nm: "Ellipse", d: 1, s: still([68, 68]), p: still([0, 0]) }, stroke(color, 4), trim(0, 20), groupTransform()] }],
    }),
  ]);
}
