import type { Metadata } from "next";
import { Geist } from "next/font/google";
import "./globals.css";

const geist = Geist({
  variable: "--font-sans",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Shortlist Bench",
  description:
    "A benchmark for searching an executive search firm's own candidate database, built on a fictional firm where the right answer to every search is known.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geist.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        {children}
        <footer className="mx-auto w-full max-w-5xl px-5 text-sm text-muted-foreground sm:px-8">
          <div className="space-y-1 border-t py-8">
            <p>All people and companies are fictional.</p>
            <p>
              Built by{" "}
              <a href="https://abdulsami.dev" className="font-medium text-primary underline-offset-4 hover:underline">
                Abdul Sami
              </a>
              , previously lead founding engineer at Roger (YC S24).
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
