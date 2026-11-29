"use client";
import { venue } from '@/config/venue';
import { AREAS, TABLES, minutes, seatingFor, seatingTables, venueNow, type Reservation, type Settings } from '@/lib/openres/model';
import styles from './openres.module.css';
/** The party at this table at the given time: on its own or as part of joined tables. */
export function tableReservationAt(reservations: Reservation[], tableId: string, time: string) {
  const holds = (r: Reservation) => seatingTables(r.tableId).includes(tableId);
  return reservations.find(r => holds(r) && r.status === 'seated') || reservations.find(r =>
    holds(r) && ['confirmed','arrived'].includes(r.status) && minutes(r.time) <= minutes(time) && minutes(r.time) + r.duration > minutes(time));
}
export function FloorMap({ reservations, settings, time, selected, assigning, busy = false, onSelect }: {
  reservations: Reservation[]; settings: Settings; time: string; selected?: string; assigning?: boolean; busy?: boolean; onSelect: (id: string) => void;
}) {
  const clock = venueNow();
  // A selected combination highlights each of its tables.
  const highlighted = seatingTables(selected);
  return <div className={styles.planScroll}>
    <div className={styles.architectPlan} style={{ aspectRatio: `${venue.floor.width} / ${venue.floor.height}` }} role="group" aria-label={`Venue floor plan at ${time}`}>
      <svg viewBox={`0 0 ${venue.floor.width} ${venue.floor.height}`} aria-hidden="true" className={styles.planDrawing}>
        <rect x="25" y="25" width={venue.floor.width-50} height={venue.floor.height-50} rx="8" fill="none" stroke="currentColor" strokeWidth="2" opacity=".3" />
        <text x={venue.floor.width/2} y="65" textAnchor="middle" fill="currentColor" fontSize="18" opacity=".5">{venue.floor.label}</text>
      </svg>
      {TABLES.map(t => {
        const r = tableReservationAt(reservations, t.id, time);
        const state = settings.disabledTables.includes(t.id) ? 'disabled' : r?.status === 'seated' ? 'seated' : r?.status === 'arrived' ? 'arrived' : r ? 'reserved' : 'free';
        const elapsed = r ? Math.max(0, (Date.parse(clock.date) - Date.parse(r.date))/60000 + clock.minutes - minutes(r.time)) : 0;
        // A party on joined tables shows on each of them, with its combined seats.
        const joined = r && seatingTables(r.tableId).length > 1 ? seatingTables(r.tableId).filter(id => id !== t.id) : [];
        const seats = joined.length ? seatingFor(r!.tableId)?.seats ?? t.seats : t.seats;
        return <button disabled={busy && assigning} key={t.id} className={styles.planTable} style={{ left: `${t.x*100}%`, top: `${t.y*100}%` }} data-shape={t.shape} data-state={state} data-joined={joined.length ? 'true' : undefined} data-assigning={assigning || undefined} aria-pressed={highlighted.includes(t.id)} aria-label={`Table ${t.id}, ${t.seats} seats, ${AREAS[t.area]}, ${state}${r ? `, ${r.name}` : ''}${joined.length ? `, joined with ${joined.join(' and ')}` : ''}`} onClick={() => onSelect(t.id)}>
          <strong>{t.id}</strong><small>{r ? r.status === 'seated' ? `${elapsed}m` : `${r.partySize}/${seats}` : `${t.seats} seats`}</small>
        </button>;
      })}
    </div>
  </div>;
}
