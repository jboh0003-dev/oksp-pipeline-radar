import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { kstTodayYmd } from "@/lib/g2b/competitiveAwards";

export const dynamic = "force-dynamic";

export async function GET() {
  const db = getSupabaseAdmin();
  if (!db) return NextResponse.json({ ok: false, error: "database unavailable" }, { status: 503 });
  const today = kstTodayYmd();
  const currentYear = Number(today.slice(0, 4));
  const currentMonth = Number(today.slice(5, 7));
  const { data, error } = await db.from("virtualization_delivery_collection_coverage")
    .select("year,month,keyword,status,fetched_count,matched_count,persisted_count,checked_at")
    .gte("year", 2024).lte("year", currentYear).order("year", { ascending: true }).order("month", { ascending: true });
  if (error) return NextResponse.json({ ok: false, error: "coverage query failed" }, { status: 503 });
  const rows = data ?? [];
  // 2024-01부터 현재 월까지. 과거에는 34개월(2026-10)로 고정돼 이후가 공백처럼 보였다.
  const expectedMonths = (currentYear - 2024) * 12 + currentMonth;
  const baselineRows = rows.filter((r) => r.keyword === "가상화");
  const covered = new Set(baselineRows.filter((r) => r.status === "ok").map((r) => `${r.year}-${r.month}`));
  const missingMonths: string[] = [];
  for (let y = 2024; y <= currentYear; y++) {
    for (let m = 1; m <= 12; m++) {
      if (y === currentYear && m > currentMonth) break;
      if (!covered.has(`${y}-${m}`)) missingMonths.push(`${y}-${String(m).padStart(2, "0")}`);
    }
  }
  return NextResponse.json({
    ok: true,
    months: rows,
    baseline: {
      keyword: "가상화",
      expectedMonths,
      successfulMonths: covered.size,
      failedMonths: baselineRows.filter((r) => r.status !== "ok").map((r) => r.year + "-" + String(r.month).padStart(2, "0")),
      missingMonths,
    },
  }, { headers: { "Cache-Control": "no-store" } });
}
