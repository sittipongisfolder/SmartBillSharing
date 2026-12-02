import type { Metadata, Viewport } from "next";
import { Bai_Jamjuree, IBM_Plex_Sans_Thai_Looped } from "next/font/google";
import { Suspense } from "react";
import AuthProvider from "./components/AuthProvider";
import AppShell from "./components/AppShell";
import { FeedbackProvider } from "@/components/ui/Feedback";
import "./globals.css";

// Two Thai families with clearly different jobs. Headings, buttons and amounts
// use Bai Jamjuree, a loopless face with even, lining figures. Running text
// uses IBM Plex Sans Thai Looped: the traditional looped letters are the
// easiest Thai to read at small sizes.
const heading = Bai_Jamjuree({
  variable: "--font-heading",
  subsets: ["thai", "latin"],
  weight: ["500", "600", "700"],
  display: "swap",
});

const body = IBM_Plex_Sans_Thai_Looped({
  variable: "--font-body",
  subsets: ["thai", "latin"],
  weight: ["400", "500", "600"],
  display: "swap",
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
  themeColor: "#16233b",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="th">
      <body className={`${heading.variable} ${body.variable} antialiased`}>
        <AuthProvider>
          <FeedbackProvider>
            <Suspense fallback={null}>
              <AppShell>{children}</AppShell>
            </Suspense>
          </FeedbackProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
