import { Geist, Geist_Mono } from "next/font/google";

const _geistSans = Geist({ subsets: ["latin"], variable: "--font-geist-sans" });
const _geistMono = Geist_Mono({ subsets: ["latin"], variable: "--font-geist-mono" });

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${_geistSans.variable} ${_geistMono.variable} bg-background`}>
      <body>{children}</body>
    </html>
  );
}
