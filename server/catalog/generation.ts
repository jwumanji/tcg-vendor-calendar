import { createHash } from "node:crypto";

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
