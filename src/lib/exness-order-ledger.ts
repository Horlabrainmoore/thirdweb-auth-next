import "server-only";
import { Pool } from "pg";

type LedgerRow = {
  idempotency_key: string;
  request_hash: string;
  operator_wallet: string;
  operation_status: string;
  exness_operation_id: string | null;
};

let pool: Pool | undefined;

function getPool() {
  if (!pool) {
    const connectionString = process.env.NEON_DATABASE_URL ?? process.env.POSTGRES_URL;
    if (!connectionString) throw new Error("The connected Neon database URL is unavailable.");
    pool = new Pool({ connectionString, max: 4, idleTimeoutMillis: 30_000 });
  }
  return pool;
}

export async function claimExnessOrder(input: {
  idempotencyKey: string;
  requestHash: string;
  operatorWallet: string;
}) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [input.operatorWallet.toLowerCase()]);

    const existing = await client.query<LedgerRow>(
      `SELECT idempotency_key, request_hash, operator_wallet, operation_status, exness_operation_id
         FROM public.exness_order_requests WHERE idempotency_key = $1::uuid`,
      [input.idempotencyKey],
    );
    const row = existing.rows[0];
    if (row) {
      await client.query("COMMIT");
      if (row.request_hash.trim() !== input.requestHash || row.operator_wallet.toLowerCase() !== input.operatorWallet.toLowerCase()) {
        return { claimed: false as const, conflict: true as const, busy: false as const, row };
      }
      return { claimed: false as const, conflict: false as const, busy: false as const, row };
    }

    const unresolved = await client.query<LedgerRow>(
      `SELECT idempotency_key, request_hash, operator_wallet, operation_status, exness_operation_id
         FROM public.exness_order_requests
        WHERE lower(operator_wallet) = lower($1)
          AND operation_status IN ('submitting', 'accepted', 'unknown')
        ORDER BY created_at DESC LIMIT 1`,
      [input.operatorWallet],
    );
    if (unresolved.rows[0]) {
      await client.query("COMMIT");
      return { claimed: false as const, conflict: false as const, busy: true as const, row: unresolved.rows[0] };
    }

    const inserted = await client.query<LedgerRow>(
      `INSERT INTO public.exness_order_requests
         (idempotency_key, request_hash, operator_wallet, operation_status)
       VALUES ($1::uuid, $2, $3, 'submitting')
       RETURNING idempotency_key, request_hash, operator_wallet, operation_status, exness_operation_id`,
      [input.idempotencyKey, input.requestHash, input.operatorWallet],
    );
    await client.query("COMMIT");
    return { claimed: true as const, row: inserted.rows[0] };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function updateExnessOrder(input: {
  idempotencyKey: string;
  operationStatus: "accepted" | "unknown" | "confirmed" | "rejected" | "failed";
  operationId?: string | null;
}) {
  await getPool().query(
    `UPDATE public.exness_order_requests
        SET operation_status = $2,
            exness_operation_id = COALESCE($3, exness_operation_id),
            updated_at = now()
      WHERE idempotency_key = $1::uuid`,
    [input.idempotencyKey, input.operationStatus, input.operationId ?? null],
  );
}

export async function updateExnessOrderByOperationId(input: {
  operationId: string;
  operationStatus: "confirmed" | "rejected" | "failed";
}) {
  await getPool().query(
    `UPDATE public.exness_order_requests
        SET operation_status = $2, updated_at = now()
      WHERE exness_operation_id = $1`,
    [input.operationId, input.operationStatus],
  );
}
