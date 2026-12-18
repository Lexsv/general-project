import { clamp, noise, wave } from "./art";
import { type Actor, sprites } from "./sprites";

export const bonk = 6.1;
export const stomp = 13.1;
export const gathered = 18;
export const victory = 20;

type Point = { x: number; y: number };
type Beat = Point & { at: number; arc?: number; turn?: number; face?: number; kick?: boolean };
type Prop = { el: HTMLElement; r: DOMRect };
type Hit = Point & { at: number; word: string };
const center = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
const between = (a: number, b: number, f: number) => a + (b - a) * f;

// A move ends at a shared contact point. Arc and rotation always vanish on landing.
export function pose(route: Beat[], t: number, u: number, height: number) {
  const index = route.findIndex((p) => p.at > t);
  if (index === 0) return;
  const a = route[index < 0 ? route.length - 1 : index - 1],
    b = index < 0 ? a : route[index];
  const f = a === b ? 0 : clamp((t - a.at) / (b.at - a.at));
  const moving = a.x !== b.x || a.y !== b.y;
  const kick = [a, b].find((p) => p.kick && Math.abs(t - p.at) < 0.13);
  const face = kick?.face ?? b.face ?? (b.x < a.x ? -1 : 1);
  const hop = moving ? 4 * f * (1 - f) : 0;
  const base = between(a.y, b.y, f);
  const step = moving ? Math.round(wave(t * 9)) : 0;
  const rise = b.arc === undefined ? Math.abs(wave(t * 5)) * u * 1.45 * hop : b.arc * hop;
  return {
    x: between(a.x, b.x, f),
    y: base - Math.min(rise, Math.max(0, base - height)),
    lean: !moving || b.arc === 0 ? 0 : b.turn ? b.turn * 2 * Math.PI * f : face * wave(f * 2) * 0.13,
    kick: !!kick,
    face,
    step,
  };
}

function frame(offset: number, x: number, y: number, angle: number, opacity = 1): Keyframe {
  return { offset, translate: x + "px " + y + "px", rotate: angle + "deg", opacity };
}

// Sample only on launch or resize, never copy form values or clone live components.
export function choreography(launch: HTMLElement, w: number, h: number, u: number) {
  const nav = launch.closest("nav")!;
  const launcher = launch.querySelector("svg:last-of-type")!.getBoundingClientRect();
  const visible = (root: Element | Document, query: string) =>
    Array.from(root.querySelectorAll<HTMLElement>(query))
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(
        ({ r }) =>
          r.width > 10 && r.height > 10 && r.top >= 0 && r.bottom <= h && r.left >= 0 && r.right <= w,
      );
  const railBounds = nav.querySelector("[role=tablist]")?.parentElement?.getBoundingClientRect();
  const tabs = visible(nav, "[role=tab]").filter(
    ({ r }) => r.top >= (railBounds?.top ?? 0) && r.bottom <= (railBounds?.bottom ?? launcher.top),
  );
  const controls = visible(document, "main button, main [role=combobox], header button");
  const panels = visible(document, "main .MuiPaper-root, main fieldset, main h2, main h3, main iframe");
  const cards = panels.filter((p) => p.el.matches(".MuiPaper-root") && p.r.width > u * 32);
  const hits: Hit[] = [];
  const used = new Map<HTMLElement, number>();
  // Keep every Web Animation on the same clock as the canvas, including after a dropped frame.
  const motions: {
    el: HTMLElement;
    at: number;
    duration: number;
    frames: Keyframe[];
    animation?: Animation;
  }[] = [];
  function move(el: HTMLElement, at: number, duration: number, frames: Keyframe[]) {
    if (!el.animate) return;
    motions.push({ el, at, duration, frames });
  }
  function advance(t: number) {
    for (const m of motions) {
      if (t < m.at || m.animation?.currentTime === m.duration * 1000) continue;
      if (!m.animation) {
        m.animation = m.el.animate(m.frames, { duration: m.duration * 1000, fill: "forwards" });
        m.animation.pause();
      }
      m.animation.currentTime = Math.min(t - m.at, m.duration) * 1000;
    }
  }
  function clear() {
    for (const m of motions) m.animation?.cancel();
  }

  // A small prop tumbles end over end. Heavy panels tip, hit the ground and settle crooked.
  function toss({ el, r }: Prop, at: number, direction: number, slide = 0, windup = 0) {
    used.set(el, at);
    const heavy = r.width > w * 0.22 || r.height > h * 0.12;
    const distance = direction * w * (heavy ? 0.12 : 0.24) * (0.7 + noise(r.top) * 0.6);
    const floor = h * (heavy ? 0.92 : 0.86) - center(r).y;
    const spin = direction * (heavy ? 18 : 360);
    const flight = heavy ? 1.2 : 0.94;
    const start = windup / (flight + windup);
    const key = (f: number, dx: number, dy: number, angle: number, opacity = 1) =>
      frame(start + (1 - start) * f, slide + distance * dx, dy, angle * spin, opacity);
    move(el, at, flight + windup, [
      ...(windup ? [frame(0, 0, 0, 0)] : []),
      key(0, 0, 0, 0),
      key(0.17, 0.25, -h * 0.08, 0.15),
      key(0.32, 0.46, 0, 0.41),
      key(0.58, 0.72, floor, 0.84),
      key(0.72, 0.86, floor - h * 0.105, 1.1),
      key(0.88, 0.96, floor, 1.02),
      key(0.94, 0.98, floor - h * 0.022, 0.98),
      key(1, 1, floor, 1.07, heavy ? 0.86 : 0.68),
    ]);
  }

  function take(pool: Prop[], x: number, y: number) {
    const distance = ({ r }: Prop) => Math.hypot(center(r).x - w * x, center(r).y - h * y);
    return pool.filter((p) => !used.has(p.el)).sort((a, b) => distance(a) - distance(b))[0];
  }
  function strike(
    at: number,
    word: string,
    pool: Prop[],
    x: number,
    y: number,
    action: "kick" | "land" | "bump",
    scale: number,
  ): Beat {
    const prop =
      take(pool, x, y) ??
      take(
        tabs.filter((p) => p.r.top > u * 18 && p.r.bottom < h * 0.65),
        x,
        y,
      );
    const pt = prop ? center(prop.r) : { x: x * w, y: y * h };
    if (prop) {
      if (action === "land") pt.y = prop.r.top;
      if (action === "bump") pt.y = prop.r.bottom;
      toss(prop, at, action === "kick" ? -1 : pt.x > w / 2 ? 1 : -1);
      hits.push({ at, word, ...pt });
    }
    if (action === "kick")
      return { at, x: pt.x + 10 * scale * u, y: pt.y + 5 * scale * u, face: -1, kick: true, arc: h * 0.12 };
    return {
      at,
      x: pt.x,
      y: pt.y + (action === "bump" ? scale * u : 0),
      arc: action === "land" ? h * 0.16 : 0,
    };
  }

  const rail = strike(0.7, "POW!", tabs, 0.07, 0.56, "kick", 1.21);
  const spring = strike(
    1.78,
    "BOING!",
    controls.filter((p) => p.r.top > u * 31),
    0.34,
    0.44,
    "land",
    1.21,
  );
  const ceiling = strike(
    2.79,
    "OW!",
    controls.filter((p) => p.r.bottom < h * 0.4),
    0.65,
    0.04,
    "bump",
    24 * 1.21,
  );
  const left = strike(
    3.76,
    "POP!",
    controls.filter((p) => p.r.top > u * 16),
    0.32,
    0.35,
    "land",
    1,
  );
  const right = strike(
    4.52,
    "BOP!",
    controls.filter((p) => p.r.top > u * 16),
    0.82,
    0.32,
    "land",
    0.86,
  );
  const drone = strike(
    5.29,
    "ZAP!",
    controls.filter((p) => p.r.bottom < h * 0.6),
    0.96,
    0.11,
    "bump",
    sprites.bot.length * 1.05,
  );
  const bell = strike(
    9.63,
    "DING!",
    controls.filter((p) => p.el.closest("header")),
    0.88,
    0.05,
    "bump",
    sprites.bot.length * 1.05,
  );
  const wall = strike(7.44, "WHAM!", tabs, 0.06, 0.36, "kick", 1.21);
  const ricochet = strike(10.18, "PING!", tabs, 0.05, 0.67, "land", 1);
  const lastKick = strike(10.98, "POW!", tabs, 0.06, 0.46, "kick", 1.21);

  // Fern's nose pushes one card until its far edge meets the next card.
  // A single-column layout gets a solo shove instead of an imaginary second collision.
  const push = 8.24,
    clack = 8.82;
  const card =
    take(cards, 0.28, 0.31) ??
    take(
      panels.filter((p) => p.r.left > 0),
      0.28,
      0.31,
    );
  const second =
    card &&
    take(
      cards.filter(
        ({ r }) =>
          r.left >= card.r.right && Math.min(r.bottom, card.r.bottom) - Math.max(r.top, card.r.top) > 10,
      ),
      0.73,
      0.31,
    );
  const slide = card && second ? second.r.left - card.r.right : w * 0.08;
  const edge = card?.r.left ?? w * 0.32;
  const contactY = card ? center(card.r).y : h * 0.43;
  // In a collapsed rail there is less room to wind up beside a card.
  const pushScale = Math.min(1.19, edge / (u * 29));
  const nose = { x: edge - 14 * u * pushScale, y: contactY + 13 * u * pushScale };
  if (card) toss(card, push, second ? -1 : 1, slide, clack - push);
  if (card) hits.push({ at: push, x: edge, y: contactY, word: "PUSH!" });
  if (second && card) {
    toss(second, clack, 1);
    hits.push({
      at: clack,
      word: "CLANG!",
      x: second.r.left,
      y: (Math.max(card.r.top, second.r.top) + Math.min(card.r.bottom, second.r.bottom)) / 2,
    });
  }

  const crash = { at: bonk, x: w * 0.57, y: h * 0.71 };
  const foot = { at: stomp, x: w * 0.21, y: h * 0.8 };
  const speed = Math.hypot(w, h) / 1.35;
  const arrival = (p: Point) => stomp + Math.hypot(p.x - foot.x, p.y - foot.y) / speed;
  hits.push({ ...crash, word: "BONK!" }, { ...foot, word: "BOOM!" });
  const debris: (Point & { at: number })[] = [];
  const remainder = [...tabs, ...panels, ...controls].filter(
    (p) => !used.has(p.el) && ![...used.keys()].some((el) => el.contains(p.el)),
  );
  for (const p of remainder
    .filter((p) => !remainder.some((q) => p !== q && q.el.contains(p.el)))
    .slice(0, 36)) {
    const point = center(p.r),
      at = arrival(point);
    toss(p, at, point.x < foot.x ? -1 : 1);
    debris.push({ at, ...point });
  }
  for (const el of [nav, document.querySelector("header")]) {
    if (!el) continue;
    const isNav = el === nav;
    // Break the frame away only after its last control has been hit.
    const at = Math.max(
      arrival(center(el.getBoundingClientRect())),
      ...[...used].filter(([item]) => el.contains(item)).map(([, time]) => time),
    );
    move(el, at, 1.12, [
      frame(0, 0, 0, 0),
      frame(0.19, 0, -u * 5, isNav ? -6 : 3),
      frame(0.72, isNav ? -w * 0.06 : 0, h * 0.88, isNav ? -24 : 9),
      frame(0.84, 0, h * 0.72, isNav ? -18 : 5),
      frame(1, 0, h * 0.9, isNav ? -26 : 7, 0.76),
    ]);
  }

  const icons = tabs.map(({ el, r }) => {
    const svg = el.querySelector("svg");
    const path = svg?.querySelector("path")?.getAttribute("d");
    return {
      ...center(svg?.getBoundingClientRect() ?? r),
      path: path ? new Path2D(path) : null,
      at: used.get(el) ?? arrival(center(r)),
    };
  });

  // Both hatchlings commit to the same lane, then recoil in opposite directions.
  const run = (at: number, x: number, y = 0.8, lift?: number, turn?: number): Beat => ({
    at,
    x: x * w,
    y: y * h,
    arc: lift === undefined ? undefined : lift * h,
    turn,
  });
  function chick(side: number, scale: number): Beat[] {
    const impact = { at: bonk, x: crash.x + side * 8 * u * scale, y: crash.y + 9 * u * scale, face: -side };
    const dazed = run(6.59, 0.57 + side * 0.13, 0.8, 0.11, side);
    return [
      side < 0 ? run(3, -0.08) : run(3.45, 1.08),
      side < 0 ? left : right,
      run(5.03, 0.57 + side * 0.28, impact.y / h, 0.035),
      impact,
      dazed,
      { ...dazed, at: 7.36, face: -side },
      run(8.15, 0.57 - side * 0.23, side < 0 ? 0.73 : 0.8, side < 0 ? 0.15 : 0),
      run(9.1, side < 0 ? 0.91 : 0.27),
      side < 0 ? run(10.18, 0.58, 0.62, 0.09) : ricochet,
      run(11.3, side < 0 ? 0.8 : 0.4, 0.8, 0.11),
      run(12.22, side < 0 ? 0.77 : 0.91, 0.8, side < 0 ? 0 : 0.21),
    ];
  }
  const cast: {
    kind: Actor;
    scale: number;
    offset: number;
    dir: number;
    route: Beat[];
    wait: number;
    end: number;
  }[] = [
    {
      kind: "rex",
      scale: 1.1,
      offset: -54,
      dir: 1,
      wait: 0.2,
      end: 0.175,
      route: [
        run(10.44, -0.31),
        run(11.86, 0.17),
        run(12.27, 0.17),
        { ...foot, arc: h * 0.24 },
        run(13.48, 0.21, 0.8, 0.045),
      ],
    },
    {
      kind: "bot",
      scale: 1.05,
      offset: 51,
      dir: -1,
      wait: 0.7,
      end: 0.85,
      route: [
        run(4.54, 1.1, 0.31),
        drone,
        run(6, 0.7, 0.4, 0.02, 1),
        run(7.37, 0.42, 0.28),
        run(8.65, 0.54, 0.48),
        bell,
        run(11.34, 0.67, 0.42, 0.04, -1),
        run(12.55, 0.74, 0.32),
      ],
    },
    { kind: "hatch", scale: 1, offset: 40, dir: -1, wait: 0.32, end: 0.72, route: chick(-1, 1) },
    { kind: "hatch", scale: 0.86, offset: 61, dir: -1, wait: 0.58, end: 0.93, route: chick(1, 0.86) },
    {
      kind: "fox",
      scale: 1.21,
      offset: -15,
      dir: 1,
      wait: 0.08,
      end: 0.39,
      route: [
        { at: 0, x: center(launcher).x, y: launcher.bottom },
        rail,
        spring,
        ceiling,
        run(3.57, 0.79),
        run(4.45, 0.86, 0.8, 0.06),
        run(5.32, 0.54, 0.56, 0.11),
        run(6.14, 0.32, 0.74, 0.04),
        wall,
        run(8.1, 0.34, 0.81, 0.08),
        run(9.15, 0.6, 0.78, 0.14, 1),
        run(10, 0.35),
        lastKick,
        run(11.86, 0.45, 0.8, 0.13),
      ],
    },
    {
      kind: "fern",
      scale: 1.19,
      offset: 17,
      dir: -1,
      wait: 0.48,
      end: 0.54,
      route: [
        run(5.94, -0.17),
        run(6.86, 0.2, 0.77, 0.14),
        run(7.55, 0.14, 0.67),
        { ...nose, at: push, arc: 0, face: 1 },
        { ...nose, at: clack, x: nose.x + slide, arc: 0, face: 1 },
        run(9.61, 0.37, 0.66, 0.12),
        run(10.87, 0.81),
        run(12.4, 0.61, 0.8, 0.06),
      ],
    },
  ];
  for (const member of cast) {
    const { route, kind, end, wait, offset, dir } = member;
    const rest = { x: end * w, y: h * 0.8 - (kind === "bot" ? 20 * u : 0) };
    const before = route[route.length - 1];
    if (kind !== "rex") {
      const lift = arrival(before);
      route.push(
        { ...before, at: lift, face: -1 },
        { ...rest, at: lift + 0.74, arc: h * (kind === "bot" ? 0.16 : 0.27), turn: kind === "fox" ? 1 : 0 },
      );
    }
    route.push(
      { ...rest, at: 15, face: dir },
      { ...rest, at: 15.84 + wait, face: dir },
      { at: gathered, x: w / 2 + offset * u, y: rest.y, arc: h * (kind === "rex" ? 0.06 : 0.11), face: dir },
    );
  }
  const fernScale = (t: number) =>
    between(1.19, pushScale, clamp(Math.min((t - 7.55) / (push - 7.55), (9.61 - t) / (9.61 - clack))));
  return {
    cast,
    hits,
    icons,
    foot,
    speed,
    debris,
    advance,
    clear,
    initialScale: launcher.width / 24,
    fernScale,
  };
}
