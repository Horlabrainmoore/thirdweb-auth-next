import "server-only";

const ZAPRITE_API_BASE = "https://api.zaprite.com/v1";
const CURRENCY_DECIMALS: Record<string, number> = {
  USD: 2,
  USDC: 6,
  USDT: 6,
  BTC: 8,
  LBTC: 8,
};

export class ZapriteApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ZapriteApiError";
  }
}

export class ZapriteInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZapriteInputError";
  }
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getApiKey() {
  const apiKey = process.env.API_KEY?.trim();
  if (!apiKey) throw new ZapriteApiError("Zaprite is not configured on the server.", 503);
  return apiKey;
}

export async function zapriteRequest(path: string, init: RequestInit = {}): Promise<unknown> {
  const response = await fetch(`${ZAPRITE_API_BASE}${path}`, {
    ...init,
    redirect: "error",
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${getApiKey()}`,
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!response.ok) {
    const message = isRecord(body) && typeof body.message === "string"
      ? body.message.slice(0, 300)
      : `Zaprite returned HTTP ${response.status}.`;
    throw new ZapriteApiError(message, response.status);
  }
  return body;
}

export function parseOrderAmount(value: unknown, currency: unknown): { amount: number; currency: string } {
  if (typeof currency !== "string" || !Object.hasOwn(CURRENCY_DECIMALS, currency)) {
    throw new ZapriteInputError("Choose USD, USDC, USDT, BTC, or LBTC.");
  }
  if (typeof value !== "string") {
    throw new ZapriteInputError("Enter a positive amount using digits and an optional decimal point.");
  }
  const normalized = value.trim();
  if (!/^\d{1,12}(?:\.\d{1,8})?$/.test(normalized)) {
    throw new ZapriteInputError("Enter a positive amount using digits and an optional decimal point.");
  }

  const [whole, fraction = ""] = normalized.split(".");
  const decimals = CURRENCY_DECIMALS[currency];
  if (fraction.length > decimals) {
    throw new ZapriteInputError(`${currency} supports at most ${decimals} decimal places.`);
  }
  const minorUnits = Number(`${whole}${fraction.padEnd(decimals, "0")}`);
  if (!Number.isSafeInteger(minorUnits) || minorUnits <= 0) {
    throw new ZapriteInputError("Enter an amount greater than zero and within the supported limit.");
  }
  return { amount: minorUnits, currency };
}

export async function listZapriteOrders(params: {
  page: number;
  search?: string;
  status?: string;
}) {
  const query = new URLSearchParams({
    page: String(params.page),
    includePending: "true",
    sortBy: "createdAt",
    sortOrder: "desc",
  });
  if (params.search) query.set("search", params.search);
  if (params.status) query.set("status", params.status);
  const result = await zapriteRequest(`/orders?${query.toString()}`);
  if (!isRecord(result) || !Array.isArray(result.items)) {
    throw new ZapriteApiError("Zaprite returned an unexpected order list.", 502);
  }
  return result as JsonRecord & { items: unknown[] };
}

export async function createZapriteOrder(input: unknown) {
  if (!isRecord(input)) throw new ZapriteInputError("Order details are required.");
  const { amount, currency } = parseOrderAmount(input.amount, input.currency);
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!label || label.length > 255) {
    throw new ZapriteInputError("Add an order description of up to 255 characters.");
  }

  const customerEmail = typeof input.customerEmail === "string" ? input.customerEmail.trim() : "";
  if (customerEmail && (customerEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail))) {
    throw new ZapriteInputError("Enter a valid customer email address.");
  }

  const customerData = customerEmail ? { email: customerEmail } : undefined;
  const result = await zapriteRequest("/orders", {
    method: "POST",
    body: JSON.stringify({
      amount,
      currency,
      label,
      externalUniqId: `brainpay-${crypto.randomUUID()}`,
      metadata: { source: "brainpay" },
      sendReceiptToCustomer: true,
      ...(customerData ? { customerData } : {}),
    }),
  });
  const order = isRecord(result) && isRecord(result.item) ? result.item : result;
  if (!isRecord(order) || typeof order.id !== "string" || typeof order.checkoutUrl !== "string") {
    throw new ZapriteApiError("Zaprite created an order but returned no checkout URL.", 502);
  }
  const checkoutUrl = new URL(order.checkoutUrl);
  if (checkoutUrl.protocol !== "https:" || !(checkoutUrl.hostname === "zaprite.com" || checkoutUrl.hostname.endsWith(".zaprite.com"))) {
    throw new ZapriteApiError("Zaprite returned an invalid checkout URL.", 502);
  }
  return order;
}

export async function getZapriteOrder(id: string) {
  const result = await zapriteRequest(`/orders/${encodeURIComponent(id)}`);
  const order = isRecord(result) && isRecord(result.item) ? result.item : result;
  if (
    !isRecord(order) || typeof order.id !== "string" ||
    typeof order.orgId !== "string" || typeof order.status !== "string"
  ) {
    throw new ZapriteApiError("Zaprite returned an unexpected order record.", 502);
  }
  return { ...order, id: order.id, orgId: order.orgId, status: order.status };
}
