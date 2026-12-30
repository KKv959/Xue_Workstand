import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    { error: "该旧版草稿素材文件接口已停用。" },
    { status: 410 }
  );
}
