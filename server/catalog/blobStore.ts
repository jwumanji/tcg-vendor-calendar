import { randomUUID } from "node:crypto";
import { BlobPreconditionFailedError, get, list, put } from "@vercel/blob";
import { blobGenerationKey, canonical, parsePointer, type CatalogStore, type Pointer } from "./generation.ts";
import { finishActivation } from "./lock.ts";

const prefix = "calendar-catalog/v1";
const current = prefix + "/current.json";
const initialization = prefix + "/initialization.json";
const preparing = canonical({ state: "preparing" });
const unavailable = () => new Error("Private catalogue storage unavailable.");
class PublicationConflict extends Error {}
const conflict = () => new PublicationConflict("Catalogue publication conflict. Read the active release before retrying.");

function storageTag(etag?: string) {
  if (!etag || etag !== etag.trim() || etag === "*") throw unavailable();
  return etag;
}

export function createBlobStore(token: string) {
  const writeOptions = { access: "private", token, addRandomSuffix: false, contentType: "application/json", cacheControlMaxAge: 60 } as const;

  async function readBlob(path: string) {
    try {
      const result = await get(path, { access: "private", token, useCache: path !== current && path !== initialization });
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

  async function isUnpublished() {
    const record = await readBlob(initialization);
    if (record?.text === preparing) return true;
    if (!record) {
      // Older stores can have published generations without an initialization record.
      try {
        const result = await list({ prefix: prefix + "/", limit: 1, token });
        if (result.blobs.length === 0 && !result.hasMore) return true;
      } catch { throw unavailable(); }
    }
    return false;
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

  async function createFirstPointer(candidate: string) {
    try { await writeConditional(current, candidate); }
    catch (err) {
      if (err instanceof PublicationConflict) throw err;
      await writeConditional(current, candidate);
    }
  }

  const store: CatalogStore = {
    async readPointer() {
      let blob = await readBlob(current);
      if (!blob) {
        if (await isUnpublished()) return null;
        blob = await readBlob(current);
        if (!blob) throw new Error("Missing catalogue activation pointer. Restore the private state.");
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
        await finishActivation(async () => {
          await writeConditional(initialization, canonical({ generation, publisher: randomUUID() }), preparingTag);
          await createFirstPointer(candidate);
        });
      } else {
        await writeConditional(current, candidate, previousTag);
      }
    },
  };

  async function recoverFirstActivation(validate: (generation: string, catalog: string, ledger: string) => Pointer) {
    if (await readBlob(current)) throw new Error("Catalogue already has an activation pointer.");
    const seal = await readBlob(initialization);
    let record: { generation?: unknown; publisher?: unknown } | null;
    try { record = JSON.parse(seal?.text ?? "null"); }
    catch { throw unavailable(); }
    const generation = record?.generation;
    const publisher = record?.publisher;
    if (typeof generation !== "string" || !/^[a-f0-9]{64}$/.test(generation) ||
        typeof publisher !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(publisher) ||
        seal?.text !== canonical({ generation, publisher })) {
      throw new Error("First activation requires a sealed generation.");
    }
    // Old seals also contain only the generation hash. Reconstruct its inputs
    // from the sealed bytes and require proof that no later revision was staged.
    const generations = prefix + "/generations/";
    const base = generations + generation + "/";
    const catalog = await readBlob(base + "catalog.json");
    const ledger = await readBlob(base + "ledger.json");
    if (!catalog || !ledger) throw unavailable();
    let pointer: Pointer;
    try { pointer = validate(generation, catalog.text, ledger.text); }
    catch { throw new Error("Cannot validate the sealed first catalogue generation."); }

    const other = new Set<string>();
    let cursor: string | undefined;
    do {
      let page;
      try { page = await list({ prefix: generations, cursor, token }); }
      catch { throw unavailable(); }
      for (const blob of page.blobs) {
        const match = /^([a-f0-9]{64})\/(catalog|ledger|review)\.json$/.exec(blob.pathname.slice(generations.length));
        if (!match) throw unavailable();
        if (match[1] !== generation) other.add(match[1]);
      }
      if (page.hasMore && (!page.cursor || cursor === page.cursor)) throw unavailable();
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    for (const key of other) {
      const artifact = await readBlob(generations + key + "/catalog.json");
      let revision;
      try { revision = JSON.parse(artifact?.text ?? "null")?.revision; } catch { throw unavailable(); }
      if (revision !== 1) throw new Error("Later or unknown catalogue history. Restore the last active pointer from backup.");
    }
    await finishActivation(() => createFirstPointer(canonical(pointer)));
    return pointer;
  }
  return { ...store, recoverFirstActivation };
}
