import { clamp, noise, wave, label, type Brush } from "./art";
import { ink } from "./sprites";
import { actor, burst } from "./scene";

type Point = { x: number; y: number };
type Box = { left: number; top: number; width: number; height: number };
type Target = Box & { el: HTMLElement; kind: "panel" | "rail" | "control" };
export type Debris = Point & {
  width: number;
  height: number;
  vx: number;
  vy: number;
  spin: number;
  angle: number;
  color: string;
  life: number;
};
type Strike = Point & { at: number; target?: Target; landed: boolean };
const bound = (n: number, low: number, high: number) => Math.max(low, Math.min(n, high));
const selector = [
  "nav [role=tab]",
  "header",
  "header button",
  "header [role=tab]",
  "header h1",
  "main button",
  "main [role=button]",
  "main [role=tab]",
  "main [role=combobox]",
  "main .MuiInputBase-root",
  "main input",
  "main textarea",
  "main .MuiPaper-root",
  "main h2",
  "main h3",
  "main iframe",
  "main a[href]",
].join(",");

// Only use geometry, including clipping by nested scroll areas. Never read text, inputs or frame contents.
function targets(root: Element, w: number, h: number, broken: Map<HTMLElement, Animation>) {
  const list: Target[] = [];
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(selector))) {
    if (
      broken.has(el) ||
      el.closest("[hidden],.finale-entry") ||
      (el.matches("input,textarea,[role=combobox]") && el.parentElement?.closest(".MuiInputBase-root")) ||
      (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
    )
      continue;
    const rect = el.getBoundingClientRect();
    let left = Math.max(0, rect.left),
      right = Math.min(w, rect.right),
      top = Math.max(0, rect.top),
      bottom = Math.min(h, rect.bottom);
    if (right - left < 10 || bottom - top < 10) continue;
    for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
      const style = getComputedStyle(p);
      if (style.overflowX === "visible" && style.overflowY === "visible") continue;
      const clip = p.getBoundingClientRect();
      if (style.overflowX !== "visible") {
        left = Math.max(left, clip.left);
        right = Math.min(right, clip.right);
      }
      if (style.overflowY !== "visible") {
        top = Math.max(top, clip.top);
        bottom = Math.min(bottom, clip.bottom);
      }
    }
    if (right - left < 10 || bottom - top < 10) continue;
    list.push({
      el,
      left,
      top,
      width: right - left,
      height: bottom - top,
      kind: el.closest("nav") ? "rail" : el.matches("header,.MuiPaper-root,iframe") ? "panel" : "control",
    });
  }
  return list;
}

// Prefer a nearby button over the big panel underneath it.
export function aim<T extends Box>(items: T[], player: Point, face: number, p: number) {
  let best = Infinity;
  let selected: T | undefined;
  for (const item of items) {
    const dx = bound(player.x, item.left, item.left + item.width) - player.x;
    const dy = bound(player.y, item.top, item.top + item.height) - player.y;
    const distance = Math.hypot(dx, dy);
    if (distance > 26 * p) continue;
    const score =
      distance + (dx * face < 0 ? 6 * p : 0) + Math.min(26 * p, Math.sqrt(item.width * item.height) * 0.26);
    if (score < best) {
      best = score;
      selected = item;
    }
  }
  return selected;
}

function outline(c: Brush, r: Box, p: number) {
  c.save();
  const x = r.left - 2,
    y = r.top - 2,
    w = r.width + 4,
    h = r.height + 4;
  c.fillStyle = "#ffd33f30";
  c.fillRect(x, y, w, h);
  c.strokeStyle = "#191534b0";
  c.lineWidth = 2;
  c.strokeRect(x, y, w, h);
  const n = Math.min(p * 4, w * 0.38, h * 0.38);
  for (const side of [-1, 1])
    for (const edge of [-1, 1]) {
      c.save();
      c.translate(side === 1 ? x : x + w, edge === 1 ? y : y + h);
      c.scale(side, edge);
      c.beginPath();
      c.moveTo(n, 0);
      c.lineTo(0, 0);
      c.lineTo(0, n);
      c.lineWidth = 8;
      c.strokeStyle = ink;
      c.stroke();
      c.lineWidth = 4;
      c.strokeStyle = "#ffda38";
      c.stroke();
      c.restore();
    }
  c.restore();
}

export function pawPrint(c: Brush, x: number, y: number, angle: number, p: number, opacity: number) {
  c.save();
  c.translate(x, y);
  c.rotate(angle);
  c.globalAlpha = opacity;
  c.fillStyle = "#34295b";
  c.fillRect(-p, -p, p * 1.7, p * 2);
  for (let i = -1; i <= 1; i++) c.fillRect(p, p * i * 1.2 - p * 0.44, p * 0.87, p * 0.88);
  c.restore();
}

export function hammer(
  c: Brush,
  player: Point,
  s: Point,
  face: number,
  p: number,
  age: number,
  reduced: boolean,
  windup = player.y < 30 * p ? -1 : 1,
) {
  const dx = (s.x - player.x) * face,
    dy = s.y - player.y;
  const f = clamp(age / 0.15),
    rebound = clamp((age - 0.15) / 0.19);
  const impact = Math.atan2(dy, dx);
  const angle = reduced ? impact : impact - windup * (2.65 * (1 - f * f) + 0.58 * wave(rebound));
  const reach = bound(Math.hypot(dx, dy) / p, 12, 25);
  c.save();
  c.translate(player.x, player.y);
  c.scale(face * p, p);
  if (!reduced && f > 0.42 && rebound < 0.24) {
    c.lineWidth = 1.3;
    c.strokeStyle = "#fffbd8";
    c.beginPath();
    c.arc(0, 0, reach + 2, angle - windup * 1.22, angle, windup < 0);
    c.stroke();
    c.strokeStyle = "#ffb020";
    c.beginPath();
    c.arc(0, 0, reach + 5, angle - windup * 0.92, angle, windup < 0);
    c.stroke();
  }
  c.rotate(angle);
  c.scale(reduced ? 1 : 1 - rebound ** 3, 1);
  const box = (color: string, x: number, y: number, w: number, h: number) => {
    c.fillStyle = color;
    c.fillRect(x, y, w, h);
  };
  box(ink, 2, -2, reach, 4);
  box("#eb8024", 2, -1, reach, 2);
  box("#ffe68d", 2, -1, reach, 1);
  box(ink, 3, -3, 5, 6);
  box("#fff6d6", 4, -2, 3, 4);
  c.translate(reach, 0);
  box(ink, -6, -8, 12, 16);
  box("#d62741", -5, -7, 10, 14);
  box("#ff7143", -4, -6, 3, 12);
  box("#8d243d", 3, -6, 2, 12);
  for (const edge of [-10, 6]) {
    box(ink, -7, edge, 14, 4);
    box("#ffca28", -6, edge + 1, 12, 2);
    box("#fff6d6", -5, edge + 1, 4, 1);
  }
  box(ink, -3, -3, 6, 6);
  box("#ffcf27", -2, -2, 4, 4);
  box("#fff6d6", -2, -2, 2, 2);
  c.restore();
}

export function shatter(r: Omit<Target, "el">, s: Point, p: number, parts: Debris[]) {
  const heavy = r.kind === "panel";
  const palette = heavy
    ? ["#fcfbff", "#b4a3ef", "#7250b7", "#e3dcff"]
    : r.kind === "rail"
      ? ["#486ada", "#63eada", "#fff7cd"]
      : ["#ff9f22", "#fff6d6", "#ff537d"];
  const cols = bound(Math.round(r.width / (p * 5)), 3, heavy ? 10 : 6);
  const rows = bound(Math.round(r.height / (p * 5)), 2, heavy ? 6 : 3);
  const w = r.width / cols,
    h = r.height / rows;
  for (let i = 0; i < cols * rows; i++) {
    const x = r.left + ((i % cols) + 0.5) * w,
      y = r.top + (Math.floor(i / cols) + 0.5) * h;
    parts.push({
      x,
      y,
      width: w,
      height: h,
      angle: 0,
      spin: (noise(i + 16) - 0.5) * 16,
      vx: (x - s.x) * 0.85 + (noise(i + 2) - 0.5) * 135 * p,
      vy: -p * (30 + noise(i + 33) * 90),
      color: palette[i % palette.length],
      life: 1 + noise(i + 9) * 0.35,
    });
  }
}

export function drawDebris(c: Brush, parts: Debris[], dt: number, p: number, h: number) {
  for (let i = parts.length - 1; i >= 0; i--) {
    const a = parts[i];
    a.life -= dt;
    if (a.life <= 0) {
      parts.splice(i, 1);
      continue;
    }
    a.vy += dt * 360 * p;
    a.x += a.vx * dt;
    a.y += a.vy * dt;
    a.angle += a.spin * dt;
    if (a.y >= h - 3 * p && a.vy > 0) {
      a.y = h - 3 * p;
      a.vy *= -0.52;
      a.vx *= 0.77;
      a.spin *= -0.7;
    }
    c.save();
    c.translate(a.x, a.y);
    c.rotate(a.angle);
    c.globalAlpha = clamp(a.life * 1.8);
    const scale = clamp(a.life * 0.81) ** 2;
    const w = a.width * scale,
      hp = a.height * scale;
    c.fillStyle = ink;
    c.fillRect(-w / 2 - 1, -hp / 2 - 1, w + 2, hp + 2);
    c.fillStyle = a.color;
    c.fillRect(-w / 2, -hp / 2, w, hp);
    c.restore();
  }
}
const keys = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "KeyW",
  "KeyA",
  "KeyS",
  "KeyD",
  "Space",
]);

export function startGame(
  canvas: HTMLCanvasElement,
  launcher: HTMLElement,
  play: (event: string) => void,
  report: (score: { hits: number; total: number }) => void,
  win: (position: Point) => void,
) {
  const c = canvas.getContext("2d")!;
  const root = launcher.closest("nav")!.parentElement!;
  const modal = canvas.closest("dialog")!;
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const held = new Set<string>();
  const broken = new Map<HTMLElement, Animation>();
  const parts: Debris[] = [];
  const prints: (Point & { at: number; angle: number })[] = [];
  const start = launcher.getBoundingClientRect();
  const fox = { x: start.left + start.width / 2, y: start.bottom - 40 };
  let w = 0,
    h = 0,
    p = 0,
    face = 1,
    stride = 0,
    frame = 0;
  let remaining: Target[] = [];
  let swing: Strike | undefined;
  let impact: (Point & { word: string; at: number }) | undefined;
  let finished = 0,
    last = performance.now(),
    sampled = 0;
  const score = () => report({ hits: broken.size, total: remaining.length + broken.size });
  function measure() {
    const count = remaining.length;
    remaining = targets(root, w, h, broken);
    if (count !== remaining.length) score();
    sampled = performance.now();
  }
  function resize() {
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    const ratio = Math.min(devicePixelRatio, 2, 2200 / Math.max(w, h));
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    c.setTransform(ratio, 0, 0, ratio, 0, 0);
    c.imageSmoothingEnabled = false;
    p = bound(Math.min(w / 275, h / 209), 1.7, 5);
    fox.x = bound(fox.x, 12 * p, w - 12 * p);
    fox.y = bound(fox.y, 12 * p, h - 12 * p);
    swing = undefined;
    measure();
  }
  function attack() {
    if (swing || finished) return;
    measure();
    const target = aim(remaining, fox, face, p);
    const x = target
      ? bound(fox.x + face * 17 * p, target.left, target.left + target.width)
      : fox.x + face * 21 * p;
    const y = target ? bound(fox.y, target.top, target.top + target.height) : fox.y + 8 * p;
    face = x < fox.x ? -1 : x > fox.x ? 1 : face;
    swing = { target, x, y, at: performance.now(), landed: false };
    play("swing");
  }
  function hit(s: Strike, now: number) {
    s.landed = true;
    const r = s.target;
    if (!r?.el.isConnected) return;
    // Smashing a whole panel also clears its nested controls, so no invisible targets remain.
    remaining = remaining.filter((item) => {
      if (!r.el.contains(item.el)) return true;
      broken.set(
        item.el,
        item.el.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 1, fill: "forwards" }),
      );
      return false;
    });
    const heavy = r.kind === "panel";
    if (!motion.matches) shatter(r, s, p, parts);
    play(heavy ? "crash" : "hit");
    impact = { x: s.x, y: s.y, at: now, word: heavy ? "CRASH!" : r.kind === "rail" ? "BONK!" : "BOOM!" };
    score();
    if (!remaining.length) finished = now;
  }
  function key(e: KeyboardEvent) {
    if (["PageUp", "PageDown", "End", "Home"].includes(e.code)) e.preventDefault();
    if (!keys.has(e.code) || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "keyup") held.delete(e.code);
    else if (e.code === "Space") {
      if (!e.repeat) attack();
    } else held.add(e.code);
  }
  const release = () => held.clear();
  const blockScroll = (e: WheelEvent) => {
    if (!e.ctrlKey) e.preventDefault();
  };
  const down = (a: string, b: string) => Number(held.has(a) || held.has(b));
  function draw(now: number) {
    const dt = Math.max(0, (now - last) / 1000);
    last = now;
    const reduced = motion.matches;
    if (finished && now - finished > (reduced ? 180 : 780)) {
      stop();
      win({ x: fox.x / w, y: (fox.y + 12 * p) / h });
      return;
    }
    if (!finished && !swing && now - sampled > 500) measure();
    const age = swing ? (now - swing.at) / 1000 : 0;
    if (swing) {
      if (!swing.landed && age >= (reduced ? 0 : 0.15)) hit(swing, now);
      if (age > 0.34) swing = undefined;
    }
    const dx = down("KeyD", "ArrowRight") - down("KeyA", "ArrowLeft");
    const dy = down("KeyS", "ArrowDown") - down("KeyW", "ArrowUp");
    const moving = (dx || dy) && !finished && (!swing || swing.landed);
    if (moving) {
      const speed = (Math.min(dt, 0.05) * Math.max(300, w * 0.38)) / Math.hypot(dx, dy);
      if (dx && !swing) face = dx;
      const x = bound(fox.x + dx * speed, 12 * p, w - 12 * p),
        y = bound(fox.y + dy * speed, 12 * p, h - 12 * p);
      const old = stride;
      stride += Math.hypot(x - fox.x, y - fox.y) / (7 * p);
      if (!reduced && Math.floor(stride) !== Math.floor(old)) {
        const side = Math.floor(stride) % 2 === 0 ? 1 : -1;
        prints.push({
          x: fox.x + dy * 2 * p * side,
          y: fox.y + (10 - dx * 2 * side) * p,
          angle: Math.atan2(dy, dx),
          at: now,
        });
      }
      fox.x = x;
      fox.y = y;
    }
    if (fox.y > h * 0.76) canvas.classList.add("smash-north");
    if (fox.y < h * 0.38) canvas.classList.remove("smash-north");
    const f = impact ? (now - impact.at) / 750 : 1;
    const shake = reduced ? 0 : clamp(1 - 4 * f) * p * 1.6;
    c.clearRect(0, 0, w, h);
    c.save();
    c.translate(wave(now * 0.063) * shake, wave(now * 0.047) * shake);
    c.fillStyle = "#180c4029";
    c.fillRect(-12, -12, w + 24, h + 24);
    while (prints.length && now - prints[0].at > 950) prints.shift();
    if (!reduced)
      for (const print of prints)
        pawPrint(c, print.x, print.y, print.angle, p, 0.53 * clamp(1 - (now - print.at) / 950));
    const target = swing ? (swing.landed ? undefined : swing.target) : aim(remaining, fox, face, p);
    if (target) outline(c, target, p);
    // Keep the last few objects easy to find, including small isolated icons.
    if (remaining.length <= 5)
      for (const r of remaining)
        if (r !== target) {
          c.strokeStyle = "#7957cb";
          c.lineWidth = 2;
          c.setLineDash([5, 4]);
          c.strokeRect(r.left, r.top, r.width, r.height);
          c.setLineDash([]);
        }
    if (reduced) parts.length = 0;
    drawDebris(c, parts, Math.min(dt, 0.05), p, h);
    const gait = moving && !reduced ? wave(stride) : 0;
    c.fillStyle = "#19153448";
    c.fillRect(fox.x - 9 * p, fox.y + 11 * p, 18 * p, 1.8 * p);
    const lean = reduced ? 0 : swing ? face * wave(age * 5) * 0.19 : face * gait * 0.07;
    actor(c, "fox", fox.x, fox.y + (12 - Math.abs(gait) * 1.5) * p, p, face, lean, Math.round(gait));
    if (swing) hammer(c, fox, swing, face, p, age, reduced);
    if (impact && f < 1) {
      if (!reduced) burst(c, impact.x, impact.y, p, f);
      c.globalAlpha = clamp((1 - f) * 4);
      const y = impact.y > 38 * p ? impact.y - 23 * p : impact.y + 24 * p;
      label(
        c,
        impact.word,
        bound(impact.x, 23 * p, w - 23 * p),
        y - (reduced ? 0 : f * 8 * p),
        p * 1.05,
        "comic",
        "#ffdc41",
      );
    }
    c.restore();
    frame = requestAnimationFrame(draw);
  }
  function stop() {
    cancelAnimationFrame(frame);
    modal.removeEventListener("keydown", key);
    modal.removeEventListener("keyup", key);
    modal.removeEventListener("wheel", blockScroll);
    window.removeEventListener("blur", release);
    window.removeEventListener("resize", resize);
    held.clear();
    parts.length = 0;
    prints.length = 0;
  }
  canvas.focus({ preventScroll: true });
  resize();
  modal.addEventListener("keydown", key);
  modal.addEventListener("keyup", key);
  modal.addEventListener("wheel", blockScroll, { passive: false });
  window.addEventListener("blur", release);
  window.addEventListener("resize", resize);
  frame = requestAnimationFrame(draw);
  return () => {
    stop();
    for (const animation of broken.values()) animation.cancel();
    broken.clear();
  };
}
