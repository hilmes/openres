import { redirect } from 'next/navigation';
import { StaffDesk } from '@/components/openres/StaffDesk';
import { localMode, publicDemoMode } from '@/lib/openres/demo-mode';
import { currentStaff } from '@/lib/openres/auth';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Reservation desk · OpenRes' };
export default async function Page() {
  if (!publicDemoMode() && !localMode() && !await currentStaff()) redirect('/staff/login');
  return <StaffDesk local={localMode()} />;
}
