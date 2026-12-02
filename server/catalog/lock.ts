import { randomUUID } from "node:crypto";
import {
  closeSync, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync,
  type BigIntStats,
} from "node:fs";
import { constants, hostname } from "node:os";
import { join } from "node:path";

const staleAge = 24 * 60 * 60 * 1000;
const busy = () => new Error("Catalogue publication already running (writer lock). Retry after the publisher exits.");
const code = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

function sameFile(path: string, expected: BigIntStats) {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
  return stat?.dev === expected.dev && stat.ino === expected.ino;
}

function stale(fd: number, stat: BigIntStats) {
  let owner: { host?: string; pid?: number; timestamp?: number } | null = null;
  try { owner = JSON.parse(readFileSync(fd, "utf8")); }
  catch (err) { if (!(err instanceof SyntaxError)) throw err; }
  if (owner?.host === hostname() && typeof owner.pid === "number" && Number.isSafeInteger(owner.pid) && owner.pid > 0) {
    try { process.kill(owner.pid, 0); }
    catch (err) { return code(err) === "ESRCH"; }
    return false; // Even an old same-host lock belongs to its live publisher.
  }
  const since = typeof owner?.timestamp === "number" && Number.isFinite(owner.timestamp) ? owner.timestamp : Number(stat.mtimeMs);
  return Date.now() - since > staleAge;
}

function retireStale(directory: string, path: string) {
  let fd: number;
  try { fd = openSync(path, "r"); }
  catch (err) { if (code(err) === "ENOENT") return; throw err; }
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stale(fd, stat)) throw busy();
    // The owner might have released normally before the PID probe. Pin and
    // recheck its inode. Competing recoverers all rename to the SAME nonempty
    // directory, which POSIX rename cannot replace. A delayed recoverer thus
    // cannot move a successor. Keep these small tombstones after a crash.
    if (sameFile(path, stat)) {
      try { renameSync(directory, directory + ".stale-" + stat.dev + "-" + stat.ino); }
      catch (err) {
        if (code(err) === "ENOENT") return;
        if (code(err) !== "EEXIST" && code(err) !== "ENOTEMPTY") throw err;
        if (sameFile(path, stat)) throw new Error("Cannot safely retire the stale catalogue writer lock.");
      }
    }
  } finally { closeSync(fd); }
}

/** The parent is private local disk, also when Blob holds the catalogue. */
export function acquirePublicationLock(parent: string) {
  const directory = join(parent, ".publisher");
  const path = join(directory, "writer.lock");
  let fd: number;
  for (;;) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    try { fd = openSync(path, "wx", 0o600); break; }
    catch (err) {
      if (code(err) === "ENOENT") continue; // Directory moved during stale takeover.
      if (code(err) !== "EEXIST") throw err;
      retireStale(directory, path);
    }
  }

  const stat = fstatSync(fd, { bigint: true });
  const onSignal = (signal: NodeJS.Signals) => process.exit(128 + constants.signals[signal]);
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
  let released = false;
  function release() {
    if (released) return;
    released = true;
    process.off("exit", release);
    for (const signal of signals) process.off(signal, onSignal);
    try { if (sameFile(path, stat)) unlinkSync(path); }
    finally { closeSync(fd); }
  }
  try {
    writeFileSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), timestamp: Date.now(), nonce: randomUUID() }));
    fsyncSync(fd);
    process.once("exit", release);
    for (const signal of signals) process.once(signal, onSignal);
    return release;
  } catch (err) {
    release();
    throw err;
  }
}
