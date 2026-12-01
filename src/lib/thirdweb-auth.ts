import "server-only";
import { cookies } from "next/headers";
import { createAuth } from "thirdweb/auth";
import { createThirdwebClient } from "thirdweb";
import { privateKeyToAccount } from "thirdweb/wallets";

export const ZAPRITE_ADMIN_WALLET = "0xFfD74499340c9596E3E18dF5f3415bD22A6B41f8" as const;

export function getThirdwebAuth() {
  const privateKey = process.env.THIRDWEB_ADMIN_PRIVATE_KEY
    ?.trim()
    .replace(/^['"]|['"]$/g, "")
    .replace(/^0x/i, "")
    .replace(/[\s-]/g, "");
  const domain = process.env.NEXT_PUBLIC_THIRDWEB_AUTH_DOMAIN
    ?.trim()
    .replace(/^['"]|['"]$/g, "");

  if (!privateKey) {
    throw new Error("Missing THIRDWEB_ADMIN_PRIVATE_KEY in project environment variables.");
  }
  if (!/^[0-9a-fA-F]{64}$/.test(privateKey)) {
    throw new Error("THIRDWEB_ADMIN_PRIVATE_KEY must be a 32-byte hexadecimal private key.");
  }
  if (!domain) {
    throw new Error("Missing NEXT_PUBLIC_THIRDWEB_AUTH_DOMAIN in project environment variables.");
  }

  const clientId = process.env.NEXT_PUBLIC_THIRDWEB_CLIENT_ID?.trim();
  const secretKey = process.env.THIRDWEB_SECRET_KEY?.trim();
  if (!clientId && !secretKey) {
    throw new Error("Missing NEXT_PUBLIC_THIRDWEB_CLIENT_ID or THIRDWEB_SECRET_KEY in project environment variables.");
  }

  const client = createThirdwebClient(secretKey ? { secretKey } : { clientId: clientId as string });
  return createAuth({
    domain,
    adminAccount: privateKeyToAccount({ client, privateKey }),
    client,
  });
}

function walletAddressFromClaims(claims: unknown): string | null {
  if (!claims || typeof claims !== "object") return null;
  const record = claims as Record<string, unknown>;
  const nested = record.payload && typeof record.payload === "object"
    ? record.payload as Record<string, unknown>
    : undefined;
  const candidate = [record.sub, record.address, nested?.address].find(
    (value): value is string => typeof value === "string" && /^0x[a-fA-F0-9]{40}$/.test(value),
  );
  return candidate ?? null;
}

export async function getVerifiedWalletAddress(): Promise<string | null> {
  const cookieStore = await cookies();
  const jwt = cookieStore.get("jwt")?.value;
  if (!jwt) return null;

  try {
    const result = await getThirdwebAuth().verifyJWT({ jwt });
    return result.valid ? walletAddressFromClaims(result.parsedJWT) : null;
  } catch {
    return null;
  }
}

export async function getZapriteAdminAddress(): Promise<string | null> {
  const walletAddress = await getVerifiedWalletAddress();
  return walletAddress?.toLowerCase() === ZAPRITE_ADMIN_WALLET.toLowerCase()
    ? walletAddress
    : null;
}
