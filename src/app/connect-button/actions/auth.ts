"use server";
import { cookies } from "next/headers";
import {
  type GenerateLoginPayloadParams,
  type VerifyLoginPayloadParams,
} from "thirdweb/auth";
import { getThirdwebAuth, getVerifiedWalletAddress, ZAPRITE_ADMIN_WALLET } from "../../../lib/thirdweb-auth";

async function setAuthCookie(jwt: string) {
  const cookieStore = await cookies();
  cookieStore.set("jwt", jwt, {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    path: "/",
    maxAge: 60 * 60 * 24,
  });
}

export async function generatePayload(payload: GenerateLoginPayloadParams) {
  return getThirdwebAuth().generatePayload(payload);
}

export async function login(payload: VerifyLoginPayloadParams) {
  const verifiedPayload = await getThirdwebAuth().verifyPayload(payload);
  if (!verifiedPayload.valid) return false;
  const jwt = await getThirdwebAuth().generateJWT({ payload: verifiedPayload.payload });
  await setAuthCookie(jwt);
  return true;
}

export async function loginZapriteAdmin(payload: VerifyLoginPayloadParams) {
  const verifiedPayload = await getThirdwebAuth().verifyPayload(payload);
  if (!verifiedPayload.valid) throw new Error("Wallet signature could not be verified.");

  const address = verifiedPayload.payload.address;
  if (typeof address !== "string" || address.toLowerCase() !== ZAPRITE_ADMIN_WALLET.toLowerCase()) {
    throw new Error("This wallet is not the configured Zaprite admin wallet.");
  }

  const jwt = await getThirdwebAuth().generateJWT({ payload: verifiedPayload.payload });
  await setAuthCookie(jwt);
  return { address };
}

export async function isLoggedIn() {
  return Boolean(await getVerifiedWalletAddress());
}

export async function logout() {
  const cookieStore = await cookies();
  cookieStore.delete("jwt");
}
