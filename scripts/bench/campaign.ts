import { mulberry32 } from "../../src/lib/bench/random";
import type { RunKind } from "../../src/lib/results/schema";
import type { BrowserName } from "./types";

export type Slot = { browser: BrowserName; repeat: number };

export type ManifestSlot = Slot & {
  status: "pending" | "done" | "failed";
  runId?: string;
  error?: string;
};

export type Manifest = {
  campaignId: string;
  seed: number;
  startedAt: string;
  kind: RunKind;
  config: Record<string, unknown>;
  slots: ManifestSlot[];
};

/** Every (browser, repeat) pair, shuffled with mulberry32(seed) via Fisher–Yates. */
export function planCampaign(browsers: BrowserName[], repeats: number, seed: number): Slot[] {
  if (repeats < 1) throw new Error("repeats must be >= 1");
  const slots: Slot[] = [];
  for (const browser of browsers) {
    for (let repeat = 1; repeat <= repeats; repeat++) {
      slots.push({ browser, repeat });
    }
  }
  const rand = mulberry32(seed);
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = slots[i]!;
    slots[i] = slots[j]!;
    slots[j] = tmp;
  }
  return slots;
}

export function createManifest(input: {
  campaignId: string;
  seed: number;
  kind: RunKind;
  config: Record<string, unknown>;
  slots: Slot[];
  startedAt?: string;
}): Manifest {
  return {
    campaignId: input.campaignId,
    seed: input.seed,
    startedAt: input.startedAt ?? new Date().toISOString(),
    kind: input.kind,
    config: input.config,
    slots: input.slots.map((s) => ({ ...s, status: "pending" as const })),
  };
}
