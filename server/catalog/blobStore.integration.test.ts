import { randomUUID } from "node:crypto";
import { BlobError, BlobPreconditionFailedError, del, get, put } from "@vercel/blob";
import { expect, it } from "vitest";

// Explicit opt-in. Only this run's randomly named scratch object may be changed.
it.skipIf(process.env.TCG_CATALOG_BLOB_INTEGRATION !== "1")(
  "reads a private scratch write immediately and enforces create-only and ETag preconditions",
  async () => {
    const token = process.env.TCG_CATALOG_SCRATCH_BLOB_TOKEN;
    if (!token?.trim() || [process.env.TCG_CATALOG_BLOB_TOKEN, process.env.BLOB_READ_WRITE_TOKEN,
      process.env.TCG_CATALOG_READ_TOKEN, process.env.CALENDAR_SYNC_TOKEN].includes(token)) {
      throw new Error("Supply a dedicated private scratch store credential.");
    }
    const path = "catalogue-contract-tests/" + randomUUID() + ".json";
    const options = { access: "private", token, addRandomSuffix: false } as const;
    const first = JSON.stringify({ title: "Mica Folio Fair" });
    const next = JSON.stringify({ title: "Mica Folio Weekend" });

    async function read() {
      const result = await get(path, { access: "private", token, useCache: false });
      if (!result || result.statusCode !== 200) throw new Error("Missing scratch blob.");
      return { text: await new Response(result.stream).text(), etag: result.blob.etag };
    }

    let created = false;
    try {
      await put(path, first, { ...options, allowOverwrite: false });
      created = true;
      const stored = await read();
      expect(stored.text).toBe(first);
      expect(Boolean(stored.etag)).toBe(true);
      await expect(put(path, next, { ...options, allowOverwrite: false })).rejects.toBeInstanceOf(BlobError);
      await put(path, next, { ...options, allowOverwrite: true, ifMatch: stored.etag });
      await expect(put(path, first, { ...options, allowOverwrite: true, ifMatch: stored.etag }))
        .rejects.toBeInstanceOf(BlobPreconditionFailedError);
      expect((await read()).text).toBe(next);
    } catch {
      throw new Error("Private scratch store contract check failed.");
    } finally {
      try { if (created) await del(path, { token }); }
      catch { throw new Error("Private scratch store cleanup failed."); }
    }
  }, 60_000,
);
