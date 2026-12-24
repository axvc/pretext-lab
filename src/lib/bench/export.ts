import type { BulkPageRunRecord } from "./bulk-session";
import type { BulkSweepPageRunRecord } from "./bulk-sweep";
import type { PageRunRecord } from "./record";
import type { StreamPageRunRecord } from "./stream-session";

/**
 * Any browser-side run record the page can export: Exp 01 single, Exp 02 bulk,
 * Exp 02 bulk-sweep, or Exp 04 stream. Host wrap facts are added later by
 * `pnpm results:wrap`.
 */
export type ExportablePageRecord =
  | PageRunRecord
  | BulkPageRunRecord
  | BulkSweepPageRunRecord
  | StreamPageRunRecord;

/**
 * Narrows a run record to one cell. The result is still a valid page record:
 * same env and config, only the cell and the fixture it uses are kept.
 */
export function pageRecordForCell<T extends ExportablePageRecord>(
  record: T,
  cellKey: string,
): T {
  const cell = record.cells.find((c) => c.key === cellKey);
  if (!cell) throw new Error(`export: no cell ${cellKey}`);
  return {
    ...record,
    cells: [cell],
    fixtures: record.fixtures.filter((f) => f.id === cell.input.fixtureId),
  };
}

export function serializeRecord(record: ExportablePageRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

export function exportFileName(record: ExportablePageRecord, cellKey?: string): string {
  const stamp = record.finishedAt.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const parts = [record.experiment, record.env.browserName.toLowerCase(), cellKey, stamp];
  return `${parts.filter(Boolean).join("_")}.json`;
}
