/**
 * Per-match FIFO scheduler with a global concurrency ceiling.
 *
 * Unlike a coalescing/latest-only queue, every scheduled task is retained.
 * Tasks for one match never overlap and execute in enqueue order; different
 * matches may execute concurrently. This is used for durable Dashboard
 * snapshots, where dropping an intermediate observation would hide incidents.
 */
export function createMatchFifoQueue({
 concurrency=3,
 track=promise=>promise,
 onError=()=>{}
}={}){
 const limit=Math.max(1,Math.min(8,Math.trunc(Number(concurrency)||3)));
 const pending=new Map();
 const ready=[];
 const active=new Set();
 const idleWaiters=[];
 const isIdle=()=>active.size===0&&pending.size===0;
 const resolveIdle=()=>{
  if(!isIdle())return;
  while(idleWaiters.length)idleWaiters.shift()();
 };
 const drain=()=>{
  while(active.size<limit&&ready.length){
   const matchId=ready.shift();
   if(active.has(matchId))continue;
   const tasks=pending.get(matchId);
   if(!tasks?.length){pending.delete(matchId);continue;}
   const task=tasks.shift();
   if(!tasks.length)pending.delete(matchId);
   active.add(matchId);
   const work=Promise.resolve().then(task)
    .catch(error=>{
     try{onError(error,matchId);}catch{}
    })
    .finally(()=>{
     active.delete(matchId);
     if(pending.get(matchId)?.length&&!ready.includes(matchId))ready.push(matchId);
     drain();
     resolveIdle();
    });
   try{void Promise.resolve(track(work)).catch(()=>{});}
   catch(error){void work.catch(()=>{});try{onError(error,matchId);}catch{}}
  }
  resolveIdle();
 };
 const schedule=(matchId,task)=>{
  const id=String(matchId??'').trim();
  if(!id||typeof task!=='function')return false;
  let tasks=pending.get(id);
  if(!tasks){tasks=[];pending.set(id,tasks);}
  tasks.push(task);
  if(!active.has(id)&&!ready.includes(id))ready.push(id);
  drain();
  return true;
 };
 const whenIdle=()=>isIdle()?Promise.resolve():new Promise(resolve=>idleWaiters.push(resolve));
 return {schedule,whenIdle,stats:()=>({pending:[...pending.values()].reduce((sum,tasks)=>sum+tasks.length,0),
  active:active.size,matches:pending.size+active.size})};
}
