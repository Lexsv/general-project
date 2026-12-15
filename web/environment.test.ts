import { expect, test } from "vitest";
import { buildEnvironmentLabel } from "./workspace-navigation";

test("runtime identity must agree with the UI server", () => {
  expect(buildEnvironmentLabel("STAGE", "STAGE")).toBe("STAGE");
  expect(buildEnvironmentLabel("PROD", "PROD")).toBe("PROD");
  expect(buildEnvironmentLabel("PROD", "STAGE")).toContain("Mismatch");
  expect(buildEnvironmentLabel("STAGE")).toBe("unavailable");
  expect(buildEnvironmentLabel(null, "PROD")).toContain("Mismatch");
});
