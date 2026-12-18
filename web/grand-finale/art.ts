import { ink } from "./sprites";

export type Brush = CanvasRenderingContext2D;
export const clamp = (v: number) => Math.max(0, Math.min(1, v));
export const wave = (v: number) => Math.sin(v * Math.PI);
export const noise = (seed: number) => {
  const n = Math.sin(seed * 137.41 + 64) * 2337;
  return n - Math.floor(n);
};

// Five-bit scanlines. Use the same lettering for the launcher and stage.
const alphabet: Record<string, number[]> = {
  A: [14, 17, 17, 31, 17, 17, 17],
  B: [30, 17, 17, 30, 17, 17, 30],
  C: [15, 16, 16, 16, 16, 16, 15],
  D: [30, 17, 17, 17, 17, 17, 30],
  E: [31, 16, 16, 30, 16, 16, 31],
  F: [31, 16, 16, 30, 16, 16, 16],
  G: [15, 16, 16, 23, 17, 17, 14],
  H: [17, 17, 17, 31, 17, 17, 17],
  I: [31, 4, 4, 4, 4, 4, 31],
  J: [7, 2, 2, 2, 2, 18, 12],
  K: [17, 18, 20, 24, 20, 18, 17],
  L: [16, 16, 16, 16, 16, 16, 31],
  M: [17, 27, 21, 21, 17, 17, 17],
  N: [17, 25, 25, 21, 19, 19, 17],
  O: [14, 17, 17, 17, 17, 17, 14],
  P: [30, 17, 17, 30, 16, 16, 16],
  Q: [14, 17, 17, 17, 21, 18, 13],
  R: [30, 17, 17, 30, 20, 18, 17],
  S: [15, 16, 16, 14, 1, 1, 30],
  T: [31, 4, 4, 4, 4, 4, 4],
  U: [17, 17, 17, 17, 17, 17, 14],
  V: [17, 17, 17, 17, 17, 10, 4],
  W: [17, 17, 17, 21, 21, 21, 10],
  X: [17, 17, 10, 4, 10, 17, 17],
  Y: [17, 17, 10, 4, 4, 4, 4],
  Z: [31, 1, 2, 4, 8, 16, 31],
  "!": [4, 4, 4, 4, 4, 0, 4],
  "?": [14, 17, 1, 2, 4, 0, 4],
  ".": [0, 0, 0, 0, 0, 0, 4],
  "'": [4, 4, 8],
  "3": [30, 1, 1, 14, 1, 1, 30],
  "5": [31, 16, 16, 30, 1, 1, 30],
};

export function lettering(text: string) {
  let width = 0;
  const cells: string[] = [];
  for (const ch of text) {
    const slim = ".!'".includes(ch);
    alphabet[ch]?.forEach((row, y) => {
      for (let i = 0; i < 5; i++)
        if (row & (16 >> i)) cells.push(`M${width + i - (slim ? 2 : 0)} ${y}h1v1h-1Z`);
    });
    width += ch === " " ? 4 : slim ? 3 : 6;
  }
  return { width: width - 1, d: cells.join("") };
}

const words = new Map<string, { width: number; path: Path2D }>();
export function label(
  c: Brush,
  text: string,
  x: number,
  y: number,
  size: number,
  style: "gold" | "comic" | "plain" = "plain",
  color = "#fff6cd",
) {
  if (!words.has(text)) {
    const { width, d } = lettering(text);
    words.set(text, { width, path: new Path2D(d) });
  }
  const { width, path } = words.get(text)!;
  c.save();
  c.translate(x, y);
  c.scale(size, size);
  c.translate(-width / 2, -3.5);
  if (style !== "plain") {
    const title = style === "gold";
    c.lineJoin = "miter";
    c.strokeStyle = ink;
    c.lineWidth = title ? 1.14 : 1.7;
    c.translate(0, title ? 1.05 : 0.66);
    c.stroke(path);
    c.translate(0, title ? -1.05 : -0.66);
    c.stroke(path);
    c.translate(0, 0.52);
    c.strokeStyle = title ? "#bc352e" : "#c83562";
    c.lineWidth = title ? 1.02 : 0.77;
    c.stroke(path);
    c.translate(0, -0.52);
    c.lineWidth = 0.22;
    c.strokeStyle = color;
    c.stroke(path);
  }
  if (style === "gold") {
    const g = c.createLinearGradient(0, 0, 0, 7);
    ["#fffdee", "#fffaac", "#ffe45b", "#ffba24", "#ff9b17"].forEach((shade, i) => {
      g.addColorStop(i / 5, shade);
      g.addColorStop((i + 1) / 5, shade);
    });
    c.fillStyle = g;
  } else c.fillStyle = color;
  c.fill(path);
  c.restore();
}

export function star(c: Brush, x: number, y: number, p: number) {
  const shape = [
    ".....#.....",
    "....#y#....",
    "....#y#....",
    "####wy#####",
    "#wyyyyyyyo#",
    ".#yy#y#yo#.",
    "..#yyyyy#..",
    "..#yyoyo#..",
    ".#yo###yo#.",
    ".###...###.",
  ];
  c.save();
  c.translate(Math.round(x), Math.round(y));
  c.scale(p, p);
  shape.forEach((row, j) =>
    [...row].forEach((ch, i) => {
      if (ch === ".") return;
      c.fillStyle = ch === "#" ? ink : ch === "y" ? "#ffdc36" : ch === "w" ? "#fffbbc" : "#ff8e19";
      c.fillRect(i - 5.5, j - 5, 1.02, 1.02);
    }),
  );
  c.restore();
}

// Paint the skyline once per viewport, then scale it with nearest-neighbour pixels.
export function night(width: number, height: number) {
  const sky = document.createElement("canvas");
  const scale = Math.max(1, Math.min(width / 460, height / 260));
  const w = (sky.width = Math.ceil(width / scale)),
    h = (sky.height = Math.ceil(height / scale));
  const c = sky.getContext("2d")!;
  const box = (x: number, y: number, a: number, b: number, color: string) => {
    c.fillStyle = color;
    c.fillRect(Math.floor(x), Math.floor(y), Math.ceil(a), Math.ceil(b));
  };
  const g = c.createLinearGradient(0, 0, 0, h * 0.79);
  ["#110f32", "#23205a", "#473186", "#9f4798", "#f9738a", "#ffc27f"].forEach((v, i) =>
    g.addColorStop(i / 5, v),
  );
  c.fillStyle = g;
  c.fillRect(0, 0, w, h);
  for (let i = 0; i < 240; i++)
    box(noise(i) * w, noise(i + 90) * h * 0.62, 1, 1, i % 3 ? "#b796e7" : "#fff9cc");
  for (let i = 0; i < 23; i++) {
    const x = noise(i + 55) * w,
      y = (0.33 + noise(i + 48) * 0.34) * h;
    for (let j = 0; j < 5; j++) {
      const r = 5 + Math.floor(noise(i * 5 + j) * 12);
      for (let k = 0; k < r; k += 2) {
        const d = Math.round(Math.sqrt(r * r - k * k));
        box(x + j * 14 - d, y - k, d * 2, 2, k > r - 4 ? "#ffa1b979" : "#eb83c13d");
      }
    }
    box(x - 12, y + 3, 75, 1, "#ffadbd77");
  }
  for (let layer = 0; layer < 2; layer++) {
    for (let x = 0; x < w; x += 2) {
      const y =
        h *
        (0.68 + layer * 0.08 + wave(x / 89 + layer) * 0.041 + wave(x / 43) * 0.021 + wave(x / 16) * 0.009);
      box(x, y, 2, h, layer ? "#653878" : "#9f4f91");
    }
  }
  for (let layer = 0; layer < 2; layer++) {
    for (let x = -6, i = 0; x < w; i++) {
      const id = i + layer * 79,
        b = 9 + Math.floor(noise(id + 3) * 17);
      const y = (0.74 + 0.09 * layer - noise(id + 250) * 0.14) * h;
      const face = layer ? "#251c4a" : "#49306c";
      box(x, y, b, h, face);
      box(x, y, b, 1, "#ea81a0");
      box(x, y + 1, 3, h, layer ? "#38275c" : "#714185");
      if (i % 4 === 0) {
        box(x + 2, y - 5, b * 0.5, 5, face);
        box(x + 4, y - 16, 1, 12, face);
        box(x + 4, y - 16, 1, 2, "#fff389");
      }
      for (let a = 4; a < b - 1; a += 4)
        for (let j = 4; j < h - y; j += 5) {
          if (noise(a * 57 + x + j * 3) > 0.48) box(x + a, y + j, 2, 2, j % 3 ? "#ffac71" : "#db669b");
        }
      x += b + 1;
    }
  }
  const floor = h * 0.8;
  box(0, floor, w, h, ink);
  for (let i = 0; i < 6; i++)
    box(0, floor + 1 + i * 2, w, 2, ["#d7ffae", "#71f397", "#2bd6a4", "#079597", "#136079", "#291f53"][i]);
  for (let x = 0; x < w; x += 6) {
    const d = noise(x) * 8;
    box(x, floor + 6, 6, d, "#155678");
    box(x, floor + 4, 4, d, "#14988c");
    box(x, floor + 2, 3, d, "#2bd6a4");
    if (x < w * 0.18 || x > w * 0.82) {
      const y = floor - 2 - noise(x + 5) * 6;
      box(x, y, 2, floor - y, "#30c89c");
      box(x + 2, y + 2, 2, 2, "#90ef91");
      if (x % 3 === 0 && d > 4) {
        box(x - 1, y - 2, 4, 3, "#ff689b");
        box(x, y - 1, 2, 2, "#ffef7c");
      }
    }
  }
  for (let y = floor + 17; y < h; y += 10)
    for (let x = 0; x < w; x += 19) {
      const a = x + Math.round(noise(x + y) * 11);
      box(a, y, noise(x * y) * 14 + 2, 3, "#2a214a");
      box(a, y, 4, 1, "#392459");
    }
  return sky;
}
