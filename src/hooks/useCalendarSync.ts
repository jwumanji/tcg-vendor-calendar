import { useCallback, useEffect, useRef, useState } from "react";
import { calendarZone, syncPath, type SyncItem, type SyncSnapshot } from "../calendarSync";
import { saveValue } from "../storage";
import { stored } from "./useFilters";

export const SYNC_SETTINGS_KEY = "tcg-calendar-sync-v1";

const snapshotConflict = "The calendar feed has changed. Check your planner, then use Sync now to publish this device’s snapshot.";
const feedConnectionError = "Couldn't reach the calendar feed. Check your connection and try again.";

class CalendarSyncError extends Error {}

function errorForStatus(status: number) {
  if (status === 401) return "The server rejected the token. Check it and try again.";
  if (status === 412) return snapshotConflict;
  return `The server returned ${status}. Try syncing again.`;
}

type Device = { token: string; lastSync: string | null; etag?: string };

function settings(): Device {
  const value = stored(SYNC_SETTINGS_KEY);
  if (value && typeof value === "object" && "token" in value && typeof value.token === "string") {
    const lastSync = "lastSync" in value && typeof value.lastSync === "string" && Number.isFinite(Date.parse(value.lastSync))
      ? value.lastSync : null;
    const etag = "etag" in value && typeof value.etag === "string" ? value.etag : undefined;
    return { token: value.token, lastSync, etag };
  }
  return { token: "", lastSync: null };
}

export function useCalendarSync(items: SyncItem[], canSync: boolean) {
  const [device, setDevice] = useState(settings);
  const [status, setStatus] = useState<"not configured" | "syncing" | "ok" | "error">(device.token ? "syncing" : "not configured");
  const [error, setError] = useState("");
  const current = useRef(device);
  const verified = useRef(false);
  const queue = useRef<{ token: string; body: string; manual: boolean }>(null);
  const uploading = useRef(false);
  const snapshot = JSON.stringify({ version: 1, timeZone: calendarZone, items });
  const send = useCallback(async (token: string, body: string, manual = false) => {
    if (!token) return;
    queue.current = { token, body, manual };
    if (uploading.current) return;
    uploading.current = true;
    while (queue.current) {
      const next = queue.current;
      const authorization = `Bearer ${next.token}`;
      queue.current = null;
      if (next.token !== current.current.token) continue;
      setStatus("syncing");
      setError("");
      try {
        async function request(options: RequestInit) {
          const response = await fetch(syncPath, {
            ...options, headers: { ...options.headers, Authorization: authorization },
            redirect: "error", signal: AbortSignal.timeout(20_000),
          });
          if (!response.ok) throw new CalendarSyncError(errorForStatus(response.status));
          return response;
        }
        let etag = current.current.etag;
        let updatedAt: string | null = null;
        if (!verified.current || next.manual) {
          const response = await request({ method: "GET" });
          const remote: SyncSnapshot = await response.json();
          if (next.token !== current.current.token) continue;
          const remoteTag = response.headers.get("etag") ?? undefined;
          if (!remote || remote.updatedAt !== null && (!remoteTag || !Array.isArray(remote.items)))
            throw new CalendarSyncError("The server did not return a calendar snapshot. Try syncing again.");
          if (remote.updatedAt && JSON.stringify(remote.items) === JSON.stringify(JSON.parse(next.body).items))
            updatedAt = remote.updatedAt;
          else if (!next.manual && remoteTag !== etag && remoteTag)
            throw new CalendarSyncError(snapshotConflict);
          etag = remoteTag;
        }
        if (!updatedAt) {
          const response = await request({
            method: "PUT",
            headers: {
              "Content-Type": "application/json",
              ...(etag ? { "If-Match": etag } : { "If-None-Match": "*" }),
            },
            body: next.body,
          });
          updatedAt = (await response.json()).updatedAt;
          etag = response.headers.get("etag") ?? undefined;
        }
        if (!etag || typeof updatedAt !== "string" || !Number.isFinite(Date.parse(updatedAt)))
          throw new CalendarSyncError("The server did not return a sync time. Try syncing again.");
        if (next.token !== current.current.token) continue;
        const saved = { token: next.token, lastSync: updatedAt, etag };
        current.current = saved;
        verified.current = true;
        const issue = saveValue(SYNC_SETTINGS_KEY, saved);
        setDevice(saved);
        setStatus(issue ? "error" : "ok");
        setError(issue);
      } catch (cause) {
        if (next.token !== current.current.token) continue;
        setStatus("error");
        setError(cause instanceof CalendarSyncError ? cause.message : feedConnectionError);
      }
    }
    uploading.current = false;
  }, []);
  useEffect(() => {
    if (!device.token || !canSync) return;
    const pending = window.setTimeout(() => { void send(device.token, snapshot); }, 250);
    return () => window.clearTimeout(pending);
  }, [device.token, snapshot, canSync, send]);
  function configure(value: string) {
    const token = value.trim();
    const previous = current.current.token;
    if (token === previous && token && canSync) { void send(token, snapshot, true); return; }
    const next = { token, lastSync: null };
    const issue = saveValue(SYNC_SETTINGS_KEY, token ? next : undefined);
    if (issue) {
      setStatus("error");
      setError(issue);
      return;
    }
    current.current = next;
    verified.current = false;
    if (!token) queue.current = null;
    setDevice(next);
    setStatus(token ? "syncing" : "not configured");
    setError("");
  }
  return { configured: Boolean(device.token), status, error, lastSync: device.lastSync, canSync, configure,
    syncNow: () => { if (canSync) void send(device.token, snapshot, true); } };
}
