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
