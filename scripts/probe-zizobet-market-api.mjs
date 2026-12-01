import fs from 'node:fs/promises';
import zlib from 'node:zlib';
const CACHE='https://wss-eu-uk1.ws-amazon.com/api/cache/get?key=';
const META='https://analytics-sp.googleserv.tech/api/';
function decode(value){
 for(let n=0;n<6;n++){
  if(typeof value!=='string')return value;
  if(value.startsWith('H4sI'))value=zlib.gunzipSync(Buffer.from(value,'base64'),{maxOutputLength:32000000}).toString();
  else if(!/^[\\s]*[\\[{"ntf\\d-]/.test(value))value=Buffer.from(value,'base64').toString();
  try{value=JSON.parse(value);}catch{const decoded=Buffer.from(value,'base64').toString();if(decoded===value)throw Error('Unknown public cache encoding');value=decoded;}
 }
 throw Error('Public cache nesting exceeded');
}
async function get(url){
 const response=await fetch(url,{signal:AbortSignal.timeout(15000),headers:{accept:'application/json',origin:'https://zizobet.com'}});
 if(response.status===204)return null;
 if(!response.ok)throw Error('Zizobet HTTP '+response.status);
 return decode(await response.text());
}
import {isExcludedOfferMarket,isRetiredPlayerOfferMarket} from '../server/market-policy.mjs';
import {isFootballMarketName,marketFamily,marketCategories} from '../server/market-catalog.mjs';

const report={generatedAt:new Date().toISOString(),provider:'ZIZOBET',sportId:1,readOnly:true,requests:[],errors:[]};
const mapLimit=async(items,limit,fn)=>{
 const out=new Array(items.length);let next=0;
 await Promise.all(Array.from({length:Math.min(items.length,limit)},async()=>{
  while(true){const i=next++;if(i>=items.length)return;out[i]=await fn(items[i],i);}
 }));
 return out;
};
async function take(label,url){
 try{
  const data=await get(url);
  report.requests.push({label,url,status:'ok'});
  return data;
 }catch(error){
  report.requests.push({label,url,status:'failed',error:String(error?.message??error)});
  report.errors.push(label+': '+String(error?.message??error));
  return null;
 }
}
const [liveMeta,preMeta,liveHeader,preHeader]=await Promise.all([
 take('live-market-dictionary',META+'sport/getlivemarkets/en'),
 take('football-prematch-market-dictionary',META+'prematch/getprematchmarketsbysport/en/,1,'),
 take('live-football-header',CACHE+'live/headerformobilenew/en'),
 take('prematch-football-header',META+'sport/getheader/en')
]);
const liveDefs=new Map((liveMeta?.MarketNames??[]).map(m=>[String(m.it),m.nm]));
let preSource=Array.isArray(preMeta)?preMeta[0]:preMeta?.['1'];
const preDefs=preSource&&typeof preSource==='object'?Object.entries(preSource):[];
const preDefMap=new Map(preDefs.map(([id,def])=>[String(id),def]));
const livePosMap=new Map((liveMeta?.PositionNames??[]).map(p=>[String(p.it),p.nm]));
const seen=new Map();
const add=(scope,q,defs={})=>{
 const id=Number(q?.mid??q?.marketId??q?.market_id??q?.ID??q?.id);
 if(!Number.isSafeInteger(id)||id<=0)return;
 const def=defs.get?.(String(id))??defs[id]??{};
 const nested=q?.market&&typeof q.market==='object'?q.market:{};
 const name=String(q?.nativeMarketName??q?.native_market_name??q?.marketName??q?.market_name??q?.marketTitle??q?.market_title??q?.mn??nested.Name??nested.name??nested.nm??def?.Name??def?.name??def?.nm??liveDefs.get(String(id))??'').trim();
 if(!name)return;
 const key=scope+':'+id;
 let item=seen.get(key);
 if(!item){item={scope,id,name,appearances:0,examples:[],family:null,categories:[],excluded:false,exclusionReason:null};seen.set(key,item);}
 item.appearances++;
 const posId=q?.pos??q?.positionId??q?.position_id??q?.pid;
 const outcomeDef=def?.pos?.find?.(p=>Number(p.id)===Number(posId));
 const outcome=String(q?.outcomeName??q?.outcome_name??q?.selectionName??q?.selection_name??q?.n??q?.nm??q?.name??outcomeDef?.nm??(scope==='LIVE'?livePosMap.get(String(posId)):'')??'').trim();
 const line=String(q?.line??q?.h??q?.total??'').trim();
 const example={outcome,line,rawKeys:Object.keys(q??{}).slice(0,35)};
 if(item.examples.length<4&&!item.examples.some(x=>x.outcome===example.outcome&&x.line===example.line))item.examples.push(example);
 const fake={providerId:'ZIZOBET',nativeMarketId:String(id),native_market_id:String(id),market_name:name,native_market_name:name,line,market_key:'zizobet:'+scope.toLowerCase()+':'+id};
 item.family??=marketFamily({name})?.name??null;
 item.categories=marketCategories(name);
 item.excluded=isExcludedOfferMarket(fake)||isRetiredPlayerOfferMarket(fake)||!isFootballMarketName(name);
 item.exclusionReason=item.excluded?'market-policy exclusion':'allowed by name policy';
};
const liveGames=Array.isArray(liveHeader?.Games)?liveHeader.Games:[];
const liveFootballGames=liveGames.filter(game=>Number(game?.Sport)===1);
let liveFootball=liveFootballGames.length;
for(const game of liveFootballGames)for(const q of game?.hprs??[])add('LIVE',q,new Map());
// The header only carries the compact board subset. Pull the actual full-game
// quote grid for each sampled football fixture, matching Kokosa's LIVE feed.
const liveFullDetails=await mapLimit(liveFootballGames.slice(0,60),5,async game=>{
 const id=Number(game?.ID??game?.GameID??game?.id);
 if(!Number.isSafeInteger(id)||id<=0)return {id:null,status:'missing-id'};
 const detail=await take('live-full-'+id,CACHE+'live/gamenew/'+id);
 if(!detail)return {id,status:'failed'};
 if(Number(detail?.Match?.GameID)!==id)return {id,status:'identity-mismatch'};
 for(const market of detail.mk??[]){
  const marketId=Number(market.ID??market.id);
  const name=String(market.Name??market.name??market.nm??'').trim();
  if(Number.isSafeInteger(marketId)&&marketId>0&&name)liveDefs.set(String(marketId),name);
 }
 let quotes=0;
 for(const q of detail.gmk??[]){add('LIVE_FULL',q,new Map());quotes++;}
 return {id,status:'ok',quoteRows:quotes,markets:[...new Set((detail.gmk??[]).map(q=>Number(q.mid??q.marketId??q.market_id)).filter(Number.isSafeInteger))].length};
});
const prematchSport=preHeader?.EN?.Sports?.['1'];
const prematchGames=[];
for(const region of Object.values(prematchSport?.Regions??{}))
 for(const champ of Object.values(region?.Champs??{}))
  for(const game of Object.values(champ?.GameSmallItems??{}))
   if(Number(game?.ID)>0)prematchGames.push(game);
const prematchBatches=[];
const prematchBatchSize=20;
for(let i=0;i<prematchGames.length;i+=prematchBatchSize){
 const batch=prematchGames.slice(i,i+prematchBatchSize);
 const ids=batch.map(g=>Number(g.ID));
 try{
  const response=await get(META+'prematch/getprematchgameall/en/319/?games=,'+ids.join(','));
  const decoded=decode(response?.game);
  if(!Array.isArray(decoded)){prematchBatches.push({ids,status:'unexpected-payload'});continue;}
  prematchBatches.push({ids,status:'ok',games:decoded.length});
  for(const game of decoded)for(const [mid,rows] of Object.entries(game?.ev??{}))
   for(const [outcomeId,q] of Object.entries(rows??{}))add('PREMATCH',{...q,id:outcomeId,mid},preDefMap);
 }catch(error){prematchBatches.push({ids,status:'failed',error:String(error?.message??error)});}
}
// Also request full PREMATCH detail for a representative fixture sample.
// getprematchgameall is intentionally the compact board feed; getprematchgamefull
// is the full odds tree shown when a user opens the match.
const prematchFullDetails=await mapLimit(prematchGames.slice(0,60),4,async fixture=>{
 const fixtureId=Number(fixture.ID);
 try{
  const response=await take('prematch-full-'+fixtureId,META+'prematch/getprematchgamefull/319/'+fixtureId);
  if(!response)return {fixtureId,status:'failed'};
  const game=decode(response?.game);
  if(Number(game?.id)!==fixtureId)throw Error('Zizobet PREMATCH full-game identity mismatch');
  const disabled=new Set((Array.isArray(response.disableMarkets)?response.disableMarkets:[]).map(Number));
  const marketIds=Object.keys(game?.ev??{});let quoteRows=0;
  for(const [mid,outcomes] of Object.entries(game?.ev??{})){
   if(disabled.has(Number(mid)))continue;
   for(const [outcomeId,q] of Object.entries(outcomes??{})){
    add('PREMATCH_FULL',{...q,id:outcomeId,mid},preDefMap);quoteRows++;
   }
  }
  return {fixtureId,status:'ok',marketIds:marketIds.map(Number).filter(id=>!disabled.has(id)&&Number.isFinite(id)),quoteRows,disabledMarkets:disabled.size};
 }catch(error){return {fixtureId,status:'failed',error:String(error?.message??error)};}
});
const prematchFullDetails=[];
for(const fixture of prematchGames.slice(0,60)){
 const fixtureId=Number(fixture.ID);
 try{
  const response=await get(META+'prematch/getprematchgamefull/319/'+fixtureId);
  const game=decode(response?.game);
  const marketIds=Object.keys(game?.ev??{});
  let rows=0;
  for(const [mid,outcomes] of Object.entries(game?.ev??{}))
   for(const [outcomeId,q] of Object.entries(outcomes??{})){
    add('PREMATCH_FULL',{...q,id:outcomeId,mid},preDefMap);rows++;
   }
  prematchFullDetails.push({fixtureId,status:'ok',marketIds:marketIds.map(Number).filter(Number.isFinite),quoteRows:rows});
 }catch(error){prematchFullDetails.push({fixtureId,status:'failed',error:String(error?.message??error)});}
}
for(const [id,def] of preDefs){
 const marketId=Number(id);if(!Number.isSafeInteger(marketId)||marketId<=0)continue;
 const name=String(def?.Name??def?.name??def?.nm??'').trim();if(!name)continue;
 const key='PREMATCH_DICTIONARY:'+marketId;
 if(!seen.has(key)){
  const fake={providerId:'ZIZOBET',nativeMarketId:String(marketId),native_market_id:String(marketId),market_name:name,native_market_name:name,market_key:'zizobet:prematch:'+marketId};
  seen.set(key,{scope:'PREMATCH_DICTIONARY',id:marketId,name,appearances:0,examples:[],family:marketFamily({name})?.name??null,categories:marketCategories(name),excluded:isExcludedOfferMarket(fake)||isRetiredPlayerOfferMarket(fake)||!isFootballMarketName(name),exclusionReason:'classification only; full prematch dictionary entry'});
 }
}
report.headerCounts={liveGames:liveGames.length,liveFootballGames:liveFootball,prematchFootballGames:prematchGames.length,prematchQueried:prematchGames.length,prematchBatches,prematchFullDetails};
report.rawSamples={livePositionNames:livePosMap.size};
report.liveMarketDictionary=(liveMeta?.MarketNames??[]).map(m=>({id:Number(m.it),name:m.nm})).filter(m=>m.id>0);
report.prematchMarketDictionary=preDefs.map(([id,def])=>({id:Number(id),name:def?.Name??def?.name??def?.nm??'',positions:(def?.pos??[]).slice(0,40)})).filter(m=>m.id>0);
report.markets=[...seen.values()].sort((a,b)=>a.scope.localeCompare(b.scope)||a.id-b.id);
report.summary={
 liveDictionary:report.liveMarketDictionary.length,
 prematchDictionary:report.prematchMarketDictionary.length,
 liveQuotedFootball:[...seen.values()].filter(x=>x.scope==='LIVE').length,
 liveFullQuotedFootball:[...seen.values()].filter(x=>x.scope==='LIVE_FULL').length,
 prematchQuotedSample:[...seen.values()].filter(x=>x.scope==='PREMATCH').length,
 prematchFullQuotedSample:[...seen.values()].filter(x=>x.scope==='PREMATCH_FULL').length,
 prematchFullMarkets:[...seen.values()].filter(x=>x.scope==='PREMATCH_FULL').length,\n fullPrematchQuotes:[...seen.values()].filter(x=>x.scope==='PREMATCH_FULL').reduce((sum,x)=>sum+x.appearances,0),\n policyAllowed:report.markets.filter(x=>!x.excluded).length,
 policyExcluded:report.markets.filter(x=>x.excluded).length,
 noName:report.errors.length>0
};
await fs.writeFile('zizobet-market-probe.json',JSON.stringify(report,null,2));
console.log(JSON.stringify({summary:report.summary,headerCounts:report.headerCounts,requests:report.requests,errors:report.errors}));
