import type { Metadata, Viewport } from "next";
import { Noto_Sans_Thai, Geist_Mono } from "next/font/google";
import { Suspense } from "react";
import AuthProvider from "./components/AuthProvider";
import AppHeaderActions from "./components/AppHeaderActions";
import "./globals.css";

// One family that covers Thai and Latin, so both scripts share the same weight and height.
const thaiSans = Noto_Sans_Thai({
  variable: "--font-thai",
  subsets: ["thai", "latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const APP_NAME = "Smart Bill Sharing";
const APP_DESCRIPTION =
  "หารบิลกับเพื่อนได้ง่าย ๆ สแกนใบเสร็จ แบ่งยอด จ่ายผ่าน PromptPay และตรวจสลิปอัตโนมัติ";

export const metadata: Metadata = {
  title: { default: APP_NAME, template: `%s | ${APP_NAME}` },
  description: APP_DESCRIPTION,
  applicationName: APP_NAME,
  // What a shared bill link shows in LINE and other chat apps.
  openGraph: {
    type: "website",
    siteName: APP_NAME,
    title: APP_NAME,
    description: APP_DESCRIPTION,
    locale: "th_TH",
  },
};

export const viewport: Viewport = {
  themeColor: "#fb8c00",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="th">
      <body className={`${thaiSans.variable} ${geistMono.variable} antialiased`}>
        <AuthProvider>
          <Suspense fallback={null}>
            <AppHeaderActions />
          </Suspense>
          {children}
        </AuthProvider>
      </body>
    </html>
  );
}