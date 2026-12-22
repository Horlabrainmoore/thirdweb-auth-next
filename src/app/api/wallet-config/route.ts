import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  const projectId = process.env.NEXT_PUBLIC_REOWN_PROJECT_ID?.trim() || null;

  return NextResponse.json(
    { projectId },
    { headers: { "Cache-Control": "no-store" } },
  );
}
