import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync, constants as fsFlags, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, renameSync,
  unlinkSync, writeFileSync,
  type BigIntStats,
} from "node:fs";
import { constants, hostname } from "node:os";
import { join } from "node:path";

const busy = (pid: number) => new Error(`Catalogue publication already running (writer lock, PID ${pid}). Retry after the publisher exits.`);
const unsafeEntry = () => new Error("Expected a regular catalogue writer lock in a private directory.");
const code = (err: unknown) => (err as NodeJS.ErrnoException)?.code;

function sameFile(path: string, expected: BigIntStats) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return stat?.dev === expected.dev && stat.ino === expected.ino;
}

export function assertPrivateDirectory(path: string) {
  let fd: number;
  try { fd = openSync(path, fsFlags.O_RDONLY | fsFlags.O_DIRECTORY | fsFlags.O_NOFOLLOW); }
  catch (err) {
    if (code(err) === "ENOENT") throw err;
    throw new Error("Expected a private catalogue writer lock directory.");
  }
  try {
    const stat = fstatSync(fd);
    if (!process.getuid || stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0) {
      throw new Error("Expected a catalogue directory owned by the publisher without group or other write access.");
    }
  } finally { closeSync(fd); }
}

const bootId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function processStart(pid: number) {
  if (process.platform === "darwin") {
    const start = execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
      encoding: "utf8", env: { LC_ALL: "C", TZ: "UTC" }, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (!start) throw new Error("Unknown process start time.");
    return start;
  }
  // /proc/self always names this publisher. A numeric lookup is safe only
  // when procfs and kill(2) use the same PID namespace. NStgid lists the
  // process IDs from the procfs mount's namespace down to our own.
  if (pid !== process.pid) {
    const status = readFileSync("/proc/self/status", "utf8");
    const localPid = /^NStgid:[ \t]*(\d+)[ \t]*$/m.exec(status)?.[1];
    if (localPid !== String(process.pid)) throw new Error("Cannot map the writer PID in procfs.");
  }
  // Field 2 (comm) is parenthesized and may itself contain spaces or parentheses.
  const stat = readFileSync(`/proc/${pid === process.pid ? "self" : pid}/stat`, "utf8");
  const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
  if (!/^\d+$/.test(start)) throw new Error("Unknown process start time.");
  return start;
}

function processIdentity() {
  try {
    let boot: string, namespace: string;
    if (process.platform === "darwin") {
      boot = execFileSync("/usr/sbin/sysctl", ["-n", "kern.bootsessionuuid"], {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      namespace = "darwin";
    } else if (process.platform === "linux") {
      boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
      namespace = readlinkSync("/proc/self/ns/pid");
      if (!/^pid:\[\d+\]$/.test(namespace)) return;
    } else return;
    if (bootId.test(boot)) return { boot, namespace, start: processStart(process.pid) };
  } catch { /* An unidentifiable writer always requires manual stale recovery. */ }
}

type Owner = Partial<Record<"host" | "pid" | "boot" | "namespace" | "start", unknown>>;

function assertDeadOwner(fd: number) {
  let owner: Owner | null = null;
  try { owner = JSON.parse(readFileSync(fd, "utf8")); }
  catch (err) { if (!(err instanceof SyntaxError)) throw err; }
  const offline = new Error("Unknown catalogue writer lock owner. Offline recovery required.");
  if (owner?.host !== hostname() || typeof owner.pid !== "number" || !Number.isSafeInteger(owner.pid) ||
      owner.pid <= 0) throw offline;
  const here = processIdentity();
  const identified = here && typeof owner.boot === "string" && bootId.test(owner.boot) &&
    typeof owner.start === "string" && (process.platform === "darwin"
      ? /^[A-Za-z]{3} [A-Za-z]{3} [ \d]\d \d{2}:\d{2}:\d{2} \d{4}$/.test(owner.start)
      : /^\d+$/.test(owner.start));
  if (identified) {
    if (owner.namespace !== here.namespace) throw offline;
    // The supported state directory is machine-local, within a single PID namespace.
    if (owner.boot !== here.boot) return;
    try {
      if (owner.start !== processStart(owner.pid)) return; // PID was reused.
    } catch { /* Confirm disappearance with the OS below. */ }
  }
  try { process.kill(owner.pid, 0); }
  catch (err) {
    if (code(err) === "ESRCH" && identified) return;
    throw offline;
  }
  throw busy(owner.pid);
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

function installWriterLock(parent: string, directory: string, path: string) {
  assertPrivateDirectory(parent);
  // Keep our staging inode outside .publisher so a stale takeover cannot move it.
  const temp = join(parent, "writer.lock." + randomUUID());
  const fd = openSync(temp, "wx", 0o600);
  let linked = false;
  try {
    writeFileSync(fd, JSON.stringify({ pid: process.pid, host: hostname(), timestamp: Date.now(),
      nonce: randomUUID(), ...processIdentity() }));
    fsyncSync(fd);
    const stat = fstatSync(fd, { bigint: true });
    for (let attempt = 0; attempt < 8; attempt++) {
      try { mkdirSync(directory, { mode: 0o700 }); }
      catch (err) { if (code(err) !== "EEXIST") throw err; }
      try {
        assertPrivateDirectory(directory);
        linkSync(temp, path);
        linked = true;
        return { fd, stat };
      } catch (err) {
        if (code(err) === "ENOENT") continue;
        if (code(err) !== "EEXIST") throw err;
        retireStale(directory, path);
      }
    }
    throw new Error("Catalogue writer lock changed repeatedly. Retry publication.");
  } finally {
    if (!linked) closeSync(fd);
    unlinkSync(temp);
  }
}

// Signals are process-wide. Wait for all in-flight first activations before
// exiting, including when separate state directories are used in one process.
let activating = 0;
let pendingExit: number | undefined;

export async function finishActivation<T>(activate: () => Promise<T>) {
  activating++;
  try { return await activate(); }
  finally {
    activating--;
    if (activating === 0 && pendingExit !== undefined) process.exit(pendingExit);
  }
}

/** The parent is private local disk, also when Blob holds the catalogue. */
export function acquirePublicationLock(parent: string) {
  const directory = join(parent, ".publisher");
  const path = join(directory, "writer.lock");
  const { fd, stat } = installWriterLock(parent, directory, path);
  const onSignal = (signal: NodeJS.Signals) => {
    const exitCode = 128 + constants.signals[signal];
    if (activating === 0) process.exit(exitCode);
    pendingExit ??= exitCode;
  };
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
  let released = false;
  function release() {
    if (released) return;
    released = true;
    process.off("exit", release);
    for (const signal of signals) process.off(signal, onSignal);
    try {
      if (lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() && sameFile(path, stat)) unlinkSync(path);
    } finally { closeSync(fd); }
  }
  process.once("exit", release);
  for (const signal of signals) process.on(signal, onSignal);
  return release;
}
