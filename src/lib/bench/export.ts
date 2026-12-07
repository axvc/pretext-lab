import type { PageRunRecord } from "./record";

/**
 * Narrows a run record to one cell. The result is still a valid PageRunRecord:
 * same env and config, only the cell and the fixture it uses are kept.
 */
export function pageRecordForCell(record: PageRunRecord, cellKey: string): PageRunRecord {
  const cell = record.cells.find((c) => c.key === cellKey);
  if (!cell) throw new Error(`export: no cell ${cellKey}`);
  return {
    ...record,
    cells: [cell],
    fixtures: record.fixtures.filter((f) => f.id === cell.input.fixtureId),
  };
}

export function serializeRecord(record: PageRunRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

export function exportFileName(record: PageRunRecord, cellKey?: string): string {
  const stamp = record.finishedAt.replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const parts = [record.experiment, record.env.browserName.toLowerCase(), cellKey, stamp];
  return `${parts.filter(Boolean).join("_")}.json`;
}
