import { INTER_FONT_SHA256, INTER_FONT_VERSION } from "../bench/font";
import { CANARY_MAX_DRIFT_PCT, canaryDriftPct, reportable } from "./policy";
import type { RunRecord } from "./schema";

export type Acceptance = { ok: boolean; reasons: string[]; warnings: string[] };

/**
 * Acceptance checks for one run (design §3.5, items 1 to 5 and 7). The campaign-level
 * CV check (item 6) lives in compare.ts. Smoke and exploratory runs are never accepted.
 */
export function evaluateAcceptance(record: RunRecord): Acceptance {
  const reasons: string[] = [];
  const warnings: string[] = [];

  if (record.kind !== "benchmark" && record.kind !== "calibration") {
    reasons.push(`kind=${record.kind} is local only; only benchmark and calibration runs are accepted`);
  }
  if (record.build.buildMode !== "prod") reasons.push(`buildMode is ${record.build.buildMode}, not prod`);
  if (record.build.gitDirty) reasons.push("git tree was dirty");
  if (record.host.devtools !== "closed") reasons.push(`devtools is ${record.host.devtools}, not closed`);
  if (record.host.idleGate.status !== "passed") reasons.push(`idle gate is ${record.host.idleGate.status}`);
  if (record.host.browser.headless) {
    reasons.push("headless runs are an internal proxy and are never accepted");
  }

  if (!record.canary) {
    reasons.push("canary is missing");
  } else {
    const drift = canaryDriftPct(record.canary);
    if (drift > CANARY_MAX_DRIFT_PCT) {
      reasons.push(`canary drift ${drift.toFixed(1)} percent exceeds ${CANARY_MAX_DRIFT_PCT}`);
    }
  }

  for (const cell of record.page.cells) {
    const didNotConverge =
      ("didNotConverge" in cell && cell.didNotConverge === true) ||
      cell.error?.name === "DidNotConverge";
    if (cell.error) {
      // Honest 30 s non-convergence is a warning, not an acceptance failure (AXV-758).
      if (didNotConverge) {
        const limit =
          "stopReason" in cell && cell.stopReason === "wall-cap"
            ? "wall 60 s"
            : "stopReason" in cell && cell.stopReason === "timed-budget"
              ? "timed 30 s"
              : "timed 30 s / wall 60 s";
        warnings.push(
          `cell ${cell.key} did not converge within ${limit} at n=${cell.nSamples}`,
        );
      } else {
        reasons.push(`cell ${cell.key} failed: ${cell.error.name}: ${cell.error.message}`);
      }
    } else if (didNotConverge) {
      const limit =
        "stopReason" in cell && cell.stopReason === "wall-cap"
          ? "wall 60 s"
          : "stopReason" in cell && cell.stopReason === "timed-budget"
            ? "timed 30 s"
            : "timed 30 s / wall 60 s";
      warnings.push(
        `cell ${cell.key} did not converge within ${limit} at n=${cell.nSamples}; p50 only`,
      );
    } else if (cell.truncated) {
      warnings.push(`cell ${cell.key} was truncated at n=${cell.nSamples}; p50 only`);
    } else if (cell.summary) {
      const r = reportable(cell.summary, false);
      if (!r.p95) warnings.push(`cell ${cell.key} has n=${cell.nSamples}; p95 is not reportable`);
    }
  }

  const font = record.host.font;
  if (record.kind === "benchmark") {
    // Unresolved Inter is a hard failure. Notes are not a bypass.
    if (!font || font.resolved !== true) {
      reasons.push("font.resolved is not true");
    }
  } else if (record.kind === "calibration") {
    // Keep the previous calibration behaviour: fail without notes, warn with notes.
    if (!font || font.resolved !== true) {
      if (record.notes.trim() === "") {
        reasons.push("font.resolved is not true and notes do not explain it");
      } else {
        warnings.push("font did not resolve; accepted on the strength of the notes");
      }
    }
  }

  if (font?.sha256 && font.sha256 !== INTER_FONT_SHA256) {
    reasons.push(
      `font.sha256 ${font.sha256} does not match pinned Inter ${INTER_FONT_VERSION} (${INTER_FONT_SHA256})`,
    );
  }

  return { ok: reasons.length === 0, reasons, warnings };
}
