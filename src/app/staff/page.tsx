import { redirect } from 'next/navigation';
import { StaffDesk } from '@/components/openres/StaffDesk';
import { localMode } from '@/lib/openres/store';
import { currentStaff } from '@/lib/openres/auth';
import { dateSchema } from '@/lib/openres/model';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Reservation desk · OpenRes' };

export default async function Page({ searchParams }: {
  searchParams: Promise<{ date?: string | string[] }>;
}) {
  const { data: date } = dateSchema.safeParse((await searchParams).date);
  if (!localMode() && !await currentStaff()) {
    redirect(date ? `/staff/login?date=${date}` : '/staff/login');
  }
  return <StaffDesk key={date} local={localMode()} initialDate={date} />;
}
