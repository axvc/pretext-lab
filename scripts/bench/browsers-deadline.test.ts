import { describe, expect, it, vi } from "vitest";
import { withDeadline } from "./deadline";

describe("withDeadline", () => {
  it("resolves when the promise finishes in time", async () => {
    const onTimeout = vi.fn(async () => undefined);
    await expect(withDeadline(Promise.resolve(42), 1_000, onTimeout)).resolves.toBe(42);
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it("rejects and calls onTimeout when the deadline is exceeded", async () => {
    const onTimeout = vi.fn(async () => undefined);
    const slow = new Promise<number>((resolve) => setTimeout(() => resolve(1), 500));
    await expect(withDeadline(slow, 50, onTimeout)).rejects.toThrow(/deadline exceeded/);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });
});
