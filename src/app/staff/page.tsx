import { redirect } from 'next/navigation';
import { StaffDesk } from '@/components/openres/StaffDesk';
import { localMode, publicDemoMode } from '@/lib/openres/demo-mode';
import { currentStaff } from '@/lib/openres/auth';
import { staffRoomModelPath } from '@/lib/openres/room-model';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Reservation desk · OpenRes' };
export default async function Page() {
  const publicDemo = publicDemoMode();
  const local = localMode();
  if (!publicDemo && !local && !await currentStaff()) redirect('/staff/login');
  const hasRoomModel = !publicDemo && Boolean(await staffRoomModelPath());
  return <StaffDesk local={local} hasRoomModel={hasRoomModel} />;
}
