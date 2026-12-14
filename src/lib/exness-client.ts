import "server-only";
import { createHash, createPrivateKey, sign, type KeyObject } from "node:crypto";

type JsonRecord = Record<string, unknown>;
export type ExnessInstrumentConditions = JsonRecord & {
  instrument: string;
  description?: string;
  trade_mode?: string;
  exec_mode?: string;
  volume_min?: string | null;
  volume_max?: string | null;
  volume_step?: string | null;
  point_digits?: number;
};
type ExnessConfig = {
  accountId: string;
  apiKey: string;
  discoveryBaseUrl: string;
  privateKey: KeyObject;
};

export class ExnessApiError extends Error {
  status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.name = "ExnessApiError";
    this.status = status;
  }
}

let signingKey: KeyObject | null = null;
let cachedAccessPoint: { url: string; expiresAt: number } | null = null;

function envValue(name: string) {
  return process.env[name]?.trim() ?? "";
}

function buildPrivateKey(rawValue: string) {
  const normalized = rawValue.replace(/\\n/g, "\n").trim();
  if (normalized.startsWith("-----BEGIN")) {
    return createPrivateKey(normalized);
  }

  const bytes = /^[a-fA-F0-9]{64,128}$/.test(normalized)
    ? Buffer.from(normalized.slice(0, 64), "hex")
    : Buffer.from(normalized.replace(/-/g, "+").replace(/_/g, "/"), "base64").subarray(0, 32);

  if (bytes.length !== 32) {
    throw new Error("EXN_ED25519_PRIVATE_KEY must be a PKCS#8 PEM key or a 32-byte Ed25519 seed.");
  }

  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  return createPrivateKey({ key: Buffer.concat([pkcs8Prefix, bytes]), format: "der", type: "pkcs8" });
}

function getConfig(): ExnessConfig {
  const accountId = envValue("EXN_ACCOUNT_ID");
  const apiKey = envValue("EXN_API_KEY");
  const rawKey = envValue("EXN_ED25519_PRIVATE_KEY");
  const discoveryBaseUrl = envValue("EXN_DISCOVERY_BASE_URL").replace(/\/$/, "");
  const adminWallet = envValue("EXN_ADMIN_WALLET");

  if (!accountId || !apiKey || !rawKey || !discoveryBaseUrl || !adminWallet) {
    throw new ExnessApiError("Exness server credentials are not configured.", 503);
  }
  if (!/^\d{1,20}$/.test(accountId)) {
    throw new ExnessApiError("EXN_ACCOUNT_ID must be a decimal account ID.", 503);
  }
  if (!/^0x[a-fA-F0-9]{40}$/.test(adminWallet)) {
    throw new ExnessApiError("EXN_ADMIN_WALLET must be a valid EVM wallet address.", 503);
  }

  let discoveryUrl: URL;
  try {
    discoveryUrl = new URL(discoveryBaseUrl);
  } catch {
    throw new ExnessApiError("EXN_DISCOVERY_BASE_URL must be a valid HTTPS URL.", 503);
  }
  if (discoveryUrl.protocol !== "https:" || discoveryUrl.username || discoveryUrl.password || discoveryUrl.search || discoveryUrl.hash) {
    throw new ExnessApiError("EXN_DISCOVERY_BASE_URL must be an HTTPS base URL without credentials or query parameters.", 503);
  }

  try {
    signingKey ??= buildPrivateKey(rawKey);
    if (signingKey.asymmetricKeyType !== "ed25519") {
      throw new Error("The configured key is not Ed25519.");
    }
  } catch {
    throw new ExnessApiError("EXN_ED25519_PRIVATE_KEY is not a valid Ed25519 private key.", 503);
  }

  return { accountId, apiKey, discoveryBaseUrl, privateKey: signingKey };
}

export function isExnessConfigured() {
  return [
    "EXN_ACCOUNT_ID",
    "EXN_API_KEY",
    "EXN_ED25519_PRIVATE_KEY",
    "EXN_DISCOVERY_BASE_URL",
    "EXN_ADMIN_WALLET",
  ].every((name) => Boolean(envValue(name)));
}

export function isExnessAdminAddress(address: string | null | undefined) {
  const expected = envValue("EXN_ADMIN_WALLET");
  return Boolean(address && /^0x[a-fA-F0-9]{40}$/.test(expected) && address.toLowerCase() === expected.toLowerCase());
}

export function getExnessAccountId() {
  return envValue("EXN_ACCOUNT_ID");
}

function base64Url(bytes: Buffer) {
  return bytes.toString("base64url");
}

async function signedRequest<T = unknown>(
  baseUrl: string,
  path: string,
  method: "GET" | "POST" | "DELETE",
  body?: JsonRecord,
  idempotencyKey = "",
): Promise<T> {
  const config = getConfig();
  const bodyText = body === undefined ? "" : JSON.stringify(body);
  const timestamp = Date.now();
  const data = {
    api_key: config.apiKey,
    idempotency_key: idempotencyKey,
    timestamp,
    sign_version: 1,
    method,
    path,
    body_hash: base64Url(createHash("sha256").update(bodyText).digest()),
  };
  const payload = Buffer.from(JSON.stringify(data));
  const encodedData = base64Url(payload);
  const signature = base64Url(sign(null, payload, config.privateKey));
  const url = new URL(path, `${baseUrl}/`);

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "BrainPay-Exness-Console/1.0",
        "EXN-API-KEY": config.apiKey,
        "EXN-IDEMPOTENCY-KEY": idempotencyKey,
        "EXN-TIMESTAMP": String(timestamp),
        "EXN-SIGN-VERSION": "1",
        "EXN-DATA": encodedData,
        "EXN-SIGN": signature,
      },
      ...(bodyText ? { body: bodyText } : {}),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ExnessApiError("Could not reach the Exness API. Check the access point and network, then reconcile account state before repeating a trade.", 502);
  }

  const responseText = await response.text();
  let responseBody: unknown;
  try {
    responseBody = responseText ? JSON.parse(responseText) : {};
  } catch {
    responseBody = {};
  }

  if (!response.ok) {
    const record = responseBody && typeof responseBody === "object" ? responseBody as JsonRecord : {};
    const message = typeof record.error_message === "string"
      ? record.error_message
      : typeof record.message === "string"
        ? record.message
        : `Exness API returned HTTP ${response.status}.`;
    throw new ExnessApiError(message.slice(0, 240), response.status);
  }
  return responseBody as T;
}

async function getAccessPoint(config: ExnessConfig) {
  if (cachedAccessPoint && cachedAccessPoint.expiresAt > Date.now()) return cachedAccessPoint.url;

  const path = `/v1/trading/access-point?account_id=${encodeURIComponent(config.accountId)}`;
  const response = await signedRequest<{ access_point?: unknown }>(config.discoveryBaseUrl, path, "GET");
  if (typeof response.access_point !== "string") {
    throw new ExnessApiError("The Exness discovery response did not include an access point.");
  }

  let accessPoint: URL;
  try {
    accessPoint = new URL(response.access_point);
  } catch {
    throw new ExnessApiError("The Exness discovery response contained an invalid access point.");
  }
  if (accessPoint.protocol !== "https:" || accessPoint.username || accessPoint.password || accessPoint.search || accessPoint.hash) {
    throw new ExnessApiError("The Exness discovery response contained an unsafe access point.");
  }

  cachedAccessPoint = { url: accessPoint.origin, expiresAt: Date.now() + 60 * 60 * 1000 };
  return cachedAccessPoint.url;
}

async function requestAccount<T = unknown>(path: string, method: "GET" | "POST" | "DELETE", body?: JsonRecord, idempotencyKey = "") {
  const config = getConfig();
  const accessPoint = await getAccessPoint(config);
  return signedRequest<T>(accessPoint, path, method, body, idempotencyKey);
}

function accountPath(suffix: string) {
  const accountId = getConfig().accountId;
  return `/v1/trading/accounts/${encodeURIComponent(accountId)}${suffix}`;
}

export async function getTradingDashboard() {
  const [snapshot, instrumentResult] = await Promise.all([
    requestAccount<JsonRecord>(accountPath("/snapshot"), "GET"),
    requestAccount<{ instruments?: unknown }>(`/v1/configuration/accounts/${encodeURIComponent(getConfig().accountId)}/instruments?tradable_only=true`, "GET"),
  ]);
  const instruments = Array.isArray(instrumentResult.instruments)
    ? instrumentResult.instruments.filter((item): item is string => typeof item === "string" && /^[A-Za-z0-9._-]{2,32}$/.test(item))
    : [];
  if (!snapshot.account_state || typeof snapshot.account_state !== "object") {
    throw new ExnessApiError("The Exness snapshot did not contain account state.");
  }
  return {
    snapshot: {
      account_state: snapshot.account_state as JsonRecord,
      positions: Array.isArray(snapshot.positions) ? snapshot.positions : [],
      orders: Array.isArray(snapshot.orders) ? snapshot.orders : [],
    },
    instruments,
  };
}

export async function getInstrumentConditions(instrument: string): Promise<ExnessInstrumentConditions> {
  const accountId = getConfig().accountId;
  const path = `/v1/configuration/accounts/${encodeURIComponent(accountId)}/instruments/${encodeURIComponent(instrument)}/conditions`;
  return requestAccount<ExnessInstrumentConditions>(path, "GET");
}

function decimalScale(value: string) {
  return value.split(".")[1]?.length ?? 0;
}

function decimalToInteger(value: string, scale: number) {
  if (!/^\d{1,18}(?:\.\d{1,12})?$/.test(value)) throw new ExnessApiError("Enter a valid positive decimal value.", 400);
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 10n ** BigInt(scale) + BigInt((fraction + "0".repeat(scale)).slice(0, scale) || "0");
}

function requirePositiveDecimal(value: unknown, field: string) {
  if (typeof value !== "string" || !/^\d{1,18}(?:\.\d{1,12})?$/.test(value) || !/[1-9]/.test(value)) {
    throw new ExnessApiError(`${field} must be a positive decimal string.`, 400);
  }
  return value;
}

export async function openMarketPosition(input: {
  instrument: string;
  side: "buy" | "sell";
  volume: string;
  price?: string;
  stopLossPrice?: string;
  takeProfitPrice?: string;
  idempotencyKey: string;
}) {
  const { instrument, side, idempotencyKey } = input;
  if (!/^[A-Za-z0-9._-]{2,32}$/.test(instrument)) throw new ExnessApiError("Select a valid instrument.", 400);
  if (side !== "buy" && side !== "sell") throw new ExnessApiError("Select buy or sell.", 400);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    throw new ExnessApiError("A unique request identifier is required.", 400);
  }

  const volume = requirePositiveDecimal(input.volume, "Volume");
  const conditions = await getInstrumentConditions(instrument);
  if (conditions.trade_mode !== "enabled") throw new ExnessApiError("This instrument is not currently enabled for trading.", 422);
  if (conditions.exec_mode !== "market" && conditions.exec_mode !== "instant") {
    throw new ExnessApiError("The instrument execution mode could not be verified; the order was not submitted.", 422);
  }

  const minimum = typeof conditions.volume_min === "string" ? conditions.volume_min : "";
  const maximum = typeof conditions.volume_max === "string" ? conditions.volume_max : "";
  const step = typeof conditions.volume_step === "string" ? conditions.volume_step : "";
  if (!minimum || !maximum || !step || !/^\d+$/.test(String(conditions.point_digits))) {
    throw new ExnessApiError("Instrument conditions are incomplete; the order cannot be safely validated.", 422);
  }

  const scale = Math.max(decimalScale(volume), decimalScale(minimum), decimalScale(maximum), decimalScale(step));
  const requestedVolume = decimalToInteger(volume, scale);
  const minVolume = decimalToInteger(minimum, scale);
  const maxVolume = decimalToInteger(maximum, scale);
  const volumeStep = decimalToInteger(step, scale);
  if (requestedVolume < minVolume || requestedVolume > maxVolume || volumeStep <= 0n || (requestedVolume - minVolume) % volumeStep !== 0n) {
    throw new ExnessApiError(`Volume must be between ${minimum} and ${maximum}, in increments of ${step}.`, 422);
  }

  const pointDigits = Number(conditions.point_digits);
  const validatePrice = (value: string | undefined, field: string) => {
    if (value === undefined || value === "") return undefined;
    const checked = requirePositiveDecimal(value, field);
    if (decimalScale(checked) > pointDigits) throw new ExnessApiError(`${field} supports at most ${pointDigits} decimal places for ${instrument}.`, 422);
    return checked;
  };
  const price = validatePrice(input.price, "Price");
  const stopLossPrice = validatePrice(input.stopLossPrice, "Stop loss");
  const takeProfitPrice = validatePrice(input.takeProfitPrice, "Take profit");
  if (conditions.exec_mode === "instant" && !price) {
    throw new ExnessApiError("This instrument uses instant execution and requires a current price.", 422);
  }
  if (conditions.exec_mode === "market" && price) {
    throw new ExnessApiError("A requested price is not accepted for this market-execution instrument.", 422);
  }

  const body: JsonRecord = { instrument, side, volume };
  if (price) body.price = price;
  if (stopLossPrice) body.stop_loss_price = stopLossPrice;
  if (takeProfitPrice) body.take_profit_price = takeProfitPrice;

  return requestAccount<JsonRecord>(accountPath("/positions"), "POST", body, idempotencyKey);
}

export async function closePosition(positionId: string, idempotencyKey: string) {
  if (!/^\d{1,20}$/.test(positionId)) throw new ExnessApiError("Select a valid open position.", 400);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)) {
    throw new ExnessApiError("A unique request identifier is required.", 400);
  }
  return requestAccount<JsonRecord>(accountPath(`/positions/${encodeURIComponent(positionId)}`), "DELETE", undefined, idempotencyKey);
}

export async function getOperationStatus(operationId: string) {
  if (!/^\d{1,20}$/.test(operationId)) throw new ExnessApiError("Invalid operation identifier.", 400);
  return requestAccount<JsonRecord>(accountPath(`/operations/${encodeURIComponent(operationId)}`), "GET");
}
