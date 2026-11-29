import { GuestPage } from '@/components/openres/GuestPage';
import { localMode, publicDemoMode } from '@/lib/openres/demo-mode';
import { dateSchema, ONLINE_PARTY_LIMIT, timeSchema } from '@/lib/openres/model';
import { venue } from '@/config/venue';
export const dynamic = 'force-dynamic';
export const metadata = { title: `${venue.name} · OpenRes` };
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const date = dateSchema.safeParse(params.date);
  const time = timeSchema.safeParse(params.time);
  const size = Number(params.partySize);
  const initialPartySize = Number.isInteger(size) && size >= 1 && size <= ONLINE_PARTY_LIMIT ? size : 2;
  return <GuestPage local={localMode()} initialDate={date.success ? date.data : undefined} initialTime={time.success ? time.data : undefined} initialPartySize={initialPartySize} initialFixtureId={!publicDemoMode() && typeof params.fixture === 'string' ? params.fixture : undefined} />;
}
