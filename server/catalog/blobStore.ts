import { BlobPreconditionFailedError, get, put } from "@vercel/blob";
import { blobGenerationKey, canonical, parsePointer, type CatalogStore } from "./store.ts";

const prefix = "calendar-catalog/v1";
const current = prefix + "/current.json";
const unavailable = () => new Error("Private catalogue storage unavailable.");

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

  return {
    async readPointer() {
      const blob = await readBlob(current);
      if (!blob) return null;
      const pointer = parsePointer(blob.text, "blob");
      if (!pointer || !blob.etag?.trim() || blob.etag === "*") throw unavailable();
      return { pointer, etag: blob.etag };
    },
    async readArtifact(pointer, name) {
      const blob = await readBlob(prefix + "/generations/" + pointer.generation + "/" + name);
      if (!blob) throw unavailable();
      return blob.text;
    },
    async commit(previous, metadata, files) {
      if (previous && !previous.etag) throw unavailable();
      const generation = blobGenerationKey(metadata);
      for (const [name, text] of Object.entries(files)) {
        await writeImmutable(prefix + "/generations/" + generation + "/" + name, text);
      }
      try {
        await put(current, canonical({ ...metadata, generation }), {
          ...writeOptions, ...(previous ? { allowOverwrite: true, ifMatch: previous.etag } : { allowOverwrite: false }),
        });
      } catch (err) {
        if (err instanceof BlobPreconditionFailedError || (!previous && await readBlob(current))) {
          throw new Error("Catalogue publication conflict. Read the active release before retrying.");
        }
        throw unavailable();
      }
    },
  };
}
