import { NextResponse } from "next/server";
import { hasReverseProxyHeaders } from "@/lib/api-route";
import { getRemoteStatus } from "@/lib/remote-status";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const fresh = url.searchParams.get("fresh") === "1";
  const publicRequest = hasReverseProxyHeaders(request);
  return NextResponse.json(await getRemoteStatus({ fresh, publicRequest }), {
    headers: {
      "Cache-Control": "no-store"
    }
  });
}
