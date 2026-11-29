// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { stages, STORAGE_KEY } from "./storage";
import { SYNC_SETTINGS_KEY } from "./hooks/useCalendarSync";
import { download } from "./utils";

vi.mock("./utils", async (importOriginal) => ({ ...(await importOriginal<typeof import("./utils")>()), download: vi.fn() }));

let root: Root;
let host: HTMLElement;
let mobile: boolean;
const awardId = "r-awardx";
const award = "[data-event-id='r-awardx']";
const collect = "[data-event-id='r-sunday']";
const entries = () => JSON.parse(localStorage.getItem(STORAGE_KEY)!);
const syncTime = "2026-11-29T10:30:02.000Z";
const emptyFeed = () => Response.json({ version: 1, timeZone: "Asia/Ho_Chi_Minh", updatedAt: null, items: [] });
const syncSuccess = () => Response.json({ updatedAt: syncTime, count: 2 }, { headers: { ETag: '"saved"' } });
const one = <T extends HTMLElement = HTMLElement>(selector: string, parent: ParentNode = host) => {
  const node = parent.querySelector<T>(selector);
  expect(node, selector).not.toBeNull();
  return node!;
};
function button(label: string, parent: ParentNode = host) {
  const target = [...parent.querySelectorAll<HTMLButtonElement>("button")].find((node) =>
    (node.getAttribute("aria-label") ?? node.textContent?.trim()) === label,
  );
  expect(target, label).toBeDefined();
  return target!;
}
async function click(element: HTMLElement) {
  await act(async () => { element.focus(); element.click(); });
}
async function change(element: HTMLInputElement | HTMLSelectElement, value: string) {
  await act(async () => {
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function submit(form: HTMLFormElement) {
  await act(async () => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
}
const pause = (ms: number) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const waitForDetail = () => vi.waitFor(async () => {
  await act(async () => {});
  expect(host.querySelector(".event-page .event-layout")).not.toBeNull();
}, { timeout: 2000 });
async function render() {
  await act(async () => { root.render(<App />); });
}
const rowIds = () => [...host.querySelectorAll(".event-rows [data-event-id], .list-cards [data-event-id]")]
  .map((e) => e.getAttribute("data-event-id"));
async function view(name: string) {
  if (mobile) await change(one("select[aria-label='Event view']"), name);
  else await click(button(name, one(".tabs")));
}
async function switchLayout(layout: "rows" | "grid") {
  if (mobile) await change(one("select[aria-label='List layout']"), layout);
  else await click(button(layout === "rows" ? "Rows" : "Grid", one(".list-switch")));
}
async function openOptions() {
  await act(async () => { one<HTMLDetailsElement>(".list-options").open = true; });
}
async function seedBackup(file: unknown) {
  const input = one<HTMLInputElement>(".backup-actions input");
  Object.defineProperty(input, "files", { configurable: true, value: [{ size: 20, text: async () => JSON.stringify(file) }] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
    matches: query.includes("max-width") ? mobile : !mobile, addEventListener() {}, removeEventListener() {},
  })));
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  Element.prototype.scrollIntoView = vi.fn();
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.setSystemTime(new Date("2026-11-29T10:30:00.000Z"));
  localStorage.clear();
  history.replaceState(null, "", "/");
  mobile = false;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => { root.unmount(); });
  host.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("compact List and Going", () => {
  it("keeps Singapore dates, event order, pins, selection and stage through both layouts and Undo", async () => {
    await render();
    expect(host.querySelector(".compare-tray")).toBeNull();
    const urban = one("[data-event-id='urban']");
    await click(one(".event-menu summary", urban));
    await click(button("Pin Urban Card Show for comparison", urban));
    expect(one(".compare-tray").textContent).toContain("Pin one more");
    expect(one<HTMLButtonElement>(".compare-trigger").disabled).toBe(true);
    await click(one(".toolbar > button"));
    await click(button("Countries & markets"));
    const singapore = [...one(".filter-categories").querySelectorAll("label")].find((label) => label.textContent?.includes("Singapore ("))!;
    await click(one("input", singapore));
    await click(one(".filter-foot .primary"));
    expect(one(".chips [aria-label='Remove filter Singapore']")).toBeTruthy();
    expect(one<HTMLSelectElement>(".row-sort-control select").value).toBe("dates");
    expect(one(".row-sort-control button").getAttribute("aria-pressed")).toBe("false");
    expect(one(".compare-pin").textContent).toContain("Outside current results");
    const order = rowIds();
    expect(order[0]).toBe(awardId);
    expect(order).not.toContain("urban");

    const awardRow = one(award);
    const name = one(".row-name", awardRow);
    await act(async () => {
      name.focus();
      name.dispatchEvent(new KeyboardEvent("keydown", { key: "g", bubbles: true }));
    });
    expect(one(".going-button", awardRow).getAttribute("aria-pressed")).toBe("true");
    expect(entries().entries[awardId]).toMatchObject({ stage: "Considering", going: true });
    await click(one(".row-compare > .compare-toggle", awardRow));
    expect(one<HTMLButtonElement>(".compare-trigger").disabled).toBe(false);
    const pinned = [...host.querySelectorAll(".compare-pin-name")].map((node) => node.textContent);
    await switchLayout("grid");
    expect(rowIds()).toEqual(order);
    expect(one(".chips [aria-label='Remove filter Singapore']")).toBeTruthy();
    expect(one(".card-heading .going-button", one(award)).getAttribute("aria-pressed")).toBe("true");
    expect(one<HTMLSelectElement>(".stage-picker", one(award)).value).toBe("Considering");
    expect([...host.querySelectorAll(".compare-pin-name")].map((node) => node.textContent)).toEqual(pinned);

    await openOptions();
    await click(button("Bulk select"));
    await click(one('input[aria-label="Select AWARD X TCG Tradeshow"]', one(award)));
    expect(one(award).dataset.selected).toBe("true");
    await switchLayout("rows");
    expect(rowIds()).toEqual(order);
    expect(one(award).dataset.selected).toBe("true");
    await click(button("Undo"));
    expect(entries().entries[awardId]).toMatchObject({ stage: "Not reviewed", going: false });
    expect([...host.querySelectorAll(".compare-pin-name")].map((node) => node.textContent)).toEqual(pinned);
    expect(one(".chips [aria-label='Remove filter Singapore']")).toBeTruthy();
  });

  it("moves focus to the adjacent result when an unmarked row leaves My Going", async () => {
    await render();
    await click(one(`${award} .going-button`));
    await click(one('[data-event-id="urban"] .going-button'));
    await click(one(".going-filter"));
    expect(rowIds()).toEqual([awardId, "urban"]);
    await click(one(`${award} .going-button`));
    await pause(40);
    expect(rowIds()).toEqual(["urban"]);
    expect(document.activeElement?.closest("[data-event-id]")?.getAttribute("data-event-id")).toBe("urban");
    expect(entries().entries[awardId].stage).toBe("Considering");
    await click(button("Undo"));
    expect(rowIds()).toEqual([awardId, "urban"]);
  });

  it("opens the same CollectFUN weekend picker in Rows and Grid and marks just the selected Calendar date", async () => {
    mobile = true;
    await render();
    expect(one<HTMLSelectElement>(".view-picker").options).toHaveLength(7);
    await click(one(`${collect} .weekend-trigger`));
    const picker = one(".weekend-dialog");
    await click(button("Going: 3 Jan 2027", picker));
    expect(button("Going: 17 Jan 2027", picker).getAttribute("aria-pressed")).toBe("false");
    await click(button("Done", picker));
    expect(rowIds().filter((id) => id === "r-sunday")).toHaveLength(1);
    await switchLayout("grid");
    expect(one(`${collect} .weekend-trigger`).textContent).toBe("1 of 2 Going");
    await view("Calendar");
    const first = one(`.mobile-agenda ${collect}[data-occurrence="2027-01-03/2027-01-03"]`);
    const second = one(`.mobile-agenda ${collect}[data-occurrence="2027-01-17/2027-01-17"]`);
    expect(first.dataset.going).toBe("true");
    expect(second.dataset.going).toBe("false");
    expect(one(".going-button", first).getAttribute("aria-pressed")).toBe("true");
    expect(one(".going-button", second).getAttribute("aria-pressed")).toBe("false");
    await click(one(".going-filter"));
    expect(host.querySelectorAll(`.mobile-agenda ${collect}`)).toHaveLength(1);
    expect(one(".going-summary").textContent).toContain("1 published weekend marked");
    await click(one(".going-filter"));
    await click(one(`.mobile-agenda ${collect}[data-occurrence="2027-01-17/2027-01-17"] .going-button`));
    expect(entries().entries["r-sunday"].weekends).toEqual(["2027-01-03/2027-01-03", "2027-01-17/2027-01-17"]);
  });

  it("surfaces a withdrawn marked date for review and can remove just that date", async () => {
    const key = "2027-01-10/2027-01-10";
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...entriesFixture(), entries: {
      "r-sunday": { going: true, weekends: [key], stage: "Considering", note: "", noteUpdatedAt: null, stageUpdatedAt: null },
    } }));
    await render();
    expect(one(".attendance-review summary").textContent).toBe("Review Going dates (1)");
    await click(one(`${collect} .weekend-trigger`));
    expect(one(".weekend-review").textContent).toContain("moved or were withdrawn");
    await click(button("Remove old date 10 Jan 2027", one(".weekend-review")));
    expect(host.querySelector(".attendance-review")).toBeNull();
    expect(entries().entries["r-sunday"].weekends).toEqual([]);
  }, 5000);

  it("restores the published weekend from a direct link and toggles only that date", async () => {
    history.replaceState(null, "", "/event/r-caps?weekend=2027-03-20%2F2027-03-21");
    await render();
    await waitForDetail();
    const page = one(".event-page");
    expect(one(".detail-date", page).textContent).toBe("20–21 Mar 2027");
    expect(page.textContent).toContain("Venue TBC");
    await click(one(".going-button", one(".event-facts", page)));
    expect(entries().entries["r-caps"].weekends).toEqual(["2027-03-20/2027-03-21"]);
  });
});

it("starts Filters on dates and size with independent shortcuts, removable chips and a live count", async () => {
  mobile = true;
  await render();
  await click(one(".toolbar > button"));
  expect(one(".filter-category > button").getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelectorAll('.filter-category > button[aria-expanded="false"]')).toHaveLength(4);
  await click(button("Jan–Jun 2027"));
  expect(one<HTMLInputElement>('input[type="date"]').value).toBe("2027-01-01");
  const before = one(".filter-foot .primary").textContent;
  await click(button("Large shows (L + XL)"));
  expect(one(".filter-foot .primary").textContent).not.toBe(before);
  expect(button("Jan–Jun 2027").getAttribute("aria-pressed")).toBe("true");
  await click(one(".filter-foot .primary"));
  expect(host.querySelector("dialog[open]")).toBeNull();
  expect([...one(".chips").querySelectorAll("button")].map((chip) => chip.textContent))
    .toEqual(["Jan–Jun 2027", "Large shows (L + XL)", "Clear all"]);
  await click(one("[aria-label='Remove filter Jan–Jun 2027']"));
  expect(one(".chips").textContent).toBe("Large shows (L + XL)Clear all");
  await click(one(".toolbar > button"));
  expect([...one(".filter-range").querySelectorAll("input")].map((input) => input.value)).toEqual(["", ""]);
});

it("shows the top-pick count and actual order alongside rank labels", async () => {
  await render();
  await view("Top picks");
  const picks = [...host.querySelectorAll(".pick")];
  expect(picks).toHaveLength(12);
  expect(one(".list-count").textContent).toContain("12 picks · by date");
  expect(one(".pick .priority-chip").nextElementSibling?.textContent).toMatch(/^Rank \d+$/);
  await change(one(".row-sort-control select"), "priority");
  expect(one(".list-count").textContent).toContain("12 picks · by priority");
  expect([...host.querySelectorAll(".pick-rank-label")].map((node) => node.textContent))
    .toEqual(Array.from({ length: 12 }, (_, index) => `Rank ${index + 1}`));
});

it("uses a nine-stage Pipeline picker, preserves paging, and focuses the source after a move", async () => {
  mobile = true;
  await render();
  await view("Pipeline");
  const picker = one<HTMLSelectElement>(".pipeline-controls select");
  expect([...picker.options].map((option) => option.value)).toEqual([...stages]);
  expect([...picker.options].some((option) => option.textContent?.endsWith("(0)"))).toBe(true);
  expect(host.querySelectorAll(".pipeline-column")).toHaveLength(1);
  expect(host.querySelectorAll(".pipeline-card")).toHaveLength(6);
  await click(button("Show 6 more"));
  expect(one(".pipeline-pagination").textContent).toContain("7–12");
  await click(button("Previous"));
  const control = one<HTMLSelectElement>(`${award} .stage-picker`);
  expect(control.getAttribute("aria-label")).toContain("Move to stage");
  control.focus();
  await change(control, "Considering");
  await pause(50);
  expect(document.activeElement).toBe(one(".pipeline-column h3"));
  expect(one(".pipeline-moved [role='status']").textContent).toContain("moved to Considering");
  await click(button("Jump to Considering"));
  expect(picker.value).toBe("Considering");
  expect(one(".pipeline-column").dataset.column).toBe("Considering");
  await click(one(`${award} .going-button`));
  expect(entries().entries[awardId]).toMatchObject({ going: true, stage: "Considering" });
});

it("finds an unmarked private-date overlap and opens it, with the published Apply fee and cutoff together", async () => {
  await render();
  await view("Calendar");
  await click(button("My availability"));
  const dialog = one(".availability-dialog");
  await click(button("Add private date", dialog));
  const form = one<HTMLFormElement>("form", dialog);
  one<HTMLInputElement>('[name=start]', form).value = "2027-01-09";
  one<HTMLInputElement>('[name=reason]', form).value = "Private inventory note";
  await submit(form);
  expect(one(".availability-results", dialog).textContent).toContain("Urban Card Show");
  expect(one(".availability-results", dialog).textContent).toContain("OFF-CENTER");
  expect(Object.values(entries().planner.availability)).toEqual([{ start_date: "2027-01-09", end_date: "2027-01-09", reason: "Private inventory note" }]);
  const urban = [...dialog.querySelectorAll<HTMLButtonElement>(".availability-results button")].find((node) => node.textContent?.includes("Urban Card Show"))!;
  await click(urban);
  await waitForDetail();
  expect(one(".event-page h1").textContent).toBe("Urban Card Show");
  const next = one(".next-step");
  expect(one(".apply-cta", next).textContent).toBe("Apply");
  expect(next.textContent).toContain("HKD 1,488 · Area 2 table · both days");
  expect((next.textContent?.match(/Apply by/g) ?? [])).toHaveLength(1);
  expect(next.textContent).toContain("20 Dec 2026 · Hong Kong date");
  expect(one(".event-layout").querySelectorAll('time[datetime="2026-12-20"]')).toHaveLength(1);
  expect(one(".booking-milestones").textContent).not.toMatch(/Apply by|Vendor notice/);
  expect(one(".booking-milestones").closest(".detail-disclosure")?.textContent).not.toContain("Vendor notice");
  expect(one(".featured-milestone-options").textContent).toMatch(/Source.*Add to calendar.*Edit/s);
  await click(one(".event-page .going-button"));
  expect(entries().entries.urban.going).toBe(true);
  expect(one(".going-toast").textContent).toContain("Blocked 9 Jan 2027");
});

it("places and rotates measured fixtures and reuses them for another booth option", async () => {
  history.replaceState(null, "", "/event/urban");
  await render();
  await waitForDetail();
  await click(button("Table footprint for Area 2 table"));
  const dialog = one(".footprint-dialog");
  expect(dialog.textContent).toContain("150 × 60 cm");
  const form = one<HTMLFormElement>("form", dialog);
  expect(one<HTMLInputElement>('[name=width]', form).value).toBe("");
  one<HTMLInputElement>('[name=name]', form).value = "Measured display";
  one<HTMLInputElement>('[name=width]', form).value = "90";
  one<HTMLInputElement>('[name=depth]', form).value = "35";
  await submit(form);
  await click(button("Place on table", dialog));
  expect(one(".footprint-status").textContent).toContain("All placed fixtures fit");
  await click(button("Rotate 90°", dialog));
  expect(one(".footprint-status").textContent).toContain("Overhang at front edge");
  await click(button("Place on table", dialog));
  expect(one(".footprint-status").textContent).toContain("Overlaps Measured display");
  await click(button("Close table footprint"));
  await click(button("Table footprint for Area 1 table"));
  expect(one(".footprint-dialog select").textContent).toContain("Measured display (90 × 35 cm)");
  expect(host.querySelectorAll(".footprint-box")).toHaveLength(0);
  expect(Object.keys(entries().planner.fixtures)).toHaveLength(1);
  expect(Object.values(entries().planner.layouts)).toHaveLength(1);
});

function entriesFixture() {
  return {
    version: 1, exportedAt: "2026-11-29T02:00:00.000Z", entries: {},
    planner: {
      availability: { "private-day": { start_date: "2027-01-09", end_date: "2027-01-09", reason: "Private stock work" } },
      fixtures: { fixture: { name: "Case", width: 25, depth: 15 } },
      layouts: { '["urban","area2"]': [{ id: "place", fixture: "fixture", x: 0, y: 0, rotated: false }] },
    },
  };
}

it("shows confirmed clashes and private blocked dates in Rows, Grid and Pipeline", async () => {
  const fixture = entriesFixture();
  const weekend = { start_date: "2027-01-17", end_date: "2027-01-17", reason: "" };
  localStorage.setItem(STORAGE_KEY, JSON.stringify({
    ...fixture, planner: { ...fixture.planner, availability: { ...fixture.planner.availability, weekend } },
  }));
  await render();
  const urban = '[data-event-id="urban"]';
  const blocked = () => [...host.querySelectorAll(".blocked-date-cue")].map((cue) =>
    [cue.closest<HTMLElement>("[data-event-id]")?.dataset.eventId, cue.textContent]);
  const rows = blocked();
  expect(rows).toContainEqual(["urban", "Blocked 9 Jan 2027"]);
  expect(rows).toContainEqual(["r-sunday", "Blocked 17 Jan 2027"]);
  expect(rows.some(([id]) => id === awardId)).toBe(false);
  await click(one(`${award} .going-button`));
  expect(one(`${collect} .clash-cue`).textContent).toContain("Clashes with AWARD X TCG Tradeshow");
  expect(one(".workspace-sticky .going-toast").textContent).toContain("Marked 1 Going");
  await switchLayout("grid");
  expect(blocked()).toEqual(rows);
  expect(one(`${collect} .clash-cue`).textContent).toContain("Clashes with AWARD X TCG Tradeshow");
  await click(one(`${collect} .weekend-trigger`));
  const picker = one(".weekend-dialog");
  await click(button("Going: 3 Jan 2027", picker));
  expect(one("[role=status]", picker).textContent).not.toContain("Blocked");
  await click(button("Going: 17 Jan 2027", picker));
  expect(one("[role=status]", picker).textContent).toContain("Blocked 17 Jan 2027");
  await click(button("Done", picker));
  expect(one(".going-toast").textContent).toContain("Blocked 17 Jan 2027");
  await view("Pipeline");
  expect(one(`${urban} .blocked-date-cue`).textContent).toBe("Blocked 9 Jan 2027");
  await click(one(`${urban} .going-button`));
  expect(one(".going-toast").textContent).toContain("Blocked 9 Jan 2027");
  expect(one(".going-toast").textContent).not.toContain("Private stock work");
});

it("exports and previews durable records, merges local conflicts, and leaves older imports compatible", async () => {
  const original = entriesFixture();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(original));
  await render();
  await click(one(".tools-trigger"));
  await click(button("Export backup"));
  const exported = JSON.parse(vi.mocked(download).mock.lastCall![0]);
  expect(exported.planner).toEqual(original.planner);
  const incoming = entriesFixture();
  incoming.planner.availability["private-day"].reason = "Different imported text";
  await seedBackup(incoming);
  expect(one(".import-preview").textContent).toContain("1 private date · 1 measured fixture · 1 table layout");
  await click(button("Confirm import"));
  expect(entries().planner.availability["private-day"].reason).toBe("Private stock work");
  const { planner: _planner, ...older } = original;
  await seedBackup(older);
  await change(one(".import-preview select"), "replace");
  await click(button("Confirm import"));
  expect(entries().planner).toEqual(original.planner);
});

it("shows API errors, retries manually, auto-syncs attendance, and keeps the token and private reasons out of the payload", async () => {
  const original = entriesFixture();
  const token = crypto.randomUUID();
  const mockFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: "Unavailable" }, { status: 503 }))
    .mockImplementation(async (_url, request) => request?.method === "GET" ? emptyFeed() : syncSuccess());
  vi.stubGlobal("fetch", mockFetch);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(original));
  await render();
  await click(one(".tools-trigger"));
  const form = one<HTMLFormElement>(".calendar-sync form");
  one<HTMLInputElement>('[name=token]', form).value = token;
  await submit(form);
  await pause(300);
  expect(one(".calendar-sync [role='alert']").textContent).toContain("503");
  await click(button("Sync now"));
  expect(one(".calendar-sync [role='status']").textContent).toContain("OK · Last successful sync");
  expect(localStorage.getItem(SYNC_SETTINGS_KEY)).toContain(token);
  await click(button("Export backup"));
  expect(vi.mocked(download).mock.lastCall![0]).not.toContain(token);
  await click(button("Close tools"));
  await click(one(`${award} .going-button`));
  await pause(300);
  expect(mockFetch).toHaveBeenCalledTimes(4);
  const [path, request] = mockFetch.mock.lastCall!;
  expect(path).toBe("/api/calendar/sync");
  expect(request?.headers).toMatchObject({ Authorization: `Bearer ${token}`, "If-Match": '"saved"' });
  expect(String(request?.body)).toContain("going:r-awardx");
  expect(String(request?.body)).not.toMatch(/Private stock work|availability/);
  expect(String(request?.body)).not.toContain(token);
});

it("leaves a newer calendar snapshot alone until Sync now is requested", async () => {
  localStorage.setItem(SYNC_SETTINGS_KEY, JSON.stringify({
    token: crypto.randomUUID(), lastSync: syncTime, etag: '"older"',
  }));
  const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (_url, request) =>
    request?.method === "GET"
      ? Response.json({ updatedAt: syncTime, items: [] }, { headers: { ETag: '"newer"' } })
      : syncSuccess());
  vi.stubGlobal("fetch", mockFetch);
  await render();
  await pause(300);
  expect(mockFetch.mock.calls.map(([, request]) => request?.method)).toEqual(["GET"]);
  await click(one(".tools-trigger"));
  expect(one(".calendar-sync [role='alert']").textContent).toContain("calendar feed has changed");
  await click(button("Sync now"));
  expect(mockFetch.mock.calls.map(([, request]) => request?.method)).toEqual(["GET", "GET", "PUT"]);
  expect(mockFetch.mock.lastCall?.[1]?.headers).toMatchObject({ "If-Match": '"newer"' });
  expect(one(".calendar-sync [role='status']").textContent).toContain("OK");
});

it.each(["HTML on read", "HTML on publish", "offline"])("reports a friendly calendar sync error for %s", async (failure) => {
  localStorage.setItem(SYNC_SETTINGS_KEY, JSON.stringify({ token: crypto.randomUUID(), lastSync: null }));
  vi.stubGlobal("fetch", vi.fn<typeof fetch>().mockImplementation(async (_url, request) => {
    if (failure === "offline") throw new TypeError("Failed to fetch");
    if (failure === "HTML on publish" && request?.method === "GET") return emptyFeed();
    return new Response("<!doctype html><title>Unexpected page</title>", { headers: { "Content-Type": "text/html" } });
  }));
  await render();
  await click(one(".tools-trigger"));
  await pause(300);
  expect(one(".calendar-sync [role='alert']").textContent)
    .toContain("Couldn't reach the calendar feed. Check your connection and try again.");
  expect(one(".calendar-sync [role='alert']").textContent).not.toMatch(/token|JSON|Unexpected/);
});

it("uses one reminder strip and keeps less frequent commands in List options", async () => {
  await render();
  const strip = one(".reminder-strip");
  const counts = [...strip.querySelectorAll<HTMLButtonElement>(".reminder-summary")];
  expect(counts).toHaveLength(2);
  expect(counts.every((count) => count.getAttribute("aria-expanded") === "false")).toBe(true);
  await click(counts[0]);
  expect(one(".milestone-card", strip).closest("[hidden]")).toBeNull();
  await click(counts[1]);
  expect(one(".outreach-follow-up-trigger", strip).closest("[hidden]")).toBeNull();
  const menu = one<HTMLDetailsElement>(".list-options");
  expect(menu.open).toBe(false);
  expect(menu.textContent).toMatch(/New finds.*Columns.*Bulk select.*Show 2026/s);
  expect(host.querySelectorAll(".workspace-controls .tools-trigger")).toHaveLength(1);
});

it("folds empty desktop Pipeline stages while the jump still includes their counts", async () => {
  await render();
  await view("Pipeline");
  const picker = one<HTMLSelectElement>(".pipeline-controls select");
  expect([...picker.options].map((option) => option.value)).toEqual([...stages]);
  const zeroStages = [...picker.options].filter((option) => option.textContent?.endsWith("(0)")).map((option) => option.value);
  const summary = one(".pipeline-explainer");
  for (const name of zeroStages) expect(summary.textContent).toContain(name);
  const jump = button(`${zeroStages.length} empty stages hidden`, summary);
  await click(jump);
  expect(document.activeElement).toBe(picker);
  expect(host.querySelector('.pipeline-column[data-column="Considering"]')).toBeNull();
  await change(picker, "Considering");
  await pause(40);
  const empty = one('.pipeline-column[data-column="Considering"]');
  expect(empty.textContent).toContain("Mark an event Going to see it here.");
  expect(document.activeElement).toBe(one("h3", empty));
  expect(summary.textContent).not.toContain("Considering");
  expect(summary.textContent).toContain(`${zeroStages.length - 1} empty stages hidden`);
});

it("automatically sends changed deadline and payment dates from the booking editor", async () => {
  history.replaceState(null, "", "/event/urban");
  localStorage.setItem(SYNC_SETTINGS_KEY, JSON.stringify({ token: crypto.randomUUID(), lastSync: null }));
  const mockFetch = vi.fn<typeof fetch>().mockImplementation(async (_url, request) =>
    request?.method === "GET" ? emptyFeed() : syncSuccess());
  vi.stubGlobal("fetch", mockFetch);
  await render();
  await pause(350);
  expect(mockFetch).toHaveBeenCalledTimes(2);
  const options = one<HTMLDetailsElement>(".featured-milestone-options");
  await act(async () => { options.open = true; });
  const milestone = one(".milestone-actions", options);
  await click(one("button[aria-label^='Edit']", milestone));
  const edit = one<HTMLFormElement>(".milestone-form");
  one<HTMLInputElement>("[name=at]", edit).value = "2026-12-21";
  await submit(edit);
  await pause(300);
  expect(JSON.parse(String(mockFetch.mock.lastCall?.[1]?.body)).items).toContainEqual(
    expect.objectContaining({ type: "deadline", start: "2026-12-21", end: "2026-12-22" }));
  await click(button("Add milestone", one(".booking-milestones")));
  const add = one<HTMLFormElement>(".milestone-form");
  one<HTMLSelectElement>("[name=type]", add).value = "payment_due";
  one<HTMLInputElement>("[name=label]", add).value = "My balance";
  one<HTMLInputElement>("[name=at]", add).value = "2026-12-25";
  one<HTMLInputElement>("[name=timeZone]", add).value = "Asia/Hong_Kong";
  one<HTMLInputElement>("[name=source]", add).value = "Recorded by me";
  await submit(add);
  await pause(300);
  expect(mockFetch).toHaveBeenCalledTimes(4);
  expect(JSON.parse(String(mockFetch.mock.lastCall?.[1]?.body)).items).toContainEqual(
    expect.objectContaining({ type: "payment", start: "2026-12-25", title: "Urban Card Show — Payment due" }));
});
