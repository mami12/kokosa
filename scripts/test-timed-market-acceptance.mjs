import assert from 'node:assert/strict';
import {liveContract,parseClockWindowEvent,parseClockWindowTotal,parseIntervalCount,parseTimedResultMarket} from '../server/ledger/live-contract-rules.mjs';
import {frozenLiveContract} from '../server/ledger/live-contract-context.mjs';

const pick=(market_name,outcome_name,line='')=>({market_name,outcome_name,line});
const match={service:'PREMATCH',start_at:'2030-01-01T15:00:00.000Z',home:'Inter Milan',away:'Como 1907'};
const at=Date.parse('2026-11-08T14:00:00.000Z');

// Minute-aligned clock buckets that stay within a single verified half.
for(const [title,selection,raw,event,from,to,choice,threshold,half] of [
 ['30:00 - 44:59 min. - Total corners (0.5)','Over','0.5','corner',30,44,'over',0.5,1],
 ['00:00 - 09:59 min. - Total goals (1.5)','Under','1.5','goal',0,9,'under',1.5,1],
 ['20:00 - 29:59 min. - Total cards (2.5)','Over','2.5','card',20,29,'over',2.5,1],
 ['60:00 - 74:59 min. - Total corners (1.5)','Over','1.5','corner',60,74,'over',1.5,2]
]){
 const line=pick(title,selection,raw);
 const parsed=parseClockWindowTotal(line);
 assert.deepEqual([parsed?.kind,parsed?.event,parsed?.from,parsed?.to,parsed?.choice,parsed?.threshold,parsed?.half],
  ['window-total',event,from,to,choice,threshold,half],title);
 assert.equal(parsed.phaseScoped,true,title+' must bind its saved event phase');
 assert.deepEqual(frozenLiveContract(line,match,at),parsed,'Same terms must freeze before debit');
}

// The 45:00-59:59 bucket can span first-half stoppage and second-half play.
// It stays an absolute clock window and is not falsely assigned to either half.
const boundaryBucket=parseClockWindowTotal(pick('45:00 - 59:59 min. - Total corners (0.5)','Over','0.5'));
assert.deepEqual([boundaryBucket?.kind,boundaryBucket?.from,boundaryBucket?.to,boundaryBucket?.half,boundaryBucket?.phaseScoped],
 ['window-total',45,59,undefined,undefined]);
assert.deepEqual(frozenLiveContract(pick('45:00 - 59:59 min. - Total corners (0.5)','Over','0.5'),match,at),
 boundaryBucket);

// Stoppage-time windows bind to the explicit half and remain open until that
// half is confirmed complete. The events retain their real 45+ / 90+ phase.
for(const [title,event,from,to,half] of [
 ['30:00 - 45+ min. - Total corners (0.5)','corner',30,45,1],
 ['85:00 - 90+ min. - Total goals (0.5)','goal',85,90,2],
 ['75:00 - 90+ min. - Total cards (0.5)','card',75,90,2]
]){
 const line=pick(title,'Over','0.5');
 const parsed=parseClockWindowTotal(line);
 assert.deepEqual([parsed?.kind,parsed?.event,parsed?.from,parsed?.to,parsed?.half,parsed?.phaseScoped,parsed?.stoppageEnd],
  ['window-total',event,from,to,half,true,true],title);
 assert.deepEqual(frozenLiveContract(line,match,at),parsed);
}

// YES/NO event windows use the same phase-scoped chronology path.
for(const [title,event,half] of [
 ['30:00 - 45+ min. - Goal','goal',1],
 ['75:00 - 90+ min. - Corner','corner',2],
 ['60:00 - 74:59 min. - Card','card',2]
]){
 const contract=parseClockWindowEvent(pick(title,'Yes'));
 assert.deepEqual([contract?.kind,contract?.event,contract?.half,contract?.stoppageEnd],
  ['window',event,half,title.includes('+')?true:undefined],title);
 assert.equal(contract?.phaseScoped,true);
 assert.equal(liveContract(pick(title,'No'))?.choice,false);
}

// Unsupported/malformed clocks must fail before acceptance.
for(const line of [
 pick('44:00 - 45:59 min. - Total corners (0.5)','Over','0.5'),
 pick('20:30 - 29:59 min. - Total corners (0.5)','Over','0.5'),
 pick('30:00 - 39:59 min. - Total corners (1.5)','Over','0.5'),
 pick('45:00 - 90+ min. - Total corners (0.5)','Over','0.5')
]){
 assert.equal(parseClockWindowTotal(line),null,'Must not invent a phase or inconsistent line: '+line.market_name);
 assert.throws(()=>frozenLiveContract(line,match,at),error=>error?.code==='MARKET_EVIDENCE_UNSUPPORTED',
  'Unverifiable timeline must fail before the wallet is debited');
}
assert.equal(parseIntervalCount(pick('Total corners in minutes 30-45 (15-minute interval)','Over','0.5'))?.kind,
 'window-total','Existing provider-minute windows must keep working');
assert.deepEqual((()=>{
 const c=parseIntervalCount(pick('Total corners in minutes 30-45 (15-minute interval)','Over','0.5'));
 return [c.from,c.to];
})(),[30,44],'30-45 in 15-minute clock notation ends at 44:59, not 45+');
assert.deepEqual((()=>{
 const c=parseIntervalCount(pick('Total corners in minutes 1-15 (15-minute interval)','Over','0.5'));
 return [c.from,c.to];
})(),[1,15],'1-15 labelled 15-minute market is inclusive in the provider notation');
assert.equal(parseTimedResultMarket(pick('00:00 - 09:59 min. - Result','1'))?.kind,'interval-result');
const elapsedResult=parseTimedResultMarket(pick('1 - 14:59 min. - Result','1'));
assert.deepEqual([elapsedResult?.kind,elapsedResult?.fromSeconds,elapsedResult?.toExclusiveSeconds],
 ['interval-result',0,900],'Elapsed 1-14:59 result uses the first fifteen complete minute buckets');
const elapsedGoal=liveContract(pick('1 - 14:59 min. - Goal','Yes'));
assert.deepEqual([elapsedGoal?.kind,elapsedGoal?.event,elapsedGoal?.from,elapsedGoal?.to,elapsedGoal?.half],
 ['window','goal',0,14,1]);
const elapsedTotal=liveContract(pick('1 - 14:59 min. - Total','Over','1.5'));
assert.deepEqual([elapsedTotal?.kind,elapsedTotal?.event,elapsedTotal?.from,elapsedTotal?.to,elapsedTotal?.threshold,elapsedTotal?.half],
 ['window-total','goal',0,14,1.5,1]);
assert.deepEqual(frozenLiveContract(pick('1 - 14:59 min. - Total','Over','1.5'),match,at),elapsedTotal);
const longElapsedTotal=liveContract(pick('1 - 59:59 min. - Total','Under','3.5'));
assert.deepEqual([longElapsedTotal?.event,longElapsedTotal?.from,longElapsedTotal?.to,longElapsedTotal?.half],
 ['goal',0,59,null],'An elapsed band crossing halves must not be assigned to one half');
assert.equal(parseTimedResultMarket(pick('30:00 - 45+ min. - Result','1'))?.phaseScoped,true);
assert.equal(parseTimedResultMarket(pick('30:00 - 45+ min. - Result','1'))?.half,1);
assert.equal(parseTimedResultMarket(pick('Result after 10 minutes','1'))?.toExclusiveSeconds,600);
assert.equal(liveContract(pick('Next Goal 2nd','2'),{counts:{goal:{home:1,away:0}}})?.target,2);
assert.equal(liveContract(pick('Which team wins race to 3 corners','1'))?.kind,'race');
assert.equal(liveContract(pick('Total Yellow Cards','Under','3.5'))?.cardColor,'yellow');
assert.equal(liveContract(pick('Total Goals','Over','2.5'))?.kind,'over');
assert.equal(frozenLiveContract(pick('1X2','1'),match,at),null,
 'Standard full-time result is graded by legacy confirmed score, not a fabricated event contract');
assert.throws(()=>frozenLiveContract(pick('Anytime Goalscorer','Yes'),match,at),
 error=>error?.code==='MARKET_EVIDENCE_UNSUPPORTED',
 'Never guess the scorer identity');
console.log('PASS phase-scoped clock intervals, 45+/90+ windows and quote acceptance');
