import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acquirePublicationLock } from "./lock.ts";
import { publishCatalog, readCatalog } from "./release.ts";

let dir: string, path: string;
const longAgo = () => Date.now() - 7 * 24 * 60 * 60 * 1000;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "folio-lock-"));
  path = join(dir, ".publisher", "writer.lock");
  vi.stubEnv("TCG_CATALOG_STATE_DIR", dir);
  vi.stubEnv("TCG_CATALOG_STORE", "local");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it("takes an exclusive private lock, protects a live PID regardless of age, and releases once", async () => {
  const release = acquirePublicationLock(dir);
  try {
    const owner = JSON.parse(await readFile(path, "utf8"));
    expect(owner).toMatchObject({ pid: process.pid, host: hostname(), timestamp: expect.any(Number), nonce: expect.any(String) });
    await writeFile(path, JSON.stringify({ ...owner, timestamp: longAgo() }));
    expect(() => acquirePublicationLock(dir)).toThrow(new RegExp("publication already running.*" + process.pid));
    expect(JSON.parse(await readFile(path, "utf8")).nonce).toBe(owner.nonce);
  } finally { release(); }
  const next = acquirePublicationLock(dir);
  try {
    release();
    expect(() => acquirePublicationLock(dir)).toThrow(/publication already running/);
  } finally { next(); }
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
});

it.each(["state", "lock"])("rejects a pre-existing group-writable %s directory", async target => {
  await mkdir(join(dir, ".publisher"), { mode: 0o700 });
  await chmod(target === "state" ? dir : join(dir, ".publisher"), 0o770);
  await expect(publishCatalog([])).rejects.toThrow(/owned by the publisher/);
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
});

it.runIf(process.platform === "linux")("distinguishes a reused PID, prior boot, and foreign PID namespace", async () => {
  const release = acquirePublicationLock(dir);
  const owner = JSON.parse(await readFile(path, "utf8"));
  release();
  expect(owner.start).toMatch(/^\d+$/);
  await writeFile(path, JSON.stringify({ ...owner, namespace: "pid:[0]" }));
  expect(() => acquirePublicationLock(dir)).toThrow(/Offline recovery/);
  for (const stale of [{ ...owner, start: "0" }, { ...owner, boot: randomUUID() }]) {
    await writeFile(path, JSON.stringify(stale));
    acquirePublicationLock(dir)();
  }
});

it("requires offline recovery for incomplete or foreign locks at every age", async () => {
  await mkdir(join(dir, ".publisher"));
  await writeFile(path, "");
  await utimes(path, new Date(longAgo()), new Date(longAgo()));
  expect(() => acquirePublicationLock(dir)).toThrow(/Offline recovery/);
  for (const timestamp of [Date.now(), longAgo()]) {
    const owner = JSON.stringify({ pid: process.pid, host: "fictional-folio-host", nonce: randomUUID(), timestamp });
    await writeFile(path, owner);
    expect(() => acquirePublicationLock(dir)).toThrow(/Offline recovery/);
    expect(await readFile(path, "utf8")).toBe(owner);
  }
});

it("lets a paused publisher finish after its recorded host stops matching", async () => {
  const before = await publishCatalog([]);
  const source = join(dir, "schedule.json");
  await writeFile(source, JSON.stringify([{ id: "folio", name: "Folio Fair", date_status: "tba" }]));
  const hook = `
    import fs from "node:fs/promises";
    import { syncBuiltinESMExports } from "node:module";
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      if (to.endsWith("/current.json")) {
        process.send("prepared");
        await new Promise(resolve => process.once("message", resolve));
      }
      return rename(from, to);
    };
    syncBuiltinESMExports();
  `;
  const child = fork(resolve("scripts/publish-calendar-catalog.ts"), ["--file", source], {
    execArgv: ["--import", "data:text/javascript," + encodeURIComponent(hook)], silent: true,
  });
  const exited = once(child, "exit");
  try {
    expect((await Promise.race([once(child, "message"), exited]))[0]).toBe("prepared");
    const owner = JSON.parse(await readFile(path, "utf8"));
    await writeFile(path, JSON.stringify({ ...owner, host: "former-folio-host", timestamp: longAgo() }));
    await expect(publishCatalog([])).rejects.toThrow(/Offline recovery/);
    expect(await readCatalog()).toEqual(before);
    child.send("resume");
    expect((await exited)[0]).toBe(0);
    expect(await readCatalog()).toMatchObject({ revision: 2, editions: [{ id: "folio" }] });
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
});

it("rejects a symlinked lock directory without creating an external lock", async () => {
  const other = await mkdtemp(join(tmpdir(), "folio-other-"));
  try {
    await symlink(other, join(dir, ".publisher"), "dir");
    expect(() => acquirePublicationLock(dir)).toThrow(/lock directory/);
    expect(await readdir(other)).toEqual([]);
  } finally { await rm(other, { recursive: true, force: true }); }
});

it("rejects a dangling symlink and a directory at the lock entry", async () => {
  await mkdir(join(dir, ".publisher"));
  await symlink(join(dir, "absent"), path);
  expect(() => acquirePublicationLock(dir)).toThrow(/regular catalogue writer lock/);
  await rm(path);
  await mkdir(path);
  expect(() => acquirePublicationLock(dir)).toThrow(/regular catalogue writer lock/);
});

it("removes the lock when publication throws and allows the next publication", async () => {
  await expect(publishCatalog({})).rejects.toThrow(/Expected array/);
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  expect((await publishCatalog([])).revision).toBe(1);
});

// Run a native Node publisher in a separate process. IPC coordinates the exact
// acquisition or takeover boundary without a listener or a timing-based race.
function childPublisher(hook = "", finishOnSignal = false) {
  const module = pathToFileURL(resolve("server/catalog/lock.ts")).href;
  const program = `
    import { acquirePublicationLock, finishActivation } from ${JSON.stringify(module)};
    try {
      const release = acquirePublicationLock(process.argv[1]);
      const wait = () => new Promise(resolve => {
        process.send("acquired");
        process.once("message", resolve);
      });
      if (${finishOnSignal}) {
        process.on("SIGTERM", () => process.send("deferred"));
        await finishActivation(wait);
      } else await wait();
      release();
      process.exit(0);
    } catch (err) { process.send(err.message); process.disconnect(); }
  `;
  const execArgv = hook ? ["--import", "data:text/javascript," + encodeURIComponent(hook)] : [];
  return fork("--eval", [program, dir], { execArgv: [...execArgv, "--input-type=module"], silent: true });
}

it.runIf(process.platform === "linux")("recovers a crashed writer without permission to inspect PID 1", async () => {
  const child = childPublisher(`
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const readlink = fs.readlinkSync;
    fs.readlinkSync = (path, ...args) => {
      if (path === "/proc/1/ns/pid") throw Object.assign(new Error("Permission denied"), { code: "EACCES" });
      return readlink(path, ...args);
    };
    syncBuiltinESMExports();
  `);
  const exited = once(child, "exit");
  try {
    expect((await Promise.race([once(child, "message"), exited]))[0]).toBe("acquired");
    expect(() => acquirePublicationLock(dir)).toThrow(/already running/);
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
  acquirePublicationLock(dir)();
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
});

it.runIf(process.platform === "linux")("protects a live writer when procfs uses ancestor PID numbers", async () => {
  const release = acquirePublicationLock(dir);
  const child = childPublisher(`
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const read = fs.readFileSync;
    const readlink = fs.readlinkSync;
    fs.readlinkSync = (path, ...args) => path === "/proc/1/ns/pid" ? "pid:[0]" : readlink(path, ...args);
    fs.readFileSync = (path, ...args) => {
      if (path === "/proc/self/status") return "NStgid:\\t" + process.pid + "\\t" + process.pid + "\\n";
      if (path === "/proc/${process.pid}/stat") return "${process.pid} (unrelated) " + Array(20).fill("0").join(" ");
      return read(path, ...args);
    };
    syncBuiltinESMExports();
  `);
  const exited = once(child, "exit");
  try {
    expect((await Promise.race([once(child, "message"), exited]))[0]).toMatch(/already running/);
  } finally {
    child.kill("SIGKILL");
    await exited;
    release();
  }
});

it("exposes a complete owner record as soon as exclusive acquisition succeeds", async () => {
  const gate = join(dir, "finish-link");
  const hook = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const link = fs.linkSync;
    fs.linkSync = (...args) => {
      link(...args);
      process.send("linked");
      const wait = new Int32Array(new SharedArrayBuffer(4));
      while (!fs.existsSync(${JSON.stringify(gate)})) Atomics.wait(wait, 0, 0, 10);
    };
    syncBuiltinESMExports();
  `;
  const child = childPublisher(hook);
  const exited = once(child, "exit");
  try {
    expect((await Promise.race([once(child, "message"), exited]))[0]).toBe("linked");
    expect(() => acquirePublicationLock(dir)).toThrow(new RegExp("already running.*" + child.pid));
    const acquired = once(child, "message");
    await writeFile(gate, "");
    expect((await Promise.race([acquired, exited]))[0]).toBe("acquired");
    child.send("release");
    expect((await exited)[0]).toBe(0);
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
});

it("finishes a protected publication before honoring termination", async () => {
  const child = childPublisher("", true);
  const exited = once(child, "exit");
  try {
    expect((await Promise.race([once(child, "message"), exited]))[0]).toBe("acquired");
    const deferred = once(child, "message");
    child.kill("SIGTERM");
    expect((await Promise.race([deferred, exited]))[0]).toBe("deferred");
    expect(() => acquirePublicationLock(dir)).toThrow(/already running/);
    child.send("finish");
    expect((await exited)[0]).toBe(143);
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
});

it("bounds retries when the lock directory keeps disappearing during acquisition", async () => {
  const hook = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const link = fs.linkSync;
    let misses = 0;
    fs.linkSync = (file, dest) => {
      if (dest !== ${JSON.stringify(path)}) return link(file, dest);
      if (++misses > 50) throw new Error("Exceeded the retry budget");
      throw Object.assign(new Error("Directory moved"), { code: "ENOENT" });
    };
    syncBuiltinESMExports();
  `;
  const child = childPublisher(hook);
  const exited = once(child, "exit");
  try {
    expect((await Promise.race([once(child, "message"), exited]))[0]).toMatch(/lock changed repeatedly/);
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
});

it.runIf(process.platform === "linux")("leaves a live successor in place when two contenders both observed the same dead PID", async () => {
  const dead = childPublisher();
  const stopped = once(dead, "exit");
  try {
    expect((await Promise.race([once(dead, "message"), stopped]))[0]).toBe("acquired");
  } finally {
    dead.kill("SIGKILL");
    await stopped;
  }

  const gate = join(dir, "resume");
  const hook = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const rename = fs.renameSync;
    fs.renameSync = (...args) => {
      process.send("before rename");
      const wait = new Int32Array(new SharedArrayBuffer(4));
      while (!fs.existsSync(${JSON.stringify(gate)})) Atomics.wait(wait, 0, 0, 10);
      return rename(...args);
    };
    syncBuiltinESMExports();
  `;
  const child = childPublisher(hook);
  const exited = once(child, "exit");
  let release;
  try {
    expect((await Promise.race([once(child, "message"), exited]))[0]).toBe("before rename");
    release = acquirePublicationLock(dir);
    const winner = await readFile(path, "utf8");
    const message = once(child, "message");
    await writeFile(gate, "");
    expect((await Promise.race([message, exited]))[0]).toMatch(/publication already running/);
    expect(await readFile(path, "utf8")).toBe(winner);
    expect(() => acquirePublicationLock(dir)).toThrow(/publication already running/);
  } finally {
    release?.();
    child.kill("SIGKILL");
    await exited;
  }
});

it.each(["SIGINT", "SIGTERM"] as const)("releases its own lock on %s", async signal => {
  const child = childPublisher();
  const exited = once(child, "exit");
  try {
    expect((await Promise.race([once(child, "message"), exited]))[0]).toBe("acquired");
    child.kill(signal);
    await exited;
    await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    child.kill("SIGKILL");
    await exited;
  }
});
