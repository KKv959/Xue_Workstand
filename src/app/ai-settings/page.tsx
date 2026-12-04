import { getAiSettingsView } from "@/lib/ai-policy-runtime";
import { AiSettingsClient } from "./AiSettingsClient";

export const dynamic = "force-dynamic";

export default async function AiSettingsPage() {
  const initialSettings = await getAiSettingsView().catch(() => null);
  return <AiSettingsClient initialSettings={initialSettings} />;
}
