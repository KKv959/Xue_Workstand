import { getDouyinHotlist } from "@/lib/douyin-hotlist";
import { parseWindowFilter } from "./_lib/douyin-hotlist-model";
import { DouyinHotlistClient } from "./DouyinHotlistClient";

export const dynamic = "force-dynamic";

export default async function DouyinHotlistPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const rawWindow = Array.isArray(params.window) ? params.window[0] : params.window;
  const windowKey = parseWindowFilter(rawWindow ?? null);
  const initialSnapshot = await getDouyinHotlist({ windowKey }).catch(() => null);
  return <DouyinHotlistClient initialSnapshot={initialSnapshot} />;
}
