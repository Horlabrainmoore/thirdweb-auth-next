import { NextRequest, NextResponse } from "next/server";
import { getZapriteOrder } from "../../../../lib/zaprite-api";
import { getZapriteDb } from "../../../../lib/zaprite-db";
import { zapriteOrderSync } from "../../../../lib/zaprite-db-schema";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store, max-age=0" };

export async function POST(request: NextRequest) {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > 16_384) {
    return NextResponse.json({ error: "Webhook body is too large." }, { status: 413, headers: noStore });
  }

  let event: unknown;
  try {
    event = await request.json();
  } catch {
    return NextResponse.json({ error: "Webhook body must be valid JSON." }, { status: 400, headers: noStore });
  }

  if (
    typeof event !== "object" || event === null || Array.isArray(event) ||
    !("eventType" in event) || event.eventType !== "order.change" ||
    !("orderId" in event) || typeof event.orderId !== "string" || !event.orderId || event.orderId.length > 200 ||
    !("orgId" in event) || typeof event.orgId !== "string" || !event.orgId || event.orgId.length > 200
  ) {
    return NextResponse.json({ error: "Expected an order.change event with orderId and orgId." }, { status: 400, headers: noStore });
  }

  const webhookEvent = event as { orderId: string; orgId: string };

  try {
    const order = await getZapriteOrder(webhookEvent.orderId);
    if (order.orgId !== webhookEvent.orgId || typeof order.status !== "string") {
      return NextResponse.json({ received: true, ignored: true }, { headers: noStore });
    }

    const now = new Date();
    await getZapriteDb()
      .insert(zapriteOrderSync)
      .values({ orderId: order.id, orgId: order.orgId, status: order.status, lastEventAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: zapriteOrderSync.orderId,
        set: { orgId: order.orgId, status: order.status, lastEventAt: now, updatedAt: now },
      });

    return NextResponse.json({ received: true, orderId: order.id, status: order.status }, { headers: noStore });
  } catch {
    return NextResponse.json({ error: "Order sync is temporarily unavailable." }, { status: 503, headers: noStore });
  }
}
