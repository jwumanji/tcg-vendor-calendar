import { fork, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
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
    expect(() => acquirePublicationLock(dir)).toThrow(/publication already running/);
    expect(JSON.parse(await readFile(path, "utf8")).nonce).toBe(owner.nonce);
  } finally { release(); }
  const next = acquirePublicationLock(dir);
  try {
    release();
    expect(() => acquirePublicationLock(dir)).toThrow(/publication already running/);
  } finally { next(); }
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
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
function childPublisher(hook = "") {
  const module = pathToFileURL(resolve("server/catalog/lock.ts")).href;
  const program = `
    import { acquirePublicationLock } from ${JSON.stringify(module)};
    try {
      const release = acquirePublicationLock(process.argv[1]);
      process.send("acquired");
      process.on("message", () => { release(); process.exit(0); });
    } catch (err) { process.send(err.message); process.disconnect(); }
  `;
  const execArgv = hook ? ["--import", "data:text/javascript," + encodeURIComponent(hook)] : [];
  return fork("--eval", [program, dir], { execArgv: [...execArgv, "--input-type=module"], silent: true });
}

it("bounds retries when the lock directory keeps disappearing during acquisition", async () => {
  const hook = `
    import fs from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    const open = fs.openSync;
    let misses = 0;
    fs.openSync = (file, ...args) => {
      if (file !== ${JSON.stringify(path)}) return open(file, ...args);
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

it("leaves a live successor in place when two contenders both observed the same dead PID", async () => {
  const dead = spawnSync(process.execPath, ["-e", ""], { stdio: "ignore" });
  expect(dead.status).toBe(0);
  await mkdir(join(dir, ".publisher"));
  await writeFile(path, JSON.stringify({ pid: dead.pid, host: hostname(), nonce: randomUUID(), timestamp: Date.now() }));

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
