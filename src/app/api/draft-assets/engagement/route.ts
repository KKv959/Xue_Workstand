import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  return NextResponse.json(
    { error: "该旧版草稿评论接口已停用，请通过评论生成页面或任务中心 /api/jobs 发起。" },
    { status: 410 }
  );
}
