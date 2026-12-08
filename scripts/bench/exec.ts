import { execFile as execFileCb } from "node:child_process";

export type ExecResult = { stdout: string; stderr: string; code: number };

export type Exec = (
  cmd: string,
  args: string[],
  opts?: { timeoutMs?: number },
) => Promise<ExecResult>;

/**
 * Real `Exec` over `execFile` (no shell). Never throws on non-zero exit — returns the code.
 * Timeouts are enforced in Node (Promise.race + kill), never via a shell `timeout` command.
 */
export const realExec: Exec = (cmd, args, opts = {}) =>
  new Promise((resolve) => {
    const child = execFileCb(cmd, args, { encoding: "utf8" }, (error, stdout, stderr) => {
      if (timer) clearTimeout(timer);
      if (error && "code" in error && typeof error.code === "number") {
        resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), code: error.code });
        return;
      }
      if (error && "killed" in error && error.killed) {
        resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), code: 124 });
        return;
      }
      if (error) {
        resolve({
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? error.message),
          code: 1,
        });
        return;
      }
      resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? ""), code: 0 });
    });

    let timer: ReturnType<typeof setTimeout> | undefined;
    if (opts.timeoutMs !== undefined && opts.timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already exited */
        }
      }, opts.timeoutMs);
    }
  });
