import { G2B_INQUIRY_DAYS } from "@/lib/g2b/constants";

function getKstDateParts(date: Date) {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  const parts = formatter.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "00";

  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
  };
}

export const G2B_MAX_INQUIRY_OFFSET_DAYS = 6;

export function getG2bInquiryDateRangeForDays(days: number) {
  const now = new Date();
  // 공공데이터포털 조회기간은 시작일과 종료일을 포함해 최대 7일이다.
  days = Math.min(Math.max(Math.floor(days), 0), G2B_MAX_INQUIRY_OFFSET_DAYS);
  const endParts = getKstDateParts(now);
  const inqryEndDt = `${endParts.year}${endParts.month}${endParts.day}2359`;

  const beginDate = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const beginParts = getKstDateParts(beginDate);
  const inqryBgnDt = `${beginParts.year}${beginParts.month}${beginParts.day}0000`;

  return {
    inqryBgnDt,
    inqryEndDt,
    label: { from: inqryBgnDt, to: inqryEndDt },
  };
}

export function getG2bInquiryDateRange() {
  return getG2bInquiryDateRangeForDays(G2B_INQUIRY_DAYS);
}

/** 긴 lookback을 API 제한인 포함 7일 이하 구간으로 나눈다. */
export function getG2bInquiryDateRangesForDays(lookbackDays: number) {
  const ranges = [];
  let endOffset = 0;
  while (endOffset <= lookbackDays) {
    const startOffset = Math.min(endOffset + G2B_MAX_INQUIRY_OFFSET_DAYS, lookbackDays);
    const now = new Date();
    const endDate = new Date(now.getTime() - endOffset * 24 * 60 * 60 * 1000);
    const beginDate = new Date(now.getTime() - startOffset * 24 * 60 * 60 * 1000);
    const endParts = getKstDateParts(endDate);
    const beginParts = getKstDateParts(beginDate);
    const inqryBgnDt = `${beginParts.year}${beginParts.month}${beginParts.day}0000`;
    const inqryEndDt = `${endParts.year}${endParts.month}${endParts.day}2359`;
    ranges.push({ inqryBgnDt, inqryEndDt, label: { from: inqryBgnDt, to: inqryEndDt } });
    if (startOffset >= lookbackDays) break;
    endOffset = startOffset + 1;
  }
  return ranges;
}

export type G2bDateWindow = {
  /** YYYY-MM-DD */
  fromDate: string;
  /** YYYY-MM-DD */
  toDate: string;
  /** YYYYMMDD0000 */
  from: string;
  /** YYYYMMDD2359 */
  to: string;
  label: { from: string; to: string };
};

function parseYmdStrict(value: string): Date {
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) throw new Error(`날짜 형식 오류(YYYY-MM-DD 필요): ${value}`);
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (
    date.getUTCFullYear() !== Number(m[1]) ||
    date.getUTCMonth() !== Number(m[2]) - 1 ||
    date.getUTCDate() !== Number(m[3])
  ) {
    throw new Error(`유효하지 않은 날짜: ${value}`);
  }
  return date;
}

function formatYmdUtc(date: Date): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

/**
 * 절대 날짜 구간을 공공데이터포털 조회 상한(시작일·종료일 포함 7일) 이하로 나눈다.
 * 입찰 누락 구간 backfill처럼 과거 특정 구간만 다시 수집할 때 쓴다.
 */
export function buildG2bDateWindowsBetween(fromDate: string, toDate: string): G2bDateWindow[] {
  const start = parseYmdStrict(fromDate);
  const end = parseYmdStrict(toDate);
  if (start.getTime() > end.getTime()) throw new Error("fromDate가 toDate보다 늦습니다.");
  const windows: G2bDateWindow[] = [];
  let cursor = start;
  while (cursor.getTime() <= end.getTime()) {
    const windowEnd = new Date(
      Math.min(cursor.getTime() + G2B_MAX_INQUIRY_OFFSET_DAYS * 24 * 60 * 60 * 1000, end.getTime()),
    );
    const from = `${formatYmdUtc(cursor).replaceAll("-", "")}0000`;
    const to = `${formatYmdUtc(windowEnd).replaceAll("-", "")}2359`;
    windows.push({
      fromDate: formatYmdUtc(cursor),
      toDate: formatYmdUtc(windowEnd),
      from,
      to,
      label: { from, to },
    });
    cursor = new Date(windowEnd.getTime() + 24 * 60 * 60 * 1000);
  }
  return windows;
}
