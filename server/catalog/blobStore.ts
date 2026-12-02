import { randomUUID } from "node:crypto";
import { BlobPreconditionFailedError, get, list, put } from "@vercel/blob";
import { blobGenerationKey, canonical, parsePointer, type CatalogStore } from "./store.ts";

const prefix = "calendar-catalog/v1";
const current = prefix + "/current.json";
const initialization = prefix + "/initialization.json";
const preparing = canonical({ state: "preparing" });
const unavailable = () => new Error("Private catalogue storage unavailable.");
const conflict = () => new Error("Catalogue publication conflict. Read the active release before retrying.");

function storageTag(etag?: string) {
  if (!etag || etag !== etag.trim() || etag === "*") throw unavailable();
  return etag;
}

export function createBlobStore(token: string): CatalogStore {
  const writeOptions = { access: "private", token, addRandomSuffix: false, contentType: "application/json", cacheControlMaxAge: 60 } as const;

  async function readBlob(path: string) {
    try {
      const result = await get(path, { access: "private", token, useCache: false });
      if (!result) return null;
      if (result.statusCode !== 200) throw unavailable();
      const bytes = await new Response(result.stream).arrayBuffer();
      const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
      return { text, etag: result.blob.etag };
    } catch {
      // SDK and stream errors may include private request details.
      throw unavailable();
    }
  }

  async function writeImmutable(path: string, text: string) {
    try {
      await put(path, text, { ...writeOptions, allowOverwrite: false });
    } catch {
      // An interrupted or competing publication may already have written these bytes.
      if ((await readBlob(path))?.text !== text) throw unavailable();
    }
  }

  async function assertUnpublished() {
    const record = await readBlob(initialization);
    if (record?.text === preparing) return;
    if (!record) {
      // Older stores can have published generations without an initialization record.
      try {
        const result = await list({ prefix: prefix + "/", limit: 1, token });
        if (result.blobs.length === 0 && !result.hasMore) return;
      } catch { throw unavailable(); }
    }
    throw new Error("Missing catalogue activation pointer. Restore the private state.");
  }

  async function writeConditional(path: string, candidate: string, etag?: string) {
    try {
      const result = await put(path, candidate, {
        ...writeOptions, ...(etag ? { allowOverwrite: true, ifMatch: etag } : { allowOverwrite: false }),
      });
      return result.etag;
    } catch (err) {
      const active = await readBlob(path);
      if (active?.text === candidate) return active.etag;
      if (err instanceof BlobPreconditionFailedError || (active && active.etag !== etag)) throw conflict();
      throw unavailable();
    }
  }

  return {
    async readPointer() {
      const blob = await readBlob(current);
      if (!blob) {
        await assertUnpublished();
        return null;
      }
      const pointer = parsePointer(blob.text, "blob");
      if (!pointer) throw unavailable();
      return { pointer, etag: storageTag(blob.etag) };
    },
    async readArtifact(pointer, name) {
      const blob = await readBlob(prefix + "/generations/" + pointer.generation + "/" + name);
      if (!blob) throw unavailable();
      return blob.text;
    },
    async commit(previous, metadata, files) {
      const previousTag = previous ? storageTag(previous.etag) : undefined;
      const preparingTag = previous ? undefined : storageTag(await writeConditional(initialization, preparing));
      const generation = blobGenerationKey(metadata);
      for (const [name, text] of Object.entries(files)) {
        await writeImmutable(prefix + "/generations/" + generation + "/" + name, text);
      }
      const candidate = canonical({ ...metadata, generation });
      if (preparingTag) {
        // Seal first activation once, even if competing candidates are identical.
        // A paused initializer can never recreate a subsequently deleted pointer.
        await writeConditional(initialization, canonical({ generation, publisher: randomUUID() }), preparingTag);
      }
      await writeConditional(current, candidate, previousTag);
    },
  };
}
