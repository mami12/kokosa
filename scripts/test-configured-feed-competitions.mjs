import assert from 'node:assert/strict';
import {rowOf} from '../server/zizobet/normalize.mjs';
import {selectPublishedMatches} from '../server/board-settings.mjs';
import {rankCompetitionRow} from '../server/football-competitions.mjs';
import {resolveSportsProvider} from '../server/config.mjs';

const meta={
 teams:new Map([[1,{ID:1,Name:'Home FC'}],[2,{ID:2,Name:'Away FC'}]]),
 regions:new Map([[1,{ID:1,Name:'England'}]]),
 champs:new Map([[10,{ID:10,Name:'Premier League'}],[11,{ID:11,Name:'League Two'}]]),
 statuses:new Map(),
 liveMarkets:new Map(),preMarkets:new Map(),positions:new Map()
};
const zizoGame=(champ,service='LIVE')=>({
 ID:100+champ,Sport:1,Team1:1,Team2:2,Region:1,Champ:champ,
 StartTime:'2026-11-27T17:00:00Z',MatchStatusID:service==='LIVE'?10:0
});
const zizoPremier=rowOf(zizoGame(10),meta,true);
const zizoLeagueTwo=rowOf(zizoGame(11),meta,true);
assert.ok(zizoPremier?.competition_rank!=null,'Zizobet LIVE approved competition gets rank');
assert.equal(zizoLeagueTwo?.competition_rank,null,'Unlisted football remains visible without an invented rank');
assert.equal(rankCompetitionRow(zizoLeagueTwo)?.competition_rank,null);
assert.equal(selectPublishedMatches([zizoLeagueTwo],{prematchLimit:0}).rows.length,1);
const flaggedZizo=zizoGame(10);flaggedZizo.IsElectronicSports=true;
assert.equal(rowOf(flaggedZizo,meta,true),null,'Zizobet explicit e-sport flags must be rejected before publication');
const laLigaMeta={...meta,regions:new Map([[2,{ID:2,Name:'Spain'}]]),
 champs:new Map([[12,{ID:12,Name:'LaLiga EA Sports'}]])};
const laLiga=rowOf({...zizoGame(12),Region:2},laLigaMeta,true);
assert.ok(laLiga,'real LaLiga EA Sports remains an ordinary football fixture');

assert.equal(resolveSportsProvider(undefined),'zizobet','Zizobet is the default sportsbook provider');
assert.equal(resolveSportsProvider(' ZIZOBET '),'zizobet','provider names are normalized');
assert.equal(resolveSportsProvider('luckybet'),'luckybet','legacy LuckyBet feed remains available');
assert.throws(()=>resolveSportsProvider('ybets'),/SPORTS_PROVIDER must be zizobet or luckybet/,
 'Ybets cannot be configured as a sportsbook provider');

console.log('PASS Zizobet competition publication and supported sportsbook provider validation');
