import {createDeviceStore} from './lib/device-store.js';
import {localStatus} from './lib/local-status.js';
import {createInvestmentStore} from './lib/investment-store.js';
import {createCashStore} from './lib/cash-store.js';
import {fetchFundamentals} from './lib/fundamentals.js';
import {readIssueFeed} from './lib/issue-feed.js';
import {fetchQuote,fetchQuotes,parseSymbolList} from './lib/quote-check.js';
import {fetchMarketOverview,fetchIndustryStocks} from './lib/market-overview.js';
import {createPerformanceStore} from './lib/performance-store.js';
import {createHistoryStore} from './lib/history-store.js';
import {createHistoryRecorder} from './lib/history-recorder.js';
import {createLocalBridge,memoAsync} from './lib/local-bridge.js';
import {allowLocalToss,createTossReader} from './lib/toss.js';
import {privateAccountStatus,readPrivateAccount} from './lib/private-account.js';
import {searchStocks} from "./lib/stocks.js";
import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { fetchMarketSeries, fetchHeldMarketSeries } from "./lib/market.js";
import { fetchNews } from "./lib/news.js";
import { fetchCompanyBrief } from "./lib/dart.js";
import { fetchKisAccount } from "./lib/kis.js";
import { getResearchStatus, startResearchRefresh } from "./lib/research-job.js";
import { applyKeyFiles, kisReadOnlySettings, applyVaultEnv } from "./lib/key-files.js";
import { readFileSync } from "node:fs";
import { createKisClient } from "./lib/kis-orders.js";
import { createKisReader } from "./lib/kis-reader.js";
import { createRealRecord } from "./lib/real-record.js";
import { createTossRecordReader } from "./lib/toss-record-reader.js";
import { createIssueWatch, fetchSecFilings } from "./lib/issue-watch.js";
import { fetchDisclosures } from "./lib/dart.js";
import { US as SEC_CIK } from "./scripts/research/universe.mjs";
import { createPaperLive, createLedgerStore, ledgerDir } from "./lib/paper-live.js";
import { publicSnapshot } from "./lib/paper-public.js";
import { writeFileSync } from "node:fs";
import { execFile } from "node:child_process";
import { getVault, minimalEnv } from "./lib/vault.js";
import { createConsentLog, PUBLISH_SCOPE } from "./lib/consent.js";
import { mkdirSync as mkdirSyncTq } from "node:fs";

const safeError=e=>String(e?.message||'요청을 처리하지 못했습니다.').replace(/[A-Za-z]:[\\/][^\s'"]*/g,'<경로>').replace(/\/(?:Users|home)\/[^\s'"]*/g,'<경로>').slice(0,300); // 2026-11-16: 오류 응답에 PC 경로(사용자 이름)를 싣지 않는다
const root = fileURLToPath(new URL(".", import.meta.url));
for (const file of [".env", ".env.local"]) {
  try { process.loadEnvFile(join(root, file)); } catch (error) { if (error.code !== "ENOENT") throw error; }
}
// 키 파일(.env.local 의 *_KEY_FILE 경로)을 환경 변수로 올린다. 값은 로그에 남기지 않는다.
// 2026-11-16 금고: 키·토큰·장부·기록을 암호화해 둔다(lib/vault.js). 키는 금고 비밀이 먼저, 없으면 예전 키 파일. 동의 기록(lib/consent.js)이 공개(C6)·실계좌 기록(C9)을 막는다.
const vault = getVault(), vaultEnv = applyVaultEnv(process.env, vault), consentLog = createConsentLog({ vault });
const keyFiles = applyKeyFiles(process.env, { vault });
if (vault) console.log(`[금고] 켜짐 · 비밀 ${vault.listSecrets().length}개${vaultEnv.length ? " · 환경 변수 " + vaultEnv.length + "개 채움" : ""}`);
if (keyFiles.kis.reason) console.log(`[KIS] ${keyFiles.kis.reason}`); if (keyFiles.dart.reason) console.log(`[DART] ${keyFiles.dart.reason}`);
const port = Number(process.env.PORT || 8766);
const HOSTS = new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]); // 결정 78(2026-12-04): 브리지 밖 경로도 Host 를 본다 — 악성 사이트가 DNS 리바인딩으로 127.0.0.1:port 를 자기 도메인에 붙여 /api/news·/api/dart·data 를 읽는 것 차단
const types = { ".html":"text/html; charset=utf-8", ".css":"text/css; charset=utf-8", ".js":"text/javascript; charset=utf-8", ".json":"application/json; charset=utf-8", ".zip":"application/zip" };

const historyStore=createHistoryStore({publicRoots:[root],vault});
const historyRecorder=createHistoryRecorder({store:historyStore});
const performanceStore=createPerformanceStore({publicRoots:[root],vault});
const investments=createInvestmentStore({publicRoots:[root,join(root,'..')],vault});
const cashStore=createCashStore({publicRoots:[root,join(root,'..')],vault});
const fetchTossHoldings=createTossReader({onSnapshot:historyRecorder.snapshot,onFailure:historyRecorder.failure});
// 한투 모의계좌 실행 엔진(모의 키가 있을 때만). 실전 모드(prod)에서는 만들지 않는다.
let paperLive=null;try{if(keyFiles.kis.configured&&keyFiles.kis.mode==='vps'){let limits={};try{limits=process.env.PAPER_LIVE_LIMITS?JSON.parse(process.env.PAPER_LIVE_LIMITS):{};}catch{}const defaultPlan=()=>{try{const d=JSON.parse(readFileSync(join(root,'data/paper-plan.json'),'utf8'));return Object.fromEntries(Object.entries(d.weights||{}).map(([k,v])=>[k,{pct:v.pct,name:v.name,currency:v.currency,...(v.exit?{exit:true}:{})}]));}catch{return null;}};const defaultPlanVersion=()=>{try{return JSON.parse(readFileSync(join(root,'data/paper-plan.json'),'utf8')).version||null;}catch{return null;}};paperLive=createPaperLive({client:createKisClient({tokenFile:join(ledgerDir(),'kis-vps-token.json'),vault}),store:createLedgerStore(ledgerDir(),{vault}),readMarket:fetchHeldMarketSeries,defaultPlan,defaultPlanVersion,defaultPlanDoc:()=>{try{return JSON.parse(readFileSync(join(root,'data/paper-plan.json'),'utf8'));}catch{return null;}},nextPlanDoc:()=>{try{return JSON.parse(readFileSync(join(root,'data/paper-plan.next.json'),'utf8'));}catch{return null;}},planChangeMax:/^[0-9]+$/.test(process.env.PAPER_LIVE_PLAN_CHANGES||'')?Number(process.env.PAPER_LIVE_PLAN_CHANGES):2,planChangeDays:Number(process.env.PAPER_LIVE_PLAN_CHANGE_DAYS)>0?Number(process.env.PAPER_LIVE_PLAN_CHANGE_DAYS):30,thesisCard:k=>{try{return JSON.parse(readFileSync(join(root,'data/thesis-cards.json'),'utf8')).cards.find(c=>c.key===k)||null;}catch{return null;}},dipCard:k=>{try{return JSON.parse(readFileSync(join(root,'data/dip-cards.json'),'utf8')).cards?.[k]||null;}catch{return null;}},limits,prefsCooldownDays:Number.isFinite(Number(process.env.PAPER_LIVE_PREFS_COOLDOWN_DAYS))&&process.env.PAPER_LIVE_PREFS_COOLDOWN_DAYS!==''&&process.env.PAPER_LIVE_PREFS_COOLDOWN_DAYS!==undefined?Number(process.env.PAPER_LIVE_PREFS_COOLDOWN_DAYS):28,principalKrw:Number(process.env.PAPER_LIVE_PRINCIPAL)>0?Number(process.env.PAPER_LIVE_PRINCIPAL):null});
// 공개 스냅샷: 모의계좌는 가상 돈이라 누구나 봐도 된다. status() 를 줄여(계좌번호·경로·주문번호 제외) data/paper-live-public.json 에 적고(PAPER_LIVE_PUBLISH_REPO 에도),
// PAPER_LIVE_PUBLISH=1 이면 하루 한 번(16:00 KST 뒤) 그 파일 하나만 커밋·푸시한다. 다른 변경은 건드리지 않는다(pathspec 커밋).
const publicRepo=process.env.PAPER_LIVE_PUBLISH_REPO||null,publicFiles=[join(root,'data','paper-live-public.json'),...(publicRepo&&publicRepo!==root?[join(publicRepo,'data','paper-live-public.json')]:[])];
// git 은 비밀 없는 최소 환경으로, 저장소 훅을 끈 채로 부른다(OneDrive 안 저장소의 .git/hooks 가 바뀌어도 실행되지 않게).
const gitHooksOff=join(process.env.LOCALAPPDATA||root,'TeamQuant','no-git-hooks');try{mkdirSyncTq(gitHooksOff,{recursive:true});}catch{}
const git=(args,timeout)=>new Promise(res=>execFile('git',['-c','core.hooksPath='+gitHooksOff,...args],{timeout,windowsHide:true,env:minimalEnv(process.env)},(e,out,err)=>res({ok:!e,out:String(out||''),err:String(err||'')})));
paperLive.publishPublic=async({push=false}={})=>{if(!consentLog.valid('C6',PUBLISH_SCOPE)){if(push)console.log('[KIS 공개] 모의계좌 공개 동의(C6)가 없어 게시하지 않음 — node scripts/consent.mjs review');return {written:0,pushed:null,skipped:true,error:'공개 동의(C6) 없음'};}const st=await paperLive.status();if(!st.balance){console.log(`[KIS 공개] 잔고를 읽지 못해 이번 게시는 건너뜀(${String(st.error||'').slice(0,80)})`);return {written:0,pushed:null,skipped:true,error:st.error||'잔고 조회 실패'};}const pub=publicSnapshot(st,{asOf:new Date().toISOString()});const txt=JSON.stringify(pub),leak=[process.env.KIS_PAPER_ACCOUNT_NO,process.env.KIS_ACCOUNT_NO].map(v=>String(v||'').replace(/\D/g,'')).filter(v=>v.length>=8).some(v=>txt.includes(v)||txt.includes(v.slice(0,8)))?'계좌번호':/[A-Za-z]:\\\\Users\\\\/.test(txt)?'PC 경로':/Bearer [A-Za-z0-9._-]{10,}|"odno"|"appKey"|"appSecret"/.test(txt)?'토큰·주문번호·키':null;if(leak){console.log(`[KIS 공개] 민감 값(${leak})이 스냅샷에 있어 쓰지도 올리지도 않음(결정 78)`);return {written:0,pushed:null,skipped:true,error:'민감 값 검사 실패: '+leak};}let written=0;for(const f of publicFiles){try{writeFileSync(f,JSON.stringify(pub,null,1));written++;}catch(e){console.log(`[KIS 공개] 쓰기 실패: ${e.message}`);}}
  let pushed=null;if(push&&publicRepo){const day=pub.asOf.slice(0,10);const known=await git(['-C',publicRepo,'grep','-q','orderCounts','origin/main','--','lib/paper-public.js'],10e3);/* 2026-11-30: 올라가 있는 화면 코드가 새 공개 모양(가격 없음 · 주문은 건수)을 알 때만 스냅샷을 커밋·푸시한다 — 아니면 공개 화면에 보유 종목이 없다고 나온다 */const c=known.ok?await git(['-C',publicRepo,'commit','-q','-m',`Mock account snapshot ${day}\n\nCo-Authored-By: Claude Fable 5.1 <noreply@anthropic.com>`,'--','data/paper-live-public.json'],60e3):{ok:false,out:'',err:'',hold:true};if(!c.ok)pushed={ok:false,note:c.hold?'푸시 보류(공개 저장소에 올라간 화면 코드가 새 공개 모양을 아직 모름 — 코드를 먼저 올려야 함)':/nothing to commit|no changes|nothing added/.test(c.out+c.err)?'변화 없음':'커밋 실패'};else{const br=await git(['-C',publicRepo,'rev-parse','--abbrev-ref','HEAD'],10e3),ahead=await git(['-C',publicRepo,'rev-list','--count','@{u}..HEAD'],10e3);if(br.out.trim()!=='main'||ahead.out.trim()!=='1')pushed={ok:false,note:`푸시 보류(브랜치 ${br.out.trim()||'?'} · 올릴 커밋 ${ahead.out.trim()||'?'}개 — 스냅샷 커밋 1개일 때만 올림)`};else{const p=await git(['-C',publicRepo,'push','-q','origin','HEAD:main'],120e3);pushed={ok:p.ok,note:p.ok?'푸시 완료':'푸시 실패'};}}console.log(`[KIS 공개] ${pub.asOf} ${pushed.note}`);}
  return {...pub,written,pushed};};
// 자동 실행(PAPER_LIVE_AUTO=1): 10분마다 확인. 시장이 열려 있고 그 주 첫 점검일(주간 점검)·급함·계획 변경·첫 운용일 때만 하루 한 번 보낸다. 급함 외에는 지난 종가로 판단(결정 75). 그 밖에는 점검만.
if(process.env.PAPER_LIVE_AUTO==='1'){let publishedDay=null,publicWroteAt=0;const autoTick=async()=>{try{const r=await paperLive.autoRun();if(r.ran)console.log(`[KIS 자동] ${new Date().toISOString()} ${r.market} ${r.reason}: 할 일 ${r.items} · 보냄 ${r.sent} · 차단 ${r.blocked}`);}catch(e){console.log(`[KIS 자동] 실패: ${e.message}`);}
  // 공개 스냅샷은 25분마다 파일로, 하루 한 번(16:00 KST 뒤)은 저장소에도.
  try{const kst=new Date(Date.now()+9*3600e3),day=kst.toISOString().slice(0,10),hhmm=kst.getUTCHours()*100+kst.getUTCMinutes(),push=process.env.PAPER_LIVE_PUBLISH==='1'&&hhmm>=1600&&publishedDay!==day;if(push||Date.now()-publicWroteAt>=25*60e3){if(push)publishedDay=day;publicWroteAt=Date.now();await paperLive.publishPublic({push});}}catch(e){console.log(`[KIS 공개] 실패: ${e.message}`);}};setInterval(autoTick,10*60e3).unref();setTimeout(autoTick,30e3).unref();console.log('[KIS] 자동 실행 켜짐(10분마다 확인 · 주 첫 점검일/급함/계획 변경/첫 운용에만 전송 · 급함 외는 지난 종가로 판단)');}console.log(`[KIS] 모의계좌 ${keyFiles.kis.accountMasked} 실행 엔진 준비 (장부: ${ledgerDir()})`);}}catch(e){console.log(`[KIS] 모의계좌 엔진을 만들지 못했습니다: ${e.message}`);}
// 실계좌 읽기 전용 기록(2026-11-12 결정 22): KIS_REAL_READONLY=1 이면 같은 키 파일의 실전 이름표로 '조회만' 한다. 넘기는 리더(lib/kis-reader.js)에는 주문 함수가 없고 GET 이 아닌 요청은 던지므로 이 경로에서 주문이 나갈 수 없다.
// 실전 키는 process.env 에 올리지 않고(엔진의 env 는 모의 한 벌만), 장부는 kis-prod-*.json 으로 모의 장부와 분리한다. 공개 스냅샷은 쓰지 않는다(개인 자료) — 위 publishPublic 은 모의계좌 status 만 받는다. 로그에는 값·계좌번호·경로·증권사 문구를 남기지 않는다.
// 결정 26: 위성 종목 공시 감시(10분마다). 주의 = 추가 매수 정지, 긴급 = 계획 비중 절반 → 다음 열린 장의 자동 재조정이 줄인다. 이 블록은 주문을 만들지 않는다.
if(paperLive){const watchSymbols=()=>{try{const d=paperLive.planDoc?.()||JSON.parse(readFileSync(join(root,'data/paper-plan.json'),'utf8'));return Object.entries(d.weights||{}).filter(([,w])=>w.role==='satellite').map(([k,w])=>({symbol:k,name:w.name,market:/^\d{6}$/.test(k)?'KR':'US'}));}catch{return [];}};
  // 분석 카드 동기화(결정 45): 하루 1번 클라우드 루틴이 저장소(main)에 쓰는 하락 매수 검증 카드·오늘 볼 것·분기 기준일을 PC 서버가 1시간마다 받아 온다(이 사본은 git 체크아웃이 아님). JSON 으로 풀리는 파일만 쓰고, 그 밖의 파일·계획·키에는 손대지 않는다. ANALYST_SYNC=0 이면 끔.
  if(process.env.ANALYST_SYNC!=='0'){const ANALYST_FILES=['data/dip-cards.json','data/analyst-worklist.json','data/analyst-state.json','data/ipo-events.json'],RAW='https://raw.githubusercontent.com/isHaneum/TeamQuant/main/';
    const norm=t=>t.split('\r\n').join('\n');const syncAnalystFiles=async()=>{for(const f of ANALYST_FILES){try{const r=await fetch(RAW+f+'?t='+Date.now(),{signal:AbortSignal.timeout(10000)});if(!r.ok)continue;const text=await r.text();JSON.parse(text);const p=join(root,f);let cur='';try{cur=readFileSync(p,'utf8');}catch{}if(norm(cur)!==norm(text)){writeFileSync(p,text);console.log('[분석 카드] 저장소에서 갱신:',f);}}catch{}}};
    setTimeout(syncAnalystFiles,20e3);setInterval(syncAnalystFiles,60*60e3);}
  const issueWatch=createIssueWatch({engine:paperLive,symbols:watchSymbols,fetchKR:(code,o)=>fetchDisclosures(code,o),fetchUS:(sym,o)=>{const cik=SEC_CIK[sym];if(!cik)throw new Error('no cik');return fetchSecFilings(cik,o);},
    priceDrop:async s=>{const last2=async sym=>{const c=((await fetchHeldMarketSeries(sym,'1mo')).candles||[]).filter(x=>x.close>0);return c.length>=2?{date:c.at(-1).date,r:(c.at(-1).close/c.at(-2).close-1)*100}:null;};const a=await last2(s.symbol),b=await last2(s.market==='US'?'SPY':'069500');return a&&b&&a.date===b.date?{date:a.date,dropPp:a.r-b.r}:null;},
    news:async s=>{const key=String(s.name||'').replace(/\s*\(.*\)\s*$/,'').trim();if(!key)return [];const r=await fetchNews(key,'date');return (r?.items||r||[]).slice(0,20).map(n=>({title:String(n.title||''),date:String(n.publishedAt||n.pubDate||n.date||'').slice(0,10)||new Date().toISOString().slice(0,10),link:n.link||n.originallink||null}));}});
  const issueTick=async()=>{try{const r=await issueWatch.scan();if(r.events.length)console.log(`[이슈 대응] ${new Date().toISOString()} ${r.events.map(e=>`${e.symbol} ${e.level}(${e.reason})`).join(' · ')}`);else if(r.failed)console.log(`[이슈 대응] 조회 실패 ${r.failed}/${r.checked+r.failed}종목`);}catch(e){console.log(`[이슈 대응] 실패 (${e.code||'error'})`);}};
  setInterval(issueTick,10*60e3).unref();setTimeout(issueTick,60e3).unref();paperLive.issueScan=()=>issueWatch.scan();console.log('[이슈 대응] 위성 종목 공시 감시 켜짐(10분마다 · DART · SEC 8-K)');}
// 결정 24: REAL_RECORD_SOURCE=toss 면 실제 돈이 있는 토스 종합계좌를 같은 방식(읽기 전용 · 하루 한 점 · 해시 체인 · 공개 안 함)으로 기록한다. 토스 리더는 화면용(onSnapshot 보유 기록)과 따로 만든다.
function startRealTick(label){const realTick=async()=>{try{const s=await realRecord.status();if(s.error)console.log(`[실계좌] 평가 보류 (조회 실패)`);}catch(e){console.log(`[실계좌] 기록 실패 (${e.code||'error'})`);}};setInterval(realTick,25*60e3).unref();setTimeout(realTick,45e3).unref();console.log(`[실계좌] ${label} 읽기 전용 기록 준비 (주문 기능 없음 · 25분마다 평가 · 공개 안 함)`);}
let realRecord=null;if(!consentLog.valid('C9')&&(process.env.REAL_RECORD_SOURCE==='toss'||process.env.KIS_REAL_READONLY==='1'))console.log('[실계좌] 조회 동의(C9)가 없어 자동 기록을 켜지 않습니다 — node scripts/consent.mjs review 뒤 서버를 다시 시작');else try{const ro=process.env.REAL_RECORD_SOURCE==='toss'?{configured:false}:kisReadOnlySettings(process.env,{vault});if(process.env.REAL_RECORD_SOURCE==='toss'){realRecord=createRealRecord({reader:createTossRecordReader({read:createTossReader()}),store:createLedgerStore(ledgerDir(),{prefix:'real',vault}),readMarket:fetchHeldMarketSeries});startRealTick('토스 종합계좌');}else if(ro.configured){realRecord=createRealRecord({reader:createKisReader({settings:ro,tokenFile:join(ledgerDir(),'kis-prod-token.json'),vault}),store:createLedgerStore(ledgerDir(),{prefix:'kis-prod',vault}),readMarket:fetchHeldMarketSeries});
  const realTick=async()=>{try{const s=await realRecord.status();if(s.error)console.log(`[KIS 실계좌] 평가 보류 (조회 실패)`);}catch(e){console.log(`[KIS 실계좌] 기록 실패 (${e.code||'error'})`);}};setInterval(realTick,25*60e3).unref();setTimeout(realTick,45e3).unref();
  console.log(`[KIS 실계좌] ${ro.accountMasked} 읽기 전용 기록 준비 (주문 기능 없음 · 25분마다 평가 · 공개 안 함)`);}else if(process.env.KIS_REAL_READONLY==='1')console.log(`[KIS 실계좌] ${ro.reason}`);}catch(e){console.log(`[KIS 실계좌] 준비 실패 (${e.code||'error'})`);}
const bridge=createLocalBridge({port,paperLive,realRecord:realRecord&&{...realRecord,status:memoAsync(()=>realRecord.status(),{ttlMs:90e3,keep:v=>!!v&&!v.error})},devices:createDeviceStore({publicRoots:[root,join(root,'..')]}),readHoldings:memoAsync(()=>fetchTossHoldings(),{ttlMs:60e3,keep:v=>!!v&&!v.error}),/* 결정 76: 화면 카드 둘이 같은 순간 부르는 실계좌·보유 조회는 한 번만 · 90초/60초 기억 */readOrders:input=>fetchTossHoldings.orders(input),readMarket:fetchHeldMarketSeries,readNews:fetchNews,readStatus:()=>localStatus(),performance:performanceStore,investments,cash:cashStore,readHistory:async()=>{const r=await historyStore.list({limit:1000});return {...r,records:r.records.map(x=>({id:x.id,accountId:x.accountId,observedAt:x.observedAt,status:x.status,errorCode:x.errorCode,data:x.data?{totals:x.data.totals,fx:x.data.fx,cashKnown:false}:null}))};}});
http.createServer(async (request, response) => {
  try {
    if (!HOSTS.has(String(request.headers.host || ''))) { response.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' }); return response.end('{"error":"허용되지 않은 호스트입니다."}'); }
    const url = new URL(request.url, `http://${request.headers.host}`);
    if(url.pathname.startsWith('/api/bridge/')){
      let size=0,raw='',body={};
      for await(const chunk of request){size+=chunk.length;if(size>(url.pathname==='/api/bridge/performance-import'?4_000_000:url.pathname.startsWith('/api/bridge/investment-')?65536:4096)){response.writeHead(413);return response.end();}raw+=chunk;}
      try{if(raw)body=JSON.parse(raw);}catch{response.writeHead(400);return response.end();}
      const result=await bridge.handle(request,url.pathname.split('/').at(-1),body);
      response.writeHead(result.status,result.headers);return response.end(result.body?JSON.stringify(result.body):'');
    }
    if(url.pathname==='/api/toss-account'){
      response.setHeader('Content-Type','application/json; charset=utf-8');response.setHeader('Cache-Control','private, no-store');
      if(!allowLocalToss(request,port)){response.writeHead(403);return response.end(JSON.stringify({error:'본인 PC의 TeamQuant 화면에서만 조회할 수 있습니다.'}));}
      try{const data=await fetchTossHoldings();return response.end(JSON.stringify(data));}catch(error){response.writeHead(error.status||502);return response.end(JSON.stringify({error:error.message,code:error.code||'upstream_failed'}));}
    }
    if (url.pathname === '/api/account-connect') {
      response.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      return response.end(JSON.stringify(privateAccountStatus()));
    }
    if (url.pathname === '/api/stocks') {
      if(request.method!=='GET'){response.writeHead(405);return response.end();}
      const data=await searchStocks(url.searchParams.get('q'),url.searchParams.get('code'));
      response.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});return response.end(JSON.stringify(data));
    }
    if (url.pathname === '/api/dart') {
      if (request.method !== 'GET') { response.writeHead(405, {'Allow':'GET'}); return response.end(); }
      try { const data = await fetchCompanyBrief(url.searchParams.get('code') || ''); response.writeHead(200, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'}); return response.end(JSON.stringify(data)); }
      catch (error) { response.writeHead(error.status || 502, {'Content-Type':'application/json; charset=utf-8'}); return response.end(JSON.stringify({error:safeError(error)})); }
    }
    if (url.pathname === '/api/fundamentals') {
      if (request.method !== 'GET') { response.writeHead(405, {'Allow':'GET'}); return response.end(); }
      try { const data = await fetchFundamentals(url.searchParams.get('symbol') || ''); response.writeHead(200, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'private, max-age=600'}); return response.end(JSON.stringify(data)); }
      catch (error) { response.writeHead(error.status || 502, {'Content-Type':'application/json; charset=utf-8'}); return response.end(JSON.stringify({error:safeError(error)})); }
    }
    if (url.pathname === '/api/quote') {
      if (request.method !== 'GET') { response.writeHead(405, {'Allow':'GET'}); return response.end(); }
      try { const q = url.searchParams.get('symbols') ? await fetchQuotes(parseSymbolList(url.searchParams.get('symbols'))) : await fetchQuote(url.searchParams.get('symbol') || ''); response.writeHead(200, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'}); return response.end(JSON.stringify(q)); }
      catch (error) { response.writeHead(error.status || 502, {'Content-Type':'application/json; charset=utf-8'}); return response.end(JSON.stringify({error:safeError(error)})); }
    }
    if (url.pathname === '/api/market-overview') {
      if (request.method !== 'GET') { response.writeHead(405, {'Allow':'GET'}); return response.end(); }
      try { const ind = url.searchParams.get('industry'); const v = ind ? await fetchIndustryStocks(ind) : await fetchMarketOverview({ market: String(url.searchParams.get('market') || 'KOSPI').toUpperCase(), part: url.searchParams.get('part') || null }); response.writeHead(200, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'}); return response.end(JSON.stringify(v)); }
      catch (error) { response.writeHead(error.status || 502, {'Content-Type':'application/json; charset=utf-8'}); return response.end(JSON.stringify({error:safeError(error)})); }
    }
    if (url.pathname === '/api/issues') {
      if (request.method !== 'GET') { response.writeHead(405, {'Allow':'GET'}); return response.end(); }
      try { const { data } = await readIssueFeed(url.searchParams, { localDir: join(root, '.issue-data') }); response.writeHead(200, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store'}); return response.end(JSON.stringify(data === null ? { available: false } : { available: true, ...(Array.isArray(data) ? { items: data } : data) })); }
      catch (error) { response.writeHead(error.status || 502, {'Content-Type':'application/json; charset=utf-8'}); return response.end(JSON.stringify({error:safeError(error)})); }
    }
    if (url.pathname === '/api/news') {
      if (request.method !== 'GET') { response.writeHead(405, {'Allow':'GET'}); return response.end(); }
      const data = await fetchNews(url.searchParams.get('query'), url.searchParams.get('sort') || 'date');
      response.writeHead(200, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'private, no-store'});
      return response.end(JSON.stringify(data));
    }
    if (url.pathname === '/api/ml') {
      const report=await readFile(join(root,'data','ml-report.json'));
      response.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      return response.end(report);
    }
    if (url.pathname === '/api/research') {
      if(!['GET','POST'].includes(request.method)){response.writeHead(405);return response.end();}
      if(request.method==='POST') {
        const allowedOrigin=`http://127.0.0.1:${port}`;
        if(request.headers.origin!==allowedOrigin || request.headers['x-teamquant-action']!=='refresh'){
          response.writeHead(403);return response.end(JSON.stringify({error:'허용되지 않은 요청'}));
        }
      }
      response.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
      return response.end(JSON.stringify(request.method==='GET'?getResearchStatus():startResearchRefresh()));
    }
    if (url.pathname === "/api/market") {
      const data = await fetchMarketSeries(url.searchParams.get("symbol") || "005930.KS", url.searchParams.get("range") || "1y");
      response.writeHead(200, { "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store" });
      return response.end(JSON.stringify(data));
    }
    if (url.pathname === "/api/kis-account") {
      const result = await readPrivateAccount(request,{readAccount:fetchKisAccount});
      const data=result.body;
      response.writeHead(result.status, { "Content-Type":"application/json; charset=utf-8", "Cache-Control":"private, no-store" });
      return response.end(JSON.stringify(data));
    }
    const requested = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
    // Only public application assets. Never expose .env, model files or SQLite journals.
    if(!/^(?:downloads\/TeamQuant-PC\.zip|index\.html|styles\.css|tokens\.css|typography\.css|overview\.css|overview-ui\.js|planner-ui\.js|planner\.css|investor-ui\.js|connected-workspace-ui\.js|workspace-ui\.js|workspace\.css|account-ui\.js|toss-ui\.js|bridge-client\.js|asset-hub-ui\.js|performance-ui\.js|performance-view-ui\.js|orders-ui\.js|help-ui\.js|consent-ui\.js|compact-ui\.js|compact\.css|app\.js|ml-ui\.js|news-ui\.js|journey-ui\.js|flow-ui\.js|brief-ui\.js|brief\.css|lab-ui\.js|lab\.css|portfolio-ui\.js|tooltip-ui\.js|demo-ui\.js|issues-ui\.js|issues\.css|response-ui\.js|core-ui\.js|core\.css|paper\.css|home-top-ui\.js|home-holdings-ui\.js|tutorial-ui\.js|tutorial\.css|dca-guide-ui\.js|paper-ui\.js|virtual-ui\.js|paper-account-ui\.js|sector-ui\.js|market-ui\.js|market\.css|stock-search-ui\.js|company-ui\.js|growth-ui\.js|lib\/(?:client-data|company-lab|core-rules|core-risk|report-card|paper-trading|virtual-account|paper-public|strategy-review|sectors|rule-presets|situation|situation-strategies|issue-bot|risk-models|shock-analogs|market-response|strategy-lab|stock-score|move-explain|portfolio-advice|backtest|oos-validation|market-brief|asset-timeline|trade-review|market-reasons|trading-habits|dca-advisor|natural-language|instruments|comparison|portfolio|briefing|asset-workspace|performance-view|product-catalog|performance-import|performance-math|performance-benchmark|last-observation|investor-tools|candlestick-view|account-view|trusted-device|holdings-overview|goal-engine|allocation-planner|dca-guide|index-compare|compare-chart|upcoming-events|holdings-view|tour-state)\.js|data\/(?:dip-cards|ipo-events|analyst-worklist|analyst-state|ml-report|stock-names|situation-stats|shock-study|risk-model-report|core-validation|strategy-evidence|company-history|growth-study|growth-outlook|growth-ledger|growth-universe|growth-strategy|paper-rehearsal|sectors|paper-plan|paper-live-public|sizing-study|structure-cards|dca-guide|market-why|upcoming-events)\.json)$/.test(requested)){
      response.writeHead(404);return response.end();
    }
    const safePath = normalize(requested).replace(/^(\.\.[/\\])+/, "");
    const filePath = join(root, safePath);
    const content = await readFile(filePath);
    response.writeHead(200, { "Content-Type": types[extname(filePath)] || "application/octet-stream", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; font-src 'self' https://cdn.jsdelivr.net data:; img-src 'self' data: blob: https:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'" });
    response.end(content);
  } catch (error) {
    const status = error.status || (error.code === "ENOENT" ? 404 : 400);
    response.writeHead(status, { "Content-Type":"application/json; charset=utf-8" });
    response.end(JSON.stringify({ error: safeError(error) }));
  }
}).listen(port, "127.0.0.1", () => console.log(`Team Quant simulator: http://127.0.0.1:${port}`));
