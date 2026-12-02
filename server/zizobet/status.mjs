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
