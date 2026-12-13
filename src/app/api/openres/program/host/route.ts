import { z } from 'zod';
import { fixtures } from '@/config/fixtures';
import { venue } from '@/config/venue';
import { acknowledge, canonicalEvidence, historicalHandoffSchema, hostAcknowledgmentSchema, hostVisitSchema, reconcile, upsertVisits, type Handoff } from '@/lib/openres/host-evidence';
import { body, handle, json, staffAccess } from '@/lib/openres/http';
import { addDays, BookingError, venueNow, type BookingFixture } from '@/lib/openres/model';
import { choiceTag, requireProgram, suppressed } from '@/lib/openres/program-rules';
import { withProgram } from '@/lib/openres/store';

const rows = {
  visits: z.array(hostVisitSchema).max(100).default([]),
  intents: z.array(historicalHandoffSchema).max(100).default([]),
};
const hostImportSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('preview'), ...rows }),
  z.strictObject({ action: z.literal('commit'), revision: z.number().int().nonnegative(), ...rows }),
]).refine(batch => batch.intents.length + batch.visits.length > 0, { message: 'Supply a host visit or a historical handoff.' });

const allowWrites = () => !!venue.supporters?.teams.length;
const tag = (match: Handoff['match']) => allowWrites() ? choiceTag(match) : null;
const fixtureKey = (f: BookingFixture) => [f.id, f.date, f.time, f.home, f.away, f.competition];
function intentKey(row: Handoff) {
  return JSON.stringify([row.visitId, fixtureKey(row.match.fixture), row.match.side, row.partySize, row.time,
    row.email.trim().toLowerCase(), row.phone.replace(/\D/g, ''), row.teamUpdates, new Date(row.createdAt).toISOString()]);
}

export async function GET(request: Request) {
  return handle(async () => {
    const access = await staffAccess(request, true);
    if (access instanceof Response) return access;
    requireProgram();
    const result = await withProgram(({ program, audit }) => {
      const { review, work, pending, candidates } = reconcile(program.host, venueNow().date, tag);
      audit.push({ actor: access.actor, action: 'host_queue_view', scope: `review=${review.length},work=${allowWrites() ? work.length : 0}` });
      return { review, pending, candidates, work: allowWrites() ? work : [], revision: program.revision, hostUpdatedAt: program.hostUpdatedAt };
    }, false);
    return json(result);
  });
}

export async function POST(request: Request) {
  return handle(async () => {
    const access = await staffAccess(request, true);
    if (access instanceof Response) return access;
    requireProgram();
    const batch = hostImportSchema.parse(await body(request));
    const now = new Date();
    const today = venueNow(now).date;
    const result = await withProgram(({ program, audit }) => {
      const visitRows = batch.visits.filter(row => !suppressed(program, row, {
        visit: row.id, profile: row.profile?.id, intent: row.intentId,
      }));
      const intentRows = batch.intents.filter(row => !suppressed(program, row, { intent: row.id, visit: row.visitId }));
      const skipped = batch.visits.length + batch.intents.length - visitRows.length - intentRows.length;
      const state = structuredClone(program.host);
      upsertVisits(state, visitRows);
      const byIntent = new Map(program.host.intents.map(row => [row.id, row]));
      const newIntents = new Set<string>();
      const conflicts = new Set<string>();
      for (const row of intentRows) {
        const current = byIntent.get(row.id);
        const catalog = fixtures.filter(f => f.id === row.match.fixture.id);
        if ((current && intentKey(current) !== intentKey(row)) ||
            (catalog.length && !catalog.some(f => JSON.stringify(fixtureKey(f)) === JSON.stringify(fixtureKey(row.match.fixture))))) {
          conflicts.add(row.id);
        } else if (!current) {
          newIntents.add(row.id);
          byIntent.set(row.id, row);
        }
      }
      for (const id of conflicts) newIntents.delete(id);
      state.intents.push(...[...newIntents].map(id => byIntent.get(id)!));
      let reconciled = reconcile(state, today, tag);
      const expired = new Set(state.intents
        .filter(row => newIntents.has(row.id) && row.match.fixture.date < addDays(today, -30) && !reconciled.linked[row.id])
        .map(row => row.id));
      if (expired.size) {
        state.intents = state.intents.filter(row => !expired.has(row.id));
        reconciled = reconcile(state, today, tag);
      }
      const previous = new Map(program.host.visits.map(row => [row.id, canonicalEvidence(row)]));
      const addedVisits = state.visits.filter(row => !previous.has(row.id)).length;
      const updatedVisits = state.visits.filter(row => previous.has(row.id) && previous.get(row.id) !== canonicalEvidence(row)).length;
      const changed = canonicalEvidence(state) !== canonicalEvidence(program.host);
      const commit = batch.action === 'commit';
      if (commit && conflicts.size) throw new BookingError('The import has conflicting historical handoffs. Preview it again to review the counts.', 409);
      if (batch.action === 'commit' && changed && batch.revision !== program.revision) {
        throw new BookingError('The host evidence changed. Preview this batch again.', 409);
      }
      if (commit && changed) {
        program.host = state;
        program.hostUpdatedAt = now.toISOString();
      }
      audit.push({ actor: access.actor, action: commit ? 'host_import_commit' : 'host_import_preview',
        scope: `visits=${visitRows.length},intents=${intentRows.length},skipped=${skipped},conflicts=${conflicts.size}` });
      return {
        revision: program.revision + Number(commit && changed), changed,
        addedVisits, updatedVisits, addedIntents: newIntents.size - expired.size, expiredIntents: expired.size,
        skipped, conflictingIntents: conflicts.size, pending: reconciled.pending,
        linked: Object.keys(reconciled.linked).length, review: reconciled.review.length,
        work: allowWrites() ? reconciled.work.length : 0,
      };
    }, false);
    return json(result);
  });
}

export async function PATCH(request: Request) {
  return handle(async () => {
    const access = await staffAccess(request, true);
    if (access instanceof Response) return access;
    requireProgram();
    const readback = hostAcknowledgmentSchema.parse(await body(request));
    if (!allowWrites()) throw new BookingError('Approved provider tags are required to enable host work.', 409);
    await withProgram(({ program, audit }) => {
      if (!acknowledge(program.host, readback, venueNow().date, tag)) {
        throw new BookingError('The readback does not verify current host work.', 409);
      }
      audit.push({ actor: access.actor, action: 'host_work_readback', scope: readback.kind });
    }, false);
    return json({ acknowledged: true });
  });
}
