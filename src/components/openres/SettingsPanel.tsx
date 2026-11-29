"use client";
import { venue } from '@/config/venue';
import { useState, type FormEvent } from "react";
import {
  AREAS,
  NO_DEPOSIT,
  ONLINE_PARTY_LIMIT,
  TABLES,
  timeString,
  type Settings,
} from "@/lib/openres/model";
import { api, ErrorMessage } from "./shared";
import { usePaths } from "./paths";
import { usePublicDemo } from "./PublicDemo";
import styles from "./openres.module.css";
export function SettingsPanel({
  initial,
  onSaved,
}: {
  initial: Settings;
  onSaved: () => void;
}) {
  const paths = usePaths();
  const publicDemo = usePublicDemo();
  const [settings, setSettings] = useState(() => structuredClone(initial));
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [purge, setPurge] = useState("");
  const deposit = settings.deposit ?? NO_DEPOSIT;
  // Run the retention pass against the saved period, never an unsaved edit.
  const savedRetention = initial.retentionDays ?? null;
  async function purgeNow() {
    setBusy(true);
    setError("");
    setPurge("");
    try {
      const result = await api<{ removed: number; more: boolean }>(`${paths.api}/retention`, { method: "POST", body: JSON.stringify({ action: "purge" }) });
      setPurge(result.removed
        ? `Removed guest details from ${result.removed} past ${result.removed === 1 ? "reservation" : "reservations"}.${result.more ? " More remain; run it again." : ""}`
        : "Nothing is past the retention period.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function change(patch: Partial<Settings>) {
    setSettings((s) => ({ ...s, ...patch }));
    setSaved(false);
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const data = await api<{ settings: Settings }>(
        `${paths.api}/settings`,
        { method: "PUT", body: JSON.stringify(settings) },
      );
      setSettings(data.settings);
      setSaved(true);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className={styles.settings} onSubmit={submit}>
      <div className={styles.panelHeading}>
        <div>
          <span className={styles.eyebrow}>THE HOUSE RULES</span>
          <h2>Booking settings</h2>
        </div>
        <button disabled={busy} className={styles.primaryButton}>
          {busy ? "Saving…" : "Save settings"}
        </button>
      </div>
      <ErrorMessage error={error} />
      {saved && (
        <p role="status" className={styles.success}>
          Settings saved.
        </p>
      )}
      <section>
        <h3>Online reservations</h3>
        <label className={styles.checkLabel}>
          <input
            type="checkbox"
            checked={settings.enabled}
            onChange={(e) => change({ enabled: e.target.checked })}
          />{" "}
          Accept reservations on OpenRes
        </label>
        <p className={styles.finePrint}>
          Before enabling online reservations, make sure these tables are not
          simultaneously bookable in another system. External reservations
          are not imported automatically.
        </p>
        <div className={styles.formGrid}>
          <label>
            Table time (minutes)
            <input
              type="number"
              min={45}
              max={240}
              step={15}
              value={settings.duration}
              onChange={(e) => change({ duration: Number(e.target.value) })}
              required
            />
          </label>
          <label>
            Book ahead (days)
            <input
              type="number"
              min={1}
              max={90}
              value={settings.advanceDays}
              onChange={(e) => change({ advanceDays: Number(e.target.value) })}
              required
            />
          </label>
          <label>
            Minimum notice (minutes)
            <input
              type="number"
              min={0}
              max={1440}
              value={settings.leadMinutes}
              onChange={(e) => change({ leadMinutes: Number(e.target.value) })}
              required
            />
          </label>
        </div>
      </section>
      <section>
        <h3>Bookable service hours</h3>
        <p className={styles.finePrint}>
          {venue.timeZone}. The last reservation must finish before closing. These
          are booking windows, separate from public opening hours.
        </p>
        {settings.hours.map((h, i) => (
          <div className={styles.hoursRow} key={i}>
            <label className={styles.checkLabel}>
              <input
                type="checkbox"
                checked={!h.closed}
                onChange={(e) =>
                  change({
                    hours: settings.hours.map((item, j) =>
                      j === i ? { ...item, closed: !e.target.checked } : item,
                    ),
                  })
                }
              />
              {
                [
                  "Sunday",
                  "Monday",
                  "Tuesday",
                  "Wednesday",
                  "Thursday",
                  "Friday",
                  "Saturday",
                ][i]
              }
            </label>
            <select
              aria-label={`${i} opening time`}
              disabled={h.closed}
              value={h.open}
              onChange={(e) =>
                change({
                  hours: settings.hours.map((item, j) =>
                    j === i ? { ...item, open: Number(e.target.value) } : item,
                  ),
                })
              }
            >
              {Array.from({ length: 48 }, (_, j) => (
                <option key={j} value={j * 30}>
                  {timeString(j * 30)}
                </option>
              ))}
            </select>
            <span>to</span>
            <select
              aria-label={`${i} closing time`}
              disabled={h.closed}
              value={h.close}
              onChange={(e) =>
                change({
                  hours: settings.hours.map((item, j) =>
                    j === i ? { ...item, close: Number(e.target.value) } : item,
                  ),
                })
              }
            >
              {Array.from({ length: 48 }, (_, j) => (
                <option key={j} value={(j + 1) * 30}>
                  {j === 47 ? "Midnight" : timeString((j + 1) * 30)}
                </option>
              ))}
            </select>
          </div>
        ))}
      </section>
      <section>
        <h3>Tables available to book</h3>
        <p className={styles.finePrint}>
          Uncheck tables to take them offline. Existing reservations keep their
          assigned tables.
        </p>
        <div className={styles.tableToggles}>
          {TABLES.map((t) => (
            <label key={t.id} className={styles.checkLabel}>
              <input
                type="checkbox"
                checked={!settings.disabledTables.includes(t.id)}
                onChange={(e) =>
                  change({
                    disabledTables: e.target.checked
                      ? settings.disabledTables.filter((id) => id !== t.id)
                      : [...settings.disabledTables, t.id],
                  })
                }
              />
              <span>
                Table {t.id}
                <small>
                  {AREAS[t.area]} · {t.seats} seats
                </small>
              </span>
            </label>
          ))}
        </div>
      </section>
      {!publicDemo && <>
        <section>
          <h3>Deposits</h3>
          <label className={styles.checkLabel}>
            <input type="checkbox" checked={deposit.enabled} onChange={(e) => change({ deposit: { ...deposit, enabled: e.target.checked } })} />{" "}
            Take a deposit for direct online reservations
          </label>
          <div className={styles.formGrid}>
            <label>
              Per guest ($)
              <input type="number" min={1} max={500} step={1} disabled={!deposit.enabled} value={deposit.perGuest / 100}
                onChange={(e) => change({ deposit: { ...deposit, perGuest: Math.round(Number(e.target.value) * 100) } })} required />
            </label>
            <label>
              Smallest party that pays
              <input type="number" min={1} max={ONLINE_PARTY_LIMIT} disabled={!deposit.enabled} value={deposit.minParty}
                onChange={(e) => change({ deposit: { ...deposit, minParty: Number(e.target.value) } })} required />
            </label>
            <label>
              Refund if cancelled this many hours ahead
              <input type="number" min={0} max={168} disabled={!deposit.enabled} value={deposit.refundHours}
                onChange={(e) => change({ deposit: { ...deposit, refundHours: Number(e.target.value) } })} required />
            </label>
            <label>
              Minutes to pay
              <input type="number" min={5} max={60} disabled={!deposit.enabled} value={deposit.payMinutes}
                onChange={(e) => change({ deposit: { ...deposit, payMinutes: Number(e.target.value) } })} required />
            </label>
          </div>
          {venue.features.fixtures && (
            <label className={styles.checkLabel}>
              <input type="checkbox" disabled={!deposit.enabled} checked={deposit.fixturesOnly} onChange={(e) => change({ deposit: { ...deposit, fixturesOnly: e.target.checked } })} />{" "}
              Only for reservations that pick a match
            </label>
          )}
          <p className={styles.finePrint}>
            The guest pays by card before the reservation is confirmed, and the amount comes off their bill.
            A guest who cancels in time is refunded automatically; later cancellations and no-shows keep the
            deposit, and a manager can still refund it. Cancelling from the desk always refunds. Reservations
            entered by staff and tables confirmed from the waitlist are deposit-free.
          </p>
        </section>
        <section>
          <h3>Waitlist</h3>
          <label className={styles.checkLabel}>
            <input
              type="checkbox"
              checked={!!settings.waitlistOffers}
              onChange={(e) => change({ waitlistOffers: e.target.checked })}
            />{" "}
            Offer a freed table to the next waitlisted party by email
          </label>
          <label>
            Minutes to confirm
            <input
              type="number"
              min={5}
              max={120}
              value={settings.offerMinutes ?? 15}
              disabled={!settings.waitlistOffers}
              onChange={(e) => change({ offerMinutes: Number(e.target.value) })}
              required
            />
          </label>
          <p className={styles.finePrint}>
            When a table frees up, it is held for the first waitlisted party it fits and they are
            emailed a link to confirm. Guests cannot book a held table online; staff still can.
            An offer that is not confirmed in time passes to the next party. Needs email delivery
            to be configured.
          </p>
        </section>
      </>}
      <section>
        <h3>Guest details</h3>
        <label>
          Keep guest details after a visit
          <select
            value={settings.retentionDays ?? ""}
            onChange={(e) => change({ retentionDays: e.target.value ? Number(e.target.value) : null })}
          >
            <option value="">Until a manager removes them</option>
            {[30, 90, 180, 365, 730, 1095].map((days) => (
              <option key={days} value={days}>
                {days < 365 ? `${days} days` : `${days / 365} ${days === 365 ? "year" : "years"}`}
              </option>
            ))}
          </select>
        </label>
        <p className={styles.finePrint}>
          After this, name, email, phone, notes and typed match requests are removed from completed,
          cancelled and no-show reservations. The date, time, party size, table and status stay for
          reporting. This runs once a day. It cannot be undone, and it does not reach database
          backups or email already delivered.
        </p>
        <button type="button" className={styles.secondaryButton} disabled={busy || !savedRetention} onClick={purgeNow}>
          Remove expired details now
        </button>
        {!savedRetention && <p className={styles.finePrint}>Choose a period and save to enable removal.</p>}
        {purge && <p role="status" className={styles.success}>{purge}</p>}
      </section>
      <section>
        <h3>Closed dates</h3>
        <label>
          One date per line (YYYY-MM-DD)
          <textarea
            rows={4}
            value={settings.closedDates.join("\n")}
            onChange={(e) =>
              change({
                closedDates: e.target.value.split("\n").filter(Boolean),
              })
            }
            placeholder="2026-12-25"
          />
        </label>
      </section>
    </form>
  );
}
