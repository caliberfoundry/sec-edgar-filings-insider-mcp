export interface SecFilingRecord {
  ticker: string | null;
  cik: string;
  companyName: string | null;
  sic: string | null;
  sicDescription: string | null;
  fiscalYearEnd: string | null;
  form: string;
  filingDate: string;
  reportDate: string | null;
  accessionNumber: string;
  primaryDocument: string;
  documentUrl: string;
  items: string[];
  extractedAt: string;
}

export interface SecCompanyQueryResult {
  query: string;
  cik: string | null;
  ticker: string | null;
  companyName: string | null;
  sicDescription: string | null;
  totalRecentFilings: number;
  formHistogram: Record<string, number>;
  filings: SecFilingRecord[];
  error: string | null;
}

const SEC_USER_AGENT = 'CaliberFoundrySecEdgarBot/1.0 (engineering@caliberfoundry.com)';

let tickerCache: Map<string, { cik: string; ticker: string; title: string }> | null = null;
let tickerCacheAtMs = 0;

/**
 * Pads a numeric SEC CIK identifier to the canonical 10-digit string format.
 */
export function normalizeCik10(raw: string | number): string | null {
  const digits = String(raw).replace(/\D/g, '');
  if (!digits || digits.length > 10) return null;
  return digits.padStart(10, '0');
}

/**
 * Builds canonical SEC EDGAR Archive HTML/XML document URL from accession and primary document name.
 */
export function buildSecArchiveUrl(cik10: string, accessionNumber: string, primaryDocument: string): string {
  const cikNum = String(Number(cik10));
  const accClean = accessionNumber.replace(/-/g, '');
  return `https://www.sec.gov/Archives/edgar/data/${cikNum}/${accClean}/${primaryDocument}`;
}

async function getTickerMap(timeoutMs: number, fetchImpl: typeof fetch): Promise<Map<string, { cik: string; ticker: string; title: string }>> {
  if (tickerCache && Date.now() - tickerCacheAtMs < 6 * 3600 * 1000) {
    return tickerCache;
  }
  const res = await fetchImpl('https://www.sec.gov/files/company_tickers.json', {
    headers: { 'user-agent': SEC_USER_AGENT, accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`SEC company_tickers.json HTTP ${res.status}`);
  const data = (await res.json()) as Record<string, { cik_str: number; ticker: string; title: string }>;
  const map = new Map<string, { cik: string; ticker: string; title: string }>();
  for (const row of Object.values(data)) {
    const cik = normalizeCik10(row.cik_str);
    if (!cik || !row.ticker) continue;
    map.set(row.ticker.toUpperCase(), { cik, ticker: row.ticker.toUpperCase(), title: row.title });
  }
  tickerCache = map;
  tickerCacheAtMs = Date.now();
  return map;
}

/**
 * Queries official data.sec.gov/submissions JSON for a ticker symbol or CIK and returns filtered filing records.
 */
export async function fetchSecCompanyFilings(options: {
  tickerOrCik: string;
  forms?: string[];
  maxFilings?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<SecCompanyQueryResult> {
  const query = options.tickerOrCik.trim();
  const timeoutMs = options.timeoutMs ?? 10000;
  const maxFilings = Math.max(1, Math.min(options.maxFilings ?? 15, 100));
  const fetchImpl = options.fetchImpl ?? fetch;
  const extractedAt = new Date().toISOString();
  const formSet = new Set((options.forms ?? []).map((f) => f.trim().toUpperCase()).filter(Boolean));

  let cik: string | null = /^\d{1,10}$/.test(query) ? normalizeCik10(query) : null;
  let resolvedTicker: string | null = null;
  let resolvedTitle: string | null = null;

  try {
    if (!cik) {
      const map = await getTickerMap(timeoutMs, fetchImpl);
      const hit = map.get(query.toUpperCase());
      if (!hit) {
        return {
          query,
          cik: null,
          ticker: query.toUpperCase(),
          companyName: null,
          sicDescription: null,
          totalRecentFilings: 0,
          formHistogram: {},
          filings: [],
          error: `Ticker not found in SEC company_tickers.json: ${query}`,
        };
      }
      cik = hit.cik;
      resolvedTicker = hit.ticker;
      resolvedTitle = hit.title;
    }

    const res = await fetchImpl(`https://data.sec.gov/submissions/CIK${cik}.json`, {
      headers: { 'user-agent': SEC_USER_AGENT, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return {
        query,
        cik,
        ticker: resolvedTicker,
        companyName: resolvedTitle,
        sicDescription: null,
        totalRecentFilings: 0,
        formHistogram: {},
        filings: [],
        error: `SEC submissions HTTP ${res.status}`,
      };
    }

    const sub = (await res.json()) as {
      name?: string;
      tickers?: string[];
      sic?: string;
      sicDescription?: string;
      fiscalYearEnd?: string;
      filings?: {
        recent?: {
          form?: string[];
          filingDate?: string[];
          reportDate?: string[];
          accessionNumber?: string[];
          primaryDocument?: string[];
          items?: Array<string | string[]>;
        };
      };
    };

    const recent = sub.filings?.recent ?? {};
    const forms = recent.form ?? [];
    const filingDates = recent.filingDate ?? [];
    const reportDates = recent.reportDate ?? [];
    const accessions = recent.accessionNumber ?? [];
    const primaryDocs = recent.primaryDocument ?? [];
    const itemsArr = recent.items ?? [];

    const companyName = sub.name ?? resolvedTitle ?? null;
    const ticker = resolvedTicker ?? sub.tickers?.[0]?.toUpperCase() ?? null;
    const histogram: Record<string, number> = {};
    const filings: SecFilingRecord[] = [];

    for (let i = 0; i < forms.length; i++) {
      const form = String(forms[i] ?? '').toUpperCase();
      if (!form) continue;
      histogram[form] = (histogram[form] ?? 0) + 1;
      if (formSet.size > 0 && !formSet.has(form)) continue;
      if (filings.length >= maxFilings) continue;

      const accessionNumber = String(accessions[i] ?? '');
      const primaryDocument = String(primaryDocs[i] ?? '');
      if (!accessionNumber || !primaryDocument) continue;

      const rawItems = itemsArr[i];
      const items = Array.isArray(rawItems)
        ? rawItems.map(String).filter(Boolean)
        : typeof rawItems === 'string' && rawItems.trim()
          ? rawItems.split(',').map((s) => s.trim()).filter(Boolean)
          : [];

      filings.push({
        ticker,
        cik,
        companyName,
        sic: sub.sic ?? null,
        sicDescription: sub.sicDescription ?? null,
        fiscalYearEnd: sub.fiscalYearEnd ?? null,
        form,
        filingDate: String(filingDates[i] ?? ''),
        reportDate: reportDates[i] ? String(reportDates[i]) : null,
        accessionNumber,
        primaryDocument,
        documentUrl: buildSecArchiveUrl(cik, accessionNumber, primaryDocument),
        items,
        extractedAt,
      });
    }

    return {
      query,
      cik,
      ticker,
      companyName,
      sicDescription: sub.sicDescription ?? null,
      totalRecentFilings: forms.length,
      formHistogram: histogram,
      filings,
      error: null,
    };
  } catch (err) {
    return {
      query,
      cik,
      ticker: resolvedTicker,
      companyName: resolvedTitle,
      sicDescription: null,
      totalRecentFilings: 0,
      formHistogram: {},
      filings: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
