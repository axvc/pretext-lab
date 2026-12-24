import { z } from "astro/zod";
import { reportable } from "./policy";

/**
 * Store schema for committed run records (AXV-754).
 *
 * `RunRecord` wraps the browser-side `PageRunRecord` (src/lib/bench/record.ts) in `page`
 * and adds what a page cannot know: machine, OS, browser version, git and build facts,
 * run kind and status. There is no second cell schema. Objects are `looseObject` so a
 * later additive field (for example Exp 02 cell dimensions) does not invalidate old files.
 * A breaking change bumps `schemaVersion` and keeps a reader for the old version.
 *
 * Percentile storage (AXV-757): `summary.p95` / `summary.p99` are optional and must follow
 * `reportable()` — absent below policy n, and truncated cells keep p50 only. No published
 * runs existed when this landed, so schemaVersion stays 1.
 */

/** Single-text (Exp 01) plus bulk series (Exp 02). Keep in sync with StrategyName / BulkStrategyName. */
const STRATEGIES = ["dom", "canvas", "pretext", "dom-batched", "dom-thrashed"] as const;
const nonNeg = z.number().nonnegative();
const posInt = z.number().int().positive();
const isoDateTime = z.iso.datetime({ offset: true });

export const SummarySchema = z.object({
  p50: nonNeg,
  p95: nonNeg.optional(),
  p99: nonNeg.optional(),
  mean: nonNeg,
  stdDev: nonNeg,
  min: nonNeg,
  max: nonNeg,
  n: posInt,
});

/** AXV-629 cold/warm label. Optional so older records without it still parse. */
export const CacheStateSchema = z.enum(["cold", "warm"]);

export const PageCellSchema = z
  .looseObject({
    key: z.string().min(1),
    strategy: z.enum(STRATEGIES),
    input: z.looseObject({ fixtureId: z.string().min(1) }),
    scenario: z.enum(["single", "first-render", "re-layout"]),
    setupMs: nonNeg.nullable(),
    batchSize: posInt,
    samples: z.array(nonNeg),
    nSamples: z.number().int().nonnegative(),
    truncated: z.boolean(),
    /** AXV-764: which cell limit stopped sampling. Absent on older records. */
    stopReason: z.enum(["timed-budget", "wall-cap"]).optional(),
    /**
     * AXV-629: cold vs warm cache mode for this cell. Absent on older records
     * (including Exp 01 and early Exp 02 exports); bulk harness always writes it.
     */
    cacheState: CacheStateSchema.optional(),
    summary: SummarySchema.nullable(),
    error: z.object({ name: z.string(), message: z.string() }).nullable(),
  })
  .superRefine((cell, ctx) => {
    if (cell.samples.length !== cell.nSamples) {
      ctx.addIssue({ code: "custom", message: "nSamples must equal samples.length" });
    }
    if ((cell.error === null) === (cell.summary === null)) {
      ctx.addIssue({ code: "custom", message: "exactly one of error and summary must be set" });
    }
    if (cell.summary && cell.summary.n !== cell.nSamples) {
      ctx.addIssue({ code: "custom", message: "summary.n must equal nSamples" });
    }
    if (cell.summary) {
      const allowed = reportable(cell.summary, cell.truncated);
      if (cell.summary.p95 !== undefined && !allowed.p95) {
        ctx.addIssue({
          code: "custom",
          path: ["summary", "p95"],
          message: "summary.p95 must be omitted when not reportable (n < 100 or truncated)",
        });
      }
      if (cell.summary.p99 !== undefined && !allowed.p99) {
        ctx.addIssue({
          code: "custom",
          path: ["summary", "p99"],
          message: "summary.p99 must be omitted when not reportable (n < 500 or truncated)",
        });
      }
      if (allowed.p95 && cell.summary.p95 === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["summary", "p95"],
          message: "summary.p95 is required when n >= 100 and the cell is not truncated",
        });
      }
      if (allowed.p99 && cell.summary.p99 === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["summary", "p99"],
          message: "summary.p99 is required when n >= 500 and the cell is not truncated",
        });
      }
    }
  });

type SchemaIssueCtx = {
  addIssue: (issue: { code: "custom"; message: string }) => void;
};

function isPositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

function isNonNegInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isFiniteNonNeg(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type BulkSweepPage = {
  config: Record<string, unknown>;
  cells: Array<Record<string, unknown> & { key: string; nSamples: number }>;
};

/**
 * Config axes for a bulk-sweep record.
 * kMax is the last re-layout index after one prepare. Checkpoints are the
 * measured K values and must include 0 so prepare-only cost is stored.
 * trials is the outer repetition count used for median and spread.
 */
function validateSweepConfig(cfg: Record<string, unknown>, ctx: SchemaIssueCtx): number[] {
  if (!isPositiveInt(cfg.kMax)) {
    ctx.addIssue({
      code: "custom",
      message: "bulk-sweep config requires positive integer kMax",
    });
  }
  const checkpoints: number[] = [];
  if (!Array.isArray(cfg.checkpoints) || cfg.checkpoints.length < 1) {
    ctx.addIssue({
      code: "custom",
      message: "bulk-sweep config requires checkpoints array",
    });
  } else {
    for (const raw of cfg.checkpoints) {
      if (!isNonNegInt(raw)) {
        ctx.addIssue({
          code: "custom",
          message: "bulk-sweep checkpoints must be non-negative integers",
        });
        break;
      }
      checkpoints.push(raw);
    }
    if (checkpoints.length > 0 && !checkpoints.includes(0)) {
      ctx.addIssue({
        code: "custom",
        message: "bulk-sweep checkpoints must include 0",
      });
    }
  }
  if (!isPositiveInt(cfg.trials)) {
    ctx.addIssue({
      code: "custom",
      message: "bulk-sweep config requires positive integer trials",
    });
  }
  return checkpoints;
}

/** Arrays of finite non-negative numbers (samples, widths). */
function validateFiniteNonNegArray(
  value: unknown,
  label: string,
  field: string,
  ctx: SchemaIssueCtx,
): value is number[] {
  if (!Array.isArray(value)) {
    ctx.addIssue({
      code: "custom",
      message: `${label} requires ${field}`,
    });
    return false;
  }
  for (let i = 0; i < value.length; i++) {
    if (!isFiniteNonNeg(value[i])) {
      ctx.addIssue({
        code: "custom",
        message: `${label}: ${field}[${i}] must be a finite non-negative number`,
      });
      return false;
    }
  }
  return true;
}

/**
 * Nested summary: SummarySchema shape, summary.n === nSamples, and reportable()
 * quantile policy (no p95/p99 when n is too small or the cell is truncated).
 */
function validateSweepSummary(
  raw: unknown,
  label: string,
  field: string,
  nSamples: number,
  truncated: boolean,
  ctx: SchemaIssueCtx,
): void {
  if (raw === null || raw === undefined) return;
  const parsed = SummarySchema.safeParse(raw);
  if (!parsed.success) {
    ctx.addIssue({
      code: "custom",
      message: `${label}: ${field} is invalid (${formatIssues(parsed.error).join("; ")})`,
    });
    return;
  }
  const summary = parsed.data;
  if (summary.n !== nSamples) {
    ctx.addIssue({
      code: "custom",
      message: `${label}: ${field}.n must equal nSamples (${nSamples})`,
    });
  }
  const allowed = reportable(summary, truncated);
  if (summary.p95 !== undefined && !allowed.p95) {
    ctx.addIssue({
      code: "custom",
      message: `${label}: ${field}.p95 must be omitted when not reportable (n < 100 or truncated)`,
    });
  }
  if (summary.p99 !== undefined && !allowed.p99) {
    ctx.addIssue({
      code: "custom",
      message: `${label}: ${field}.p99 must be omitted when not reportable (n < 500 or truncated)`,
    });
  }
}

/**
 * Per-cell width sequence and prepare samples.
 * widths holds the pane width applied at each layout K=1..kMax, so its length
 * must match kMax. prepareSamples is the list of timed prepare() walls.
 */
function validateSweepCellWidthsAndPrepare(
  cell: Record<string, unknown>,
  label: string,
  kMax: unknown,
  truncated: boolean,
  ctx: SchemaIssueCtx,
): void {
  if (validateFiniteNonNegArray(cell.widths, label, "widths", ctx)) {
    if (isPositiveInt(kMax) && cell.widths.length !== kMax) {
      ctx.addIssue({
        code: "custom",
        message: `${label}: widths.length must equal kMax`,
      });
    }
  }
  if (validateFiniteNonNegArray(cell.prepareSamples, label, "prepareSamples", ctx)) {
    validateSweepSummary(
      cell.prepareSummary,
      label,
      "prepareSummary",
      cell.prepareSamples.length,
      truncated,
      ctx,
    );
  }
}

/**
 * Checkpoint K set vs config.checkpoints: exact match on success; every present
 * k must be in config for failed cells (partial lists are allowed).
 */
function validateSweepCheckpointKSet(
  presentKs: number[],
  configCheckpoints: number[],
  label: string,
  failed: boolean,
  ctx: SchemaIssueCtx,
): void {
  if (configCheckpoints.length === 0) return;
  const allowed = new Set(configCheckpoints);
  for (const k of presentKs) {
    if (!allowed.has(k)) {
      ctx.addIssue({
        code: "custom",
        message: `${label}: checkpoint k=${k} is not in config.checkpoints`,
      });
      return;
    }
  }
  if (failed) return;
  const present = new Set(presentKs);
  if (present.size !== allowed.size || ![...allowed].every((k) => present.has(k))) {
    ctx.addIssue({
      code: "custom",
      message: `${label}: checkpoints must match config.checkpoints exactly`,
    });
  }
}

/**
 * Per-checkpoint sample lists and nested summaries. Every entry must be a
 * non-null plain object (never throw TypeError on null). Stops at the first
 * structural error in a cell.
 */
function validateSweepCheckpointSamples(
  checkpoints: unknown[],
  label: string,
  truncated: boolean,
  ctx: SchemaIssueCtx,
): number[] | null {
  const presentKs: number[] = [];
  for (let i = 0; i < checkpoints.length; i++) {
    const raw = checkpoints[i];
    if (!isPlainObject(raw)) {
      ctx.addIssue({
        code: "custom",
        message: `${label}: checkpoints[${i}] must be a non-null object`,
      });
      return null;
    }
    if (!isNonNegInt(raw.k)) {
      ctx.addIssue({
        code: "custom",
        message: `${label}: checkpoint k must be a non-negative integer`,
      });
      return null;
    }
    presentKs.push(raw.k);
    if (!validateFiniteNonNegArray(raw.samples, label, `checkpoints[${i}].samples`, ctx)) {
      return null;
    }
    if (!isNonNegInt(raw.nSamples)) {
      ctx.addIssue({
        code: "custom",
        message: `${label}: checkpoint K=${raw.k} requires nSamples`,
      });
      return null;
    }
    if (raw.samples.length !== raw.nSamples) {
      ctx.addIssue({
        code: "custom",
        message: `${label}: checkpoint K=${raw.k} nSamples must equal samples.length`,
      });
      return null;
    }
    validateSweepSummary(raw.summary, label, `checkpoints[${i}].summary`, raw.nSamples, truncated, ctx);
  }
  return presentKs;
}

/**
 * Extra checks for bulk-sweep page records (AXV-813).
 * PageCellSchema stays loose so older Exp 01 / Exp 02 files still parse.
 */
function refineBulkSweepPage(page: BulkSweepPage, ctx: SchemaIssueCtx): void {
  const configCheckpoints = validateSweepConfig(page.config, ctx);

  for (const cell of page.cells) {
    const label = `bulk-sweep cell ${cell.key}`;
    const truncated = cell.truncated === true;
    const failed = cell.error !== null && cell.error !== undefined;
    if (!Array.isArray(cell.checkpoints)) {
      ctx.addIssue({
        code: "custom",
        message: `${label} requires checkpoints`,
      });
      continue;
    }
    validateSweepCellWidthsAndPrepare(cell, label, page.config.kMax, truncated, ctx);
    const presentKs = validateSweepCheckpointSamples(cell.checkpoints, label, truncated, ctx);
    if (presentKs !== null) {
      validateSweepCheckpointKSet(presentKs, configCheckpoints, label, failed, ctx);
    }
  }
}

export const PageRunRecordSchema = z
  .looseObject({
    schemaVersion: z.literal(1),
    experiment: z.string().min(1),
    label: z.string().nullable(),
    startedAt: isoDateTime,
    finishedAt: isoDateTime,
    env: z.looseObject({
      userAgent: z.string().min(1),
      browserName: z.string().min(1),
      timerPrecisionMs: nonNeg,
      crossOriginIsolated: z.boolean(),
      devicePixelRatio: z.number().positive(),
      hardwareConcurrency: z.number().int().nonnegative(),
    }),
    config: z.looseObject({
      widthPx: z.number().positive(),
      font: z.string().min(1),
      lineHeightPx: z.number().positive(),
      warmup: z.number().int().nonnegative(),
      iterations: posInt,
      batchSize: posInt,
      maxDurationMs: posInt,
      cooldownMs: z.number().int().nonnegative(),
      lengths: z.array(posInt),
      strategyOrder: z.array(z.enum(STRATEGIES)),
      /** AXV-629: optional on older records; bulk harness writes cold|warm. */
      cacheState: CacheStateSchema.optional(),
    }),
    fixtures: z.array(
      z.looseObject({
        id: z.string().min(1),
        generator: z.string().min(1),
        params: z.record(z.string(), z.unknown()),
        chars: z.number().int().nonnegative(),
        hash: z.string().min(1),
      }),
    ),
    cells: z.array(PageCellSchema),
  })
  .superRefine((page, ctx) => {
    const ids = new Set(page.fixtures.map((f) => f.id));
    for (const cell of page.cells) {
      if (!ids.has(cell.input.fixtureId)) {
        ctx.addIssue({ code: "custom", message: `cell ${cell.key} references unknown fixture ${cell.input.fixtureId}` });
      }
    }
    if (Date.parse(page.finishedAt) < Date.parse(page.startedAt)) {
      ctx.addIssue({ code: "custom", message: "finishedAt is before startedAt" });
    }

    // Exp 04 stream (AXV-799): when mode is stream, require token-axis fields
    // and keep them consistent with samples / frame budget.
    const mode = (page.config as { mode?: unknown }).mode;
    if (mode === "stream") {
      /** Floating-point slack when comparing cumulativeMs to sum(samples). */
      const CUMULATIVE_TOLERANCE_MS = 1e-3;
      for (const cell of page.cells) {
        const streamCell = cell as {
          key: string;
          tokenIndexes?: unknown;
          cumulativeMs?: unknown;
          frameBudgetExceedances?: unknown;
          frameBudgetMs?: unknown;
          samples: number[];
          nSamples: number;
        };
        const label = `stream cell ${streamCell.key}`;

        if (!Array.isArray(streamCell.tokenIndexes)) {
          ctx.addIssue({
            code: "custom",
            message: `${label} requires tokenIndexes`,
          });
        } else if (streamCell.tokenIndexes.length !== streamCell.nSamples) {
          ctx.addIssue({
            code: "custom",
            message: `${label}: tokenIndexes.length must equal nSamples`,
          });
        } else {
          for (let i = 0; i < streamCell.tokenIndexes.length; i++) {
            const idx = streamCell.tokenIndexes[i];
            if (typeof idx !== "number" || !Number.isInteger(idx) || idx !== i) {
              ctx.addIssue({
                code: "custom",
                message: `${label}: tokenIndexes must be [0, 1, ..., nSamples - 1]`,
              });
              break;
            }
          }
        }

        if (
          typeof streamCell.cumulativeMs !== "number" &&
          streamCell.cumulativeMs !== null
        ) {
          ctx.addIssue({
            code: "custom",
            message: `${label} requires cumulativeMs`,
          });
        } else if (typeof streamCell.cumulativeMs === "number") {
          if (!Number.isFinite(streamCell.cumulativeMs) || streamCell.cumulativeMs < 0) {
            ctx.addIssue({
              code: "custom",
              message: `${label}: cumulativeMs must be a finite non-negative number`,
            });
          } else if (Array.isArray(streamCell.samples) && streamCell.samples.length > 0) {
            let sum = 0;
            for (const sample of streamCell.samples) sum += sample;
            if (Math.abs(streamCell.cumulativeMs - sum) > CUMULATIVE_TOLERANCE_MS) {
              ctx.addIssue({
                code: "custom",
                message: `${label}: cumulativeMs must equal sum(samples) within ${CUMULATIVE_TOLERANCE_MS} ms`,
              });
            }
          }
        }

        if (
          typeof streamCell.frameBudgetMs !== "number" &&
          streamCell.frameBudgetMs !== null
        ) {
          ctx.addIssue({
            code: "custom",
            message: `${label} requires frameBudgetMs`,
          });
        } else if (typeof streamCell.frameBudgetMs === "number") {
          if (!Number.isFinite(streamCell.frameBudgetMs) || streamCell.frameBudgetMs <= 0) {
            ctx.addIssue({
              code: "custom",
              message: `${label}: frameBudgetMs must be a finite positive number`,
            });
          }
        }

        if (
          typeof streamCell.frameBudgetExceedances !== "number" &&
          streamCell.frameBudgetExceedances !== null
        ) {
          ctx.addIssue({
            code: "custom",
            message: `${label} requires frameBudgetExceedances`,
          });
        } else if (typeof streamCell.frameBudgetExceedances === "number") {
          const exceedances = streamCell.frameBudgetExceedances;
          if (
            !Number.isInteger(exceedances) ||
            exceedances < 0 ||
            exceedances > streamCell.nSamples
          ) {
            ctx.addIssue({
              code: "custom",
              message: `${label}: frameBudgetExceedances must be a non-negative integer <= nSamples`,
            });
          } else if (
            Array.isArray(streamCell.samples) &&
            typeof streamCell.frameBudgetMs === "number" &&
            Number.isFinite(streamCell.frameBudgetMs)
          ) {
            let expected = 0;
            for (const sample of streamCell.samples) {
              if (sample > streamCell.frameBudgetMs) expected += 1;
            }
            if (exceedances !== expected) {
              ctx.addIssue({
                code: "custom",
                message: `${label}: frameBudgetExceedances must equal count of samples > frameBudgetMs`,
              });
            }
          }
        }
      }
      for (const fixture of page.fixtures) {
        if (fixture.generator !== "streamFixture") {
          ctx.addIssue({
            code: "custom",
            message: `stream fixture ${fixture.id} must use generator streamFixture`,
          });
        }
        if (typeof (fixture as { hash?: unknown }).hash !== "string") {
          ctx.addIssue({
            code: "custom",
            message: `stream fixture ${fixture.id} requires hash`,
          });
        }
      }
    }

    // Exp 02 bulk-sweep (AXV-813): cumulative prepare+layout checkpoints.
    if (mode === "bulk-sweep") {
      refineBulkSweepPage(page as BulkSweepPage, ctx);
    }
  });

export const RUN_KINDS = ["smoke", "benchmark", "calibration", "exploratory"] as const;
export const RUN_STATUSES = ["candidate", "accepted", "rejected"] as const;
export type RunKind = (typeof RUN_KINDS)[number];
export type RunStatus = (typeof RUN_STATUSES)[number];

/** Sortable, filesystem-safe, no hostnames or user names. Example: 20261214T231508Z_macmini_safari-26.2_a3f9 */
export const RUN_ID_RE = /^\d{8}T\d{6}Z_[a-z0-9.-]+_[a-z0-9.-]+_[0-9a-f]{4}$/;
export const CAMPAIGN_ID_RE = /^[a-z0-9][a-z0-9-]*$/;

/** The repo is public. Only these hosts may appear in `build.url`. */
const SAFE_URL_HOSTS = new Set(["localhost", "127.0.0.1"]);
const safeUrl = z.string().refine((value) => {
  try {
    const { hostname } = new URL(value);
    return SAFE_URL_HOSTS.has(hostname) || hostname.endsWith(".azverev.com") || hostname.endsWith(".vercel.app");
  } catch {
    return false;
  }
}, "build.url must be localhost or a public project host (the repo is public)");

export const HostSchema = z.looseObject({
  /** Free-form label such as "Mac mini M4". No hostname, user name or network address. */
  machine: z.looseObject({
    label: z.string().min(1),
    cpu: z.string().optional(),
    cores: posInt.optional(),
    memGB: z.number().positive().optional(),
    arch: z.string().optional(),
  }),
  os: z.looseObject({ name: z.string().min(1), version: z.string().min(1) }),
  browser: z.looseObject({
    name: z.string().min(1),
    version: z.string().min(1),
    channel: z.enum(["stock", "beta", "nightly", "other"]),
    headless: z.boolean(),
    driver: z.string().optional(),
    driverVersion: z.string().optional(),
  }),
  devtools: z.enum(["closed", "open", "unknown"]),
  /**
   * Idle-gate decision for the stored sample. Strict: never serialize host process
   * inventories (`otherCpuProcesses`). Those stay in-memory for local console
   * diagnosis only and must not appear in public run JSON.
   */
  idleGate: z
    .object({
      status: z.enum(["passed", "failed", "unknown"]),
      rules: z.array(z.string()),
      /** Present when the runner recorded why the gate failed (AXV-762). */
      failures: z.array(z.string()).optional(),
      /** Other CPU as a percent of the whole machine for that decision. */
      otherCpuMachinePct: z.number().nullable().optional(),
    })
    .strict(),
  /**
   * Benchmark font facts. Additive fields (`source`, `version`, `sha256`, `widths`)
   * are optional so schemaVersion 1 records without them still parse.
   */
  font: z
    .object({
      requested: z.string(),
      resolved: z.boolean(),
      source: z.literal("self-hosted").optional(),
      version: z.string().optional(),
      sha256: z.string().optional(),
      widths: z
        .object({
          inter: z.number(),
          serif: z.number(),
          sans: z.number(),
          mono: z.number(),
        })
        .optional(),
    })
    .optional(),
});

export const BuildSchema = z.looseObject({
  gitSha: z.string().regex(/^[0-9a-f]{7,40}$/),
  /**
   * Set when `results:wrap --git-sha` overrode the working-tree HEAD.
   * Absent (or false) means the SHA was taken from the checkout that ran wrap.
   */
  gitShaOverridden: z.boolean().optional(),
  gitDirty: z.boolean(),
  branch: z.string().min(1),
  buildMode: z.enum(["prod", "dev", "unknown"]),
  pretextVersion: z.string().min(1),
  astroVersion: z.string().optional(),
  nodeVersion: z.string().optional(),
  url: safeUrl,
});

export const CanarySchema = z.object({
  cell: z.string().min(1),
  startP50: z.number().positive(),
  endP50: z.number().positive(),
});

export const RunRecordSchema = z
  .object({
    schemaVersion: z.literal(1),
    runId: z.string().regex(RUN_ID_RE),
    campaignId: z.string().regex(CAMPAIGN_ID_RE).optional(),
    kind: z.enum(RUN_KINDS),
    status: z.enum(RUN_STATUSES),
    host: HostSchema,
    build: BuildSchema,
    canary: CanarySchema.optional(),
    notes: z.string(),
    page: PageRunRecordSchema,
  })
  .superRefine((record, ctx) => {
    if (record.kind !== "benchmark") return;
    if (record.build.buildMode !== "prod") {
      ctx.addIssue({ code: "custom", path: ["build", "buildMode"], message: "kind=benchmark requires buildMode prod" });
    }
    if (record.host.devtools !== "closed") {
      ctx.addIssue({ code: "custom", path: ["host", "devtools"], message: "kind=benchmark requires devtools closed" });
    }
    if (record.host.idleGate.status !== "passed") {
      ctx.addIssue({ code: "custom", path: ["host", "idleGate", "status"], message: "kind=benchmark requires the idle gate to have passed" });
    }
  });

export const IndexLineSchema = z.object({
  runId: z.string().regex(RUN_ID_RE),
  at: isoDateTime,
  experiment: z.string().min(1),
  campaignId: z.string().optional(),
  kind: z.enum(RUN_KINDS),
  status: z.enum(RUN_STATUSES),
  machine: z.string().min(1),
  browser: z.string().min(1),
  pretext: z.string().min(1),
  gitSha: z.string().min(1),
  n: z.object({ min: z.number().int().nonnegative(), max: z.number().int().nonnegative() }),
  canaryDriftPct: z.number().nonnegative().optional(),
  path: z.string().min(1),
  reason: z.string(),
});

export type PageRunRecordInput = z.input<typeof PageRunRecordSchema>;
export type RunRecord = z.infer<typeof RunRecordSchema>;
export type IndexLine = z.infer<typeof IndexLineSchema>;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; errors: string[] };

function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
}

function parseWith<T>(schema: z.ZodType<T>, input: unknown): ParseResult<T> {
  const result = schema.safeParse(input);
  return result.success ? { ok: true, value: result.data } : { ok: false, errors: formatIssues(result.error) };
}

export const parseRunRecord = (input: unknown) => parseWith<RunRecord>(RunRecordSchema, input);
export const parsePageRunRecord = (input: unknown) => parseWith(PageRunRecordSchema, input);
export const parseIndexLine = (input: unknown) => parseWith<IndexLine>(IndexLineSchema, input);
