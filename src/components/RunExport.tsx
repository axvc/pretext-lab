import { useState } from "react";
import type { PageRunRecord } from "@/lib/bench/record";
import { exportFileName, pageRecordForCell, serializeRecord } from "@/lib/bench/export";

type Props = { record: PageRunRecord | null };

const WHOLE_RUN = "";

/**
 * Copy or download the last run (or one cell of it) as one valid JSON document.
 * Rendered only with `?export=1`, so the published page is unchanged by default.
 * Host facts the page cannot know (machine, OS, browser version) are added later by `pnpm results:wrap`.
 */
export function RunExport({ record }: Props) {
  const [cellKey, setCellKey] = useState(WHOLE_RUN);
  const [message, setMessage] = useState("");

  if (!record) return null;

  const json = () => serializeRecord(cellKey === WHOLE_RUN ? record : pageRecordForCell(record, cellKey));

  async function copy() {
    try {
      await navigator.clipboard.writeText(json());
      setMessage("Copied");
    } catch {
      setMessage("Clipboard blocked. Use Download.");
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([json()], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = exportFileName(record!, cellKey || undefined);
    link.click();
    URL.revokeObjectURL(url);
    setMessage("Downloaded");
  }

  return (
    <div data-testid="run-export" className="mb-6 flex flex-wrap items-center gap-3 font-mono text-[11px]">
      <label htmlFor="run-export-cell" style={{ color: "var(--color-muted)" }}>Export</label>
      <select
        id="run-export-cell"
        value={cellKey}
        onChange={(event) => { setCellKey(event.target.value); setMessage(""); }}
        className="font-mono text-[11px]"
      >
        <option value={WHOLE_RUN}>whole run</option>
        {record.cells.map((cell) => (
          <option key={cell.key} value={cell.key}>{cell.key}</option>
        ))}
      </select>
      <button type="button" onClick={() => void copy()} className="btn-tertiary font-mono text-[11px]">[ Copy JSON ]</button>
      <button type="button" onClick={download} className="btn-tertiary font-mono text-[11px]">[ Download JSON ]</button>
      <span data-testid="run-export-message" style={{ color: "var(--color-dim)" }}>{message}</span>
    </div>
  );
}
