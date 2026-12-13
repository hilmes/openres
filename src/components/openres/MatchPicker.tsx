"use client";
import { venue } from "@/config/venue";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import { ChevronRight, Plus } from "lucide-react";
import {
  addDays,
  dateLabel,
  timeLabel,
  venueNow,
  type BookingFixture,
  type MatchPreference,
} from "@/lib/openres/model";
import { api } from "./shared";
import { usePaths } from "./paths";
import styles from "./openres.module.css";
import programStyles from "./program-booking.module.css";

export function MatchPicker({
  fixtures: supplied,
  initialFixtureId,
  onSelect,
  onBack,
}: {
  fixtures?: BookingFixture[];
  initialFixtureId?: string;
  onSelect: (match: MatchPreference) => void;
  onBack?: () => void;
}) {
  const paths = usePaths();
  const program = venue.program.enabled;
  const [fetchedFixtures, setFixtures] = useState<BookingFixture[]>([]);
  const fixtures = supplied ?? fetchedFixtures;
  const [loading, setLoading] = useState(!supplied);
  const [error, setError] = useState("");
  const [other, setOther] = useState(false);
  const [search, setSearch] = useState("");
  const [request, setRequest] = useState("");
  const [limit, setLimit] = useState(8);
  const [retry, setRetry] = useState(0);
  const [date, setDate] = useState("");
  const [today] = useState(() => venueNow().date);
  useEffect(() => {
    if (supplied) return;
    const abort = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Synchronize loading status with an external catalog fetch/retry.
    setLoading(true);
    setError("");
    api<{ fixtures: BookingFixture[] }>(`${paths.api}/fixtures`, {
      signal: abort.signal,
    })
      .then((data) => {
        if (!abort.signal.aborted) setFixtures(data.fixtures);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [supplied, retry, paths.api]);
  useEffect(() => {
    if (initialFixtureId) {
      const selected = fixtures.find((f) => f.id === initialFixtureId);
      if (selected) onSelect({ kind: "fixture", fixture: selected });
    }
  }, [fixtures, initialFixtureId, onSelect]);
  const lastDate = addDays(today, venue.program.windowDays - 1);
  const listed = program ? fixtures.filter((fixture) => fixture.date >= today && fixture.date <= lastDate) : fixtures;
  const dates = [...new Set(listed.map((fixture) => fixture.date))].sort();
  const filtered = listed.filter((f) =>
    (!date || date === f.date) && `${f.home} ${f.away} ${f.competition} ${f.date}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  function submit(e: FormEvent) {
    e.preventDefault();
    if (request.trim().length >= 2)
      onSelect({ kind: "other", request: request.trim() });
  }
  return (
    <section className={styles.matchPicker} aria-label="Choose a match">
      {onBack && <Button className={styles.textButton} onClick={onBack}>Back to visit options</Button>}
      <h2>{program ? "Pick a match" : "What are you here to watch?"}</h2>
      <p>{program ? "Choose a fixture to see its booking options." : "Pick a fixture, request another match, or skip for no preference."}</p>
      {!other && (
        <>
          <label className={styles.fixtureSearch}>
            <span className={styles.eyebrow}>UPCOMING FIXTURES</span>
            {listed.length > 8 && (
              <Input
                aria-label="Find a fixture"
                value={search}
                onValueChange={(value) => setSearch(value)}
                placeholder="Search teams, competition, or date"
              />
            )}
          </label>
          {program && dates.length > 1 && (
            <div className={`${styles.sidePicker} ${programStyles.dates}`} role="group" aria-label="Fixture date">
              {[["", "All dates"], ...dates.map((value) => [value, dateLabel(value)])].map(([value, label]) => (
                <Button key={value} aria-pressed={date === value} onClick={() => { setDate(value); setLimit(8); }}>
                  {label}
                </Button>
              ))}
            </div>
          )}
          <div aria-live="polite" aria-busy={!supplied && loading}>
            {!supplied && loading ? (
              <p className={styles.matchMessage}>Loading fixtures…</p>
            ) : error && !supplied ? (
              <p className={styles.matchMessage}>
                {program ? "Fixtures are unavailable." : "Fixtures are unavailable. You can still choose Other or Skip."}{" "}
                <Button
                  className={styles.textButton}
                  onClick={() => setRetry((v) => v + 1)}
                >
                  Try again
                </Button>
              </p>
            ) : filtered.length === 0 ? (
              <p className={styles.matchMessage}>
                {program ? "No matches found." : "No fixtures found. Choose Other to request a match, or Skip."}{" "}
                {program && !supplied && !listed.length && (
                  <Button className={styles.textButton} onClick={() => setRetry((v) => v + 1)}>Try again</Button>
                )}
              </p>
            ) : (
              filtered.slice(0, limit).map((f) => (
                <Button
                  className={styles.fixtureRow}
                  key={f.id}
                  onClick={() => onSelect({ kind: "fixture", fixture: f })}
                >
                  <span>
                    <small>
                      {dateLabel(f.date)} · {timeLabel(f.time)} {venue.timeZone}
                    </small>
                    <strong>
                      {f.home} <span>vs</span> {f.away}
                    </strong>
                    <small>
                      {f.competition}
                      {program && f.screening && ` · ${f.screening === "confirmed" ? "Confirmed" : "Expected"}`}
                    </small>
                  </span>
                  <ChevronRight size={17} />
                </Button>
              ))
            )}
          </div>
          {filtered.length > limit && (
            <Button
              className={styles.textButton}
              onClick={() => setLimit((v) => v + 12)}
            >
              More fixtures
            </Button>
          )}
        </>
      )}
      <div className={styles.matchOptions}>
        <Button
          className={styles.otherMatch}
          onClick={() => setOther((v) => !v)}
          aria-expanded={other}
        >
          <Plus size={18} />
          <span>OTHER</span>
        </Button>
        {!program && <Button
          className={styles.skipMatch}
          onClick={() => onSelect({ kind: "none" })}
        >
          SKIP <ChevronRight size={15} />
        </Button>}
      </div>
      {other && (
        <form className={styles.otherForm} onSubmit={submit}>
          <label>
            Which match?
            <Input
              autoFocus
              value={request}
              onValueChange={(value) => setRequest(value)}
              required
              minLength={2}
              maxLength={240}
              placeholder="Teams or match you’d like to watch"
            />
          </label>
          <Button type="submit" className={styles.primaryButton}>
            Continue <ChevronRight size={15} />
          </Button>
          <p className={styles.finePrint}>
            We’ll pass your request to the team. Screening is subject to
            confirmation.
          </p>
        </form>
      )}
    </section>
  );
}
