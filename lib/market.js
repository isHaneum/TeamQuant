const ALLOWED_RANGES = new Set(["3mo", "6mo", "1y", "2y", "5y"]);
const SYMBOL_PATTERN = /^[A-Z0-9.^=-]{1,15}(\.(KS|KQ))?$/;

// Holdings provide codes, not a DART company identity. Try the two Korean
// exchange suffixes without requiring every PC to own a DART API credential.
export async function fetchHeldMarketSeries(input,range='1y',reader=fetchMarketSeries){
  const symbol=normalizeSymbol(input);
  if(/^\d[\dA-Z]{5}$/.test(symbol)){
    for(const suffix of ['.KS','.KQ']){
      try{const data=await reader(symbol+suffix,range);if(data.currency==='KRW')return data;}catch{}
    }
    throw new Error('보유 상품의 코스피·코스닥 일봉을 확인하지 못했습니다.');
  }
  return reader(symbol.replace(/\.(?!KS$|KQ$)/g,'-'),range);
}

export function normalizeSymbol(value = "") {
  const symbol = String(value).trim().toUpperCase();
  if (!SYMBOL_PATTERN.test(symbol)) {
    throw new Error("종목 코드 형식이 올바르지 않습니다.");
  }
  return symbol;
}

export function normalizeRange(value = "1y") {
  return ALLOWED_RANGES.has(value) ? value : "1y";
}

function finite(value) {
  return Number.isFinite(value) ? value : null;
}

// 일봉 날짜 = 그 거래소 현지 날짜(2026-11-17 교차 검증). UTC 날짜로 붙이면 런던 자정에 찍히는 환율(KRW=X) 일봉이
// 영국 서머타임(3~10월)에는 하루 앞 날짜가 되어, 미국 종가를 다음 날 환율로 환산했다. 한국(서울 09:00 = 00:00Z)·미국(뉴욕 09:30) 일봉은 그대로.
export function candleDay(timestamp, timeZone = null) {
  if (timeZone) { try { return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(timestamp * 1000)); } catch { /* 모르는 시간대는 UTC */ } }
  return new Date(timestamp * 1000).toISOString().slice(0, 10);
}

// 2026-12-02(결정 76): 서버 안 캐시. 같은 종목·기간은 ttlMs(5분) 안에 다시 받지 않고, 같은 요청이 겹치면 한 번만 받는다 — 홈을 한 번 열면 보유 종목 수만큼 Yahoo 를 순서대로 불러 3초가 걸렸고(12-02 측정 10건 × 0.2~0.6초),
//   모의계좌 엔진도 점검마다 종목 20개의 2년 일봉을 다시 받았다. Yahoo 가 실패하면 staleMs(6시간) 안의 마지막 성공 결과를 stale 표시와 함께 돌려주고(화면·점검이 비는 대신 조금 오래된 봉), 실패는 negTtlMs(60초) 동안 기억해 같은 실패를 반복하지 않는다(코스닥 종목의 .KS 시도 등).
const SERIES_TTL_MS = 5 * 60e3, SERIES_STALE_MS = 6 * 3600e3, SERIES_NEG_TTL_MS = 60e3, SERIES_CACHE_MAX = 300;
const seriesCache = new Map(), seriesInflight = new Map();
export function clearMarketCache() { seriesCache.clear(); seriesInflight.clear(); }
export function marketCacheStats() { return { size: seriesCache.size, inflight: seriesInflight.size }; }
const copySeries = d => ({ ...d, candles: d.candles.slice() });
export async function fetchMarketSeries(symbolInput, rangeInput = "1y", { fetchImpl = fetch, now = () => Date.now(), ttlMs = SERIES_TTL_MS, staleMs = SERIES_STALE_MS, negTtlMs = SERIES_NEG_TTL_MS } = {}) {
  const symbol = normalizeSymbol(symbolInput), range = normalizeRange(rangeInput), key = `${symbol}|${range}`;
  const hit = seriesCache.get(key), stale = h => ({ ...h.data, stale: true, staleReason: h.errMsg || 'fetch failed' });
  if (hit?.data && now() - hit.at < ttlMs) return copySeries(hit.data);
  // 12-04 API 검토: 장애 중엔 negTtl 동안 다시 묻지 않고 바로 stale 을 준다(전에는 점검 20종목이 호출마다 8초씩 실패를 기다렸다) · 오류가 좋은 data 를 덮지 않는다 · set 앞에서 상한을 본다
  if (hit?.data && hit.errAt && now() - hit.errAt < negTtlMs && now() - hit.at < staleMs) return copySeries(stale(hit));
  if (hit?.error && !hit.data && now() - hit.at < negTtlMs) throw hit.error;
  if (seriesInflight.has(key)) return seriesInflight.get(key).then(copySeries);
  const put = v => { if (!seriesCache.has(key) && seriesCache.size >= SERIES_CACHE_MAX) seriesCache.delete(seriesCache.keys().next().value); seriesCache.set(key, v); };
  const p = (async () => {
    try { const data = await fetchSeriesNow(symbol, range, fetchImpl); put({ at: now(), data }); return data; }
    catch (e) {
      const good = hit?.data ? hit : null;
      if (good && now() - good.at < staleMs) { put({ at: good.at, data: good.data, errAt: now(), errMsg: e.message }); return stale({ data: good.data, errMsg: e.message }); }
      put({ at: now(), error: e }); throw e;
    }
  })().finally(() => seriesInflight.delete(key));
  seriesInflight.set(key, p);
  return p.then(copySeries);
}

async function fetchSeriesNow(symbol, range, fetchImpl) {
  const endpoint = new URL(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}`);
  endpoint.searchParams.set("range", range);
  endpoint.searchParams.set("interval", "1d");
  endpoint.searchParams.set("events", "history");
  endpoint.searchParams.set("includeAdjustedClose", "true");

  const response = await fetchImpl(endpoint, {
    headers: {
      "User-Agent": "Mozilla/5.0 TeamQuantAcademicPrototype/1.0",
      Accept: "application/json"
    },
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) {
    throw new Error(`시장 데이터 요청 실패 (${response.status})`);
  }

  const payload = await response.json();
  const result = payload?.chart?.result?.[0];
  if (!result || payload?.chart?.error) {
    throw new Error(payload?.chart?.error?.description || "시장 데이터를 찾지 못했습니다.");
  }

  const quote = result.indicators?.quote?.[0] || {};
  const adjusted = result.indicators?.adjclose?.[0]?.adjclose || [];
  const timeZone = result.meta?.exchangeTimezoneName || null;
  const candles = (result.timestamp || []).map((timestamp, index) => ({
    date: candleDay(timestamp, timeZone),
    open: finite(quote.open?.[index]),
    high: finite(quote.high?.[index]),
    low: finite(quote.low?.[index]),
    close: finite(quote.close?.[index]),
    adjustedClose: finite(adjusted[index]),
    volume: finite(quote.volume?.[index])
  })).filter((row) => row.open !== null && row.close !== null);

  if (candles.length < 30) {
    throw new Error("전략을 검증하기에 충분한 거래일 데이터가 없습니다.");
  }

  return {
    symbol,
    range,
    currency: result.meta?.currency || "KRW",
    exchange: result.meta?.exchangeName || "",
    timezone: result.meta?.exchangeTimezoneName || "Asia/Seoul",
    instrumentType: result.meta?.instrumentType || "EQUITY",
    fetchedAt: new Date().toISOString(),
    source: "Yahoo Finance chart API",
    sourceNotice: "지연 일봉 데이터 기반 비공식 연동. 수업용 모의 검증에만 사용",
    candles
  };
}
