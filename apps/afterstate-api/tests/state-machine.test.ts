import { describe, expect, it } from "vitest";
import { assertTransition, canTransition } from "../src/domain/state-machine.js";

describe("operation state machine", () => {
  it("allows the documented happy path", () => {
    expect(canTransition("PROPOSED", "AUTHORIZED")).toBe(true);
    expect(canTransition("AUTHORIZED", "EXECUTING")).toBe(true);
    expect(canTransition("EXECUTING", "SUCCEEDED")).toBe(true);
    expect(canTransition("EXECUTING", "UNKNOWN")).toBe(true);
    expect(canTransition("UNKNOWN", "RECONCILING")).toBe(true);
  });

  it("never allows UNKNOWN to become FAILED or EXECUTING", () => {
    expect(canTransition("UNKNOWN", "FAILED")).toBe(false);
    expect(canTransition("UNKNOWN", "EXECUTING")).toBe(false);
    expect(() => assertTransition("UNKNOWN", "FAILED")).toThrow(/UNKNOWN must never automatically become FAILED/);
    expect(() => assertTransition("UNKNOWN", "EXECUTING")).toThrow(/UNKNOWN cannot be blindly retried/);
  });
});
