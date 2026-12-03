import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { publishCatalog, recoverFirstActivation } from "../server/catalog/release.ts";
import { storeName } from "../server/catalog/store.ts";

async function jsonFile(path: string | URL): Promise<unknown> {
  const text = await readFile(path, "utf8");
  try { return JSON.parse(text); }
  catch { throw new Error(`Invalid JSON in ${path}.`); }
}

try {
  const { values } = parseArgs({ options: {
    "recover-first-activation": { type: "boolean" },
    store: { type: "string" }, file: { type: "string" }, "dry-run": { type: "boolean" }, resolutions: { type: "string" },
  } });
  const store = storeName(values.store);
  if (values["recover-first-activation"]) {
    if (store !== "blob" || values.file !== undefined || values.resolutions !== undefined || values["dry-run"]) {
      throw new Error("First activation recovery requires the Blob store and no publication inputs.");
    }
    const { generation, revision, digest } = await recoverFirstActivation();
    console.log(JSON.stringify({ generation, revision, digest }));
  } else {
    const source = await jsonFile(values.file ?? new URL("../data/events.json", import.meta.url));
    const review = values.resolutions === undefined ? undefined : await jsonFile(values.resolutions);
    const { sourceKey, revision, editionCount, occurrenceCount, digest } =
      await publishCatalog(source, { store, dryRun: values["dry-run"], review });
    console.log(JSON.stringify({ dryRun: values["dry-run"] ?? false, sourceKey, revision, editionCount, occurrenceCount, digest }));
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : "Publication failed.");
  process.exitCode = 1;
}
