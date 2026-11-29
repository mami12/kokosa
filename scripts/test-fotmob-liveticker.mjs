import './fixtures/isolated-casino-env.mjs';
import assert from 'node:assert/strict';
import {fetchFotMobLiveticker} from '../server/stats-providers/match-recovery.mjs';

const details={
 content:{liveticker:{teams:['Brighton','Newcastle']}},
 general:{homeTeam:{name:'Brighton'},awayTeam:{name:'Newcastle'}}
};
const originalFetch=globalThis.fetch;
const calls=[];
globalThis.fetch=async(url,options)=>{
 calls.push({url:String(url),options});
 return {
  ok:true,status:200,
  json:async()=>({events:[
   {id:123,type:'corner',time:{secs:1569,label:'27'},text:'Corner, Brighton.'}
  ]})
 };
};
try{
 const payload=await fetchFotMobLiveticker('4653703',details,{force:true});
 assert.equal(payload.events.length,1);
 assert.equal(calls.length,1);
 const url=new URL(calls[0].url);
 assert.equal(url.origin,'https://www.fotmob.com');
 assert.equal(url.pathname,'/api/data/ltc');
 assert.equal(url.searchParams.get('ltcUrl'),
  'https://data.fotmob.com/webcl/ltc/gsm/4653703_en.json.gz');
 assert.deepEqual(JSON.parse(url.searchParams.get('teams')),['Brighton','Newcastle']);
 assert.equal(calls[0].options.signal instanceof AbortSignal,true);
 console.log('PASS FotMob LTC fetch uses the official match-specific URL and exact home/away team context');
}finally{
 globalThis.fetch=originalFetch;
}
