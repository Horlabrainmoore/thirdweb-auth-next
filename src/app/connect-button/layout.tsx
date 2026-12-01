import type { Metadata, Viewport } from "next";
import "./styles.css";
import { ThirdwebProvider } from "thirdweb/react";

export const metadata: Metadata = {
  title: "BrainPay Console · Bitcoin API & Zaprite Orders",
  description:
    "Explore pay-per-request Bitcoin endpoints, create Zaprite hosted checkout orders, and monitor organization order status.",
  applicationName: "BrainPay Console",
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
