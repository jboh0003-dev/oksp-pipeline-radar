import { buildG2bUrl, fetchG2bApi } from "@/lib/g2b/client";
import { getSupabaseAdmin } from "@/lib/supabaseAdmin";
import { VIRTUALIZATION_KEYWORDS } from "@/lib/competitive/keywords";
export { VIRTUALIZATION_KEYWORDS } from "@/lib/competitive/keywords";

const BASE = "https://apis.data.go.kr/1230000/at/ShoppingMallPrdctInfoService";
const OP = "getDlvrReqDtlInfoList";
// A curated product-name probe is intentionally separate from the broader company-award collector.
type RawItem = Record<string, unknown>;
export type DeliveryItem = {
  external_key: string; delivery_request_no: string; delivery_change_order: string | null;
  product_serial: string; receipt_date: string; original_request_date: string | null;
  contract_no: string | null; product_id: string | null; product_name: string;
  product_category: string | null; brand: string | null; supplier_name: string | null;
  supplier_business_no: string | null; customer_name: string | null;
  amount: number | null; quantity: number | null; final_request: boolean;
  classification: "virtualization" | "related" | "review"; matched_keyword: string;
  source_type: "g2b_shopping_delivery"; raw_data: RawItem; updated_at: string;
};
const str = (value: unknown) => String(value ?? "").trim();
const num = (value: unknown): number | null => {
  const valueNumber = Number(str(value).replaceAll(",", ""));
  return str(value) && Number.isFinite(valueNumber) ? valueNumber : null;
};
function dateString(value: unknown): string | null {
  const raw = str(value).replace(/[^0-9]/g, "");
  if (raw.length < 8) return null;
  const date = raw.slice(0, 8);
  const year = +date.slice(0, 4), month = +date.slice(4, 6), day = +date.slice(6, 8);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() + 1 === month && parsed.getUTCDate() === day
    ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}` : null;
}
function extractItems(input: unknown): { items: RawItem[]; total: number } {
  const root = input && typeof input === "object" ? input as RawItem : {};
  const response = root.response && typeof root.response === "object" ? root.response as RawItem : root;
  const body = response.body && typeof response.body === "object" ? response.body as RawItem : {};
  const container = body.items;
  const nested = container && typeof container === "object" && !Array.isArray(container) ? (container as RawItem).item : container;
  const items = Array.isArray(nested) ? nested : nested && typeof nested === "object" ? [nested] : [];
  return { items: items.filter((v): v is RawItem => v != null && typeof v === "object"), total: num(body.totalCount) ?? 0 };
}
function classifyProduct(productName: string): { brand: string | null; classification: DeliveryItem["classification"] } {
  // Identify the maker from the actual G2B product name; NEVER from a reseller's name.
  const brands: Array<[RegExp, string]> = [
    [/에이블클라우드|에이블스택|ablestack|abelstack|ABLECLOUD/i, "에이블클라우드 / ABLESTACK"],
    [/contrabass|콘트라베이스|콘트라바스|\bviola\b|비올라/i, "오케스트로 / CONTRABASS · VIOLA"],
    [/nutanix|뉴타닉스|acropolis|\bAHV\b/i, "Nutanix"],
    [/vmware|vsphere|vcenter|esxi|\bvcf\b|\bvsan\b|vcloud/i, "VMware"],
    [/openstackit|오픈스택잇|클라우드잇|cloud.?it/i, "이노그리드 / CloudIT"],
    [/red\s*hat.{0,20}(virtualization|openshift)|openshift.{0,20}virtualization|레드햇.{0,12}가상화/i, "Red Hat"],
    [/proxmox|프록스목스/i, "Proxmox"],
  ];
  const brand = brands.find(([pattern]) => pattern.test(productName))?.[1] ?? null;
  if (brand || /가상화|하이퍼바이저|hypervisor|hyper-v|\bhci\b|하이퍼컨버지드|하이퍼컨버전스|virtualization/i.test(productName)) {
    return {brand, classification: "virtualization"};
  }
  return {brand:null,classification:"review"};
}
function normalize(item: RawItem, keyword: string): DeliveryItem | null {
  const requestNo = str(item.dlvrReqNo);
  const serial = str(item.prdctSno);
  const receipt = dateString(item.dlvrReqRcptDate);
  const name = str(item.prdctIdntNoNm);
  if (!requestNo || !serial || !receipt || !name) return null;
  // Query APIs can return fuzzy or generic product matches; reject non-matching item names.
  if (!name.toLowerCase().includes(keyword.toLowerCase())) return null;
  const { brand, classification } = classifyProduct(name);
  if (classification !== "virtualization") return null;
  return {
    external_key: `delivery:${requestNo}:${serial}`,
    delivery_request_no: requestNo, delivery_change_order: str(item.dlvrReqChgOrd) || null,
    product_serial: serial, receipt_date: receipt,
    original_request_date: dateString(item.IntlCntrctDlvrReqDate),
    contract_no: str(item.cntrctNo) || null,
    product_id: str(item.prdctIdntNo) || null,
    product_name: name, product_category: str(item.dtilPrdctClsfcNoNm) || null,
    brand, supplier_name: str(item.corpNm) || null,
    supplier_business_no: str(item.cntrctCorpBizno).replace(/\D/g, "") || null,
    customer_name: str(item.dminsttNm) || null,
    amount: num(item.prdctAmt), quantity: num(item.prdctQty),
    final_request: str(item.fnlDlvrReqYn).toUpperCase() === "Y",
    classification, matched_keyword: keyword,
    source_type: "g2b_shopping_delivery", raw_data: item, updated_at: new Date().toISOString(),
  };
}
function compareVersions(a: DeliveryItem, b: DeliveryItem): number {
  const va = Number(a.delivery_change_order ?? 0), vb = Number(b.delivery_change_order ?? 0);
  return va - vb || a.receipt_date.localeCompare(b.receipt_date);
}
/**
 * 월별 수집 커버리지를 기록한다. 기존에는 초기 적재 때만 채워져 2026-10 이후가
 * 비어 있었고, cron 수집이 커버리지를 갱신하지 않아 공백처럼 보였다.
 * 기록 실패(예: 연도 check 제약)는 수집 자체를 실패로 만들지 않는다.
 */
async function writeDeliveryCoverage(input: {
  year: number; month: number; keyword: string;
  status: "ok" | "error"; fetched: number; matched: number; persisted: number; details?: string;
}): Promise<boolean> {
  const db = getSupabaseAdmin();
  if (!db) return false;
  const { error } = await db.from("virtualization_delivery_collection_coverage").upsert({
    year: input.year,
    month: input.month,
    keyword: input.keyword,
    source_type: "g2b_shopping_delivery",
    status: input.status,
    fetched_count: input.fetched,
    matched_count: input.matched,
    persisted_count: input.persisted,
    checked_at: new Date().toISOString(),
    details: input.details ?? null,
  } as never, { onConflict: "year,month,keyword" });
  if (error) {
    console.error("[virtualization-deliveries] coverage write failed", error.message);
    return false;
  }
  return true;
}

export async function collectVirtualizationDeliveryMonth(year: number, month: number, keyword: string, persist = false, previewLimit = 30) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  if (!Number.isInteger(year) || year < 2024 || year > Number(today.slice(0,4)) || !Number.isInteger(month) || month < 1 || month > 12)
    throw new Error("조회기간은 2024년 이후 현재까지의 한 달이어야 합니다.");
  const firstDay = `${year}-${String(month).padStart(2, "0")}-01`;
  if (firstDay > today.slice(0, 7) + "-01") throw new Error("미래 월을 수집할 수 없습니다.");
  if (!VIRTUALIZATION_KEYWORDS.includes(keyword as typeof VIRTUALIZATION_KEYWORDS[number]))
    throw new Error("지원되지 않는 제품 검색어입니다.");
  const key = process.env.G2B_SERVICE_KEY?.trim();
  if (!key) throw new Error("G2B_SERVICE_KEY is missing");
  const start = `${year}${String(month).padStart(2, "0")}01`;
  const end = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const last = `${year}${String(month).padStart(2, "0")}${String(end).padStart(2, "0")}`;
  const pageSize = 100;
  const limitPages = 50;
  let fetched = 0, requests = 0, reportedTotal = 0;
  const collected: DeliveryItem[] = [];
  for (let page = 1; page <= limitPages; page++) {
    const url = buildG2bUrl(BASE, OP, {
      serviceKey: key, type: "json", inqryDiv: 1,
      inqryBgnDate: start, inqryEndDate: last, prdctIdntNoNm: keyword,
      pageNo: page, numOfRows: pageSize,
    });
    const result = await fetchG2bApi(url, { timeoutMs: 15000, retries: 2, label: `virtualization-delivery-${year}-${month}-${keyword}-${page}` });
    requests += result.debug.attempts;
    if (!result.ok) {
      const message = `납품요구 API 실패 (${year}-${month}, ${keyword}, p${page}): ${result.error}`;
      if (persist) await writeDeliveryCoverage({ year, month, keyword, status: "error", fetched, matched: collected.length, persisted: 0, details: message });
      throw new Error(message);
    }
    const parsed = extractItems(result.data);
    reportedTotal = parsed.total;
    fetched += parsed.items.length;
    for (const item of parsed.items) {
      const row = normalize(item, keyword);
      if (row) collected.push(row);
    }
    if (page * pageSize >= reportedTotal || !parsed.items.length) break;
    if (page === limitPages) {
      const message = "50페이지 안전 제한에 도달했습니다. 조건을 분할해 다시 수집하세요.";
      if (persist) await writeDeliveryCoverage({ year, month, keyword, status: "error", fetched, matched: collected.length, persisted: 0, details: message });
      throw new Error(message);
    }
  }
  const latest = new Map<string, DeliveryItem>();
  for (const row of collected) {
    const previous = latest.get(row.external_key);
    if (!previous || compareVersions(row, previous) > 0) latest.set(row.external_key, row);
  }
  const rows = [...latest.values()].sort((a, b) => a.receipt_date.localeCompare(b.receipt_date));
  let persistedCount = 0;
  if (persist && rows.length) {
    const db = getSupabaseAdmin();
    if (!db) throw new Error("Supabase admin database is unavailable");
    // Avoid overwriting a newer change order already collected in another month.
    for (let i = 0; i < rows.length; i += 100) {
      const chunk = rows.slice(i, i + 100);
      const keys = chunk.map(row => row.external_key);
      const existing = await db.from("virtualization_delivery_items")
        .select("external_key,delivery_change_order,receipt_date").in("external_key", keys);
      if (existing.error) throw new Error(existing.error.message);
      const prior = new Map(((existing.data ?? []) as Array<{ external_key: string; delivery_change_order: string | null; receipt_date: string }>).map((e) => [e.external_key, e]));
      const writable = chunk.filter(row => {
        const item = prior.get(row.external_key);
        return !item || compareVersions(row, { ...row, delivery_change_order: item.delivery_change_order, receipt_date: item.receipt_date }) >= 0;
      });
      if (writable.length) {
        const result = await db.from("virtualization_delivery_items").upsert(writable as never, { onConflict: "external_key" });
        if (result.error) throw new Error(result.error.message);
        persistedCount += writable.length;
      }
    }
  }
  const coverageWritten = persist
    ? await writeDeliveryCoverage({ year, month, keyword, status: "ok", fetched, matched: rows.length, persisted: persistedCount })
    : false;
  return { ok: true, year, month, keyword, requests, fetched, reportedTotal, matched: rows.length, saved: persist ? persistedCount : 0, coverageWritten, rows: persist ? [] : rows.slice(0, Math.max(0, Math.min(previewLimit, 1500))) };
}
