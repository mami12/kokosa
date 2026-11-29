/**
 * Bookingbet is a three-way comparison of the teams' bookings.
 *
 * Some bookmakers score red cards differently from yellow bookings. Until the
 * accepted Zizobet rule exposes its scoring weights, settle this market only
 * when both teams have verified yellow/red counters AND neither team received
 * a red card. In that case count and booking-point interpretations agree.
 */
const clean=value=>String(value??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'')
 .toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
export function isBookingBetMarket(line={}){
 const name=clean(line.market_name??line.marketName??line.name).replace(/^\*\s*/,'').trim();
 return /^booking\s*bet$/.test(name.replace(/\s+/g,''));
}
const number=value=>value!=null&&value!==''&&Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null;
const pair=value=>{
 const home=number(value?.home),away=number(value?.away);
 return home===null||away===null?null:{home,away};
};
export function gradeBookingBet(line,result){
 if(!isBookingBetMarket(line))return undefined;
 if(!result||number(result.home_score)===null||number(result.away_score)===null)return null;
 const source=String(result.source??'').toUpperCase();
 if(!['ZIZOBET','ADMIN'].includes(source)&&!(source==='FEED'&&result._zizobetVerified===true))return null;
 let stats=result.statistics;
 if(typeof stats==='string'){try{stats=JSON.parse(stats);}catch{return null;}}
 const yellow=pair(stats?.yellow),red=pair(stats?.red);
 if(!yellow||!red||red.home!==0||red.away!==0)return null;
 // Require the archived aggregate card columns to reconcile to the colour facts.
 if(number(result.cards_home)!==yellow.home||number(result.cards_away)!==yellow.away)return null;
 const homeName=clean(result.home_team),awayName=clean(result.away_team);
 const picks=[line.outcome_key,line.outcome_name].map(value=>clean(value)).filter(Boolean);
 const side=picks.some(value=>['1','home','home team'].includes(value)||!!homeName&&value===homeName)
  ?'home':picks.some(value=>['2','away','away team'].includes(value)||!!awayName&&value===awayName)
   ?'away':picks.some(value=>['x','draw','tie'].includes(value))?'draw':null;
 if(!side)return null;
 const winner=yellow.home>yellow.away?'home':yellow.away>yellow.home?'away':'draw';
 return side===winner?'WON':'LOST';
}
