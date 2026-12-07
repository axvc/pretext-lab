import type { Exec } from "./exec";

export type OsInfo = { name: "macOS"; version: string; build: string };
export type ThermalInfo = { throttled: boolean; raw: string };
export type TopProcess = { name: string; cpu: number };
export type PowerSource = "AC" | "battery" | "unknown";

export type HostSnapshot = {
  os: OsInfo;
  cpu: string;
  model: string;
  cores: number;
  memGB: number;
  arch: string;
  loadavg1: number;
  power: PowerSource;
  thermal: ThermalInfo;
  top: TopProcess[];
  hidIdleSec: number | null;
};

/** Parse concatenated `sw_vers` product lines into os info. */
export function parseSwVers(out: string): OsInfo {
  const nameMatch = out.match(/ProductName:\s*(.+)/i);
  const versionMatch = out.match(/ProductVersion:\s*(\S+)/i);
  const buildMatch = out.match(/BuildVersion:\s*(\S+)/i);
  const name = (nameMatch?.[1] ?? "").trim();
  if (name !== "macOS" && name !== "Mac OS X") {
    // Still label as macOS for records; keep the reported product name only if it is macOS-family.
  }
  return {
    name: "macOS",
    version: (versionMatch?.[1] ?? "").trim(),
    build: (buildMatch?.[1] ?? "").trim(),
  };
}

/** `sysctl -n vm.loadavg` → `{ 0.31 0.35 0.40 }` → first sample. */
export function parseLoadAvg(out: string): number {
  const match = out.match(/\{\s*([\d.]+)/);
  if (!match) throw new Error(`parseLoadAvg: unexpected output: ${out.trim()}`);
  return Number(match[1]);
}

/** `pmset -g batt` → AC / battery / unknown. */
export function parsePowerSource(out: string): PowerSource {
  if (/AC Power/i.test(out)) return "AC";
  if (/Battery Power/i.test(out)) return "battery";
  return "unknown";
}

/**
 * `pmset -g therm`. Throttled when CPU_Speed_Limit is below 100, or a warning/critical
 * thermal level is present.
 */
export function parseThermal(out: string): ThermalInfo {
  const raw = out.trim();
  const limitMatch = raw.match(/CPU_Speed_Limit\s*=\s*(\d+)/i);
  const limit = limitMatch ? Number(limitMatch[1]) : 100;
  const warning = /ThermalWarningLevel|CPU_Scheduler_Limit\s*=\s*(?!100\b)\d+/i.test(raw)
    || /throttl/i.test(raw);
  const throttled = (limitMatch !== null && limit < 100) || warning;
  return { throttled, raw };
}

/** `ps -Aro %cpu,comm` → first data rows as { name, cpu }. */
export function parseTopProcesses(out: string): TopProcess[] {
  const lines = out.split("\n").map((l) => l.trim()).filter(Boolean);
  const rows: TopProcess[] = [];
  for (const line of lines) {
    if (/^%?CPU\b/i.test(line) || /^CPU\b/i.test(line)) continue;
    const match = line.match(/^([\d.]+)\s+(.+)$/);
    if (!match) continue;
    const cpu = Number(match[1]);
    const name = pathBasename(match[2]!.trim());
    if (!Number.isFinite(cpu) || name === "") continue;
    rows.push({ name, cpu });
  }
  return rows;
}

function pathBasename(command: string): string {
  const parts = command.split("/");
  return parts[parts.length - 1] ?? command;
}

/** `ioreg -c IOHIDSystem` — HIDIdleTime is nanoseconds → seconds. */
export function parseHidIdleSeconds(out: string): number | null {
  const match = out.match(/"HIDIdleTime"\s*=\s*(\d+)/);
  if (!match) return null;
  const ns = Number(match[1]);
  if (!Number.isFinite(ns)) return null;
  return ns / 1e9;
}

/** `defaults read "<App>/Contents/Info" CFBundleShortVersionString` */
export function parsePlistVersion(out: string): string {
  return out.trim();
}

export function machineLabelFrom(model: string, cpu: string): string {
  if (/Mac\d+,/i.test(model) || /Mac16,/i.test(model) || /Mac15,/i.test(model)) {
    if (/Apple M4/i.test(cpu) || /\bM4\b/i.test(cpu)) return "Mac mini M4";
  }
  if (/Macmini/i.test(model) && /M4/i.test(cpu)) return "Mac mini M4";
  if (/Apple M4/i.test(cpu)) return "Mac mini M4";
  // Fallback: never include hostname; keep a short hardware-ish label.
  const shortModel = model.trim() || "Mac";
  const shortCpu = cpu.replace(/^Apple\s+/i, "").trim() || "unknown-cpu";
  return `${shortModel} ${shortCpu}`.slice(0, 64);
}

export async function collectHostEnv(exec: Exec): Promise<HostSnapshot> {
  const run = async (cmd: string, args: string[]) => {
    const r = await exec(cmd, args, { timeoutMs: 10_000 });
    return r.stdout;
  };

  const [
    swVersName,
    swVersVersion,
    swVersBuild,
    cpu,
    model,
    ncpu,
    memsize,
    arch,
    loadavg,
    batt,
    therm,
    psOut,
    ioreg,
  ] = await Promise.all([
    run("sw_vers", ["-productName"]),
    run("sw_vers", ["-productVersion"]),
    run("sw_vers", ["-buildVersion"]),
    run("sysctl", ["-n", "machdep.cpu.brand_string"]),
    run("sysctl", ["-n", "hw.model"]),
    run("sysctl", ["-n", "hw.ncpu"]),
    run("sysctl", ["-n", "hw.memsize"]),
    run("uname", ["-m"]),
    run("sysctl", ["-n", "vm.loadavg"]),
    run("pmset", ["-g", "batt"]),
    run("pmset", ["-g", "therm"]),
    run("ps", ["-Aro", "%cpu,comm"]),
    run("ioreg", ["-c", "IOHIDSystem"]),
  ]);

  const os = parseSwVers(
    `ProductName: ${swVersName.trim()}\nProductVersion: ${swVersVersion.trim()}\nBuildVersion: ${swVersBuild.trim()}`,
  );
  const memBytes = Number(memsize.trim());
  return {
    os,
    cpu: cpu.trim(),
    model: model.trim(),
    cores: Number(ncpu.trim()) || 1,
    memGB: Number.isFinite(memBytes) ? Math.round((memBytes / (1024 ** 3)) * 10) / 10 : 0,
    arch: arch.trim(),
    loadavg1: parseLoadAvg(loadavg),
    power: parsePowerSource(batt),
    thermal: parseThermal(therm),
    top: parseTopProcesses(psOut),
    hidIdleSec: parseHidIdleSeconds(ioreg),
  };
}
