"use client";

import type { CreditReview, ReviewReason } from "@/lib/openres/program-review-types";
import { dateLabel } from "@/lib/openres/model";
import { ConfirmAction, type ProgramAction } from "./SupporterDeskControls";
import styles from "./supporter-desk.module.css";

const reasons: Record<ReviewReason, string> = {
  unmatched_visit: "Unmatched host visit",
  opposing_squads: "Conflicting team choices",
  duplicate_checkin: "Duplicate door check-ins",
  overdue_status: "Overdue visit status",
  lost_credit: "Credit lost after correction",
  member_request: "Member credit request",
};
export function SupporterCreditReview({ review, perform, busy }: { review?: CreditReview; perform: ProgramAction; busy: boolean }) {
  return <section className={styles.section} aria-label="Credit reconciliation">
    <div className={styles.cardHeader}><h3>Credit reconciliation</h3><span className={styles.meta}>{review?.unresolved ?? 0} unresolved</span></div>
    {review && <>
      <ul className={styles.list}>{review.sources.map(source => <li key={source.source} className={styles.row}>
        <strong>{source.source}</strong><small>{source.count} unresolved · oldest {source.oldestDays} days</small>
      </li>)}</ul>
      {review.items.length ? <ul className={styles.list}>{review.items.map(item => {
        const identity = `${item.fixtureId} · ${item.id.slice(0, 6)}`;
        const selected = item.options.find(option => option.id === item.decision?.option);
        const target = { id: item.id, proof: item.proof, revision: review.revision };
        return <li key={item.id} className={styles.stack}>
          <div><strong>{reasons[item.code]}</strong> · {dateLabel(item.date)} · {item.ageDays} days<br /><small>{identity}</small></div>
          <ul className={styles.list}>{item.evidence.map(e => <li key={`${e.source}/${e.id}/${e.status ?? ""}`}>
            {e.source}{e.team && ` · ${e.team}`}{e.status && ` · ${e.status}`} <small data-agent-hidden>{e.id}</small>
          </li>)}</ul>
          {item.decision ? <div>
            <p className={styles.meta}>{selected?.label} · {item.decision.outcome} · {dateLabel(item.decision.at.slice(0, 10))}</p>
            <ConfirmAction label={`Undo decision · ${identity}`} title="Undo this credit decision?" description="Reopen this review and recalculate credit using current evidence."
              confirmLabel={`Reopen review · ${identity}`} disabled={busy} onConfirm={() => { void perform({ action: "undo", ...target }, "Credit review reopened."); }} />
          </div> : <div className={styles.stack}>{item.options.map(option => {
            const preview = `${option.creditDelta > 0 ? "+" : ""}${option.creditDelta} net fixture credits. Booking status and messaging are unaffected.`;
            return <div key={option.id} className={styles.stack}>
              <p className={styles.meta}>{option.label} · Preview {preview}{option.sourceRef && <> · <small data-agent-hidden>{option.sourceRef}</small></>}</p>
              <ConfirmAction label={`${option.label} · ${identity}`} title="Apply this credit review decision?" description={preview}
                confirmLabel={`Apply ${option.label.toLowerCase()} · ${identity}`} disabled={busy}
                onConfirm={() => { void perform({ action: "resolve", ...target, option: option.id }, "Credit review decision recorded."); }} />
            </div>;
          })}</div>}
        </li>;
      })}</ul> : <p className={styles.meta}>No credit exceptions to review.</p>}
    </>}
  </section>;
}
