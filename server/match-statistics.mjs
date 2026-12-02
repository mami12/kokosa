/** Provider statistics are independent facts: absent is never the number zero. */
export const TEAM_STAT_FIELDS=Object.freeze(['possession','shots','shotsOnTarget','fouls','corners','goalKicks','offsides','yellow','red']);
const aliases=new Map(Object.entries({
 possession:'possession',possessionpercent:'possession',ballpossession:'possession',
 shots:'shots',totalshots:'shots',shotstotal:'shots',
 shotsontarget:'shotsOnTarget',shotsongoal:'shotsOnTarget',ontarget:'shotsOnTarget',
 fouls:'fouls',foulscommitted:'fouls',foulsconceded:'fouls',totalfouls:'fouls',
 goalkicks:'goalKicks',goalkick:'goalKicks',
 corners:'corners',cornerkicks:'corners',cornersht:'cornersHT',cornersft:'cornersFT',corners2h:'corners2H',secondhalfcorners:'corners2H',firsthalfcorners:'cornersHT',offsides:'offsides',offside:'offsides',totaloffsides:'offsides',yellow:'yellow',yellowcards:'yellow',red:'red',redcards:'red',
}));
const stamp=value=>{const n=new Date(value).getTime();return value!=null&&Number.isFinite(n)?new Date(n).toISOString():null;};
const wholePair=value=>{
 if(Array.isArray(value)&&value.length>=2){
  const home=statisticNumber(value[0]),away=statisticNumber(value[1]);
  return home===null||away===null?null:{home,away};
 }
 if(typeof value==='string'){
  const match=value.trim().match(/^(\d+)\s*(?::|\/|\||,)\s*(\d+)$/);
  if(match)return {home:Number(match[1]),away:Number(match[2])};
 }
 if(value&&typeof value==='object'){
  const home=value.home??value.Home??value.team1??value.Team1??value.t1??value['1']??value['0']??value.homeValue??value.HomeValue??value.value1??value.Value1;
  const away=value.away??value.Away??value.team2??value.Team2??value.t2??value['2']??value.awayValue??value.AwayValue??value.value2??value.Value2;
  const h=statisticNumber(home),a=statisticNumber(away);
  if(h!==null&&a!==null)return {home:h,away:a};
 }
 return null;
};
/** Zizobet final period results can be separate paired fields rather than
 * current live counters. Keep HT and FT pairs distinct; never use HT as a
 * live cumulative count or subtract a guessed half-time value.
 */
export function providerResultPair(game,field){
 if(!game||typeof game!=='object'||typeof field!=='string'||!field)return null;
 const containers=[game,game.Results,game.results,game.Result,game.result,
  game.Statistics,game.statistics,game.Stats,game.stats,game.MatchStatistics,
  game.matchStatistics,game.MatchStats,game.matchStats,game.LiveStatistics,game.liveStatistics]
  .filter(value=>value&&typeof value==='object'&&!Array.isArray(value));
 const lists=[game.Statistics,game.statistics,game.Stats,game.stats,game.MatchStatistics,
  game.matchStatistics,game.MatchStats,game.matchStats,game.LiveStatistics,game.liveStatistics]
  .filter(Array.isArray);
 const normalized=name=>String(name).toLowerCase().replace(/[^a-z0-9]/g,'');
 const wanted=normalized(field);
 const aliasesForField={corners:['corner','cornerkick','cornerkicks'],yellowcards:['yellowcard','yellow'],redcards:['redcard','red'],fouls:['foul']};
 const accepted=new Set([wanted,...(aliasesForField[wanted]??[])]);
 for(const list of lists){
  for(const item of list){
   if(!item||typeof item!=='object')continue;
   const label=item.Name??item.name??item.StatName??item.statName??item.Type??item.type??item.Key??item.key??item.Title??item.title;
   if(!accepted.has(normalized(label)))continue;
   const pair=wholePair(item);if(pair)return pair;
  }
 }
 for(const source of containers){
  const direct=Object.entries(source).find(([key])=>accepted.has(normalized(key)));
  if(direct){const pair=wholePair(direct[1]);if(pair)return pair;}
  const fieldNames=[field,...(aliasesForField[wanted]??[])];
  const homeNames=[...fieldNames.flatMap(name=>[name+'Team1',name+'_Team1','Team1'+name,'Team1_'+name]),
   field+'Home',field+'_HOME','HOME_'+field,field+'_HOME_SCORE'];
  const awayNames=[...fieldNames.flatMap(name=>[name+'Team2',name+'_Team2','Team2'+name,'Team2_'+name]),
   field+'Away',field+'_AWAY','AWAY_'+field,field+'_AWAY_SCORE'];
  const lookup=names=>{
   for(const name of names){
    const hit=Object.entries(source).find(([key])=>normalized(key)===normalized(name));
    if(hit){const value=statisticNumber(hit[1]);if(value!==null)return value;}
   }
   return null;
  };
  const home=lookup(homeNames),away=lookup(awayNames);
  if(home!==null&&away!==null)return {home,away};
 }
 return null;
}

export function statisticNumber(value,{percentage=false}={}){
 if(value==null||typeof value==='boolean'||typeof value==='object'||String(value).trim()==='')return null;
 const n=Number(value);return Number.isFinite(n)&&n>=0&&(percentage?n<=100:Number.isInteger(n))?n:null;
}
/** Only unambiguous provider names are mapped. Off-target shots, attacks and
 * free kicks must never be counted as on-target shots or committed fouls. */
export function normalizeTeamStatistics(raw,{observedAt=null,trustTimestamps=true}={}){
 const result={};if(!raw||typeof raw!=='object'||Array.isArray(raw))return result;
 const times={};
 for(const [name,value] of Object.entries(raw)){
  const key=aliases.get(name.toLowerCase().replace(/[^a-z0-9]/g,''))??(name.startsWith('goals:')?name:null);
  if(!key)continue;const number=statisticNumber(value,{percentage:key==='possession'});if(number===null)continue;
  result[key]=number;
  const at=(trustTimestamps?stamp(raw._observedAt?.[key]):null)??stamp(observedAt);
  if(at)times[key]=at;
 }
 if(Object.keys(times).length)result._observedAt=times;
 return result;
}
/** A partial card update must not erase corners or refresh their timestamp. */
export function mergeTeamStats(previous,next,{observedAt=null}={}){
 const result={...(previous||{})};
 for(const [team,raw] of Object.entries(next||{})){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))continue;
  const stats=normalizeTeamStatistics(raw,{observedAt}),before=result[team]||{};
  result[team]={...before};
  const times={...(before._observedAt||{})};
  for(const [field,value] of Object.entries(stats)){
   if(field==='_observedAt')continue;
   const prior=new Date(times[field]).getTime(),incoming=new Date(stats._observedAt?.[field]).getTime();
   if(Number.isFinite(prior)&&Number.isFinite(incoming)&&incoming<prior)continue;
   result[team][field]=value;if(Number.isFinite(incoming))times[field]=stats._observedAt[field];
  }
  if(Object.keys(times).length)result[team]._observedAt=times;
 }
 return result;
}
export function teamStatisticsFromRow(row){
 const map=row?.stats;if(!map||typeof map!=='object')return {home:null,away:null};
 const homeId=row.raw?.homeTeam?.id??row.raw?.competitors?.[0]?.id;
 const awayId=row.raw?.awayTeam?.id??row.raw?.competitors?.[1]?.id;
 const side=(id,key)=>{const raw=(id!=null?map[String(id)]:null)??map[key];return raw?normalizeTeamStatistics(raw):null;};
 return {home:side(homeId,'home'),away:side(awayId,'away')};
}
/** Final cumulative counters remain valid when the last statistics update
 * happened earlier in the match. Accept observations from the match window
 * (up to three hours before FT and two minutes after the FT transition), but
 * never promote an old snapshot from a previous fixture/session. */
export function verifiedFinalStatistics(row,{maxAgeMs=3*60*60*1000}={}){
 const teams=teamStatisticsFromRow(row),phaseAt=new Date(row?.feed_status_at??row?.score_at).getTime();
 const result={};if(!Number.isFinite(phaseAt))return result;
 for(const field of ['shots','shotsOnTarget','fouls','offsides','corners','goalKicks','yellow','red']){
  const values={};
  for(const side of ['home','away']){
   const team=teams[side],at=new Date(team?._observedAt?.[field]).getTime();
   const age=phaseAt-at;
   if(team?.[field]!=null&&Number.isFinite(at)&&age>=-120000&&age<=maxAgeMs)values[side]=team[field];
  }
  if(Object.keys(values).length)result[field]=values;
 }
 return result;
}
export function trackerTeamStatistics(row){
 const teams=teamStatisticsFromRow(row),view={};
 for(const side of ['home','away'])view[side]=Object.fromEntries(TEAM_STAT_FIELDS.map(field=>[field,teams[side]?.[field]??null]));
 return view;
}
