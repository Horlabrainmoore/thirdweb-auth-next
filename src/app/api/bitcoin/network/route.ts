import { NextResponse } from "next/server";
import { BlockCypherError, getBitcoinNetworkSnapshot } from "../../../../lib/blockcypher";
import { getBitcoinBlockNumber, getBitcoinUsdPrice } from "../../../../lib/chaingateway";

export const dynamic = "force-dynamic";

type BlockHeightSource = "BlockCypher" | "ChainGateway";

export async function GET() {
  try {
    const chainGateway = process.env.CHAINGATEWAY_API_KEY?.trim()
      ? Promise.allSettled([getBitcoinBlockNumber(), getBitcoinUsdPrice()])
      : Promise.resolve(null);

    const [snapshot, chainGatewayResult] = await Promise.all([getBitcoinNetworkSnapshot(), chainGateway]);

    let blockHeight = snapshot.blockHeight;
    let blockHeightSource: BlockHeightSource = "BlockCypher";
    let usdPrice: { priceUsd: number; source: "ChainGateway" } | null = null;

    if (chainGatewayResult) {
      const [blockNumberResult, priceResult] = chainGatewayResult;

      if (blockNumberResult.status === "fulfilled") {
        blockHeight = blockNumberResult.value;
        blockHeightSource = "ChainGateway";
      }

      if (priceResult.status === "fulfilled") {
        usdPrice = { priceUsd: priceResult.value.priceUsd, source: "ChainGateway" };
      }
    }

    return NextResponse.json(
      { ...snapshot, blockHeight, blockHeightSource, usdPrice },
      { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" } },
    );
  } catch (cause) {
    const message = cause instanceof BlockCypherError ? cause.message : "Bitcoin network data is unavailable.";
    return NextResponse.json(
      { error: message },
      { status: 502, headers: { "Cache-Control": "no-store" } },
    );
  }
}
