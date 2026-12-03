self.addEventListener('push',event=>{
 let data={};
 try{data=event.data?event.data.json():{};}catch{data={title:'Kokosa',body:event.data?.text?.()??'Përditësim live'};}
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  const visible=windows.find(client=>client.visibilityState==='visible'&&new URL(client.url).origin===self.location.origin);
  if(visible){
   visible.postMessage({type:'kokosa-live-push',payload:data});
   return;
  }
  const title=String(data.title||'Kokosa · Njoftim live');
  const options={
   body:String(data.body||'Ka një përditësim në ndeshje live.'),
   tag:String(data.tag||data.id||'kokosa-live'),
   renotify:false,
   requireInteraction:false,
   vibrate:Array.isArray(data.vibrate)?data.vibrate:[220,100,220],
   timestamp:Number(data.timestamp)||Date.now(),
   data:{url:String(data.url||'/app/'),matchId:data.matchId??null,kind:data.kind??null}
  };
  await self.registration.showNotification(title,options);
 })());
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 const target=new URL(event.notification.data?.url||'/app/',self.location.origin).href;
 event.waitUntil((async()=>{
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  for(const client of windows){
   if(new URL(client.url).origin===self.location.origin&&new URL(client.url).pathname.startsWith('/app')){
    if('navigate' in client)await client.navigate(target);
    return client.focus();
   }
  }
  return self.clients.openWindow(target);
 })());
});
self.addEventListener('pushsubscriptionchange',event=>{
 event.waitUntil((async()=>{
  // The app re-registers the browser's refreshed subscription on the next visit.
  // Do not silently create a new subscription without the authenticated user session.
 })());
});
