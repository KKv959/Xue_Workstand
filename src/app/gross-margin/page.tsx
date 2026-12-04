import { getAppMode } from "@/lib/app-mode";
import { getGrossMarginLibrary } from "@/lib/storage/gross-margin";
import { GrossMarginWorkbench } from "./_components/GrossMarginWorkbench";

export const dynamic = "force-dynamic";

export default async function GrossMarginPage() {
  const initialLibrary = await getGrossMarginLibrary({ cachedAccountsOnly: true }).catch(() => null);
  return <GrossMarginWorkbench appMode={getAppMode()} initialLibrary={initialLibrary} />;
}
