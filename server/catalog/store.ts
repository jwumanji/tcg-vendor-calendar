import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, readFile, readdir, realpath, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { createBlobStore } from "./blobStore.ts";
import { canonical, parsePointer, type CatalogStore, type Pointer } from "./generation.ts";
import { assertPrivateDirectory } from "./lock.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const missing = (err: unknown) => (err as NodeJS.ErrnoException)?.code === "ENOENT";

async function physicalPath(path: string): Promise<string> {
  try { return await realpath(path); }
  catch (err) {
    if (!missing(err)) throw err;
    return join(await physicalPath(dirname(path)), basename(path));
  }
}

export async function stateDirectory() {
  const fallback = join(homedir(), ".local", "state", "tcg-vendor-calendar", "catalogue");
  const setting = process.env.TCG_CATALOG_STATE_DIR ?? fallback;
  if (!setting.trim() || /[\u0000\uD800-\uDFFF]/u.test(setting)) throw new Error("Expected private catalogue state directory.");
  const configured = resolve(setting);
  const dir = await physicalPath(configured);
  for (const served of [root, join(root, "public"), join(root, "dist"), join(root, "node_modules/vite/dist/client")]) {
    const path = resolve(served);
    const physical = await physicalPath(path);
    if (configured === path || configured.startsWith(path + sep) || dir === physical || dir.startsWith(physical + sep)) {
      throw new Error("Catalogue state must be outside served directories.");
    }
  }
  return dir;
}

async function durableFile(path: string, text: string) {
  const file = await open(path, "wx", 0o600);
  try { await file.writeFile(text, "utf8"); await file.sync(); }
  finally { await file.close(); }
}

async function syncDirectory(path: string) {
  const directory = await open(path, "r");
  try { await directory.sync(); }
  finally { await directory.close(); }
}

export async function ensureStateDirectory(dir: string) {
  const firstCreated = await mkdir(dir, { mode: 0o700, recursive: true });
  if (firstCreated) {
    for (let path = dir; path !== dirname(firstCreated); path = dirname(path)) await syncDirectory(dirname(path));
  }
}

function localStore(dir: string): CatalogStore {
  const current = join(dir, "current.json");
  async function activate(pointer: Pointer | null) {
    const temporary = join(dir, ".pointer-" + randomUUID());
    await durableFile(temporary, canonical(pointer));
    await rename(temporary, current);
    await syncDirectory(dir);
  }
  return {
    localDirectory: dir,
    async readPointer() {
      try { assertPrivateDirectory(dir); }
      catch (err) { if (missing(err)) return null; throw err; }
      let text: string;
      try { text = await readFile(current, "utf8"); }
      catch (err) {
        if (!missing(err)) throw err;
        const names = await readdir(dir).catch(err => { if (missing(err)) return []; throw err; });
        if (names.some(name => name.startsWith("release-"))) {
          throw new Error("Missing catalogue activation pointer. Restore the private state.");
        }
        return null;
      }
      const pointer = parsePointer(text, "local");
      return pointer && { pointer };
    },
    readArtifact: (pointer, name) => readFile(join(dir, pointer.generation, name), "utf8"),
    async commit(previous, metadata, files) {
      if (!previous) await activate(null);
      const generation = await mkdtemp(join(dir, "release-"));
      for (const [name, text] of Object.entries(files)) await durableFile(join(generation, name), text);
      await syncDirectory(generation);
      await syncDirectory(dir);
      await activate({ ...metadata, generation: basename(generation) });
    },
  };
}

export type StoreName = "local" | "blob";

export function storeName(value = process.env.TCG_CATALOG_STORE ?? "local"): StoreName {
  if (value !== "local" && value !== "blob") throw new Error("Choose local or blob for the catalogue store.");
  return value;
}

let blob: { token: string; store: ReturnType<typeof createBlobStore> } | undefined;

export function catalogBlobStore() {
  const token = process.env.TCG_CATALOG_BLOB_TOKEN;
  if (!token?.trim()) throw new Error("Blob publication and reads require TCG_CATALOG_BLOB_TOKEN.");
  if (token === process.env.BLOB_READ_WRITE_TOKEN || token === process.env.CALENDAR_SYNC_TOKEN ||
      token === process.env.TCG_CATALOG_READ_TOKEN) throw new Error("Catalogue storage requires a separate credential.");
  if (blob?.token !== token) blob = { token, store: createBlobStore(token) };
  return blob.store;
}

export async function catalogStore(selection?: StoreName): Promise<CatalogStore> {
  if (storeName(selection) === "local") return localStore(await stateDirectory());
  return catalogBlobStore();
}
