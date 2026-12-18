import { expect, it } from "vitest";
import { burrowPosition } from "./burrow";
import { actionDuration } from "./chat-actions";

it.each([
  [1360, 880, 95, 178, 293],
  [1360, 880, 1110, 710, 1340],
  [412, 860, 55, 694, 393],
  [320, 568, 44, 248, 312],
  [600, 390, 46, 162, 239],
])("keeps the burrow in view and distant from the row on %i × %i", (width, height, left, top, right) => {
  const bottom = top + 72;
  const home = burrowPosition({ left, top, right, bottom }, width, height);
  expect(home).toBeDefined();
  const { x, y } = home!;
  expect(x - 63).toBeGreaterThanOrEqual(0);
  expect(x + 72).toBeLessThanOrEqual(width);
  expect(y - 90).toBeGreaterThanOrEqual(0);
  expect(y + 16).toBeLessThanOrEqual(height);
  expect(
    Math.hypot(Math.max(0, left - x, x - right), Math.max(0, top - y, y - bottom)),
  ).toBeGreaterThanOrEqual(165);
});

it("skips the animation when a separate burrow cannot fit", () => {
  expect(burrowPosition({ left: 10, top: 65, right: 290, bottom: 150 }, 300, 220)).toBeUndefined();
});

it("leaves time for both walks within the shared animation budget", () => {
  expect(actionDuration).toBeGreaterThanOrEqual(4);
  expect(actionDuration).toBeLessThanOrEqual(6);
});
