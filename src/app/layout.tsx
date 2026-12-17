import type { Metadata } from "next";
import { Geist } from "next/font/google";
import Link from "next/link";
import "./globals.css";

const geist = Geist({
  variable: "--font-sans",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "Shortlist Bench",
  description:
    "A test of how well search methods find the right people in an executive search firm's own records, on a synthetic firm where who truly fits every search is known.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geist.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col">
        <header className="mx-auto w-full max-w-5xl px-5 sm:px-8">
          <nav aria-label="Pages" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b py-4 text-sm sm:gap-x-6">
            <Link href="/" className="mr-auto font-semibold">
              Shortlist Bench
            </Link>
            <Link href="/" className="text-muted-foreground hover:text-foreground">
              Home
            </Link>
            <Link href="/results" className="text-muted-foreground hover:text-foreground">
              Results
            </Link>
            <Link href="/search" className="text-muted-foreground hover:text-foreground">
              Search
            </Link>
          </nav>
        </header>
        {children}
        <footer className="mx-auto w-full max-w-5xl px-5 text-sm text-muted-foreground sm:px-8">
          <div className="space-y-1 border-t py-8">
            <p>Synthetic data: no real people or companies.</p>
            <p>
              Built by{" "}
              <a href="https://abdulsami.dev" className="font-medium text-primary underline-offset-4 hover:underline">
                Abdul Sami
              </a>
              .
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
