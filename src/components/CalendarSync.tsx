import type { useCalendarSync } from "../hooks/useCalendarSync";

export function CalendarSync({ sync }: { sync: ReturnType<typeof useCalendarSync> }) {
  return <section className="tool-settings calendar-sync" aria-labelledby="calendar-sync-title">
    <h3 id="calendar-sync-title">Calendar sync</h3>
    <p>Send Going weekends, application deadlines and payment dates to your GrailFox calendar feed. Private availability stays on this device.</p>
    <p role="status"><strong>{!sync.canSync && sync.configured ? "Paused for storage recovery" : sync.status === "ok" ? "OK" :
      sync.status === "error" ? "Error" : sync.status === "syncing" ? "Syncing…" : "Not configured"}</strong>
      {sync.lastSync && <> · Last successful sync <time dateTime={sync.lastSync}>{new Intl.DateTimeFormat("en-GB", {
        dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Ho_Chi_Minh",
      }).format(new Date(sync.lastSync))} Saigon</time></>}
    </p>
    {sync.error && <p role="alert">{sync.error}</p>}
    <form onSubmit={(event) => {
      event.preventDefault();
      sync.configure(String(new FormData(event.currentTarget).get("token") ?? ""));
      event.currentTarget.reset();
    }}>
      <label>{sync.configured ? "Replace sync token" : "Calendar sync token"}
        <input type="password" name="token" autoComplete="off" required maxLength={1024} />
      </label>
      <button className="button" type="submit">Save token</button>
    </form>
    {sync.configured && <div className="availability-actions">
      <button className="button primary" onClick={sync.syncNow} disabled={!sync.canSync || sync.status === "syncing"}>Sync now</button>
      <button className="button" onClick={() => sync.configure("")}>Forget token</button>
    </div>}
  </section>;
}
