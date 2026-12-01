import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Oakdale Staff Clock-In · Office",
  description: "Office dashboard for the Oakdale staff clock-in system",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-NG">
      <body>{children}</body>
    </html>
  );
}
