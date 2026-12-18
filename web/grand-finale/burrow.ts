import { clamp, wave, type Brush } from "./art";
import { ink } from "./sprites";

// Coordinates refer to the threshold. Keep the grass, flowers and carried tools on screen.
export function burrowPosition(
  row: Pick<DOMRect, "left" | "top" | "right" | "bottom">,
  width: number,
  height: number,
) {
  if (width < 170 || height < 150) return;
  const x = Math.round(
    row.left > width / 2 ? Math.max(80, width * 0.16) : Math.min(width - 80, width * 0.84),
  );
  const above = row.top > height - row.bottom;
  let y = Math.round(above ? Math.max(108, height * 0.19) : Math.min(height - 36, height * 0.84));
  const dx = Math.max(0, row.left - x, x - row.right);
  const distance = () => Math.hypot(dx, Math.max(0, row.top - y, y - row.bottom));
  // Short screens can need the extra room at the very top or bottom.
  if (distance() < 180) y = row.top - 94 > height - 24 - row.bottom ? 94 : height - 24;
  if (distance() < 165) return;
  return { x, y };
}

export function burrow(c: Brush, x: number, y: number, open: number) {
  if (open <= 0) return;
  c.save();
  c.translate(x, y);
  c.scale(3, 3 * clamp(open * 1.6) + 0.26 * wave(open));
  const box = (color: string, left: number, top: number, w: number, h: number) => {
    c.fillStyle = color;
    c.fillRect(left, top, w, h);
  };
  // Stepped banks, grass and a warm earth rim around the tunnel.
  function mound(color: string, inset: number, top: number) {
    const widths = [18, 18, 17, 16, 14, 11];
    widths.forEach((half, i) => box(color, inset - half, top - i * 3, (half - inset) * 2, 4 + i * 3 - top));
  }
  box("#19153436", -20, 3, 41, 2);
  mound(ink, 0, -4);
  mound("#346839", 1, -3);
  mound("#76bf39", 1, -2);
  mound("#bbeb55", 2, -2);
  mound("#5fa53e", 2, 0);
  mound("#8a432a", 3, 1);
  mound("#da7834", 4, 1);
  mound("#ffbc64", 5, 2);
  for (const side of [-1, 1]) {
    c.save();
    c.scale(side, 1);
    box(ink, 16, -2, 3, 6);
    box("#ffefae", 17, -2, 1, 5);
    box(ink, 14, -5, 7, 4);
    box(ink, 15, -6, 5, 2);
    box("#ec4041", 15, -4, 5, 2);
    box("#ff6862", 16, -5, 3, 1);
    box("#fff6d6", 16, -4, 1, 1);
    box("#fff6d6", 18, -3, 1, 1);
    box("#346839", 11, -11, 2, 2);
    box("#5fa53e", 12, -12, 1, 2);
    box("#346839", 7, -20, 1, 3);
    box("#346839", 5, -22, 5, 3);
    box("#346839", 6, -23, 3, 5);
    box("#fff6d6", 6, -21, 3, 1);
    box("#fff6d6", 7, -22, 1, 3);
    box("#ff981e", 7, -21, 1, 1);
    box(ink, 12, 2, 4, 2);
    box("#6fa936", 13, 2, 2, 1);
    c.restore();
  }
  // A wooden paw-print sign and a tuft of grass.
  box(ink, 17, -13, 3, 7);
  box("#bd612a", 18, -12, 1, 6);
  box(ink, 13, -19, 11, 9);
  box("#ffcf88", 14, -18, 9, 7);
  box("#d88439", 14, -12, 9, 1);
  for (const toe of [16, 18, 20]) box("#622c2c", toe, -17, 1, 2);
  box("#622c2c", 17, -14, 3, 2);
  box("#346839", -3, -21, 5, 3);
  box("#5fa53e", -4, -22, 2, 2);
  box("#5fa53e", 0, -23, 2, 4);
  box("#bbeb55", 2, -22, 1, 2);
  c.save();
  c.scale(clamp((open - 0.2) / 0.8), clamp((open - 0.2) / 0.8));
  mound("#622c2c", 6, 2);
  mound(ink, 7, 3);
  box("#322044", -9, 0, 18, 3);
  box("#b45d31", -10, 2, 20, 2);
  box("#ffe19a", -6, 2, 12, 1);
  c.restore();
  c.restore();
}
