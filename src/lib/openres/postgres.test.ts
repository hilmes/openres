// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
const jar=vi.hoisted(()=>({token:''}));
vi.mock('server-only',()=>({}));
vi.mock('next/headers',()=>({cookies:async()=>({get:()=>jar.token?{value:jar.token}:undefined,delete:()=>{jar.token='';}})}));
import { acceptOffer, attestFixture, advanceWaitlist, createReservation, eraseGuest, purgeExpired, purgeIfDue, updateReservation, updateSettings } from './service';
import { signInWithHost } from './program-access';
import { holdOffer } from './program-offers';
import { availability, DEFAULT_SETTINGS, TABLES } from './model';
import { currentStaff, signIn, signOut } from './auth';
import { hashPassword } from './password';
import { venue } from '@/config/venue';
import { fixtures } from '@/config/fixtures';
import { canonicalEvidence, hostVisitSchema, upsertVisits } from './host-evidence';
import { operate, programDesk } from './program-desk';
import { readProgram, withProgram } from './store';
import { supporterProfile } from './supporter-profile';
import { readGuestReservations, readAvailabilityInventory, readReservation, readVisitSummaries } from './store';
const url=process.env.OPENRES_TEST_DATABASE_URL;
describe.skipIf(!url)('isolated PostgreSQL integration',()=>{
  let client:Client;
  let migration:string;
  const now=new Date('2026-11-13T12:00:00Z');
  beforeAll(async()=>{
    const parsed=new URL(url!);
    // These tests truncate tables: never allow a production host or database name.
    if(!['127.0.0.1','localhost'].includes(parsed.hostname)||parsed.pathname!=='/openres_test') throw new Error('Use a loopback openres_test database only');
    vi.stubEnv('OPENRES_DEMO','0');vi.stubEnv('DATABASE_URL',url!);
    vi.stubEnv('OPENRES_TOKEN_SECRET','isolated-postgres-test-secret-not-for-production');
    client=new Client({connectionString:url});await client.connect();
    migration=await readFile('migrations/001_initial.sql','utf8');
    await client.query(migration);
  });
  beforeEach(async()=>{
    await client.query('TRUNCATE openres_program, openres_reservations, openres_settings, openres_limits, openres_sessions, openres_access_audit');
    jar.token='';
  });
  afterAll(async()=>{await client?.end();vi.unstubAllEnvs();});
  it('applies the migration repeatedly',async()=>{
    await client.query(migration);
    expect((await client.query("SELECT COUNT(*)::int AS count FROM information_schema.tables WHERE table_schema='public' AND table_name LIKE 'openres_%'")).rows[0].count).toBe(6);
  });
  it('serializes independently verified members and concurrent acceptance for the last native table', async () => {
    const previous = { ...venue.program }, policy = venue.supporters;
    const f = { id: 'final', home: 'City', away: 'Town', time: '18:00', date: '2026-11-14', competition: 'Test' };
    fixtures.push(f);
    try {
      Object.assign(venue.program, { enabled: true, enrollment: true, directOffers: true });
      venue.supporters = { levels: [1], seasonStartMonth: 7, teams: [] };
      const proofs = await withProgram(inv => {
        inv.settings = { ...structuredClone(DEFAULT_SETTINGS), enabled: true, disabledTables: TABLES.filter(t => t.id !== '11').map(t => t.id) };
        inv.program.holds.push({ fixtureId: f.id, date: f.date, time: f.time, opensOn: f.date, minLevel: 1 });
        return [0, 1].map(index => {
          const email = `member${index}@example.test`, phone = `212555010${index}`;
          const id = randomUUID();
          inv.program.members.push({ id, email, phone, tag: 'City', joinedAt: now.toISOString(), source: 'import',
            policy: venue.program.policyVersion, standingEmails: false });
          inv.program.checkins.push({ id: randomUUID(), phone, actor: 'Host', at: '2026-11-12T23:00:00Z',
            match: { kind: 'fixture', fixture: { ...f, date: '2026-11-12', id: 'prior' }, side: 'home' } });
          const host = { subject: id, sessionId: randomUUID(), verifiedEmail: email, verifiedMobile: phone };
          return { token: signInWithHost(inv, host, now)!.token, host };
        });
      });
      const request = { tag: 'City', fixtureId: f.id, date: f.date, partySize: 2 };
      const claims = await Promise.allSettled(proofs.map(proof => withProgram(inv => holdOffer(inv, proof, request, now))));
      expect(claims.filter(c => c.status === 'fulfilled')).toHaveLength(1);
      const winner = claims.findIndex(c => c.status === 'fulfilled');
      const result = claims[winner];
      if (result.status !== 'fulfilled') throw new Error('Missing offer');
      const { id } = result.value;
      await expect(acceptOffer(proofs[1 - winner], id, 'Another Guest', now)).rejects.toMatchObject({ status: 409 });
      const receipts = await Promise.all([0, 1, 2].map(() => acceptOffer(proofs[winner], id, 'Test Guest', now)));
      expect(receipts.filter(r => r.created)).toHaveLength(1);
      expect(new Set(receipts.map(r => r.reservation.id)).size).toBe(1);
      expect((await readAvailabilityInventory(f.date)).reservations).toMatchObject([{ status: 'confirmed', tableId: '11' }]);
    } finally {
      Object.assign(venue.program, previous);
      venue.supporters = policy;
      fixtures.pop();
    }
  });
  it('converges on one club credit across checked-in and reimported JSONB host visits', async () => {
    const f = { id: 'test-cup', home: 'City', away: 'Town', time: '18:00', date: '2026-11-13', competition: 'Test' };
    fixtures.push(f);
    const previous = venue.program.enabled;
    venue.program.enabled = true;
    const contact = { email: 'synthetic@example.test', phone: '2125550101' };
    const visit = hostVisitSchema.parse({ ...contact, id: 'host-a', booker: 'verified', intentId: 'handoff-a',
      date: f.date, time: f.time, partySize: 2, status: 'completed', updatedAt: now.toISOString() });
    try {
      const check = { action: 'checkin' as const, side: 'home' as const, fixtureId: f.id, phone: contact.phone };
      await Promise.all([operate(check, 'staff', now), operate(check, 'staff', now)]);
      await withProgram(({program}) => {
        program.host.intents.push({ ...contact, id: 'handoff-a', match: { kind: 'fixture', fixture: f, side: 'home' },
          partySize: 2, time: f.time, createdAt: now.toISOString(), teamUpdates: false });
        upsertVisits(program.host, [visit]);
      });
      const stored = await readProgram();
      expect(stored.checkins).toHaveLength(1);
      const before = canonicalEvidence(stored.host);
      upsertVisits(stored.host, [visit, visit]);
      expect(canonicalEvidence(stored.host)).toBe(before);
      const roster = (await programDesk('manager', true, now)).manager!;
      expect(roster.people).toHaveLength(1);
      expect(roster.people[0].teams).toMatchObject([{ tag: 'City', attended: 1 }]);
      expect(roster.report.matches).toMatchObject([{ choices: 1, booked: 1, covers: 2, completed: 1 }]);
      await operate({ action: 'erase', id: roster.people[0].id, revision: roster.revision }, 'manager', now);
      expect(JSON.stringify(await readProgram())).not.toContain(contact.email);
    } finally {
      venue.program.enabled = previous;
      fixtures.pop();
    }
  });
  it('serializes two concurrent requests for the last table',async()=>{
    await updateSettings({...DEFAULT_SETTINGS,enabled:true,disabledTables:TABLES.filter(t=>t.id!=='11').map(t=>t.id)},'manager');
    const input=()=>({id:randomUUID(),requestKey:randomUUID(),date:'2026-11-14',time:'18:00',partySize:2,name:'Synthetic Guest',email:`${randomUUID()}@example.com`});
    const results=await Promise.allSettled([createReservation(input(),undefined,undefined,now),createReservation(input(),undefined,undefined,now)]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect((await client.query('SELECT COUNT(*)::int AS count FROM openres_reservations')).rows[0].count).toBe(1);
  });
  it('stores hashed staff sessions and revokes them on lock',async()=>{
    const passwordHash=await hashPassword('synthetic-postgres-password');
    vi.stubEnv('OPENRES_STAFF_USERS',JSON.stringify([{id:'host',role:'staff',passwordHash}]));
    jar.token=await signIn('host','synthetic-postgres-password','test-client');
    const token=jar.token;
    expect(await currentStaff()).toEqual({actor:'host',manager:false});
    expect(JSON.stringify((await client.query('SELECT * FROM openres_sessions')).rows)).not.toContain(token);
    await signOut();jar.token=token;expect(await currentStaff()).toBeNull();
  });
  it('returns minimized repeat-visitor aggregates with PostgreSQL contact matching', async () => {
    await updateSettings({ ...DEFAULT_SETTINGS, enabled: true }, 'manager');
    const make = (email: string, phone: string) => createReservation({ id: randomUUID(), date: '2026-11-14', time: '18:00', partySize: 2, name: 'Synthetic Repeat Guest', email, phone, waitlist: true }, 'host', undefined, now);
    const emailGuest = (await make('repeat@example.com', '')).reservation;
    const phoneGuest = (await make('', '+1 (212) 555-0100')).reservation;
    for (const current of [emailGuest, phoneGuest]) {
      const past = { ...current, id: randomUUID(), date: '2026-10-01', status: 'completed', email: current.email ? ' REPEAT@EXAMPLE.COM ' : '', phone: current.phone ? '12125550100' : '' };
      await client.query('INSERT INTO openres_reservations VALUES ($1,$2,$3,$4)', [past.id, past.date, past.email, JSON.stringify(past)]);
    }
    const result = await readVisitSummaries([emailGuest, phoneGuest]);
    expect(result[emailGuest.id]).toEqual({ completedVisits: 1, lastVisit: '2026-10-01', matchedBy: 'email' });
    expect(result[phoneGuest.id]).toEqual({ completedVisits: 1, lastVisit: '2026-10-01', matchedBy: 'phone' });
    expect(JSON.stringify(result)).not.toContain('@example.com');
  });

  it('isolates supporter standing by normalized email or phone-only identity', async () => {
    await updateSettings({...DEFAULT_SETTINGS, enabled:true}, 'manager');
    const date='2026-11-14';
    const fixture=attestFixture({id:'cup',date,time:'18:00',home:'City',away:'United',competition:'Cup'},now);
    const book=async(email:string,phone:string)=> (await createReservation({
      id:randomUUID(), date, time:'18:00', partySize:2, name:'Synthetic Guest', email, phone,
      match:{kind:'fixture',fixture,side:'home'},
    },'host',undefined,now)).reservation;
    const emailGuest=await book('repeat@example.com','2125550101');
    const phoneGuest=await book('','(212) 555-0101');
    const repeat=await book(' REPEAT@example.com ','');
    await book('','2125550101');
    await updateReservation(repeat.id,{version:1,status:'seated'},'host',new Date('2026-11-14T23:00:00Z'));
    await updateReservation(repeat.id,{version:2,status:'completed'},'host',new Date('2026-11-15T00:30:00Z'));
    const visits=await readGuestReservations(emailGuest.id);
    expect(visits).toHaveLength(2);
    expect(supporterProfile(visits,date)?.teams).toEqual([{tag:'City',attended:1,level:0,toNext:2}]);
    const phoneVisits=await readGuestReservations(phoneGuest.id);
    expect(phoneVisits).toHaveLength(2);
    expect(supporterProfile(phoneVisits,date)?.teams[0].attended).toBe(0);
  });
  it('holds a freed table for one waitlisted party, hides it from guests and confirms it once under concurrency',async()=>{
    await updateSettings({...DEFAULT_SETTINGS,enabled:true,waitlistOffers:true,offerMinutes:15,disabledTables:TABLES.filter(t=>t.id!=='11').map(t=>t.id)},'manager');
    const input=(patch={})=>({id:randomUUID(),requestKey:randomUUID(),date:'2026-11-14',time:'18:00',partySize:2,name:'Synthetic Guest',email:`${randomUUID()}@example.com`,...patch});
    const seated=(await createReservation(input(),undefined,undefined,now)).reservation;
    const waiting=[(await createReservation(input({waitlist:true}),undefined,undefined,now)).reservation,(await createReservation(input({waitlist:true}),undefined,undefined,new Date(now.getTime()+1000))).reservation];
    await updateReservation(seated.id,{version:1,status:'cancelled'},'host',now);
    // Two server instances notice the freed table at once: exactly one offer is made.
    const passes=await Promise.all([advanceWaitlist('2026-11-14',now),advanceWaitlist('2026-11-14',now)]);
    expect(passes.flat().map(r=>r.id)).toEqual([waiting[0].id]);
    const inventory=await readAvailabilityInventory('2026-11-14');
    expect(availability('2026-11-14',2,'any',inventory.reservations,inventory.settings,now).some(slot=>slot.time==='18:00')).toBe(false);
    await expect(createReservation(input(),undefined,undefined,now)).rejects.toMatchObject({status:409});
    const claims=await Promise.allSettled([updateReservation(waiting[0].id,{version:2,status:'confirmed'},undefined,now),updateReservation(waiting[0].id,{version:2,status:'confirmed'},undefined,now)]);
    expect(claims.filter(c=>c.status==='fulfilled')).toHaveLength(1);
    expect(await readReservation(waiting[0].id)).toMatchObject({status:'confirmed',tableId:'11'});
    expect((await readReservation(waiting[1].id))?.offer).toBeUndefined();
  });
  describe('retention and erasure',()=>{
    const past=async(patch:Record<string,unknown>={})=>{
      const record={id:randomUUID(),date:'2026-09-01',time:'18:00',partySize:2,area:'any',tableId:'11',duration:90,name:'Dana Example',email:'dana@example.com',phone:'+1 (212) 555-0100',notes:'Allergy: shellfish',staffNotes:'Regular',occasion:'',status:'completed',source:'online',createdAt:'2026-08-20T12:00:00.000Z',updatedAt:'2026-09-01T23:00:00.000Z',version:1,history:[],match:{kind:'none'},...patch};
      await client.query('INSERT INTO openres_reservations (id, service_date, email, payload) VALUES ($1,$2,$3,$4)',[record.id,record.date,record.email,JSON.stringify(record)]);
      return record;
    };
    it('removes details from finished visits past the period and leaves active and recent ones',async()=>{
      await updateSettings({...DEFAULT_SETTINGS,enabled:true,retentionDays:30},'manager');
      const old=await past(), active=await past({status:'confirmed',email:'active@example.com'}), recent=await past({date:'2026-11-01',email:'recent@example.com'});
      expect(await purgeExpired('System',now)).toEqual({removed:1,more:false,retentionDays:30});
      const row=(await client.query('SELECT email, payload::text AS payload FROM openres_reservations WHERE id=$1',[old.id])).rows[0];
      expect(row.email).toBe('');
      expect(row.payload).not.toMatch(/dana|555|shellfish|Regular/i);
      expect((await readReservation(active.id))?.email).toBe('active@example.com');
      expect((await readReservation(recent.id))?.email).toBe('recent@example.com');
      expect((await client.query("SELECT action, scope FROM openres_access_audit WHERE action='retention_purge'")).rows).toEqual([{action:'retention_purge',scope:'before=2026-10-14; records=1'}]);
      expect((await purgeExpired('System',now)).removed).toBe(0);
    });
    it('claims the daily pass once across concurrent desks',async()=>{
      await updateSettings({...DEFAULT_SETTINGS,enabled:true,retentionDays:30},'manager');
      await past();
      await Promise.all([purgeIfDue(now),purgeIfDue(now)]);
      expect((await client.query("SELECT COUNT(*)::int AS n FROM openres_limits WHERE key LIKE 'retention:%'")).rows[0].n).toBe(1);
      expect((await client.query("SELECT COUNT(*)::int AS n FROM openres_access_audit WHERE action='retention_purge'")).rows[0].n).toBe(1);
    });
    it('erases one guest by email or by phone digits and refuses while a booking is in progress',async()=>{
      const visits=[await past(),await past({email:' Dana@Example.com ',date:'2025-03-01'})];
      const other=await past({email:'other@example.com'});
      expect(await eraseGuest(visits[0].id,'manager',now)).toEqual({erased:2});
      expect((await readReservation(other.id))?.email).toBe('other@example.com');
      const phone=[await past({email:'',phone:'212-555-0199'}),await past({email:'',phone:'(212) 555 0199'})];
      expect(await eraseGuest(phone[1].id,'manager',now)).toEqual({erased:2});
      const upcoming=await past({email:'busy@example.com'});
      await past({email:'busy@example.com',status:'confirmed',date:'2026-11-20'});
      await expect(eraseGuest(upcoming.id,'manager',now)).rejects.toMatchObject({status:409});
      expect((await readReservation(upcoming.id))?.email).toBe('busy@example.com');
    });
  });
});
