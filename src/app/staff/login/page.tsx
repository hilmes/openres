import { StaffLogin } from '@/components/openres/StaffLogin';
import { dateSchema } from '@/lib/openres/model';

export const metadata = { title: 'Staff sign-in · OpenRes' };
// Rendered per request so the page's scripts carry that request's CSP nonce.
export const dynamic = 'force-dynamic';

export default async function Page({ searchParams }: {
  searchParams: Promise<{ date?: string | string[] }>;
}) {
  const { data: date } = dateSchema.safeParse((await searchParams).date);
  return <StaffLogin date={date} />;
}
