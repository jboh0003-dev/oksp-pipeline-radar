import { NextRequest, NextResponse } from "next/server";
import { adminFailResponse, requireAdmin } from "@/lib/apiAuth";
import { runCollect } from "@/app/api/collect-g2b-keywords/route";
import { buildG2bDateWindowsBetween } from "@/lib/g2b/dateRange";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * 입찰공고 누락 구간 backfill (admin 전용).
 *
 * 배경: 2026-11-10 공공데이터포털 조회기간 상한이 1개월에서 7일로 단축되면서
 * 2026-11-11~12-20 cron 수집이 fetched 0건으로 비었고, 공고일 기준
 * 2026-11-10~12-10 구간이 DB에 없다.
 *
 * 사용법:
 *  - dryRun: { from: "2026-11-10", to: "2026-12-20", dryRun: true }
 *    → 포함 7일 이하 구간 목록과 예상 호출 수를 반환한다(수집하지 않음).
 *  - 실행: 구간 하나(최대 7일)씩 { from, to } 로 반복 호출한다.
 *    한 요청에 전 구간을 넣으면 나라장터 호출이 수백 건이라 함수 timeout 위험이 있어
 *    7일 초과 실행 요청은 구간 목록과 함께 400으로 거절한다.
 *
 * 안전성:
 *  - 저장 upsert 키는 external_id(bidNtceNo-bidNtceOrd)라 재실행해도 중복이 생기지 않는다.
 *  - 마감일이 지난 공고는 기존 수집 정책대로 저장하지 않는다(skippedExpiredCount로 집계).
 *    따라서 backfill로 실제 저장되는 것은 아직 마감 전인 공고뿐이다.
 *  - 수집 상태 리셋이나 기존 데이터 삭제는 하지 않는다.
 */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return adminFailResponse(auth);

  const payload = (await request.json().catch(() => ({}))) as {
    from?: unknown;
    to?: unknown;
    dryRun?: unknown;
    pageEnd?: unknown;
  };
  const from = typeof payload.from === "string" ? payload.from.trim() : "";
  const to = typeof payload.to === "string" ? payload.to.trim() : "";
  const dryRun = payload.dryRun === true;
  const pageEndRaw = Number(payload.pageEnd);
  const pageEnd =
    Number.isInteger(pageEndRaw) && pageEndRaw >= 1 && pageEndRaw <= 80 ? pageEndRaw : 80;

  let windows;
  try {
    windows = buildG2bDateWindowsBetween(from, to);
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: error instanceof Error ? error.message : "날짜 구간 오류" },
      { status: 400 },
    );
  }

  // 2026-12-22 정상 수집(7일 구간) fetched 9,373건 기준 구간당 endpoint-page 약 90~110회.
  const estimate = {
    windowCount: windows.length,
    endpointsPerWindow: 4,
    estimatedApiCallsPerWindow: "약 90~110회 (2026-12-22 수집 실적 기준 추정)",
    estimatedApiCallsTotal: `약 ${windows.length * 90}~${windows.length * 110}회`,
  };

  if (dryRun) {
    return NextResponse.json({
      ok: true,
      dryRun: true,
      from,
      to,
      windows: windows.map((w) => ({ from: w.fromDate, to: w.toDate })),
      estimate,
      note: "실행은 구간 하나(최대 7일)씩 dryRun 없이 반복 호출하세요. 마감 지난 공고는 저장되지 않습니다.",
    });
  }

  if (windows.length > 1) {
    return NextResponse.json(
      {
        ok: false,
        error: "실행은 한 번에 최대 7일 구간만 가능합니다. 아래 구간을 순서대로 호출하세요.",
        windows: windows.map((w) => ({ from: w.fromDate, to: w.toDate })),
        estimate,
      },
      { status: 400 },
    );
  }

  const startedAt = new Date().toISOString();
  const result = await runCollect({
    targetCount: 1,
    lookbackDays: 7,
    pageStart: 1,
    pageEnd,
    dateWindows: windows,
  });
  const finishedAt = new Date().toISOString();
  const body = result.body;

  let dbLogError: string | null = null;
  const supabase = getSupabaseAdmin();
  if (supabase) {
    const { error } = await supabase.from("collection_runs").insert({
      source: "manual:bid-backfill",
      mode: "manual",
      started_at: startedAt,
      finished_at: finishedAt,
      ok: (body.errors ?? []).length === 0,
      target_count: 1,
      page_start: 1,
      page_end: pageEnd,
      fetched_count: body.fetchedCount ?? 0,
      matched_count: body.matchedCount ?? 0,
      saved_count: body.savedCount ?? 0,
      inserted_count: body.insertedCount ?? 0,
      updated_count: body.updatedCount ?? 0,
      skipped_expired_count: body.skippedExpiredCount ?? 0,
      skipped_no_product_count: body.skippedNoProductCount ?? 0,
      errors: body.errors ?? [],
      warnings: [`bid-backfill ${from}~${to}`],
      message: `입찰 backfill ${from}~${to}`,
    } as never);
    if (error) dbLogError = error.message;
  }

  return NextResponse.json(
    {
      ok: (body.errors ?? []).length === 0,
      from,
      to,
      fetchedCount: body.fetchedCount,
      matchedCount: body.matchedCount,
      savedCount: body.savedCount,
      insertedCount: body.insertedCount,
      updatedCount: body.updatedCount,
      skippedExpiredCount: body.skippedExpiredCount,
      skippedNoProductCount: body.skippedNoProductCount,
      errors: body.errors,
      dbLogError,
    },
    { status: result.status === 200 ? 200 : result.status },
  );
}
