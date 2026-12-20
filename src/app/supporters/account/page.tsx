import { notFound } from "next/navigation";
import { supporterHost } from "@/config/supporter-host";
import { venue } from "@/config/venue";
import { SupporterAccountPage } from "@/components/openres/SupporterAccountPage";

export const metadata = { title: "Supporter account · OpenRes" };
export const dynamic = "force-dynamic";

export default function Page() {
  if (!venue.program.enabled || !venue.program.enrollment) notFound();
  return <SupporterAccountPage hostAvailable={!!supporterHost.resolve} />;
}
