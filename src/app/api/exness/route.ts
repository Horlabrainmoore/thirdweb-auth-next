import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { claimExnessOrder, updateExnessOrder } from "../../../lib/exness-order-ledger";
import { getVerifiedWalletAddress } from "../../../lib/thirdweb-auth";
import {
  ExnessApiError,
  getInstrumentConditions,
  getTradingDashboard,
  isExnessAdminAddress,
  isExnessConfigured,
  openMarketPosition,
} from "../../../lib/exness-client";

export const dynamic = "force-dynamic";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, max-age=0" } });
}

async function requireOperator() {
  const wallet = await getVerifiedWalletAddress();
  if (!isExnessAdminAddress(wallet) || !wallet) throw new ExnessApiError("Operator wallet authorization is required.", 401);
  return wallet;
}

function sameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function apiError(error: unknown) {
  if (error instanceof ExnessApiError) return json({ error: error.message }, error.status);
  return json({ error: "The Exness request could not be completed." }, 500);
}

export async function GET(request: Request) {
  if (!isExnessConfigured()) return json({ configured: false });
  try {
    await requireOperator();
    const url = new URL(request.url);
    if (url.searchParams.get("view") === "conditions") {
      const instrument = url.searchParams.get("instrument") ?? "";
      if (!/^[A-Za-z0-9._-]{2,32}$/.test(instrument)) return json({ error: "Select a valid instrument." }, 400);
      return json({ conditions: await getInstrumentConditions(instrument) });
    }
    const { snapshot, instruments } = await getTradingDashboard();
    return json({ snapshot, instruments });
  } catch (error) {
    return apiError(error);
  }
}

export async function POST(request: Request) {
  if (!isExnessConfigured()) return json({ error: "Exness server credentials are not configured." }, 503);
  if (!sameOrigin(request)) return json({ error: "Cross-origin trade requests are not accepted." }, 403);
  let reservedKey: string | undefined;
  try {
    const operatorWallet = await requireOperator();
    const body: unknown = await request.json();
    if (!body || typeof body !== "object") return json({ error: "A valid order request is required." }, 400);
    const input = body as Record<string, unknown>;
    if (input.action !== "open_position") return json({ error: "Unsupported trading action." }, 400);
    if (input.confirmation !== "PLACE LIVE ORDER") return json({ error: "Live order confirmation is required." }, 400);
    if (typeof input.instrument !== "string" || typeof input.side !== "string" || typeof input.volume !== "string" || typeof input.idempotencyKey !== "string") {
      return json({ error: "Instrument, direction, volume, and request identifier are required." }, 400);
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.idempotencyKey)) {
      return json({ error: "A valid unique request identifier is required." }, 400);
    }
    if (input.price !== undefined && typeof input.price !== "string") return json({ error: "Price must be a decimal string." }, 400);
    if (input.stopLossPrice !== undefined && typeof input.stopLossPrice !== "string") return json({ error: "Stop loss must be a decimal string." }, 400);
    if (input.takeProfitPrice !== undefined && typeof input.takeProfitPrice !== "string") return json({ error: "Take profit must be a decimal string." }, 400);

    const order = {
      action: "open_position",
      instrument: input.instrument,
      side: input.side,
      volume: input.volume,
      price: input.price ?? null,
      stopLossPrice: input.stopLossPrice ?? null,
      takeProfitPrice: input.takeProfitPrice ?? null,
    };
    const requestHash = createHash("sha256").update(JSON.stringify(order)).digest("hex");
    const claim = await claimExnessOrder({
      idempotencyKey: input.idempotencyKey,
      requestHash,
      operatorWallet,
    });
    if (!claim.claimed) {
      if (claim.conflict) return json({ error: "This request identifier is already bound to a different order or operator." }, 409);
      if (claim.busy) {
        return json({
          error: "A previous order for this operator is still unresolved. Check its Exness status and reconcile the account before submitting another order.",
          status: claim.row.operation_status,
          operation_id: claim.row.exness_operation_id,
        }, 409);
      }
      if (claim.row.operation_status === "accepted" && claim.row.exness_operation_id) {
        return json({ operation_id: claim.row.exness_operation_id, status: "accepted", replayed: true }, 202);
      }
      if (claim.row.operation_status === "confirmed") {
        return json({ operation_id: claim.row.exness_operation_id, status: "confirmed", replayed: true }, 200);
      }
      return json({
        error: "This order request already has a durable ledger entry and will not be submitted again. Reconcile its Exness status before placing another order.",
        status: claim.row.operation_status,
        operation_id: claim.row.exness_operation_id,
        replayed: true,
      }, 409);
    }

    reservedKey = input.idempotencyKey;
    const result = await openMarketPosition({
      instrument: input.instrument,
      side: input.side as "buy" | "sell",
      volume: input.volume,
      price: input.price as string | undefined,
      stopLossPrice: input.stopLossPrice as string | undefined,
      takeProfitPrice: input.takeProfitPrice as string | undefined,
      idempotencyKey: input.idempotencyKey,
    });
    const operationId = typeof result.operation_id === "string" ? result.operation_id : null;
    await updateExnessOrder({ idempotencyKey: input.idempotencyKey, operationStatus: "accepted", operationId });
    return json(result, 202);
  } catch (error) {
    if (reservedKey) {
      try {
        await updateExnessOrder({ idempotencyKey: reservedKey, operationStatus: "unknown" });
      } catch {
        // Preserve the original failure; the durable reservation still prevents replay.
      }
    }
    return apiError(error);
  }
}
