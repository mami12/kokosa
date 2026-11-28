/**
 * Parse Zizobet event time consistently for both display and settlement.
 * Supports explicit 45+N / 90+N and rounded next-minute clock forms
 * such as gt=46, clk=45:56 and gt=91, clk=90:18.
 */
export function zizobetEventTime(value,clock,fallbackAdded=0){
 const raw=String(value??'').trim();
 const match=raw.match(/^(\d{1,3})(?:\s*\+\s*(\d{1,2}))?$/);
 if(!match)return {minute:null,seconds:null,added:0,phase:null,label:raw||null};
 let base=Number(match[1]);
 let added=match[2]!==undefined?Number(match[2]):Number(fallbackAdded??0);
 if(!Number.isSafeInteger(added)||added<0||added>30)added=0;
 const clockMatch=String(clock??'').match(/^(\d{1,3}):([0-5]\d)$/);
 const clockMinute=clockMatch?Number(clockMatch[1]):null;
 const seconds=clockMatch?clockMinute*60+Number(clockMatch[2]):null;
 if(match[2]===undefined&&added===0&&seconds!==null&&
    ((base===46&&clockMinute===45&&seconds>45*60)||
     (base===91&&clockMinute===90&&seconds>90*60))){
  base-=1;added=1;
 }
 if(added===0&&(base===45||base===90)&&clockMinute!==null&&
    clockMinute>base&&clockMinute<=base+15)
  added=clockMinute-base;
 const minute=base+added;
 const preciseSeconds=seconds!==null&&Math.abs(seconds/60-minute)<=1?seconds:null;
 const phase=added>0?(base===45?'1st half':base===90?'2nd half':null):null;
 return {minute,seconds:preciseSeconds,added,phase,label:added>0?base+'+'+added:raw};
}
