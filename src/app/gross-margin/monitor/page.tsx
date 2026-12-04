import { getGrossMarginLibrary } from "@/lib/storage/gross-margin";
import { getGrossMarginProjectSource } from "@/lib/storage/gross-margin-projects";
import { GrossMarginMonitorClient } from "./GrossMarginMonitorClient";

export const dynamic = "force-dynamic";

export default async function GrossMarginMonitorPage() {
  const [initialLibrary, initialProjectSource] = await Promise.all([
    getGrossMarginLibrary({ cachedAccountsOnly: true }).catch(() => null),
    getGrossMarginProjectSource().catch(() => null)
  ]);
  return (
    <GrossMarginMonitorClient
      initialLibrary={initialLibrary}
      initialProjectSource={initialProjectSource}
    />
  );
}
