import { clamp, label, noise, star, wave, type Brush } from "./art";
import { actor, burst } from "./scene";
import { drawDebris, hammer, pawPrint, shatter, type Debris } from "./game";
import { ink } from "./sprites";
import { pose } from "./choreography";
import { burrow, burrowPosition } from "./burrow";

type Point = { x: number; y: number };
type Play = (event: string) => void;
type Job = (
  c: Brush,
  w: number,
  h: number,
  play: Play,
  room: number,
) => {
  painter: boolean;
  start: Point;
  finish: Point;
  perform: (t: number) => number;
};
const ease = (f: number) => 1 - (1 - clamp(f)) ** 3;
const jump = (f: number) => 4 * clamp(f) * (1 - clamp(f));
const paint = ["#3b70ed", "#22d9b5", "#ff6195", "#ffcb39"];
const pixel = 2.15;

// Accessories use the original fox's 24-pixel coordinate system.
function costume(
  c: Brush,
  x: number,
  feet: number,
  artist: boolean,
  face: number,
  stride: number,
  smile = false,
) {
  actor(c, "fox", x, feet, pixel, face, 0, stride);
  c.save();
  c.translate(Math.round(x), Math.round(feet - 24 * pixel));
  c.scale(face * pixel, pixel);
  const rect = (color: string, x: number, y: number, w: number, h: number) => {
    c.fillStyle = color;
    c.fillRect(x, y, w, h);
  };
  if (artist) {
    rect(ink, -9, -2, 17, 4);
    rect(ink, -7, -4, 13, 7);
    rect(ink, -2, -6, 2, 3);
    rect("#c62256", -8, -1, 15, 2);
    rect("#fe4863", -6, -3, 11, 3);
    rect("#ff96a7", -5, -3, 5, 1);
    rect("#f73558", -5, 1, 10, 1);
    // Wooden palette and four dabs of paint.
    rect(ink, -11, 16, 11, 6);
    rect(ink, -9, 15, 8, 8);
    rect("#f5bd6a", -10, 17, 9, 4);
    rect("#ffe19a", -9, 16, 7, 6);
    paint.forEach((color, i) => rect(color, -10 + i * 2, 17 + ((i + 1) % 2) * 2, 2, 2));
    rect(ink, -3, 17, 2, 2);
  } else {
    rect(ink, -7, -3, 15, 7);
    rect(ink, -4, -5, 9, 5);
    rect(ink, -8, 2, 20, 3);
    rect("#e37c1d", -6, -2, 13, 5);
    rect("#ffce23", -4, -4, 8, 6);
    rect("#ffce23", -5, -2, 11, 4);
    rect("#fff5ad", 0, -4, 2, 6);
    rect("#ffbe1e", -7, 3, 18, 1);
  }
  if (smile) {
    rect("#fff6d6", 0, 12, 6, 3);
    rect(ink, 0, 12, 6, 2);
    rect("#f3496b", 1, 13, 4, 1);
    rect("#ff8abb", -4, 10, 3, 1);
  }
  c.restore();
}

function brush(c: Brush, x: number, y: number, tipX: number, tipY: number, color: string) {
  c.save();
  c.translate(x, y);
  c.rotate(Math.atan2(tipY - y, tipX - x));
  const length = Math.hypot(tipX - x, tipY - y);
  c.fillStyle = ink;
  c.fillRect(-6, -4, length + 6, 8);
  c.fillStyle = "#ffaf29";
  c.fillRect(-4, -2, length - 13, 4);
  c.fillStyle = "#fff6d6";
  c.fillRect(length - 17, -3, 7, 6);
  c.fillStyle = ink;
  c.fillRect(length - 10, -6, 10, 12);
  c.fillStyle = color;
  c.fillRect(length - 9, -4, 10, 8);
  c.fillRect(length - 2, -2, 5, 4);
  c.restore();
}

function carry(
  c: Brush,
  x: number,
  feet: number,
  artist: boolean,
  face: number,
  step: number,
  smile = false,
) {
  costume(c, x, feet, artist, face, step, smile);
  if (artist) brush(c, x + face * 10, feet - 18, x + face * 35, feet - 49, paint[2]);
  else hammer(c, { x: x - face * 9, y: feet - 25 }, { x: x - face * 36, y: feet - 59 }, face, pixel, 0, true);
}

const artist: Job = (c, w, h, play, room) => {
  let previous = 0;
  const compact = room < 94;
  const start = { x: 42, y: h * 0.5 + 23 };
  const finish = compact ? { x: w - 48, y: 0 } : { x: w + 60, y: start.y };
  return {
    painter: true,
    start,
    finish,
    perform(t) {
      const f = clamp(t / 1.32);
      const admire = jump((t - 1.34) / 0.42);
      const stepBack = ease((t - 1.32) / 0.34);
      const x = w * f,
        y = 8 + (h - 16) * (0.5 - 0.5 * Math.cos(f * 6 * Math.PI));
      const color = paint[Math.floor(f * 6) % paint.length];
      c.save();

      if (f > 0 && t < 1.63) {
        c.save();
        c.globalAlpha = clamp((1.63 - t) * 3.5);
        c.strokeStyle = color;
        c.lineWidth = 3;
        c.beginPath();
        c.moveTo(x, h - 5);
        c.lineTo(1, h - 5);
        c.lineTo(1, 5);
        c.lineTo(x, 5);
        c.stroke();
        for (let i = 0; i < 10; i++) {
          const a = (f * 6 + noise(i)) % 1;
          c.fillStyle = paint[i % 4];
          c.fillRect(x - 28 * a, y + wave(i * 0.73) * 22 * a, 5 * (1 - a), 5 * (1 - a));
        }
        c.restore();
      }
      const tip = Math.floor(f * 6);
      if (tip !== previous && tip > 0) play(tip === 6 ? "heart" : "pop");
      previous = tip;
      // In a full-width list, hop over the last stroke to stay inside the viewport.
      const hop = compact ? ease((f - 0.72) / 0.28) : 0;
      const face = hop > 0.55 ? 1 : -1;
      const foxX = x + 42 - hop * 78 - face * stepBack * (compact ? 12 : 18);
      const feet = start.y * (1 - hop) + wave(f * 6) * 6 - 10 * admire - 17 * jump(hop);
      const stride = t < 1.65 ? Math.round(wave(t * 10)) : 0;
      if (t < 1.68) {
        costume(c, foxX, feet, true, face, stride, t > 1.32);
        brush(c, foxX + face * 10, feet - 18, x, y - 22 * admire, color);
      } else carry(c, foxX, feet, true, face, 0, true);
      if (t > 1.28) {
        star(c, w - 9, 5, 1.6 * jump((t - 1.28) / 0.62));
        star(c, w - 30, 15, 0.88 * jump((t - 1.4) / 0.52));
      }
      c.restore();
      return f;
    },
  };
};

const demolition: Job = (c, w, h, play) => {
  const parts: Debris[] = [];
  const impact = 0.64;
  const point = { x: w * 0.46, y: h * 0.51 };
  const start = { x: point.x + 39, y: h * 0.5 + 23 };
  let last = 0;
  return {
    painter: false,
    start,
    finish: start,
    perform(t) {
      const age = t - impact;
      const feet = start.y - jump((t - 0.24) / 0.4) * 10 - jump((age - 0.65) / 0.36) * 6;
      c.save();
      if (t < 0.14 || age > 0.35) {
        carry(c, start.x, feet, false, -1, 0, age > 0.4);
      } else {
        costume(c, start.x, feet, false, -1, 0);
        const swing = clamp((t - 0.14) / 0.5) * 0.15 + Math.max(age, 0) * 0.54;
        hammer(c, { x: start.x, y: feet - 23 }, point, -1, pixel, swing, false, 0.83);
      }
      if (last < 0.41 && t >= 0.41) play("swing");
      if (last < impact && age >= 0) {
        shatter({ left: 0, top: 6, width: w, height: h - 12, kind: "control" }, point, pixel, parts);
        play("hit");
      }

      if (age >= 0) {
        drawDebris(c, parts, Math.min(0.05, t - last), pixel, h + 72);
        burst(c, point.x, point.y, pixel, age / 0.56);
        if (age < 0.63) {
          c.globalAlpha = clamp((0.63 - age) * 6);
          label(c, "BONK!", point.x, -6 - age * 24, 2.45 + 0.28 * wave(age * 7), "comic", "#ffdc41");
        }
      }
      last = t;
      c.restore();
      return ease(age / 0.38);
    },
  };
};

const actions = { CHAT_CREATED: artist, CHAT_DELETED: demolition };
export type ActionName = keyof typeof actions;

const depart = 0.59;
const arrive = 1.93;
const leave = 3.85;
const homeAgain = leave + (arrive - depart);
export const actionDuration = homeAgain + depart;

// Sample footprints along the same timed route as the fox, even when a frame is dropped.
function walk(c: Brush, from: Point, to: Point, elapsed: number, artist: boolean) {
  const duration = arrive - depart;
  if (elapsed < 0 || elapsed >= duration + 0.78) return;
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const steps = Math.max(5, Math.ceil(distance / 32));
  const route = [
    { ...from, at: 0 },
    { ...to, at: duration },
  ];
  for (let i = 1; i < steps; i++) {
    const at = (duration * i) / steps;
    const age = elapsed - at;
    if (age < 0 || age > 0.78) continue;
    const foot = pose(route, at, pixel, 0)!;
    const side = i % 2 ? 6 : -6;
    pawPrint(
      c,
      foot.x - Math.sin(angle) * side,
      foot.y + Math.cos(angle) * side,
      angle,
      3.45,
      0.82 * (1 - age / 0.78),
    );
  }
  if (elapsed >= duration) return;
  const fox = pose(route, elapsed, pixel, 0)!;
  c.fillStyle = "#19153432";
  c.fillRect(fox.x - 18, fox.y - 3, 36, 5);
  carry(c, fox.x, fox.y, artist, fox.face, fox.step);
}

export function startChatAction(
  c: Brush,
  type: ActionName,
  bounds: DOMRect,
  width: number,
  height: number,
  play: Play,
) {
  const home = burrowPosition(bounds, width, height);
  if (!home) return;
  const job = actions[type](c, bounds.width, bounds.height, play, width - bounds.right);
  let previous = 0;
  return (t: number, row: DOMRect) => {
    const start = { x: row.left + job.start.x, y: row.top + job.start.y };
    const finish = { x: row.left + job.finish.x, y: row.top + job.finish.y };
    const remaining = actionDuration - t;
    const phase = Math.min(t, remaining);
    burrow(c, home.x, home.y, ease(phase / 0.31));
    if (previous < 0.23 && t >= 0.23) play("pop");
    if (previous < homeAgain + 0.31 && t >= homeAgain + 0.31) play("pop");
    previous = t;
    if (phase < depart) {
      const out = clamp((phase - 0.22) / (depart - 0.22));
      const scale = ease(out);
      const face = (t < depart ? start.x - home.x : home.x - finish.x) < 0 ? -1 : 1;
      c.save();
      c.translate(home.x, home.y - 6 * jump(out));
      c.scale(scale, scale);
      carry(c, 0, 0, job.painter, face, 0);
      c.restore();
    }
    if (t < leave) walk(c, home, start, t - depart, job.painter);
    else walk(c, finish, home, t - leave, job.painter);
    if (t < arrive) return 0;
    if (t >= leave) return 1;
    c.save();
    c.translate(row.left, row.top);
    const progress = job.perform(t - arrive);
    c.restore();
    return progress;
  };
}
