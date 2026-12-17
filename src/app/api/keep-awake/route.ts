import type { NextRequest } from "next/server";
import { siteDatabase } from "@/lib/db";

// Supabase pauses a free project after a week with too little database activity, which would
// leave the site dead for whoever opens a link. Vercel's cron (vercel.json) calls this once a day,
// the most its free plan allows, and sends CRON_SECRET as a bearer token, so nobody else can.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  await siteDatabase().selectFrom("bench.run").select("id").limit(1).execute();
  return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
