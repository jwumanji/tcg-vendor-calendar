import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, open, readFile, readdir, realpath, rename } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const hashPattern = /^[a-f0-9]{64}$/;

export const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Compact ECMAScript JSON, recursively ordering member names by UTF-16 code units. */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
      : item);
}

export interface Generation {
  revision: number;
  digest: string;
  ledgerDigest: string;
  reviewDigest?: string;
}

export interface Pointer extends Generation {
  generation: string;
}

export interface ActiveGeneration {
  pointer: Pointer;
  /** Storage ETag observed with the pointer bytes, never the public release digest. */
  etag?: string;
}

export type Artifact = "catalog.json" | "ledger.json" | "review.json";
export type Artifacts = Record<"catalog.json" | "ledger.json", string> & { "review.json"?: string };
export interface CatalogStore {
  localDirectory?: string;
  readPointer(): Promise<ActiveGeneration | null>;
  readArtifact(pointer: Pointer, name: Artifact): Promise<string>;
  commit(previous: ActiveGeneration | null, generation: Generation, files: Artifacts): Promise<void>;
}

export function parsePointer(text: string, store: "blob" | "local"): Pointer | null {
  let value: unknown;
  try { value = JSON.parse(text); } catch { /* Report corrupt storage without reflecting its contents. */ }
  if (value === null && store === "local") return null; // Local first-preparation marker.
  const isHash = (v: unknown): v is string => typeof v === "string" && hashPattern.test(v);
  const p = value as Partial<Record<keyof Pointer, unknown>> | null | undefined;
  if (!p || typeof p.revision !== "number" || !Number.isSafeInteger(p.revision) || p.revision < 1 ||
      !isHash(p.digest) || !isHash(p.ledgerDigest) || (p.reviewDigest !== undefined && !isHash(p.reviewDigest)) ||
      typeof p.generation !== "string") {
    throw new Error("Invalid catalogue activation pointer.");
  }
  const pointer = { generation: p.generation, revision: p.revision, digest: p.digest, ledgerDigest: p.ledgerDigest,
    ...(p.reviewDigest && { reviewDigest: p.reviewDigest }) };
  const validGeneration = store === "local" ? /^release-[A-Za-z0-9]{6}$/.test(pointer.generation)
    : pointer.generation === blobGenerationKey(pointer);
  if (!validGeneration) throw new Error("Invalid catalogue activation pointer.");
  return pointer;
}

/** Identical public payloads can have different private identity or review histories. */
export function blobGenerationKey({ revision, digest, ledgerDigest, reviewDigest }: Generation) {
  return sha256(canonical({ revision, digest, ledgerDigest, reviewDigest }));
}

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

export async function catalogStore(selection?: StoreName): Promise<CatalogStore> {
  if (storeName(selection) === "local") return localStore(await stateDirectory());
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token?.trim()) throw new Error("Blob publication and reads require BLOB_READ_WRITE_TOKEN.");
  return (await import("./blobStore.ts")).createBlobStore(token);
}
