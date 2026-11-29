import { useCallback, useEffect, useRef, useState } from "react";
import { calendarZone, syncPath, type SyncItem } from "../calendarSync";
import { saveValue } from "../storage";
import { stored } from "./useFilters";

export const SYNC_SETTINGS_KEY = "tcg-calendar-sync-v1";

function settings(): { token: string; lastSync: string | null } {
  const value = stored(SYNC_SETTINGS_KEY);
  if (value && typeof value === "object" && "token" in value && typeof value.token === "string") {
    const lastSync = "lastSync" in value && typeof value.lastSync === "string" && Number.isFinite(Date.parse(value.lastSync))
      ? value.lastSync : null;
    return { token: value.token, lastSync };
  }
  return { token: "", lastSync: null };
}

export function useCalendarSync(items: SyncItem[], canSync: boolean) {
  const [device, setDevice] = useState(settings);
  const [status, setStatus] = useState<"not configured" | "syncing" | "ok" | "error">(device.token ? "syncing" : "not configured");
  const [error, setError] = useState("");
  const currentToken = useRef(device.token);
  const queue = useRef<{ token: string; body: string }>(null);
  const uploading = useRef(false);
  const snapshot = JSON.stringify({ version: 1, timeZone: calendarZone, items });
  const send = useCallback(async (token: string, body: string) => {
    if (!token) return;
    queue.current = { token, body };
    if (uploading.current) return;
    uploading.current = true;
    while (queue.current) {
      const next = queue.current;
      queue.current = null;
      if (next.token !== currentToken.current) continue;
      setStatus("syncing");
      setError("");
      try {
        const response = await fetch(syncPath, {
          method: "PUT", headers: { Authorization: `Bearer ${next.token}`, "Content-Type": "application/json" },
          body: next.body, signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) throw new Error(response.status === 401
          ? "The server rejected the token. Check it and try again."
          : `The server returned ${response.status}. Try syncing again.`);
        const data: { updatedAt?: unknown } = await response.json();
        if (typeof data.updatedAt !== "string" || !Number.isFinite(Date.parse(data.updatedAt)))
          throw new Error("The server did not return a sync time. Try syncing again.");
        if (next.token !== currentToken.current) continue;
        const saved = { token: next.token, lastSync: data.updatedAt };
        const issue = saveValue(SYNC_SETTINGS_KEY, saved);
        setDevice(saved);
        setStatus(issue ? "error" : "ok");
        setError(issue);
      } catch (cause) {
        if (next.token !== currentToken.current) continue;
        setStatus("error");
        setError(cause instanceof TypeError || cause instanceof DOMException
          ? "Could not reach the calendar server. Try syncing again."
          : cause instanceof Error ? cause.message : "Calendar sync failed. Try again.");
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
    const previous = currentToken.current;
    if (token === previous && token && canSync) { void send(token, snapshot); return; }
    const next = { token, lastSync: null };
    const issue = saveValue(SYNC_SETTINGS_KEY, token ? next : undefined);
    if (issue) {
      setStatus("error");
      setError(issue);
      return;
    }
    currentToken.current = token;
    if (!token) queue.current = null;
    setDevice(next);
    setStatus(token ? "syncing" : "not configured");
    setError("");
  }
  return { configured: Boolean(device.token), status, error, lastSync: device.lastSync, canSync, configure,
    syncNow: () => { if (canSync) void send(device.token, snapshot); } };
}
