import assert from 'node:assert/strict';
import {
  registerWinbeastFeedConstructMapping,
  loadWinbeastFeedConstructMapping,
  deleteWinbeastFeedConstructMapping,
  findWinbeastMatchForFixture
} from '../server/ledger/sporting-provider-mapping.mjs';

const kickoff='2026-12-05T12:00:00.000Z';
const zizobet={match_id:900,home:'Home FC',away:'Away FC',start_at:'2026-12-05T11:00:00.000Z'};
const winbeast={
  id:123,
  urn_id:'bc:match:998877',
  start_time:kickoff,
  stage:'Half 1',
  competitors:{
    home:{urn_id:'bc:competitor:1',name:'Home FC'},
    away:{urn_id:'bc:competitor:2',name:'Away FC'}
  },
  statistics:{clock:{match_time:'29:49'},total_score:{home:1,away:0}}
};
const feedConstruct={
  id:456,
  externalId:'998877',
  betInfo:{isLive:true},
  competition:{matchMemberReversed:false},
  matchMembers:[
    {id:11,side:1,team:{id:101,externalId:1,name:'Home FC'}},
    {id:22,side:2,team:{id:202,externalId:2,name:'Away FC'}}
  ],
  matchResults:[
    {value:'1',matchMemberId:11,description:'Football_Full_Time_Result'},
    {value:'0',matchMemberId:22,description:'Football_Full_Time_Result'}
  ]
};
const wrongOrientation={
  ...feedConstruct,
  id:457,
  matchMembers:[
    {id:11,side:1,team:{id:101,externalId:2,name:'Away FC'}},
    {id:22,side:2,team:{id:202,externalId:1,name:'Home FC'}}
  ]
};
let stored=null;
const execute=async(sql,params=[])=>{
  if(/^create table|^create index/i.test(sql.trim()))return {rows:[],rowCount:0};
  if(sql.startsWith('insert into app_sporting_provider_mapping')){
    stored={
      match_id:params[0],winbeast_match_id:params[1],feedconstruct_match_id:params[2],
      mapping:JSON.parse(params[3]),verified:true,verified_at:kickoff
    };
    return {rows:[stored],rowCount:1};
  }
  if(sql.startsWith('select mapping,verified,verified_at')){
    return {rows:stored?[{
      mapping:stored.mapping,verified:stored.verified,verified_at:stored.verified_at,
      winbeast_match_id:stored.winbeast_match_id,
      feedconstruct_match_id:stored.feedconstruct_match_id
    }]:[]};
  }
  if(sql.startsWith('delete from app_sporting_provider_mapping')){
    const had=!!stored;stored=null;return {rows:had?[{match_id:900}]:[],rowCount:had?1:0};
  }
  throw new Error('Unexpected mapping SQL: '+sql);
};
let requests=0;
const request=async url=>{
  requests++;
  let data;
  if(url.startsWith('https://sports.winbeast.com/api/v2/matches?')){
    const parsed=new URL(url);
    assert.equal(parsed.searchParams.get('bettable'),'true');
    assert.equal(parsed.searchParams.get('limit'),'500');
    assert.equal(parsed.searchParams.get('match_status'),'1');
    assert.equal(parsed.searchParams.get('sport_key'),'soccer');
    assert.equal(parsed.searchParams.get('type'),'match');
    data=[winbeast];
  }
  else if(url.startsWith('https://stats-web-api.feedconstruct.com/api/v1/matches?')){
    const parsed=new URL(url);
    assert.equal(parsed.searchParams.get('externalIds'),'998877',
      'FeedConstruct match discovery must use the shared external match ID filter');
    data=[{id:456,externalId:'998877',start_time:kickoff}];
  }
  else if(url==='https://sports.winbeast.com/api/v2/matches/123')data=winbeast;
  else if(url.startsWith('https://stats-web-api.feedconstruct.com/api/v1/matches/456?'))data=feedConstruct;
  else if(url.startsWith('https://stats-web-api.feedconstruct.com/api/v1/matches/457?'))data=wrongOrientation;
  else throw new Error('Unexpected provider URL: '+url);
  return {ok:true,status:200,json:async()=>data};
};

const saved=await registerWinbeastFeedConstructMapping(900,{
  winbeastMatchId:'123',feedConstructMatchId:'456'
},{execute,loadMatch:async id=>id===900?zizobet:null,request});
assert.equal(saved.verified,true);
assert.equal(saved.mapping.verified,true);
assert.equal(saved.mapping.commonMatchUrnId,'bc:match:998877');
assert.equal(saved.mapping.version,3);
assert.equal(saved.mapping.kokosaMatchId,'900');
assert.equal(saved.mapping.home.winbeast,'Home FC');
assert.equal(saved.mapping.home.feedConstruct,'Home FC');
assert.equal('zizobet' in saved.mapping.home,false,
 'Zizobet fixture names are not used in provider identity verification');
assert.equal(saved.mapping.home.feedConstructMemberId,'11');
assert.equal(saved.mapping.away.feedConstructMemberId,'22');
assert.equal(requests,2);

const loaded=await loadWinbeastFeedConstructMapping(900,{
  execute,loadMatch:async()=>zizobet
});
assert.equal(loaded.verified,true);
assert.equal(loaded.winbeastMatchId,'123');
assert.equal(loaded.feedConstructMatchId,'456');

await assert.rejects(
  registerWinbeastFeedConstructMapping(900,{
    winbeastMatchId:'123',feedConstructMatchId:'457'
  },{execute,loadMatch:async()=>zizobet,request}),
  error=>error?.status===409&&String(error.message).includes('FEEDCONSTRUCT_TEAM_ORIENTATION_MISMATCH')
);
assert.equal((await loadWinbeastFeedConstructMapping(900,{execute})).feedConstructMatchId,'456',
  'a failed remapping never overwrites the previously verified provider IDs');
assert.equal(await deleteWinbeastFeedConstructMapping(900,{execute}),true);
assert.equal(await loadWinbeastFeedConstructMapping(900,{execute}),null);

// Dashboard fixture discovery also accepts Winbeast epoch kickoffs and
// common club prefixes. This lookup is independent of the FeedConstruct map.
const napoliRow={
 match_id:901,home:'Napoli',away:'Lecce',
 start_at:'2026-12-05T12:00:00.000Z',service:'LIVE'
};
const napoliWinbeast={
 id:987654,status:1,start_time:Math.floor(Date.parse(napoliRow.start_at)/1000),
 stage:'1',
 home_competitor:{name:'SSC Napoli'},away_competitor:{name:'US Lecce'},
 statistics:{clock:{match_time:'18:24'},total_score:{home:0,away:1},
  home:{corners:2,yellowCards:0},away:{corners:1,yellowCards:1}}
};
const discoveredNapoli=await findWinbeastMatchForFixture(napoliRow,{
 request:async url=>{
  assert.ok(url.startsWith('https://sports.winbeast.com/api/v2/matches?'));
  return {ok:true,status:200,json:async()=>({matches:[winbeast,napoliWinbeast]})};
 }
});
assert.equal(discoveredNapoli.id,987654);
assert.equal(discoveredNapoli.status,'LIVE');

// No provider IDs are entered by an administrator. The worker discovers a
// unique Winbeast fixture by teams/kickoff, then joins FeedConstruct by the
// shared externalId/URN and verifies member IDs and home/away orientation.
const autoSaved=await loadWinbeastFeedConstructMapping(900,{
  execute,loadMatch:async()=>zizobet,request
});
assert.equal(autoSaved.verified,true);
assert.equal(autoSaved.mapping.mappingMethod,'AUTOMATIC_SHARED_MATCH_URN');
const automatic=await loadWinbeastFeedConstructMapping(900,{execute});
assert.equal(automatic.verified,true);
assert.equal(automatic.mappingMethod,'AUTOMATIC_SHARED_MATCH_URN');
assert.equal(automatic.commonMatchUrnId,'bc:match:998877');
assert.equal(automatic.winbeastMatchId,'123');
assert.equal(automatic.feedConstructMatchId,'456');
assert.equal(requests,6,'automatic mapping reuses the cached all-fixture Winbeast list, avoids detail lookup when complete, and fetches FeedConstruct details for orientation proof');
console.log('Sporting provider mapping tests passed');
