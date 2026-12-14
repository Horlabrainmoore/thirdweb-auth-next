import { NextResponse } from "next/server";
import { updateExnessOrderByOperationId } from "../../../../../lib/exness-order-ledger";
import { getVerifiedWalletAddress } from "../../../../../lib/thirdweb-auth";
import {
  ExnessApiError,
  getOperationStatus,
  isExnessAdminAddress,
  isExnessConfigured,
} from "../../../../../lib/exness-client";

export const dynamic = "force-dynamic";

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store, max-age=0" } });
}

export async function GET(_request: Request, context: { params: Promise<{ operationId: string }> }) {
  if (!isExnessConfigured()) return json({ error: "Exness server credentials are not configured." }, 503);
  try {
    const wallet = await getVerifiedWalletAddress();
    if (!isExnessAdminAddress(wallet)) throw new ExnessApiError("Operator wallet authorization is required.", 401);
    const { operationId } = await context.params;
    const result = await getOperationStatus(operationId);
    const status = typeof result.status === "string" ? result.status.toLowerCase() : "";
    if (status === "confirmed" || status === "rejected" || status === "failed") {
      await updateExnessOrderByOperationId({ operationId, operationStatus: status });
    }
    return json(result);
  } catch (error) {
    if (error instanceof ExnessApiError) return json({ error: error.message }, error.status);
    return json({ error: "The operation status could not be retrieved." }, 500);
  }
}
