import { NextResponse } from "next/server";
import { BlockCypherError, getBitcoinNetworkSnapshot } from "../../../../lib/blockcypher";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const snapshot = await getBitcoinNetworkSnapshot();
    return NextResponse.json(snapshot, {
      headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" },
    });
  } catch (cause) {
    const message = cause instanceof BlockCypherError ? cause.message : "Bitcoin network data is unavailable.";
    return NextResponse.json(
      { error: message },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
