import { getAppMode } from "@/lib/app-mode";
import { defaultImageProfileId, imageConfig, publicImageProfiles } from "@/lib/image-runtime";
import { listImageRecords } from "@/lib/storage/images";
import { ImagesClient } from "./ImagesClient";

export const dynamic = "force-dynamic";

export default async function ImagesPage() {
  if (getAppMode() === "gross-margin") {
    return <ImagesClient initialConfig={null} initialRecords={null} />;
  }
  const [initialConfig, initialRecords] = await Promise.all([
    Promise.resolve().then(() => {
      const config = imageConfig();
      return {
        configured: Boolean(config.apiKey),
        model: config.model,
        defaultProfileId: defaultImageProfileId(),
        profiles: publicImageProfiles()
      };
    }).catch(() => null),
    listImageRecords(0, 40).catch(() => null)
  ]);
  return <ImagesClient initialConfig={initialConfig} initialRecords={initialRecords} />;
}
