const chaingatewayBaseUrl = "https://app.chaingateway.io";
const requestTimeoutMs = 8_000;

export type BitcoinUsdPrice = {
  priceUsd: number;
  source: "ChainGateway";
  updatedAt: string;
};

export class ChaingatewayError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readToken() {
  const token = process.env.CHAINGATEWAY_API_KEY?.trim();
  if (!token) throw new ChaingatewayError("ChainGateway is not configured.");
  return token;
}

async function getData(path: string): Promise<unknown> {
  const token = readToken();

  let response: Response;
  try {
    response = await fetch(`${chaingatewayBaseUrl}${path}`, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  } catch {
    throw new ChaingatewayError("ChainGateway could not be reached.");
  }

  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new ChaingatewayError("ChainGateway rejected the API token.");
    }
    if (response.status === 429) {
      throw new ChaingatewayError("ChainGateway rate limit reached. Try again shortly.");
    }
    throw new ChaingatewayError(`ChainGateway returned HTTP ${response.status}.`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ChaingatewayError("ChainGateway returned an unreadable response.");
  }

  if (!isRecord(payload) || payload.ok === false || !("data" in payload)) {
    throw new ChaingatewayError("ChainGateway returned an unexpected response.");
  }

  return payload.data;
}

export async function getBitcoinBlockNumber(): Promise<number> {
  const data = await getData("/api/v2/bitcoin/blocks/number");
  const candidate = isRecord(data)
    ? data.blocknumber ?? data.blockNumber ?? data.height ?? data.number
    : data;
  const blockNumber = typeof candidate === "string" && candidate.trim() !== "" ? Number(candidate) : candidate;

  if (typeof blockNumber !== "number" || !Number.isInteger(blockNumber) || blockNumber < 0) {
    throw new ChaingatewayError("ChainGateway returned an unexpected block height.");
  }

  return blockNumber;
}

export async function getBitcoinUsdPrice(): Promise<BitcoinUsdPrice> {
  const data = await getData("/api/v2/market/price/btc/usd");
  const candidate = isRecord(data) ? data.price : data;
  const priceUsd = typeof candidate === "string" && candidate.trim() !== "" ? Number(candidate) : candidate;

  if (typeof priceUsd !== "number" || !Number.isFinite(priceUsd) || priceUsd <= 0) {
    throw new ChaingatewayError("ChainGateway returned an unexpected BTC price.");
  }

  return { priceUsd, source: "ChainGateway", updatedAt: new Date().toISOString() };
}
