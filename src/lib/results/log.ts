export const LOG_MARKER = "<!-- entries: newest first, never edited; a correction is a new entry -->";

export type LogEntry = {
  at: Date;
  title: string;
  goal?: string;
  setup?: string;
  runs?: string;
  result?: string;
  anomalies?: string;
  decision?: string;
  next?: string;
};

/** `2026-12-14 02:15 MSK`. Experiment log timestamps use Europe/Moscow (MSK). */
export function formatMsk(at: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")} MSK`;
}

export function formatEntry(entry: LogEntry): string {
  const lines = [`## ${formatMsk(entry.at)} - ${entry.title}`];
  const fields: [string, string | undefined][] = [
    ["Goal", entry.goal], ["Setup", entry.setup], ["Runs", entry.runs], ["Result", entry.result],
    ["Anomalies", entry.anomalies], ["Decision", entry.decision], ["Next", entry.next],
  ];
  for (const [label, value] of fields) if (value) lines.push(`- ${label}: ${value}`);
  return lines.join("\n");
}

/** Inserts `entry` directly under the marker. Everything already in the log stays byte-identical. */
export function insertEntry(log: string, entry: LogEntry): string {
  const at = log.indexOf(LOG_MARKER);
  if (at === -1) throw new Error(`EXPERIMENT_LOG.md has no marker line: ${LOG_MARKER}`);
  const head = log.slice(0, at + LOG_MARKER.length);
  const tail = log.slice(at + LOG_MARKER.length);
  return `${head}\n\n${formatEntry(entry)}\n${tail}`;
}
