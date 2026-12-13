import { describe, expect, it } from 'vitest';
import { acknowledge, emptyHost, eraseHost, hostVisitSchema, reconcile, upsertVisits, type Handoff } from './host-evidence';

const day = '2027-04-10';
const tick = '2027-04-10T11:00:00.000Z';
const email = 'guest@example.test';
const phone = '2125550100';
const fixture = { id: 'cup-1', date: day, time: '18:00', home: 'Áthletic', away: 'Town', competition: 'Women’s Cup' };

function intent(id: string, overrides: Partial<Handoff> = {}): Handoff {
  return { id, match: { kind: 'fixture', fixture, side: 'home' }, partySize: 2, email, phone, time: '17:45',
    teamUpdates: false, createdAt: '2027-04-09T10:30:00.000Z', ...overrides };
}

const profile = {
  id: 'profile-1', updatedAt: tick, visits: 5, lastVisit: '2027-03-05', stayMinutes: 55,
  spend: { minorUnits: 5350, currency: 'USD' }, flags: ['regular'], notes: ['Prefers the window'],
  tags: ['existing'], membership: 'active', newsletter: 'unsubscribed',
};
const hostVisit = (overrides: Record<string, unknown> = {}) => hostVisitSchema.parse({
  id: 'host-1', booker: 'verified', name: 'Synthetic Guest', email: ' GUEST@example.test  ', phone: '(212) 555-0100',
  date: day, time: '18:00', partySize: 3, status: 'confirmed', updatedAt: tick, profile, ...overrides,
});
function approved(match: Handoff['match']) {
  if (match.fixture.competition !== fixture.competition) return null;
  if (match.side === 'home' && match.fixture.home.normalize('NFD').replace(/\p{M}/gu, '').replace(/[- .]/g, '').toLowerCase() === 'athletic') {
    return 'Athletic Women';
  }
  return match.side === 'away' ? 'Town Women' : null;
}

describe('host booking evidence', () => {
  it('links a delayed imported booking once and takes outcomes and covers from the host', () => {
    const state = emptyHost();
    state.intents.push(intent('intent-1', { teamUpdates: true }));
    expect(reconcile(state, day, approved)).toMatchObject({ pending: 1, reservations: [], work: [] });
    const visit = hostVisit();
    upsertVisits(state, [visit, visit]);
    const result = reconcile(state, day, approved);
    expect(result.linked).toEqual({ 'intent-1': 'host-1' });
    expect(result.pending).toBe(0);
    expect(result.reservations).toMatchObject([{ id: 'host-1', tableId: null, status: 'confirmed', partySize: 3, match: { side: 'home' } }]);
    expect(result.reservations[0]).not.toHaveProperty('teamUpdates');
    expect(result.work).toEqual([]);
    expect(result.profiles).toMatchObject([profile]);
  });

  it('uses stable exact IDs in preference to a closer booking and omits overlapping native visits', () => {
    const state = emptyHost();
    state.intents.push(intent('intent-1'));
    upsertVisits(state, [
      hostVisit({ id: 'by-contact' }),
      hostVisit({ id: 'by-source', time: '17:20', intentId: 'intent-1', nativeReservationId: 'native-1', status: 'completed' }),
    ]);
    const result = reconcile(state, day, approved);
    expect(result.linked).toEqual({ 'intent-1': 'by-source' });
    expect(result.reservations).toMatchObject([{ id: 'by-contact', match: { kind: 'none' } }]);
    expect(result.work).toEqual([]);
  });

  it('converges on the latest moved or cancelled visit regardless of replay order', () => {
    const previous = hostVisit();
    const moved = hostVisit({ date: '2027-04-11', time: '21:00', status: 'cancelled', updatedAt: '2027-04-10T12:00:00Z' });
    const run = (rows: typeof previous[]) => {
      const state = emptyHost();
      state.intents.push(intent('intent-1'));
      for (const row of rows) upsertVisits(state, [row]);
      return reconcile(state, day, approved);
    };
    const ordered = run([previous, moved, moved]);
    expect(run([moved, previous, moved])).toEqual(ordered);
    expect(ordered.linked).toEqual({ 'intent-1': 'host-1' });
    expect(ordered.reservations).toMatchObject([{ status: 'cancelled', date: '2027-04-11', match: { kind: 'none' } }]);
    expect(ordered.review).toMatchObject([{ reason: 'moved_visit' }]);
    expect(ordered.work).toEqual([]);
  });

  it('holds equally good candidates, contact contradictions and conflicting source revisions for review', () => {
    const state = emptyHost();
    state.intents.push(intent('intent-1'));
    upsertVisits(state, [hostVisit({ id: 'left', time: '17:45' }), hostVisit({ id: 'right', time: '18:15' })]);
    expect(reconcile(state, day, approved)).toMatchObject({ pending: 1, work: [],
      review: [{ reason: 'ambiguous_visit', intentIds: ['intent-1'], visitIds: ['left', 'right'] }] });
    upsertVisits(state, [hostVisit({ id: 'right', intentId: 'intent-1', phone: '2125550108', updatedAt: '2027-04-10T12:00:00Z' })]);
    expect(reconcile(state, day, approved)).toMatchObject({ pending: 1, work: [], review: [{ reason: 'contact_conflict' }] });
    upsertVisits(state, [hostVisit({ id: 'right', intentId: 'intent-1', updatedAt: '2027-04-10T12:00:00Z' })]);
    expect(reconcile(state, day, approved)).toMatchObject({ pending: 1, work: [], review: [{ reason: 'visit_revision' }] });
    upsertVisits(state, [hostVisit({ id: 'right', intentId: 'intent-1', updatedAt: '2027-04-10T13:00:00Z' })]);
    expect(reconcile(state, day, approved)).toMatchObject({ pending: 0, review: [] });
  });

  it('does not turn proxy bookers, unresolved squads or no-shows into write work', () => {
    const state = emptyHost();
    state.intents.push(intent('intent-1'));
    upsertVisits(state, [hostVisit({ intentId: 'intent-1', booker: 'proxy' })]);
    expect(reconcile(state, day, approved)).toMatchObject({ work: [],
      review: [{ reason: 'unverified_booker' }], reservations: [{ email: '', phone: '', match: { kind: 'none' } }] });
    upsertVisits(state, [hostVisit({ intentId: 'intent-1', updatedAt: '2027-04-10T12:00:00Z' })]);
    state.intents[0].match = { kind: 'fixture', fixture: { ...fixture, competition: 'Men’s Cup' }, side: 'home' };
    expect(reconcile(state, day, approved)).toMatchObject({ work: [], review: [{ reason: 'unapproved_side' }] });
    state.intents[0].match = { kind: 'fixture', fixture: { ...fixture, home: 'Áth-letic' }, side: 'home' };
    upsertVisits(state, [hostVisit({ intentId: 'intent-1', status: 'no_show', updatedAt: '2027-04-10T13:00:00Z' })]);
    expect(reconcile(state, day, approved)).toMatchObject({ work: [], review: [], reservations: [{ status: 'no_show' }] });
  });

  it('requires exact readback independently and suppresses old choices when a later one goes neutral', () => {
    const state = emptyHost();
    state.intents.push(intent('intent-1'));
    upsertVisits(state, [hostVisit({ intentId: 'intent-1', notes: 'An unrelated note' })]);
    const initial = reconcile(state, day, approved).work;
    const note = initial.find(work => work.kind === 'visit_note')!;
    const tag = initial.find(work => work.kind === 'profile_tag')!;
    expect(tag.tag).toBe('Athletic Women');
    const noteReadback = { id: note.id, visitId: note.visitId, kind: note.kind, notes: `An unrelated note\n${note.note}` };
    expect(acknowledge(state, { ...noteReadback, notes: note.marker }, day, approved)).toBe(false);
    expect(acknowledge(state, noteReadback, day, approved)).toBe(true);
    expect(acknowledge(state, noteReadback, day, approved)).toBe(true);
    expect(reconcile(state, day, approved).work).toEqual([tag]);
    expect(state.visits[0].notes).toBe('An unrelated note');
    expect(state.visits[0].profile?.tags).toEqual(['existing']);

    state.intents.push(intent('intent-2', {
      createdAt: '2027-04-09T11:30:00.000Z', match: { kind: 'fixture', fixture },
    }));
    const pending = reconcile(state, day, approved);
    expect(pending.work).toEqual([]);
    expect(pending.candidates).toEqual([{ visitId: 'host-1', intentId: 'intent-2', fixtureId: fixture.id }]);
    upsertVisits(state, [hostVisit({ intentId: 'intent-2', updatedAt: '2027-04-10T15:00:00Z' })]);
    const latest = reconcile(state, day, approved).work;
    expect(latest).toMatchObject([{ kind: 'visit_note', intentId: 'intent-2', marker: note.marker, note: expect.stringContaining('Neutral') }]);
    expect(acknowledge(state, { id: tag.id, kind: tag.kind, visitId: tag.visitId, profileId: tag.profileId, tags: ['existing', tag.tag] }, day, approved)).toBe(false);
    expect(acknowledge(state, noteReadback, day, approved)).toBe(false);
  });

  it('accepts a completed visit’s late tag readback and recognizes a note already present at the source', () => {
    const state = emptyHost();
    state.intents.push(intent('intent-1'));
    upsertVisits(state, [hostVisit({ intentId: 'intent-1', status: 'completed' })]);
    const nextDay = '2027-04-11';
    const work = reconcile(state, nextDay, approved).work;
    const note = work.find(item => item.kind === 'visit_note')!;
    const tag = work.find(item => item.kind === 'profile_tag')!;
    upsertVisits(state, [hostVisit({ intentId: 'intent-1', status: 'completed', notes: `Other note\n${note.note}`, updatedAt: '2027-04-10T12:00:00Z' })]);
    expect(reconcile(state, nextDay, approved).work).toEqual([tag]);
    const tagReadback = { id: tag.id, visitId: tag.visitId, kind: tag.kind, profileId: tag.profileId, tags: ['existing', tag.tag] };
    expect(acknowledge(state, { ...tagReadback, profileId: 'other-profile' }, nextDay, approved)).toBe(false);
    expect(acknowledge(state, tagReadback, nextDay, approved)).toBe(true);
    expect(reconcile(state, nextDay, approved).work).toEqual([]);
    eraseHost(state, ['intent-1'], ['host-1']);
    expect(state).toEqual(emptyHost());
  });

  it('rejects invalid adapter input before updating state', () => {
    const state = emptyHost();
    const visit = hostVisit();
    expect(() => upsertVisits(state, [visit, { ...visit, time: '26:00' }])).toThrow();
    expect(state).toEqual(emptyHost());
    expect(hostVisitSchema.safeParse({ ...visit, date: '2027-02-29' }).success).toBe(false);
  });
});
