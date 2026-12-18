import { expect, it } from "vitest";
import { aim } from "./game";

const fox = { x: 100, y: 100 };
const button = { left: 110, top: 90, width: 30, height: 20 };
it("only reaches objects inside the circular hammer range", () => {
  expect(aim([{ ...button, left: 152 }], fox, 1, 2)).toBeDefined();
  expect(aim([{ ...button, left: 151, top: 151 }], fox, 1, 2)).toBeUndefined();
  expect(aim([], fox, 1, 2)).toBeUndefined();
});
it("aims for the button before the larger surrounding panel", () => {
  const panel = { left: 0, top: 0, width: 500, height: 400 };
  expect(aim([panel, button], fox, 1, 3)).toBe(button);
  expect(aim([panel], fox, 1, 3)).toBe(panel);
});
it("breaks equal distance ties in the walking direction", () => {
  const behind = { ...button, left: 60 };
  expect(aim([behind, button], fox, 1, 3)).toBe(button);
  expect(aim([button, behind], fox, -1, 3)).toBe(behind);
});
