import './zod';
import { z } from 'zod';
const optionalUrl = z.union([z.literal(''), z.string().url().refine(value => /^https?:\/\//.test(value))]);
const teamName = z.string().trim().min(1).max(120);
const supporterPolicy = z.object({
  seasonStartMonth: z.number().int().min(1).max(12),
  levels: z.array(z.number().int().positive()).min(1).refine(
    levels => levels.every((value, i) => !i || value > levels[i - 1]),
    'Supporter levels must increase',
  ),
  teams: z.array(z.object({
    name: teamName,
    competition: z.string().trim().min(1).max(120).optional(),
    tag: teamName,
  })).refine(teams => new Set(teams.map(t => JSON.stringify([t.name, t.competition]))).size === teams.length,
    'Each team and competition must map to a single tag'),
});
export const venueSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1).max(120), address: z.string().max(300), contactEmail: z.string().email(),
  timeZone: z.string().refine(value => { try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; } catch { return false; } }, 'Use an IANA timezone'),
  locale: z.string().default('en-US'), website: optionalUrl, menuUrl: optionalUrl,
  features: z.object({ fixtures: z.boolean() }),
  supporters: supporterPolicy.optional(),
  program: z.object({
    enabled: z.boolean(), enrollment: z.boolean(), measure: z.boolean(), directOffers: z.boolean().default(false),
    checkoutUrl: optionalUrl, inquiryUrl: optionalUrl, privacyUrl: optionalUrl,
    requireMobile: z.boolean(), maxParty: z.number().int().min(1).max(8),
    windowDays: z.number().int().min(1).max(365),
    policyVersion: z.string().min(1).max(60),
  }).default({
    enabled: false, enrollment: false, measure: false, requireMobile: true, directOffers: false,
    checkoutUrl: '', inquiryUrl: '', privacyUrl: '', maxParty: 8, windowDays: 14, policyVersion: '1',
  }),
  floor: z.object({ width: z.number().min(400).max(4000), height: z.number().min(300).max(4000), label: z.string().min(1), revision: z.string().min(1) }),
  areas: z.record(z.string().regex(/^(?!any$)[a-z][a-z0-9_-]*$/), z.string().min(1)),
  tables: z.array(z.object({ id: z.string().min(1).max(30), seats: z.number().int().min(1).max(20), area: z.string(), x: z.number().min(.05).max(.95), y: z.number().min(.05).max(.95), shape: z.enum(['round','square','rect']) })).min(1),
}).superRefine((venue, context) => {
  if (venue.program.enabled && !venue.supporters) context.addIssue({ code: 'custom', message: 'Enable a supporter policy before enabling the program' });
  if (new Set(venue.tables.map(t => t.id)).size !== venue.tables.length) context.addIssue({ code: 'custom', message: 'Table IDs must be unique' });
  if (venue.tables.some(t => !Object.hasOwn(venue.areas, t.area))) context.addIssue({ code: 'custom', message: 'Every table needs a configured area' });
});
