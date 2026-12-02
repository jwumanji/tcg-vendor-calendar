import { fork, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acquirePublicationLock } from "./lock.ts";
import { publishCatalog } from "./release.ts";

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

it("waits out a fresh foreign or incomplete lock and takes over an expired foreign lock by rename", async () => {
  await mkdir(join(dir, ".publisher"));
  await writeFile(path, "");
  expect(() => acquirePublicationLock(dir)).toThrow(/publication already running/);
  const owner = { pid: process.pid, host: "fictional-folio-host", nonce: randomUUID(), timestamp: Date.now() };
  await writeFile(path, JSON.stringify(owner));
  expect(() => acquirePublicationLock(dir)).toThrow(/publication already running/);
  await writeFile(path, JSON.stringify({ ...owner, timestamp: longAgo() }));
  const release = acquirePublicationLock(dir);
  try { expect(JSON.parse(await readFile(path, "utf8")).nonce).not.toBe(owner.nonce); }
  finally { release(); }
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
