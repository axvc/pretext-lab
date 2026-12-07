import { execFileSync } from "node:child_process";

/** Full object name. Short SHAs are rejected for `--git-sha` so the recorded commit is unambiguous. */
export const FULL_GIT_SHA_RE = /^[0-9a-f]{40}$/;

export type GitRunner = (...args: string[]) => string;

const defaultGit: GitRunner = (...args) =>
  execFileSync("git", args, { encoding: "utf8" }).trim();

/** Like defaultGit, but keeps git's own "fatal:" noise off stderr for existence checks. */
function gitQuiet(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/**
 * Resolves the git SHA recorded by `results:wrap`.
 * Without `--git-sha`, uses HEAD and leaves `gitShaOverridden` unset/false.
 * With `--git-sha`, requires a full 40-char hex that exists as a commit in this repo.
 */
export function resolveWrapGitSha(opts: {
  override?: string;
  git?: GitRunner;
}): { gitSha: string; gitShaOverridden: boolean } {
  const git = opts.git ?? defaultGit;
  if (!opts.override) {
    return { gitSha: git("rev-parse", "HEAD"), gitShaOverridden: false };
  }
  if (!FULL_GIT_SHA_RE.test(opts.override)) {
    throw new Error("--git-sha must be a full 40-character lowercase hex SHA");
  }
  try {
    // Prefer a quiet runner for the existence probe so a bad override does not spam stderr.
    (opts.git ?? gitQuiet)("cat-file", "-e", `${opts.override}^{commit}`);
  } catch {
    throw new Error(`--git-sha ${opts.override} is not a commit in this repository`);
  }
  return { gitSha: opts.override, gitShaOverridden: true };
}
