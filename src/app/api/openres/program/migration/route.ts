import { body, handle, json, staffAccess } from '@/lib/openres/http';
import { BookingError, venueNow } from '@/lib/openres/model';
import { buildBook } from '@/lib/openres/program-book';
import { migrationCommand, migrationDigest, migrationIds, planMigration } from '@/lib/openres/program-migration';
import { requireProgram } from '@/lib/openres/program-rules';
import { withProgram } from '@/lib/openres/store';

const unavailable = () => new BookingError('The migration state changed or this batch is unavailable. Preview again.', 409);

export async function POST(request: Request) {
  return handle(async () => {
    const access = await staffAccess(request, true);
    if (access instanceof Response) return access;
    requireProgram();
    const command = migrationCommand.parse(await body(request));
    const digest = migrationDigest(command.events);
    const now = new Date();
    return json(await withProgram(inventory => {
      const { program, audit } = inventory;
      const { migration, revision } = program;
      const current = migration?.digest === digest ? migration : undefined;
      const record = (action: string, scope: string) => audit.push({ actor: access.actor, action: 'migration_' + action, scope });
      if (command.action === 'rollback') {
        if (!current) throw unavailable();
        if (current.status === 'rolled_back') return { status: current.status, revision, changed: false };
        if (command.revision !== revision || current.revision !== revision) throw unavailable();
        const ids = migrationIds(command.events);
        const members = program.members.filter(row => !ids.members.has(row.id));
        const checkins = program.checkins.filter(row => !ids.checkins.has(row.id));
        record('rollback', `members=${program.members.length - members.length},checkins=${program.checkins.length - checkins.length}`);
        program.members = members;
        program.checkins = checkins;
        if (current.priorObservations) program.creditReview = { decisions: [], observed: current.priorObservations };
        else delete program.creditReview;
        program.migration = { digest, revision: revision + 1, status: 'rolled_back' };
        return { status: 'rolled_back', revision: revision + 1, changed: true };
      }
      if (command.action === 'commit' && current) return { status: current.status, revision, changed: false };
      const plan = planMigration(inventory, command.events, now);
      const clean = !program.members.length && !program.checkins.length && !program.challenges.length && !program.requests.length &&
        !program.sends.length && !program.access?.length && !program.corrections?.length && !program.earlyOffers?.length &&
        !program.creditReview?.decisions.length;
      const canCommit = !migration && clean && !Object.keys(plan.counts.conflicts).length;
      if (command.action === 'preview') {
        record('preview', `events=${command.events.length}`);
        return { status: migration?.status ?? 'preview', revision, canCommit, ...plan.counts };
      }
      if (command.revision !== revision || !canCommit) throw unavailable();
      program.members = plan.members;
      program.checkins = plan.checkins;
      // Viewing the imported roster must not change the revision required to
      // roll back this batch. Capture its initial evidence in the same write.
      const priorObservations = program.creditReview?.observed;
      buildBook(inventory, venueNow(now).date).review.observe();
      program.migration = { digest, revision: revision + 1, status: 'applied', priorObservations };
      record('commit', `members=${plan.members.length},checkins=${plan.checkins.length}`);
      return { status: 'applied', revision: revision + 1, changed: true, ...plan.counts };
    }, command.action === "commit"));
  });
}
