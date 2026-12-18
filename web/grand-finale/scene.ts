import { clamp, label, night, noise, star, wave, type Brush } from "./art";
import { ink, pixels, sprites, type Actor } from "./sprites";
import { bonk, choreography, gathered, pose, stomp, victory } from "./choreography";

export const duration = 25;
const mix = (a: number, b: number, f: number) => a + (b - a) * clamp(f);
const jump = (f: number) => 4 * clamp(f) * (1 - clamp(f));
const colors = ["#fff694", "#54ffe4", "#ff6294", "#f8a3ff", "#ff9f35", "#ffffff"];

export function actor(
  c: Brush,
  kind: Actor,
  x: number,
  feet: number,
  p: number,
  face: number,
  lean: number,
  step: number,
  kick = false,
) {
  const h = sprites[kind].length;
  const mid = { fox: 13, fern: 15, rex: 21, hatch: 9, bot: 8 }[kind];
  c.save();
  c.translate(Math.round(x), Math.round(feet));
  c.translate(0, (-p * h) / 2);
  c.rotate(lean);
  c.translate(0, (p * h) / 2);
  c.scale(p * face, p);
  c.translate(-mid, -h);
  pixels(kind, (color, i, j, n) => {
    const leg = j >= h - 2,
      front = i >= mid;
    c.fillStyle = color;
    const dx = leg ? (front ? 1 : -1) * step : 0;
    if (kick && leg && front) {
      c.fillRect(i + 5, j - 4, n + 0.04, 1.04);
    } else c.fillRect(i + dx, j - (leg && dx < 0 ? 1 : 0), n + 0.04, 1.04);
  });
  if (kick) {
    c.fillStyle = ink;
    c.fillRect(mid + 1, h - 5, 7, 3);
    c.fillStyle = "#4254ae";
    c.fillRect(mid + 1, h - 4, 6, 2);
  }
  c.restore();
}

function speech(c: Brush, text: string, x: number, y: number, u: number) {
  const p = u * 0.7,
    w = (text.length * 6 + 3) * p;
  c.save();
  c.translate(x, y);
  c.fillStyle = ink;
  c.fillRect(-w / 2, -8 * p, w, 15 * p);
  c.fillRect(-w / 2 - p, -7 * p, w + 2 * p, 13 * p);
  c.fillRect(-2 * p, 6 * p, 5 * p, 3 * p);
  c.fillRect(-p, 9 * p, 2 * p, 2 * p);
  c.fillStyle = "#fffbd8";
  c.fillRect(-w / 2, -7 * p, w, 12 * p);
  c.fillRect(-p, 5 * p, 3 * p, 3 * p);
  label(c, text, 0, -p, p, "plain", ink);
  c.restore();
}

function spark(c: Brush, x: number, y: number, r: number, color: string) {
  c.fillStyle = color;
  c.fillRect(x - r, y - r * 0.2, 2 * r, 0.4 * r);
  c.fillRect(x - r * 0.2, y - r, 0.4 * r, 2 * r);
}

export function burst(c: Brush, x: number, y: number, u: number, f: number, firework = false) {
  if (f < 0 || f >= 1) return;
  c.save();
  c.globalAlpha = 1 - f * f;
  const count = firework ? 38 : 20;
  for (let i = 0; i < count; i++) {
    const a = (i * 2 * Math.PI) / count,
      d = (1 - (1 - f) ** 3) * u * (firework ? 21 : 15) * (0.54 + noise(i) * 0.7);
    const px = x + Math.cos(a) * d,
      py = y + Math.sin(a) * d + f * f * u * (firework ? 9 : 16);
    const r = u * (firework ? 0.82 : 1.45);
    c.fillStyle = firework
      ? colors[(Math.floor(x) + (i % 2)) % colors.length]
      : i % 2
        ? "#ffca28"
        : "#fff9db";
    c.fillRect(px - r / 2, py - r / 2, r, r);
    if (firework) {
      c.fillRect(px - Math.cos(a) * u * 1.8, py - Math.sin(a) * u * 1.8, r * 0.6, r * 0.6);
      if (i % 4 === 0) spark(c, px, py, u, "#fff");
    }
  }
  c.restore();
}

function party(c: Brush, w: number, h: number, t: number, u: number) {
  for (let i = 0; i < 114; i++) {
    const f = (noise(i + 33) + t * (0.19 + noise(i) * 0.27)) % 1;
    const x = noise(2 * i + 381) * w + wave(f * 4 + i * 0.17) * u * 5,
      y = f * h;
    c.save();
    c.translate(x, y);
    c.rotate(i + t * 3);
    c.fillStyle = colors[i % colors.length];
    c.fillRect(-u * 0.45, -u, u * 0.9, u * 1.8);
    c.restore();
  }
  for (let i = 0; i < 12; i++) {
    const f = (noise(i) + t * 0.24) % 1;
    const x = w * (i % 2 ? 1 - noise(i + 36) * 0.15 : noise(i + 43) * 0.15),
      y = h * f;
    c.save();
    c.translate(x, y);
    c.scale(u * (0.25 + 0.75 * Math.abs(wave(t * 2 + i * 0.12))), u);
    c.fillStyle = ink;
    c.fillRect(-2.5, -3, 5, 6);
    c.fillStyle = "#ff9c16";
    c.fillRect(-2, -2.4, 4, 4.8);
    c.fillStyle = "#ffed3e";
    c.fillRect(-1.5, -2.6, 3, 4.5);
    c.fillStyle = "#fff";
    c.fillRect(-1, -2, 1, 2.8);
    c.restore();
  }
}

function banner(c: Brush, w: number, h: number, t: number, u: number) {
  const x = w / 2;
  const a = clamp((t - victory) / 0.53);
  const s = Math.min(w / 60, h / 35.5);
  const y = h * (w < h * 0.95 ? 0.32 : 0.25);
  c.save();
  c.translate(x, y);
  const zoom = 1 - (1 - a) ** 3 + wave(a) * 0.08;
  if (zoom > 0) {
    c.scale(zoom * Math.min(1.09, w / (s * 57)), zoom);
    label(c, "WE DID IT!", 0, 0, s, "gold");
    for (let i = -1; i <= 1; i++) {
      const pop = clamp((t - victory - 0.17 - Math.abs(i) * 0.19) * 4);
      if (pop)
        star(
          c,
          i * s * 4.15,
          -s * (i === 0 ? 6.53 : 6.06) + wave(t * 1.6 + i * 0.33) * u * 0.42,
          s * (i === 0 ? 0.34 : 0.26) * pop,
        );
    }
  }
  c.restore();
  const line = clamp((t - victory - 0.55) * 3);
  if (!line) return;
  const lines =
    w < h * 0.95
      ? ["35 DAYS. ONE JOURNEY.", "CHALLENGE COMPLETE."]
      : ["35 DAYS. ONE JOURNEY. CHALLENGE COMPLETE."];
  const p = Math.min(w / (lines.length === 1 ? 272 : 151), h / 191);
  const cy = y + s * 6.14 + p * (lines.length === 1 ? 6 : 17) + u * (1 - line) * 3;
  c.save();
  c.globalAlpha = line;
  const rw = (lines.length === 1 ? 121 : 66) * p,
    rh = (lines.length === 1 ? 8 : 14) * p;
  for (const [extra, color] of [
    [2, ink],
    [1, "#fba24a"],
    [0, "#261a50"],
  ] as const) {
    const dx = rw + p * extra,
      dy = rh + p * extra;
    c.fillStyle = color;
    c.fillRect(x - dx, cy - dy + p * 2, 2 * dx, 2 * dy - 4 * p);
    c.fillRect(x - dx + p * 2, cy - dy, 2 * dx - 4 * p, 2 * dy);
  }
  lines.forEach((text, i) => label(c, text, x, cy + (i - (lines.length - 1) * 0.5) * p * 11, p));
  c.restore();
}

export function startScene(
  canvas: HTMLCanvasElement,
  launch: HTMLElement,
  reduced: boolean,
  play: (sound: string) => void,
  winner?: { x: number; y: number },
) {
  const c = canvas.getContext("2d")!;
  let w = canvas.clientWidth,
    h = canvas.clientHeight;
  let ui: ReturnType<typeof choreography>;
  let sky: HTMLCanvasElement;
  function size() {
    w = canvas.clientWidth;
    h = canvas.clientHeight;
    const resolution = Math.min(window.devicePixelRatio || 1, 2, 2200 / Math.max(w, h));
    canvas.width = Math.round(w * resolution);
    canvas.height = Math.round(h * resolution);
    c.setTransform(resolution, 0, 0, resolution, 0, 0);
    c.imageSmoothingEnabled = false;
    sky = night(w, h);
    ui?.clear();
    ui = choreography(launch, w, h, Math.min(w / 162, h / 149));
    // After PLAY, jump straight to the gathering. The fox starts where the last strike landed.
    if (winner)
      for (const member of ui.cast) {
        const end = member.route[member.route.length - 1];
        const start =
          member.kind === "fox"
            ? { x: w * winner.x, y: h * winner.y }
            : { x: member.dir === 1 ? -w * 0.25 : w * 1.25, y: end.y };
        member.route = [{ at: 16, ...start }, { at: 16 + member.wait, ...start, face: member.dir }, end];
      }
  }
  size();
  const start = performance.now();
  let frame = 0,
    last = -1;
  function draw(now: number) {
    // Chrome can timestamp the first frame before the click handler finished.
    const t = reduced ? duration : (winner ? 16 : 0) + Math.max(0, (now - start) / 1000);
    const crossed = (at: number) => !reduced && last < at && t >= at && t - at < 0.3;
    if (t > duration && t - last < 1 / 24) {
      frame = requestAnimationFrame(draw);
      return;
    }
    const u = Math.min(w / 162, h / 149);
    const floor = h * 0.8;
    const centerX = w / 2;
    const { hits, foot, speed } = ui;
    c.clearRect(0, 0, w, h);
    c.save();
    if (last < gathered && t >= gathered) ui.clear();
    if (t < gathered) {
      if (!winner) ui.advance(t);
      if ([0, 1.24, 3, 4.04, 5.94, 7.55, 12.27, 16.2].some(crossed)) play("jump");
      for (const hit of hits) if (crossed(hit.at)) play(hit.at === stomp ? "crash" : "hit");
      if (crossed(bonk + 0.44) || crossed(15.21)) play("look");
      const shake = hits.reduce(
        (n, s) =>
          n +
          (t >= s.at
            ? clamp(1 - (t - s.at) * (s.at === stomp ? 1.4 : 4)) * (s.at === stomp ? 2.2 : 0.48)
            : 0),
        0,
      );
      c.translate(wave(t * 49) * shake * u, wave(t * 38) * shake * u);
      c.fillStyle = `rgba(23,12,63,${0.06 + 0.48 * clamp(t / 15)})`;
      c.fillRect(-30, -30, w + 60, h + 60);
      const shock = t - stomp;
      if (shock > 0 && shock < 1.35) {
        c.save();
        c.globalAlpha = 0.9 * (1 - shock / 1.35);
        c.strokeStyle = "#fff4c9";
        c.lineWidth = 2 * u;
        c.beginPath();
        c.arc(foot.x, foot.y, shock * speed, 0, 2 * Math.PI);
        c.stroke();
        c.restore();
      }
      for (const s of ui.debris) burst(c, s.x, s.y, u * 0.69, (t - s.at) / 0.6);
      const dust = shock / 0.88;
      if (dust > 0 && dust < 1) {
        c.save();
        c.globalAlpha = 1 - dust;
        for (let i = 0; i < 22; i++) {
          const x = foot.x + (noise(i) - 0.5) * u * (32 + 95 * dust),
            y = foot.y - noise(i + 25) * dust * 15 * u;
          const p = (0.3 + dust) * u * (1 + noise(i));
          c.fillStyle = "#ded7fb";
          c.fillRect(x - p * 2, y - p, p * 5, p * 2);
          c.fillStyle = "#fff8e4";
          c.fillRect(x - p, y - 2 * p, p * 3, p * 2);
        }
        c.restore();
      }
      for (const icon of ui.icons) {
        const f = (t - icon.at) / 1.35;
        if (!icon.path || f < 0 || f > 1) continue;
        c.save();
        c.translate(
          icon.x + w * (0.43 + noise(icon.y) * 0.5) * f,
          icon.y - h * 0.36 * jump(f) + h * 0.96 * f * f,
        );
        c.rotate(f * 8);
        c.scale(u / 3, u / 3);
        c.translate(-12, -12);
        c.fillStyle = "#fffbdc";
        c.fillRect(-5, -5, 34, 34);
        c.strokeStyle = ink;
        c.lineWidth = 2;
        c.strokeRect(-5, -5, 34, 34);
        c.fillStyle = "#533a9b";
        c.fill(icon.path);
        c.restore();
      }
    }
    if (t > 16) {
      c.save();
      c.globalAlpha = clamp((t - 16) / 2);
      c.drawImage(sky, 0, 0, w, h);
      c.restore();
      for (let i = 1; i <= 30; i++)
        spark(
          c,
          w * noise(i + 15),
          noise(i + 60) * h * 0.56,
          u * (0.65 + 0.46 * wave(t + i * 0.46)),
          "#fff4c9",
        );
    }
    const partyTime = Math.max(0, t - 19.6);
    if (t >= victory) {
      if (crossed(victory)) play("victory");
      for (let i = 0; i < 6; i++) {
        const f = (t - victory - i * 0.36) % 2.75;
        if (f >= 0)
          burst(
            c,
            w * (i % 2 ? 0.88 : 0.12) + u * wave(i * 0.8) * 10,
            h * (0.12 + noise(i + 41) * 0.44),
            u * 1.3,
            f / 1.22,
            true,
          );
        if (t > victory + 0.5 && crossed(victory + i * 0.36)) play("pop");
      }
      party(c, w, h, t - victory, u);
      banner(c, w, h, t, u);
    }
    const dance = (i: number) => (partyTime > 0 ? Math.max(0, wave(partyTime * 3 + i * 0.31)) : 0);
    const feet = (i: number) => floor - dance(i) * 4 * u;
    const stride = Math.round(wave(t * 8));
    const five = jump((t - (victory - 1.36)) / 0.93);
    for (const [i, member] of ui.cast.entries()) {
      const { kind, scale, route, dir } = member;
      const p =
        kind === "fern"
          ? ui.fernScale(t) * u
          : kind === "fox"
            ? mix(ui.initialScale, u * scale, t / 0.48)
            : kind === "rex"
              ? mix(u * 1.98, u * scale, (t - 16) / 2)
              : u * scale;
      const pos = pose(route, t, u, p * sprites[kind].length);
      if (!pos) continue;
      let { x, y, lean, step, face } = pos;
      if (t >= 15 && t < route[route.length - 2].at) {
        const look = t - 15 - member.wait * 0.33;
        face = look > 0.17 && look < 0.61 ? -dir : dir;
        lean = wave(look * 3) * 0.07;
      }
      if (kind === "rex" && t < 15) {
        if (t > 11.86 && t < 12.27) lean = -0.24 * jump((t - 11.86) / 0.41);
        if (t > stomp) lean += wave((t - stomp) * 4) * 0.22 * clamp(1 - (t - stomp));
      }
      if (t >= gathered) {
        face = dir;
        y = feet(i) - (kind === "bot" ? u * (20 + wave(t * 2) * 2) : 0);
        lean = partyTime ? wave(t * 4 + i) * 0.115 : 0;
        step = partyTime ? stride : 0;
        if (kind === "fox") {
          x -= five * u;
          y -= five * 3 * u;
          lean -= five * 0.035;
        }
        if (kind === "fern") x += five * u;
      }
      if (t > 15.9) {
        c.fillStyle = "#471a52a0";
        c.fillRect(x - 8 * p, floor - u * 0.32, 16 * p, u * 0.67);
      }
      actor(c, kind, x, y, p, face, lean, step, pos.kick);
      if (kind === "hatch" && t > bonk + 0.46 && t < 7.47) {
        for (let j = 0; j < 3; j++) {
          const a = (t - bonk) * 9 + (j * 2 * Math.PI) / 3;
          star(c, x + Math.cos(a) * 9 * u, y - 19 * p + Math.sin(a) * 2 * u, u * 0.23);
        }
      }
      if (kind === "rex" && t > 11.77 && t < 12.49)
        speech(c, "TIPTOE...", Math.max(x, 23 * u), y - 37 * p, u);
      if (kind === "rex" && t > 15.1 && t < 16.22) speech(c, "OOPS!", x, y - 37 * p, u);
    }
    if (t >= gathered && t < victory - 0.2) {
      if (crossed(18.03)) play("look");
      if (crossed(19.05)) play("heart");
      if (t < 18.68) {
        speech(c, "35?!", centerX - 17 * u, floor - 41 * u, u);
        if (t > 18.17) speech(c, "SHIP IT!", centerX + 22 * u, floor - 37 * u, u);
      }
      if (five > 0.12) {
        for (const side of [-1, 1]) {
          c.save();
          c.translate(centerX + side * 10 * u, floor - (9 + five * 3) * u);
          c.scale(-side * u, u);
          c.rotate(-0.51 * five);
          c.fillStyle = ink;
          c.fillRect(-1, -2, 11, 5);
          c.fillRect(8, -4, 5, 7);
          c.fillStyle = side < 0 ? "#ff9f22" : "#4af4dd";
          c.fillRect(0, -1, 9, 3);
          c.fillStyle = "#fff8cf";
          c.fillRect(9, -3, 3, 5);
          c.restore();
        }
      }
      if (t > 19.05) {
        burst(c, centerX, floor - 17 * u, u, (t - 19.05) * 2);
        const y = floor - u * (47 + (t - 19) * 12);
        ["0110110", "1111111", "1111111", "0111110", "0011100", "0001000"].forEach((row, j) =>
          [...row].forEach((b, i) => {
            if (b === "1") {
              c.fillStyle = i === 1 && j === 1 ? "white" : "#ff4973";
              c.fillRect(centerX + (i - 3.5) * u * 1.7, y + j * u * 1.7, u * 1.73, u * 1.73);
            }
          }),
        );
      }
    }
    for (const [i, s] of hits.entries()) {
      const f = (t - s.at) / 0.77;
      if (f < 0 || f > 1) continue;
      const x = Math.min(w - 24 * u, Math.max(u * 25, s.x + (s.at === stomp ? 26 * u : 0))),
        y = Math.max(u * 16, s.y - (s.at === bonk ? 27 : 17) * u);
      burst(c, s.x, s.y, u, f);
      c.save();
      c.globalAlpha = clamp((1 - f) * 4);
      c.translate(x, y - 7 * u * f);
      c.rotate(i % 2 ? 0.11 : -0.13);
      label(c, s.word, 0, 0, u * (1.17 + wave(f * 2) * 0.14), "comic", i % 2 ? "#fffaba" : "#ffdc41");
      c.restore();
    }
    c.restore();
    last = t;
    if (!reduced) frame = requestAnimationFrame(draw);
  }
  draw(start);
  const resize = () => {
    size();
    if (reduced) draw(start);
  };
  window.addEventListener("resize", resize);
  return () => {
    cancelAnimationFrame(frame);
    window.removeEventListener("resize", resize);
    ui.clear();
  };
}
