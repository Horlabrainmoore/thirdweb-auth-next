const blockCypherOverviewUrl = "https://api.blockcypher.com/v1/btc/main";
const requestTimeoutMs = 8_000;
const cacheSeconds = 60;

export type BitcoinNetworkSnapshot = {
  chain: string;
  blockHeight: number;
  blockHash: string;
  unconfirmedTransactions: number;
  feesSatPerVbyte: {
    economy: number;
    standard: number;
    priority: number;
  };
  source: "BlockCypher";
  updatedAt: string;
};

export type BitcoinAddressBalance = {
  address: string;
  confirmedSatoshis: number;
  unconfirmedSatoshis: number;
  totalSatoshis: number;
  totalReceivedSatoshis: number;
  transactionCount: number;
  unconfirmedTransactionCount: number;
  source: "BlockCypher";
  updatedAt: string;
};

export class BlockCypherError extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, key: string) {
  const value = record[key];
  if (typeof value !== "string" || !value) throw new BlockCypherError("BlockCypher returned an unexpected response.");
  return value;
}

function readNonNegativeNumber(record: Record<string, unknown>, key: string) {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new BlockCypherError("BlockCypher returned an unexpected response.");
  }
  return value;
}

function readNonNegativeInteger(record: Record<string, unknown>, key: string) {
  const value = readNonNegativeNumber(record, key);
  if (!Number.isInteger(value)) throw new BlockCypherError("BlockCypher returned an unexpected response.");
  return value;
}

export async function getBitcoinNetworkSnapshot(): Promise<BitcoinNetworkSnapshot> {
  const url = new URL(blockCypherOverviewUrl);
  const apiKey = process.env.BLOCKCYPHER_API_KEY?.trim();
  if (apiKey) url.searchParams.set("token", apiKey);

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json" },
      next: { revalidate: cacheSeconds },
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  } catch {
    throw new BlockCypherError("BlockCypher could not be reached.");
  }

  if (!response.ok) {
    throw new BlockCypherError(
      response.status === 429
        ? "BlockCypher rate limit reached. Try again shortly."
        : `BlockCypher returned HTTP ${response.status}.`,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new BlockCypherError("BlockCypher returned an unreadable response.");
  }
  if (!isRecord(payload)) throw new BlockCypherError("BlockCypher returned an unexpected response.");

  // BlockCypher reports fee estimates in satoshis per kilobyte.
  const toSatPerVbyte = (satoshisPerKilobyte: number) => Math.round(satoshisPerKilobyte) / 1000;

  return {
    chain: readString(payload, "name"),
    blockHeight: readNonNegativeInteger(payload, "height"),
    blockHash: readString(payload, "hash"),
    unconfirmedTransactions: readNonNegativeInteger(payload, "unconfirmed_count"),
    feesSatPerVbyte: {
      economy: toSatPerVbyte(readNonNegativeNumber(payload, "low_fee_per_kb")),
      standard: toSatPerVbyte(readNonNegativeNumber(payload, "medium_fee_per_kb")),
      priority: toSatPerVbyte(readNonNegativeNumber(payload, "high_fee_per_kb")),
    },
    source: "BlockCypher",
    updatedAt: new Date().toISOString(),
  };
}

export async function getBitcoinAddressBalance(address: string): Promise<BitcoinAddressBalance> {
  const url = new URL(`${blockCypherOverviewUrl}/addrs/${encodeURIComponent(address)}/balance`);
  const apiKey = process.env.BLOCKCYPHER_API_KEY?.trim();
  if (apiKey) url.searchParams.set("token", apiKey);

  let response: Response;
  try {
    response = await fetch(url, {
      headers: { Accept: "application/json" },
      next: { revalidate: 30 },
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
  } catch {
    throw new BlockCypherError("BlockCypher could not be reached.");
  }

  if (!response.ok) {
    if (response.status === 400 || response.status === 404) {
      throw new BlockCypherError("BlockCypher did not recognise that Bitcoin address.");
    }
    throw new BlockCypherError(
      response.status === 429
        ? "BlockCypher rate limit reached. Try again shortly."
        : `BlockCypher returned HTTP ${response.status}.`,
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new BlockCypherError("BlockCypher returned an unreadable response.");
  }
  if (!isRecord(payload)) throw new BlockCypherError("BlockCypher returned an unexpected response.");

  return {
    address: readString(payload, "address"),
    confirmedSatoshis: readNonNegativeInteger(payload, "balance"),
    unconfirmedSatoshis: readNonNegativeInteger(payload, "unconfirmed_balance"),
    totalSatoshis: readNonNegativeInteger(payload, "final_balance"),
    totalReceivedSatoshis: readNonNegativeInteger(payload, "total_received"),
    transactionCount: readNonNegativeInteger(payload, "n_tx"),
    unconfirmedTransactionCount: readNonNegativeInteger(payload, "unconfirmed_n_tx"),
    source: "BlockCypher",
    updatedAt: new Date().toISOString(),
  };
}
