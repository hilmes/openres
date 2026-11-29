import { expect, it } from 'vitest';
import { venue } from './venue';
import { venueSchema } from './schema';
it('accepts another venue, IANA timezone, areas and floor geometry',()=>{
  const result=venueSchema.parse({...venue,name:'Example Bistro',timeZone:'Europe/Paris',areas:{terrace:'Terrace'},tables:[{id:'A1',seats:4,area:'terrace',x:.3,y:.5,shape:'square'}],combinations:[]});
  expect(result.tables[0].area).toBe('terrace');
});
it('rejects duplicate tables, invalid zones and unknown areas',()=>{
  expect(venueSchema.safeParse({...venue,tables:[venue.tables[0],venue.tables[0]]}).success).toBe(false);
  expect(venueSchema.safeParse({...venue,timeZone:'Not/AZone'}).success).toBe(false);
  expect(venueSchema.safeParse({...venue,areas:{other:'Other'}}).success).toBe(false);
});
it('defaults to one table per party and the earlier online limit of eight',()=>{
  const { combinations: _c, maxPartySize: _m, ...older } = venue;
  void _c; void _m;
  expect(venueSchema.parse(older)).toMatchObject({ combinations: [], maxPartySize: 8 });
});
it('accepts only combinations of distinct configured tables in one area that seat more than their largest table',()=>{
  const join = (tables: string[], seats: number) => venueSchema.safeParse({ ...venue, combinations: [{ tables, seats }] });
  expect(join(['14','15'], 9).success).toBe(true);
  expect(join(['14','99'], 9).success).toBe(false); // unknown table
  expect(join(['14','14'], 9).success).toBe(false); // the same table twice
  expect(join(['16','31'], 10).success).toBe(false); // dining room and bar
  expect(join(['15','16'], 8).success).toBe(false); // no more than the 8-top alone
  expect(venueSchema.safeParse({ ...venue, combinations: [{ tables: ['14','15'], seats: 9 }, { tables: ['15','14'], seats: 10 }] }).success).toBe(false);
});
it('reserves "+" in table IDs for naming combinations',()=>{
  expect(venueSchema.safeParse({ ...venue, tables: [...venue.tables, { id: '4+5', seats: 2, area: 'tables', x: .5, y: .5, shape: 'round' }] }).success).toBe(false);
});
