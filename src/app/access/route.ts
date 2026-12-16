import { NextResponse, type NextRequest } from "next/server";
import { liveDatabase } from "@/lib/db";
import { ACCESS_COOKIE, ACCESS_COOKIE_DAYS, keyWorks } from "@/lib/live-search";

// An access link: /access?key=... A key that works is kept in a cookie the page's scripts cannot
// read, and the visitor goes on to the Search page, so the key leaves the address bar and history.
// A key that does not work, unknown or revoked alike, sends them there with a line saying so.
export async function GET(request: NextRequest) {
  const key = request.nextUrl.searchParams.get("key") ?? "";
  const works = key !== "" && (await keyWorks(liveDatabase(), key));
  const response = NextResponse.redirect(new URL(works ? "/search" : "/search?link=invalid", request.url), 303);
  if (works) {
    response.cookies.set(ACCESS_COOKIE, key, { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: ACCESS_COOKIE_DAYS * 24 * 60 * 60 });
  }
  response.headers.set("Cache-Control", "no-store");
  return response;
}
