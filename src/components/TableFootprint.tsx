import { useId, useRef, useState, type Dispatch, type FormEvent, type SetStateAction } from "react";
import type { VendorOption } from "../model";
import { publishedTable, tableFit, tableLayoutKey, type Placement, type PlannerRecords } from "../plannerRecords";
import { formatVendorAmount } from "../vendorPricing";
import { Modal } from "./Modal";

function PositionInput({ label, value, change }: {
  label: string;
  value: number;
  change: (value: number) => void;
}) {
  const [draft, setDraft] = useState<string>();
  return <label>{label}<input type="number" step="any" value={draft ?? value}
    onBlur={() => setDraft(undefined)} onChange={(event) => {
      setDraft(event.target.value);
      if (Number.isFinite(event.target.valueAsNumber)) change(event.target.valueAsNumber);
    }} /></label>;
}

export function TableFootprint({ eventId, option, planner, update, close }: {
  eventId: string;
  option: VendorOption;
  planner: PlannerRecords;
  update: Dispatch<SetStateAction<PlannerRecords>>;
  close: () => void;
}) {
  const title = useId();
  const key = tableLayoutKey(eventId, option.id);
  const table = publishedTable(option);
  const placements = Object.hasOwn(planner.layouts, key) ? planner.layouts[key] : [];
  const boxes = table ? tableFit(table, planner.fixtures, placements) : [];
  const [fixtureId, selectFixture] = useState("");
  const [active, setActive] = useState("");
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const fixture = Object.hasOwn(planner.fixtures, fixtureId) ? planner.fixtures[fixtureId] : undefined;
  const selection = boxes.find(({ id }) => id === active) ?? boxes[0];
  const board = useRef<HTMLDivElement>(null);
  const fixturePicker = useRef<HTMLSelectElement>(null);
  const drag = useRef<{ id: string; offsetX: number; offsetY: number }>(null);
  const issues = boxes.filter((box) => box.overhang.length || box.overlaps.length);
  function setPlacements(change: (rows: Placement[]) => Placement[]) {
    update((current) => ({ ...current, layouts: { ...current.layouts, [key]: change(current.layouts[key] ?? []) } }));
  }
  function adjust(id: string, patch: Partial<Placement>) {
    setPlacements((rows) => rows.map((row) => row.id === id ? { ...row, ...patch } : row));
  }
  function addPlacement(id: string) {
    const placement = { id: crypto.randomUUID(), fixture: id, x: 0, y: 0, rotated: false };
    setPlacements((rows) => [...rows, placement]);
    setActive(placement.id);
  }
  function tablePoint(clientX: number, clientY: number) {
    const element = board.current!;
    const frame = element.getBoundingClientRect();
    return {
      x: (clientX - frame.left - element.clientLeft) * table!.width / element.clientWidth,
      y: (clientY - frame.top - element.clientTop) * table!.depth / element.clientHeight,
    };
  }
  function saveFixture(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get("name") ?? "").trim();
    const width = Number(data.get("width"));
    const depth = Number(data.get("depth"));
    if (!name || !Number.isFinite(width) || !Number.isFinite(depth) || width <= 0 || depth <= 0) {
      setError("Enter a name and both measured dimensions in centimetres.");
      return;
    }
    const id = editing && fixture ? fixtureId : crypto.randomUUID();
    update((current) => ({ ...current, fixtures: { ...current.fixtures, [id]: { name, width, depth } } }));
    fixturePicker.current?.focus();
    selectFixture(id);
    setEditing(false);
    setError("");
  }
  return <Modal title="Table footprint" titleId={title} closeLabel="Close table footprint" close={close} className="footprint-dialog">
    <p><strong>{option.name}</strong> · {formatVendorAmount(option.amount, option.currency)}
      {/\bboth days\b/i.test(option.includes) && " · both days"}</p>
    <div className="footprint-layout">
      <section className="table-preview" aria-label="Top view of table">
        <h3>{table ? `Published table · ${table.width} × ${table.depth} cm` : "Table dimensions needed"}</h3>
        {table ? <>
          <div className="footprint-board" ref={board} style={{ aspectRatio: `${table.width} / ${table.depth}` }}>
            {boxes.map((box) => <div key={box.id} className="footprint-box" aria-hidden="true"
              data-active={selection?.id === box.id} data-issue={!!(box.overhang.length || box.overlaps.length)}
              style={{ left: `${box.x / table.width * 100}%`, top: `${box.y / table.depth * 100}%`,
                width: `${box.width / table.width * 100}%`, height: `${box.depth / table.depth * 100}%` }}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                const { x, y } = tablePoint(event.clientX, event.clientY);
                drag.current = { id: box.id, offsetX: x - box.x, offsetY: y - box.y };
                setActive(box.id);
                event.currentTarget.setPointerCapture(event.pointerId);
              }}
              onPointerMove={(event) => {
                if (drag.current?.id !== box.id) return;
                const { x, y } = tablePoint(event.clientX, event.clientY);
                adjust(box.id, { x: Math.round(x - drag.current.offsetX), y: Math.round(y - drag.current.offsetY) });
              }}
              onLostPointerCapture={() => { drag.current = null; }}>
              <span>{box.name}</span>
            </div>)}
            {!boxes.length && <span className="footprint-empty">{table.width} × {table.depth} cm</span>}
          </div>
          <div role="status" className="footprint-status">
            {!boxes.length ? "Place a measured fixture to check the fit."
              : !issues.length ? "All placed fixtures fit." : <ul>{issues.map((box) => <li key={box.id}>
                <strong>{box.name}</strong>{box.overhang.length > 0 && ` · Overhang at ${box.overhang.join(", ")} edge`}
                {box.overlaps.length > 0 && ` · Overlaps ${box.overlaps.join(", ")}`}
              </li>)}</ul>}
          </div>
        </> : <p>Measure the usable tabletop or ask the organizer to confirm its dimensions and shape before planning a layout.</p>}
        <p>Reserve space for payment and handling. Confirm electrical supply separately before planning an RGB demonstration.</p>
      </section>
      <section className="display-fixtures">
        <h3>My display</h3>
        <label>Measured fixture<select ref={fixturePicker} value={fixtureId} onChange={(e) => { selectFixture(e.target.value); setEditing(false); setError(""); }}>
          <option value="">Measure a fixture</option>
          {Object.entries(planner.fixtures).map(([id, row]) => <option key={id} value={id}>{row.name} ({row.width} × {row.depth} cm)</option>)}
        </select></label>
        {fixture && !editing && <div className="availability-actions">
          {table && <button className="button primary" onClick={() => addPlacement(fixtureId)}>Place on table</button>}
          <button className="button" onClick={() => setEditing(true)}>Edit measurement</button>
          <button className="button" onClick={() => { selectFixture(""); setError(""); }}>New fixture</button>
        </div>}
        {(!fixture || editing) && <form key={editing ? fixtureId : "new"} onSubmit={saveFixture}>
          <label>Fixture name<input name="name" placeholder="RGB display case" maxLength={90} required
            autoFocus
            defaultValue={editing ? fixture?.name : ""} /></label>
          <div className="filter-range">
            <label>Width (cm)<input name="width" type="number" min="0.01" step="any" required defaultValue={editing ? fixture?.width : ""} /></label>
            <label>Depth (cm)<input name="depth" type="number" min="0.01" step="any" required defaultValue={editing ? fixture?.depth : ""} /></label>
          </div>
          {error && <p role="alert">{error}</p>}
          <button className="button primary" type="submit">Save measurement</button>
        </form>}
        {selection && <div className="fixture-placement">
          <label>Position on table<select value={selection.id} onChange={(e) => setActive(e.target.value)}>
            {boxes.map((box, index) => <option value={box.id} key={box.id}>{index + 1}. {box.name}</option>)}
          </select></label>
          <div className="filter-range" key={selection.id}>
            <PositionInput label="From left (cm)" value={selection.x} change={(x) => adjust(selection.id, { x })} />
            <PositionInput label="From back (cm)" value={selection.y} change={(y) => adjust(selection.id, { y })} />
          </div>
          <div className="availability-actions">
            <button className="button" aria-pressed={selection.rotated} onClick={() => adjust(selection.id, { rotated: !selection.rotated })}>Rotate 90°</button>
            <button className="button" onClick={() => {
              fixturePicker.current?.focus();
              setPlacements((rows) => rows.filter(({ id }) => id !== selection.id));
            }}>Remove from table</button>
          </div>
        </div>}
      </section>
    </div>
  </Modal>;
}
