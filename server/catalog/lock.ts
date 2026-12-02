import { randomUUID } from "node:crypto";
import {
  closeSync, constants as fsFlags, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync,
  unlinkSync, writeFileSync,
  type BigIntStats,
} from "node:fs";
import { constants, hostname } from "node:os";
import { join } from "node:path";

const busy = () => new Error("Catalogue publication already running (writer lock). Retry after the publisher exits.");
const unsafeEntry = () => new Error("Expected a regular catalogue writer lock in a private directory.");
const code = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

function sameFile(path: string, expected: BigIntStats) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return stat?.dev === expected.dev && stat.ino === expected.ino;
}

function assertDeadOwner(fd: number) {
  let owner: { host?: string; pid?: number } | null = null;
  try { owner = JSON.parse(readFileSync(fd, "utf8")); }
  catch (err) { if (!(err instanceof SyntaxError)) throw err; }
  if (owner?.host === hostname() && typeof owner.pid === "number" && Number.isSafeInteger(owner.pid) && owner.pid > 0) {
    try { process.kill(owner.pid, 0); }
    catch (err) { if (code(err) === "ESRCH") return; }
    throw busy();
  }
  throw new Error("Unknown catalogue writer lock owner. Offline recovery required.");
}

function retireStale(directory: string, path: string) {
  let fd: number;
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return;
  if (!entry.isFile()) throw unsafeEntry();
  try { fd = openSync(path, fsFlags.O_RDONLY | fsFlags.O_NOFOLLOW | fsFlags.O_NONBLOCK); }
  catch (err) { if (code(err) === "ENOENT") return; throw err; }
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile()) throw unsafeEntry();
    assertDeadOwner(fd);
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

function openWriterLock(directory: string, path: string) {
  const exclusive = fsFlags.O_CREAT | fsFlags.O_EXCL | fsFlags.O_WRONLY | fsFlags.O_NOFOLLOW;
  for (let attempt = 0; attempt < 8; attempt++) {
    try { mkdirSync(directory, { mode: 0o700 }); }
    catch (err) { if (code(err) !== "EEXIST") throw err; }
    const parentEntry = lstatSync(directory, { throwIfNoEntry: false });
    if (!parentEntry) continue;
    if (!parentEntry.isDirectory()) throw new Error("Expected a private catalogue writer lock directory.");
    try { return openSync(path, exclusive, 0o600); }
    catch (err) {
      if (code(err) === "ENOENT") continue; // Directory moved during stale takeover.
      if (code(err) !== "EEXIST") throw err;
      retireStale(directory, path);
    }
  }
  throw new Error("Catalogue writer lock changed repeatedly. Retry publication.");
}

/** The parent is private local disk, also when Blob holds the catalogue. */
export function acquirePublicationLock(parent: string) {
  const directory = join(parent, ".publisher");
  const path = join(directory, "writer.lock");
  const fd = openWriterLock(directory, path);
  const stat = fstatSync(fd, { bigint: true });
  const onSignal = (signal: NodeJS.Signals) => process.exit(128 + constants.signals[signal]);
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
  let released = false;
  function release() {
    if (released) return;
    released = true;
    process.off("exit", release);
    for (const signal of signals) process.off(signal, onSignal);
    try { if (lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() && sameFile(path, stat)) unlinkSync(path); }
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
