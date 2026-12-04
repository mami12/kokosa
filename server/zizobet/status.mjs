const AWAITING_PENALTY=/\bawait(?:ing)?\s+penalt(?:y|ies)\b/i;

export function isAwaitingZizobetPenalty(value=''){
 const label=typeof value==='string'?value:[
  value?.phaseLabel,value?.feedStatus,value?.statusName,value?.StatusName
 ].filter(Boolean).join(' ');
 return AWAITING_PENALTY.test(String(label??''));
}

/** EventStatus=40 can be the provider's "Awaiting Penalty" transition.
 * That is not a final shootout result and must remain pollable.
 */
export function isFinalZizobetMatch(match,phaseLabel=''){
 const status=Number(match?.EventStatus??match?.MatchStatusID);
 const label=[phaseLabel,match?.feedStatus,match?.StatusName,match?.statusName]
  .filter(Boolean).join(' ');
 return status===40&&!isAwaitingZizobetPenalty(label);
}

export function shouldProcessFinalHistoryDetail(entryStatus,match,phaseLabel=''){
 const label=[phaseLabel,match?.feedStatus,match?.StatusName,match?.statusName]
  .filter(Boolean).join(' ');
 if(isAwaitingZizobetPenalty(label))return true;
 if(entryStatus!=='ended')return true;
 const raw=match?.EventStatus??match?.MatchStatusID;
 if(raw==null||String(raw).trim()==='')return true;
 const status=Number(raw);
 return !Number.isFinite(status)||status===40;
}

export function classifyZizobetPhase({phaseLabel='',feedStatus='',clockMinute=null,previousPhase=null}={}){
 const label=`${String(phaseLabel??'')} ${String(feedStatus??'')}`.trim().toLowerCase();
 if(previousPhase==='penalties'||/\b(?:await(?:ing)?\s+penalt(?:y|ies)|penalt(?:y|ies)(?:\s+shootout)?|shootout|after\s+penalt(?:y|ies))\b/i.test(label))
  return 'penalties';
 const firstExtra=/(?:\b(?:1st|first)\s+half\b.*\bextra\s*time\b|\bextra\s*time\b.*\b(?:1st|first)\s+half\b)/i;
 const secondExtra=/(?:\b(?:2nd|second)\s+half\b.*\bextra\s*time\b|\bextra\s*time\b.*\b(?:2nd|second)\s+half\b)/i;
 if(firstExtra.test(label))return 'extra_time_1';
 if(secondExtra.test(label))return 'extra_time_2';
 if(/\b(?:aet|after\s+extra\s+time|extra\s*time|after\s+et)\b/i.test(label))
  return 'extra_time';
 // Explicit provider phase labels beat a rounded/minute-only clock. In
 // particular, 45+ stoppage can be rounded to 46 while still in the first half.
 if(/\\b(?:2nd|second)\\s*(?:half|period)\\b|\\b(?:2h|h2)\\b|secondhalf/.test(label))return 'second';
 if(/\\b(?:1st|first)\\s*(?:half|period)\\b|\\b(?:1h|h1)\\b|firsthalf/.test(label))return 'first';
 if(/\\b(?:ht|half[\\s-]*time|break[\\s-]*time|pushim)\\b/.test(label))return previousPhase==='second'?'second':'first';
 const minute=Number(clockMinute);
 return Number.isFinite(minute)&&minute>=46?'second':'first';
}
