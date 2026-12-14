import type { Metadata, Viewport } from "next";
import "./exness.css";
import { ThirdwebProvider } from "thirdweb/react";

export const metadata: Metadata = {
  title: "BrainPay Trading Desk · Exness",
  description:
    "Monitor an Exness trading account, review live positions, and submit controlled market orders from the BrainPay trading desk.",
  applicationName: "BrainPay Trading Desk",
};

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4f6f8" },
    { media: "(prefers-color-scheme: dark)", color: "#0f1216" },
  ],
  width: "device-width",
  initialScale: 1,
};

export default function ConnectButtonLayout({ children }: { children: React.ReactNode }) {
  return (
    <ThirdwebProvider>{children}</ThirdwebProvider>
  );
}
