/** Real match-detail navigation and error recovery, with isolated localhost APIs. */
import assert from 'node:assert/strict';
import http from 'node:http';
import {fileURLToPath} from 'node:url';
import express from 'express';
import puppeteer from 'puppeteer';
import {build} from 'esbuild';
import {Server} from 'socket.io';

const root=fileURLToPath(new URL('../web',import.meta.url)),errors=[],writes=[],held=new Map(),modes=new Map(),fullReads=new Map();
const fixture=id=>{
 const at=new Date().toISOString(),marketId=`${id}|result|`;
 return {id,tournamentId:1,homeTeam:'Home '+id,awayTeam:'Away '+id,status:'LIVE',startTime:new Date(Date.now()-600000).toISOString(),
  homeScore:0,awayScore:0,scoreAt:at,clockAt:at,phaseAt:at,snapshotAt:at,updatedAt:at,currentMinute:10,currentSecond:30,period:'1H',isSuspended:false,
  tournament:{id:1,name:'Test League',category:{id:'england',name:'England',sport:{id:18,name:'Football'}}},
  marketCategories:{Popular:1},markets:[{id:marketId,matchId:id,name:'Full Time Result',marketType:'1X2',status:'ACTIVE',sortOrder:1,
   outcomes:['1','X','2'].map(code=>({id:marketId+'|'+code,marketId,name:code,code,odds:2,status:'ACTIVE',priceValidUntil:Date.now()+60000}))}]};
};
const source=`
import React from 'react';import{createRoot}from'react-dom/client';import{MemoryRouter,Routes,Route,useNavigate}from'react-router-dom';
import{LanguageProvider}from'./src/context/LanguageContext.tsx';import{AuthProvider}from'./src/context/AuthContext.tsx';
import{BetslipProvider}from'./src/context/BetslipContext.tsx';import{FavoritesProvider,useFavorites}from'./src/context/FavoritesContext.tsx';
import{LiveFeedProvider}from'./src/api/liveFeed.tsx';import MatchDetail from'./src/components/Sports/MatchDetail.tsx';
function View(){const navigate=useNavigate();window.navigateTo=id=>navigate('/match/'+id);window.favorites=useFavorites();return <Routes><Route path="/match/:id" element={<MatchDetail/>}/></Routes>}
createRoot(document.getElementById('root')).render(<MemoryRouter initialEntries={['/match/101']}><LanguageProvider><AuthProvider><LiveFeedProvider><FavoritesProvider><BetslipProvider><View/></BetslipProvider></FavoritesProvider></LiveFeedProvider></AuthProvider></LanguageProvider></MemoryRouter>);
`;
let server,browser,io;
const waitForHeld=async id=>{
 const end=Date.now()+10000;
 while(!held.has(id)&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,20));
 assert.ok(held.has(id),'delayed request for '+id+' reached the fixture');return held.get(id);
};
try{
 const bundle=await build({stdin:{contents:source,loader:'tsx',resolveDir:root},outfile:'match-detail-fixture.js',bundle:true,write:false,format:'esm',platform:'browser',target:'es2020',jsx:'automatic',
  define:{'process.env.NODE_ENV':'"development"','import.meta.env':JSON.stringify({BASE_URL:'/app/',VITE_MARKET_DIAGNOSTIC_ALL:'0'})},logLevel:'silent'});
 const app=express();
 app.use('/app/api',(request,response,next)=>{
  if(request.method!=='GET'){writes.push(request.originalUrl);return response.sendStatus(405);}next();
 });
 app.get('/app/api/auth/me',(_q,r)=>r.json({id:'detail-test',username:'Preview',role:'PLAYER',status:'ACTIVE',balance:1000}));
 app.get('/app/api/market-policy',(_q,r)=>r.json({markets:[],categories:[]}));
 app.get('/app/api/matches/:id',(request,response)=>{
  const id=request.params.id,mode=modes.get(id);
  if(mode==='finished'){
   const match=fixture(id);
   match.status='ENDED';match.period='FT';match.homeScore=4;match.awayScore=0;
   match.corners={home:9,away:4};match.yellowCards={home:2,away:1};match.redCards={home:0,away:1};
   match.shotsOnTarget={home:8,away:3};match.fouls={home:9,away:8};
   match.events=[
    {id:'goal-12',matchId:id,type:'goal',team:'home',minute:12,minuteLabel:'12',player:'Malen, Donyell',text:'Goal'},
    {id:'corner-43',matchId:id,type:'corner',team:'away',minute:43,minuteLabel:'43',text:'Corner'},
    {id:'yellow-94',matchId:id,type:'yellow_card',team:'home',minute:94,minuteLabel:'90+4',player:'Yellow recipient',text:'Yellow card'},
    {id:'red-95',matchId:id,type:'red_card',team:'away',minute:95,minuteLabel:'90+5',player:'Red recipient',text:'Red card'},
   ];
   return response.json(match);
  }
  if(mode==='hold'){held.set(id,response);return;}
  if(mode==='missing')return response.status(404).json({message:'match not found'});
  if(mode==='error')return response.status(503).json({message:'temporarily unavailable'});
  if(mode==='native-decided'){
   const match=fixture(id);match.homeScore=2;match.awayScore=0;
   const marketId=`${id}|zz1001@e30|1.5`;
   match.markets.push({id:marketId,matchId:id,name:'Total Goals',extId:'zz1001@e30',
    line:'1.5',marketType:'OVER_UNDER',status:'ACTIVE',sortOrder:2,
    outcomes:['Over','Under'].map(code=>({id:marketId+'|'+code,marketId,name:code,code,
     odds:1.95,status:'ACTIVE',priceValidUntil:Date.now()+60000}))});
   return response.json(match);
  }
  if(mode==='native-template'){
   const match=fixture(id),marketId=`${id}|zz999@e30|0.5`;
   match.markets.push({id:marketId,matchId:id,name:'Total [total] Goals',extId:'zz999@e30',
    line:'0.5',marketType:'OVER_UNDER',status:'ACTIVE',sortOrder:2,
    outcomes:['Over','Under'].map(code=>({id:marketId+'|'+code,marketId,name:code,code,
     odds:1.95,status:'ACTIVE',priceValidUntil:Date.now()+60000}))});
   const genericId=`${id}|zz1000@e30|`;
   match.markets.push({id:genericId,matchId:id,name:'Match Result',extId:'zz1000@e30',
    marketType:'1X2',status:'ACTIVE',sortOrder:3,
    outcomes:['1','X','2'].map(code=>({id:genericId+'|'+code,marketId:genericId,name:code,code,
     odds:2,status:'ACTIVE',priceValidUntil:Date.now()+60000}))});
   return response.json(match);
  }
  if(mode==='expand-prematch'||mode==='expand-live'){
   const count=(fullReads.get(id)??0)+1;fullReads.set(id,count);
   const match=fixture(id);
   match.status=mode==='expand-prematch'?'PREMATCH':'LIVE';
   match.fullMarketsReady=count>=3;
   if(match.fullMarketsReady){
    const marketId=`${id}|corners|`;
    match.markets.push({
     id:marketId,matchId:id,name:'Total Corners',marketType:'OTHER',
     status:'ACTIVE',sortOrder:2,
     outcomes:['Over','Under'].map(code=>({
      id:marketId+'|'+code,marketId,name:code,code,odds:2.1,status:'ACTIVE',
      priceValidUntil:Date.now()+60000
     }))
    });
   }
   return response.json(match);
  }
  response.json(fixture(mode==='mismatch'?'101':id));
 });
 app.get('/fixture.js',(_q,r)=>r.type('js').send(bundle.outputFiles.find(file=>file.path.endsWith('.js')).text));
 app.get('/fixture.css',(_q,r)=>r.type('css').send(bundle.outputFiles.find(file=>file.path.endsWith('.css'))?.text??''));
 app.use((_q,r)=>r.type('html').send('<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>'));
 server=http.createServer(app);io=new Server(server,{serveClient:false});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`;
 browser=await puppeteer.launch({headless:true,args:['--no-sandbox','--disable-setuid-sandbox']});const page=await browser.newPage();page.setDefaultTimeout(15000);
 page.on('pageerror',error=>errors.push(error.message));await page.setRequestInterception(true);
 page.on('request',request=>request.url().startsWith(origin)||request.url().startsWith('data:')?request.continue():request.abort());
 await page.evaluateOnNewDocument(()=>{
  // Keep the production 12-second timeout behavior, but shorten it only in
  // this isolated browser fixture so timeout retries complete quickly.
  const descriptor=Object.getOwnPropertyDescriptor(XMLHttpRequest.prototype,'timeout');
  if(descriptor?.get&&descriptor?.set){
   Object.defineProperty(XMLHttpRequest.prototype,'timeout',{
    configurable:true,enumerable:descriptor.enumerable,
    get(){return descriptor.get.call(this);},
    set(value){descriptor.set.call(this,Math.min(Number(value)||0,1500));}
   });
  }
  localStorage.setItem('lang','en');localStorage.setItem('token','isolated-detail-token');
  localStorage.setItem('app_favorite_matches','{"broken":true}');localStorage.setItem('app_alert_matches','null');
 });
 await page.goto(origin,{waitUntil:'domcontentloaded'});await page.waitForSelector('[data-outcome-id="101|result||1"]');
 await page.waitForFunction(()=>/10:(?:3[0-9]|4[0-9]|5[0-9])′/.test(document.body.textContent),
  {timeout:5000},'The open match scoreboard shows the provider-supplied seconds');
 assert.deepEqual(await page.evaluate(()=>[window.favorites.favorites,window.favorites.alerts]),[[],[]],'invalid saved preferences cannot crash the page');
 const navigate=async id=>page.evaluate(id=>window.navigateTo(id),id);
 const loaded=async id=>page.waitForSelector(`[data-outcome-id="${id}|result||1"]`);
 const absent=async id=>assert.equal(await page.$(`[data-outcome-id^="${id}|"]`),null,'previous match quotes are hidden');
 const retry=async()=>{await page.waitForSelector('[role="alert"] button');await page.click('[role="alert"] button');};

 modes.set('102','hold');await navigate('102');const pending=await waitForHeld('102');
 await page.waitForSelector('[role="status"]');await absent('101');assert.equal(await page.evaluate(()=>document.body.textContent.includes('Home 101')),false);
 pending.json(fixture('102'));await loaded('102');await absent('101');

 modes.set('103','hold');await navigate('103');const old=await waitForHeld('103');
 await navigate('104');await loaded('104');old.json(fixture('103'));await absent('103');
 assert.equal(await page.evaluate(()=>document.body.textContent.includes('Home 104')),true,'an old response cannot replace the new route');

 modes.set('105','missing');await navigate('105');await page.waitForSelector('[role="alert"]');await absent('104');
 assert.match(await page.$eval('[role="alert"]',element=>element.textContent),/no longer available/);
 modes.delete('105');await retry();await loaded('105');assert.equal(await page.$('[role="alert"]'),null);

 await page.setViewport({width:390,height:800,isMobile:true,hasTouch:true});
 modes.set('106','error');await navigate('106');await page.waitForSelector('[role="alert"]');await absent('105');
 assert.match(await page.$eval('[role="alert"]',element=>element.textContent),/Unable to load/);
 modes.delete('106');await retry();await loaded('106');

 modes.set('107','mismatch');await navigate('107');await page.waitForSelector('[role="alert"]');await absent('101');await absent('106');
 modes.delete('107');await retry();await loaded('107');
 modes.set('108','hold');await navigate('108');await waitForHeld('108');
 // The fixture caps Axios timeouts so both automatic retries run quickly.
 await page.waitForSelector('[role="alert"]',{timeout:20000});await absent('107');
 modes.delete('108');await retry();await loaded('108');
 modes.set('108','missing');await navigate('107');await loaded('107');await navigate('108');
 await page.waitForSelector('[role="alert"]');await absent('108');
 held.delete('108');modes.set('108','hold');await retry();const retryResponse=await waitForHeld('108');
 await absent('108');assert.ok(await page.$('[role="alert"]'),'a retry does not temporarily reopen unavailable quotes');
 modes.delete('108');retryResponse.json(fixture('108'));await loaded('108');

 // A second manual Retry must cancel a still-pending retry and issue an
 // independent request. The button is never a no-op while the server stalls.
 modes.set('109','error');await navigate('109');
 await page.waitForSelector('[role="alert"]');
 modes.set('109','hold');await retry();
 const firstRetry=await waitForHeld('109');
 await page.waitForFunction(()=>document.querySelector('[role="alert"]')?.textContent?.includes('Retrying...'));
 await retry();
 const end=Date.now()+5000;
 while(held.get('109')===firstRetry&&Date.now()<end)await new Promise(resolve=>setTimeout(resolve,20));
 assert.notEqual(held.get('109'),firstRetry,'manual Retry aborts previous HTTP and starts another request');
 modes.delete('109');held.get('109').json(fixture('109'));await loaded('109');
 await navigate('108');await loaded('108');

 // The first click must show all quoted markets once the selected full
 // snapshot finishes. No back-navigation or second click is allowed.
 modes.set('113','native-decided');await navigate('113');await loaded('113');
 await page.waitForSelector('[data-outcome-id="113|zz1001@e30|1.5|Under"]');
 assert.ok(await page.$('[data-outcome-id="113|zz1001@e30|1.5|Over"]'),
  'an active Zizobet quote remains visible even when local score heuristics would mark its outcome decided');
 modes.set('112','native-template');await navigate('112');await loaded('112');
 await page.waitForSelector('[data-outcome-id="112|zz999@e30|0.5|Over"]');
 assert.ok(await page.$('[data-outcome-id="112|zz999@e30|0.5|Under"]'),
  'an unresolved but valid native Zizobet title must remain visible on the match page');
 assert.ok(await page.$('[data-outcome-id="112|zz1000@e30||1"]'),
  'a distinct native generic 1X2 market must not be removed by display-name deduplication');
 for(const [id,mode] of [['110','expand-prematch'],['111','expand-live']]){
  modes.set(id,mode);
  await navigate(id);
  await loaded(id);
  await page.waitForSelector(`[data-outcome-id="${id}|corners||Over"]`,{timeout:15000});
  assert.ok((fullReads.get(id)??0)>=3,'Selected '+mode+' must poll until full markets are ready');
 }
 await navigate('108');await loaded('108');

 // Finished matches retain the exact goal/corner/card chronology and minutes,
 // but never render the live shots-on-target or fouls comparison.
 modes.set('114','finished');await navigate('114');
 await page.waitForFunction(()=>document.body.textContent.includes('Match timeline'));
 const finishedText=await page.evaluate(()=>document.body.textContent);
 for(const expected of ['Malen, Donyell','43′','Yellow recipient','90+4′','Red recipient','90+5′'])
  assert.ok(finishedText.includes(expected),'finished timeline includes '+expected);
 assert.ok(finishedText.includes('⚑'),'finished timeline includes the corner icon');
 assert.ok(finishedText.includes('🟨'),'finished timeline includes yellow-card incidents');
 assert.ok(finishedText.includes('🟥'),'finished timeline includes red-card incidents');
 assert.ok(!finishedText.includes('Shots on target'),'finished details hide shots on target');
 assert.ok(!finishedText.includes('Fouls'),'finished details hide fouls');
 assert.equal(await page.$('[data-stat-key="shotsOnTarget"]'),null,'finished details do not mount the live statistics table');

 await page.evaluate(()=>window.favorites.toggleFavorite('108'));
 await page.waitForFunction(()=>window.favorites.isFavorite('108')&&window.favorites.isAlertEnabled('108'));
 await page.evaluate(()=>window.favorites.toggleFavorite('108'));
 await page.waitForFunction(()=>!window.favorites.isFavorite('108'));
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
 console.log('PASS real match details: previous quotes hidden, late responses ignored, 404/503/timeouts/mismatched fixture recovery, invalid favorites repaired, desktop/mobile retry and no bet writes');
}finally{
 await browser?.close();io?.disconnectSockets(true);io?.engine.close();server?.closeAllConnections();
 if(io)await new Promise(resolve=>io.close(resolve));if(server?.listening)await new Promise(resolve=>server.close(resolve));
}
