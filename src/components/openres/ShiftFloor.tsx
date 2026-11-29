"use client";
import { venue } from "@/config/venue";
import { CalendarDays, Plus, Users } from "lucide-react";
import {
  AREAS,
  STATUS_LABEL,
  seatingFor,
  matchLabel,
  timeLabel,
  type Reservation,
  type Settings,
  type VisitSummary,
} from "@/lib/openres/model";
import { FloorMap, tableReservationAt } from "./FloorMap";
import styles from "./openres.module.css";
export function ShiftFloor({
  reservations,
  visitSummaries,
  parties,
  settings,
  time,
  selected,
  tableId,
  assigning,
  busy = false,
  error = "",
  onTime,
  onTable,
  onGuest,
  onWalkIn,
  onCancelAssignment,
}: {
  reservations: Reservation[];
  visitSummaries?: Record<string, VisitSummary>;
  parties: Reservation[];
  settings: Settings;
  time: string;
  selected?: Reservation;
  tableId?: string;
  assigning: boolean;
  busy?: boolean;
  error?: string;
  onTime: (time: string) => void;
  onTable: (id: string) => void;
  onGuest: (id: string) => void;
  onWalkIn: (tableId?: string) => void;
  onCancelAssignment: () => void;
}) {
  // A table, or a party's joined tables, picked on the floor or by selecting the party.
  const table = seatingFor(tableId);
  const current = table && table.tables.map((id) => tableReservationAt(reservations, id, time)).find(Boolean);
  return (
    <div className={styles.shiftFloor}>
      <section className={styles.arrivalRail} aria-label="Service guest list">
        <div className={styles.railHeading}>
          <h2>Guest list</h2>
          <span>{parties.length} parties</span>
        </div>
        <div className={styles.railParties}>
          {!parties.length && (
            <p className={styles.empty}>No parties in this view.</p>
          )}
          {parties.map((r) => (
            <button
              key={r.id}
              className={styles.railParty}
              aria-pressed={selected?.id === r.id}
              onClick={() => onGuest(r.id)}
            >
              <span className={styles.railTime}>
                {timeLabel(r.time)}{" "}
                <span>
                  <Users size={13} />
                  {r.partySize}
                </span>
              </span>
              <strong>{r.name}</strong>
              {!!visitSummaries?.[r.id]?.completedVisits && <span className={styles.returning}>Returning · {visitSummaries[r.id].completedVisits} prior {visitSummaries[r.id].completedVisits === 1 ? "visit" : "visits"}</span>}
              <span className={styles.railMeta}>
                <span className={styles.status} data-status={r.status}>
                  {STATUS_LABEL[r.status]}
                </span>
                <b>{r.tableId ? `T${r.tableId}` : "Unassigned"}</b>
              </span>
              {r.match?.kind !== "none" && <small>{matchLabel(r.match)}</small>}
            </button>
          ))}
        </div>
        <button className={styles.secondaryButton} onClick={() => onWalkIn()}>
          <Plus size={16} /> Walk-in
        </button>
      </section>
      <section className={styles.shiftPlan} aria-label="Table seating">
        <div className={styles.panelHeading}>
          <h2>{venue.name}</h2>
          <label>
            <CalendarDays size={15} />
            <input
              aria-label="Floor plan time"
              type="time"
              step={900}
              value={time}
              onChange={(e) => e.target.value && onTime(e.target.value)}
            />
          </label>
        </div>
        {assigning && selected && (
          <div className={styles.assignPrompt} role="status">
            <span>
              Tap a table for <strong>{selected.name}</strong> ·{" "}
              {selected.partySize} guests
            </span>
            <button disabled={busy} onClick={onCancelAssignment}>Cancel</button>
          </div>
        )}
        {assigning && error && <p className={styles.error} role="alert">{error}</p>}
        <FloorMap
          reservations={reservations}
          settings={settings}
          time={time}
          selected={tableId || selected?.tableId || undefined}
          assigning={assigning}
          busy={busy}
          onSelect={onTable}
        />
        <div className={styles.legend}>
          <span data-state="free">Available</span>
          <span data-state="reserved">Reserved</span>
          <span data-state="arrived">Arrived</span>
          <span data-state="seated">Seated</span>
          <span data-state="disabled">Offline</span>
        </div>
        {table && !assigning && (
          <div className={styles.tableStrip}>
            <div>
              <strong>{table.combined ? "Tables" : "Table"} {table.id}</strong>
              <span>
                {table.seats} seats · {AREAS[table.area]}{table.combined ? " · joined" : ""}
                {current ? ` · ${STATUS_LABEL[current.status]}` : ""}
              </span>
            </div>
            {!current && !table.tables.some((id) => settings.disabledTables.includes(id)) && (
              <button
                className={styles.primaryButton}
                onClick={() => onWalkIn(table.id)}
              >
                Seat a walk-in
              </button>
            )}
          </div>
        )}
        <details className={styles.planProvenance}>
          <summary>Floor source &amp; seating data</summary>
          <p>{venue.floor.label} · {venue.floor.revision}</p>
          <p>Table geometry comes from the venue configuration. Colors show OpenRes bookings and staff seating actions.</p>
        </details>
      </section>
    </div>
  );
}
