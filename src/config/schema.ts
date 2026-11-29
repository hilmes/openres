import './zod';
import { z } from 'zod';
const optionalUrl = z.union([z.literal(''), z.string().url().refine(value => /^https?:\/\//.test(value))]);
export const venueSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1).max(120), address: z.string().max(300), contactEmail: z.string().email(),
  timeZone: z.string().refine(value => { try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; } }, 'Use an IANA timezone'),
  locale: z.string().default('en-US'), website: optionalUrl, menuUrl: optionalUrl,
  features: z.object({ fixtures: z.boolean() }),
  floor: z.object({ width: z.number().min(400).max(4000), height: z.number().min(300).max(4000), label: z.string().min(1), revision: z.string().min(1) }),
  areas: z.record(z.string().regex(/^(?!any$)[a-z][a-z0-9_-]*$/), z.string().min(1)),
  // "+" is reserved: it joins table IDs into the ID of a combination, e.g. "14+15".
  tables: z.array(z.object({ id: z.string().min(1).max(30).regex(/^[^+]+$/, 'Table IDs cannot contain "+"'), seats: z.number().int().min(1).max(20), area: z.string(), x: z.number().min(.05).max(.95), y: z.number().min(.05).max(.95), shape: z.enum(['round','square','rect']) })).min(1),
  /** Tables the venue joins for one larger party, and how many each set then seats. */
  combinations: z.array(z.object({ tables: z.array(z.string()).min(2).max(8), seats: z.number().int().min(2).max(60) })).default([]),
  /** The largest party a guest can book online. Staff can book any party a table or combination seats. */
  maxPartySize: z.number().int().min(1).max(60).default(8),
}).superRefine((venue, context) => {
  if (new Set(venue.tables.map(t => t.id)).size !== venue.tables.length) context.addIssue({ code: 'custom', message: 'Table IDs must be unique' });
  if (venue.tables.some(t => !Object.hasOwn(venue.areas, t.area))) context.addIssue({ code: 'custom', message: 'Every table needs a configured area' });
  const byId = new Map(venue.tables.map(t => [t.id, t]));
  const listed = new Set<string>();
  for (const combination of venue.combinations) {
    const members = combination.tables.map(id => byId.get(id));
    const key = [...combination.tables].sort().join('+');
    if (members.some(m => !m) || new Set(combination.tables).size !== combination.tables.length)
      context.addIssue({ code: 'custom', message: `Combination ${combination.tables.join('+')} must list two or more different configured tables` });
    else if (new Set(members.map(m => m!.area)).size > 1)
      context.addIssue({ code: 'custom', message: `Combination ${combination.tables.join('+')} joins tables from different seating areas` });
    else if (combination.seats <= Math.max(...members.map(m => m!.seats)))
      context.addIssue({ code: 'custom', message: `Combination ${combination.tables.join('+')} must seat more than its largest table` });
    if (listed.has(key)) context.addIssue({ code: 'custom', message: `Combination ${combination.tables.join('+')} is listed twice` });
    listed.add(key);
  }
});
