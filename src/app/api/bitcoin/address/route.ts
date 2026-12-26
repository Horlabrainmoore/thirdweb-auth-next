import { NextResponse } from "next/server";
import { BitcoinAddressError, normalizeBitcoinAddress } from "../../../../lib/bitcoin-address";
import { BlockCypherError, getBitcoinAddressBalance } from "../../../../lib/blockcypher";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  let address: string;
  try {
    address = normalizeBitcoinAddress(new URL(request.url).searchParams.get("address") ?? "");
  } catch (cause) {
    const message = cause instanceof BitcoinAddressError ? cause.message : "Enter a valid Bitcoin mainnet address.";
    return NextResponse.json({ error: message }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  try {
    const balance = await getBitcoinAddressBalance(address);
    return NextResponse.json(balance, {
      headers: { "Cache-Control": "public, s-maxage=30, stale-while-revalidate=60" },
    });
  } catch (cause) {
    const message = cause instanceof BlockCypherError ? cause.message : "Bitcoin address balance is unavailable.";
    return NextResponse.json({ error: message }, { status: 502, headers: { "Cache-Control": "no-store" } });
  }
}
