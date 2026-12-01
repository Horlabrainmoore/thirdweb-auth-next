import { inArray } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { getZapriteAdminAddress } from "../../../../lib/thirdweb-auth";
import { listZapriteOrders, createZapriteOrder, ZapriteApiError, ZapriteInputError } from "../../../../lib/zaprite-api";
import { getZapriteDb } from "../../../../lib/zaprite-db";
import { zapriteOrderSync } from "../../../../lib/zaprite-db-schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store, max-age=0" };
const orderStatuses = new Set(["PENDING", "PROCESSING", "PAID", "OVERPAID", "UNDERPAID", "COMPLETE", "ABANDONED"]);

function errorResponse(error: unknown) {
  const status = error instanceof ZapriteApiError
    ? error.status
    : error instanceof ZapriteInputError
      ? 400
      : 502;
  const message = error instanceof ZapriteApiError || error instanceof ZapriteInputError
    ? error.message
    : "Zaprite request could not be completed.";
  return NextResponse.json({ error: message }, { status, headers: noStore });
}

function hasSameOrigin(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === request.nextUrl.origin;
  } catch {
    return false;
  }
}

export async function GET(request: NextRequest) {
  if (!(await getZapriteAdminAddress())) {
    return NextResponse.json({ error: "Admin wallet authorization required." }, { status: 401, headers: noStore });
  }

  const pageValue = request.nextUrl.searchParams.get("page") ?? "1";
  const page = Number(pageValue);
  const search = request.nextUrl.searchParams.get("search")?.trim().slice(0, 120) ?? "";
  const status = request.nextUrl.searchParams.get("status") ?? "";
  if (!Number.isSafeInteger(page) || page < 1 || page > 10_000) {
    return NextResponse.json({ error: "Page must be between 1 and 10,000." }, { status: 400, headers: noStore });
  }
  if (status && !orderStatuses.has(status)) {
    return NextResponse.json({ error: "Unsupported order status." }, { status: 400, headers: noStore });
  }

  try {
    const orders = await listZapriteOrders({ page, search, status });
    const orderIds = orders.items.flatMap((item) => {
      if (typeof item !== "object" || item === null || !("id" in item) || typeof item.id !== "string") return [];
      return [item.id];
    });
    const syncRows = orderIds.length
      ? await getZapriteDb()
        .select({ orderId: zapriteOrderSync.orderId, lastEventAt: zapriteOrderSync.lastEventAt })
        .from(zapriteOrderSync)
        .where(inArray(zapriteOrderSync.orderId, orderIds))
      : [];
    const webhookSyncedAt = Object.fromEntries(syncRows.map((row) => [row.orderId, row.lastEventAt]));
    return NextResponse.json({ ...orders, webhookSyncedAt }, { headers: noStore });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  if (!(await getZapriteAdminAddress())) {
    return NextResponse.json({ error: "Admin wallet authorization required." }, { status: 401, headers: noStore });
  }
  if (!hasSameOrigin(request)) {
    return NextResponse.json({ error: "Same-origin request required." }, { status: 403, headers: noStore });
  }

  try {
    const input: unknown = await request.json();
    const order = await createZapriteOrder(input);
    return NextResponse.json({ order }, { status: 201, headers: noStore });
  } catch (error) {
    if (error instanceof SyntaxError) {
      return NextResponse.json({ error: "Request body must be valid JSON." }, { status: 400, headers: noStore });
    }
    return errorResponse(error);
  }
}
