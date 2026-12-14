import { ExnessDashboard } from "./components/exness-dashboard";
import { getVerifiedWalletAddress } from "../../lib/thirdweb-auth";
import {
  getExnessAccountId,
  getInstrumentConditions,
  getTradingDashboard,
  isExnessAdminAddress,
  isExnessConfigured,
} from "../../lib/exness-client";

type InitialState = React.ComponentProps<typeof ExnessDashboard>["initialState"];

export default async function ConnectButtonPage() {
  let initialState: InitialState;
  if (!isExnessConfigured()) {
    initialState = { state: "setup" };
  } else {
    const wallet = await getVerifiedWalletAddress();
    if (!wallet) {
      initialState = { state: "sign-in" };
    } else if (!isExnessAdminAddress(wallet)) {
      initialState = { state: "denied" };
    } else {
      try {
        const { snapshot, instruments } = await getTradingDashboard();
        let conditions: Awaited<ReturnType<typeof getInstrumentConditions>> | null = null;
        if (instruments[0]) {
          try {
            conditions = await getInstrumentConditions(instruments[0]);
          } catch {
            conditions = null;
          }
        }
        initialState = {
          state: "ready",
          accountId: getExnessAccountId(),
          snapshot: snapshot as { account_state: { balance: string; equity: string; used_margin: string }; positions: never[]; orders: Record<string, unknown>[] },
          instruments,
          conditions,
        };
      } catch (cause) {
        initialState = {
          state: "error",
          message: cause instanceof Error ? cause.message : "Could not load Exness account data.",
        };
      }
    }
  }

  return <ExnessDashboard initialState={initialState} />;
}
