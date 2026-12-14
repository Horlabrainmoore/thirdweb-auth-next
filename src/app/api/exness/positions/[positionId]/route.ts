import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { claimExnessOrder, updateExnessOrder } from "../../../../../lib/exness-order-ledger";
import { getVerifiedWalletAddress } from "../../../../../lib/thirdweb-auth";
import {
  closePosition,
  ExnessApiError,
  isExnessAdminAddress,
  isExnessConfigured,
} from "../../../../../lib/exness-client";

export const dynamic = "force-dynamic";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, max-age=0" } });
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

export async function DELETE(request: Request, context: { params: Promise<{ positionId: string }> }) {
  if (!isExnessConfigured()) return json({ error: "Exness server credentials are not configured." }, 503);
  if (!sameOrigin(request)) return json({ error: "Cross-origin trade requests are not accepted." }, 403);
  let reservedKey: string | undefined;
  try {
    const wallet = await getVerifiedWalletAddress();
    if (!isExnessAdminAddress(wallet) || !wallet) throw new ExnessApiError("Operator wallet authorization is required.", 401);
    const body: unknown = await request.json();
    if (!body || typeof body !== "object") return json({ error: "A valid close request is required." }, 400);
    const input = body as Record<string, unknown>;
    if (input.confirmation !== "CLOSE POSITION") return json({ error: "Live close confirmation is required." }, 400);
    if (typeof input.idempotencyKey !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.idempotencyKey)) {
      return json({ error: "A valid unique request identifier is required." }, 400);
    }
    const { positionId } = await context.params;
    if (!/^\d{1,20}$/.test(positionId)) return json({ error: "Select a valid open position." }, 400);
    const requestHash = createHash("sha256").update(JSON.stringify({ action: "close_position", positionId })).digest("hex");
    const claim = await claimExnessOrder({ idempotencyKey: input.idempotencyKey, requestHash, operatorWallet: wallet });
    if (!claim.claimed) {
      if (claim.conflict) return json({ error: "This request identifier is already bound to a different operation or operator." }, 409);
      if (claim.busy) return json({ error: "A previous Exness operation is still unresolved. Reconcile its status before submitting another operation.", status: claim.row.operation_status, operation_id: claim.row.exness_operation_id }, 409);
      if (claim.row.operation_status === "accepted" && claim.row.exness_operation_id) {
        return json({ operation_id: claim.row.exness_operation_id, status: "accepted", replayed: true }, 202);
      }
      if (claim.row.operation_status === "confirmed") {
        return json({ operation_id: claim.row.exness_operation_id, status: "confirmed", replayed: true }, 200);
      }
      return json({ error: "This close request already has a durable ledger entry and will not be submitted again. Reconcile its Exness status before retrying.", status: claim.row.operation_status, operation_id: claim.row.exness_operation_id }, 409);
    }
    reservedKey = input.idempotencyKey;
    const result = await closePosition(positionId, input.idempotencyKey);
    const operationId = typeof result.operation_id === "string" ? result.operation_id : null;
    await updateExnessOrder({ idempotencyKey: input.idempotencyKey, operationStatus: "accepted", operationId });
    return json(result, 202);
  } catch (error) {
    if (reservedKey) {
      try {
        await updateExnessOrder({ idempotencyKey: reservedKey, operationStatus: "unknown" });
      } catch {
        // The original reservation still prevents a replay if status persistence also fails.
      }
    }
    if (error instanceof ExnessApiError) return json({ error: error.message }, error.status);
    return json({ error: "The position close request could not be completed." }, 500);
  }
}
