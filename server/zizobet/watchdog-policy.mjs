/** Conservative watchdog policy: never restart work while its promise is still in flight. */
const finiteTime=value=>Number.isFinite(Number(value))&&Number(value)>0?Number(value):0;
export function evaluateZizobetWatchdog({
 now=Date.now(),running=false,tickStartedAt=0,tickProgressAt=0,
 flushing=false,flushStartedAt=0,flushProgressAt=0,lastSyncAt=0,
 timeoutMs=120000,idleTimeoutMs=90000
}={}){
 const at=finiteTime(now)||Date.now();
 const tickAnchor=Math.max(finiteTime(tickStartedAt),finiteTime(tickProgressAt));
 const flushAnchor=Math.max(finiteTime(flushStartedAt),finiteTime(flushProgressAt));
 const tickIdleMs=running&&tickAnchor?Math.max(0,at-tickAnchor):0;
 const flushIdleMs=flushing&&flushAnchor?Math.max(0,at-flushAnchor):0;
 const tickStalled=Boolean(running&&tickAnchor&&tickIdleMs>timeoutMs);
 const flushStalled=Boolean(flushing&&flushAnchor&&flushIdleMs>timeoutMs);
 const lastSync=finiteTime(lastSyncAt);
 const loopStale=!running&&!flushing&&(!lastSync||at-lastSync>idleTimeoutMs);
 return {tickIdleMs,flushIdleMs,tickStalled,flushStalled,loopStale,
  action:tickStalled||flushStalled?'wait-for-inflight':loopStale?'restart-idle':'none'};
}
