import {useCallback,useEffect,useRef,useState} from 'react';
import {Bell,BellRing,Volume2} from 'lucide-react';
import {apiClient} from '../api/client';
import {useAuth} from '../context/AuthContext';
import {useLiveFeed} from '../api/liveFeed';

type PushState='loading'|'unavailable'|'off'|'on'|'denied'|'error';
const decodeKey=(value:string)=>{
 const padded=value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4);
 const raw=atob(padded);return Uint8Array.from(raw,char=>char.charCodeAt(0));
};
async function registerWorker(){
 if(!('serviceWorker'in navigator)||!('PushManager'in window))throw new Error('Ky shfletues nuk mbështet Web Push.');
 return navigator.serviceWorker.register('/app/sw.js',{scope:'/app/'});
}
function playOriginalChime(){
 if(document.visibilityState!=='visible')return;
 const AudioContextClass=window.AudioContext||(window as any).webkitAudioContext;
 if(!AudioContextClass)return;
 try{
  const context=new AudioContextClass();
  const start=context.currentTime+0.02;
  [659.25,830.61,987.77].forEach((frequency,index)=>{
   const oscillator=context.createOscillator(),gain=context.createGain();
   const at=start+index*0.13;
   oscillator.type='sine';oscillator.frequency.setValueAtTime(frequency,at);
   gain.gain.setValueAtTime(0.0001,at);
   gain.gain.exponentialRampToValueAtTime(0.12,at+0.025);
   gain.gain.exponentialRampToValueAtTime(0.0001,at+0.22);
   oscillator.connect(gain);gain.connect(context.destination);
   oscillator.start(at);oscillator.stop(at+0.24);
  });
  window.setTimeout(()=>void context.close(),900);
 }catch{}
}
export default function PushNotificationControl(){
 const {user,isAuthenticated}=useAuth();
 const {liveAlerts}=useLiveFeed();
 const [state,setState]=useState<PushState>('loading');
 const [busy,setBusy]=useState(false);
 const [message,setMessage]=useState('');
 const lastAlert=useRef('');
 const refresh=useCallback(async()=>{
  if(!isAuthenticated||!user){setState('loading');return;}
  try{
   const response=await apiClient.get('/me/push');
   if(!response.data?.enabled){setState('unavailable');return;}
   if(typeof Notification!=='undefined'&&Notification.permission==='denied'){setState('denied');return;}
   if(typeof Notification!=='undefined'&&Notification.permission==='granted'){
    const registration=await registerWorker();
    const subscription=await registration.pushManager.getSubscription();
    if(subscription){await apiClient.post('/me/push',subscription.toJSON());setState('on');return;}
   }
   setState('off');
  }catch{setState('error');}
 },[isAuthenticated,user]);
 useEffect(()=>{void refresh();},[refresh]);
 useEffect(()=>{
  const relevant=liveAlerts.filter(alert=>['goal','corner','yellow-card','red-card'].includes(alert.kind));
  const latest=relevant[relevant.length-1];
  if(!latest||latest.id===lastAlert.current)return;
  lastAlert.current=latest.id;
  playOriginalChime();
 },[liveAlerts]);
 const enable=async()=>{
  if(busy)return;setBusy(true);setMessage('');
  try{
   if(!('Notification'in window))throw new Error('Njoftimet nuk mbështeten nga ky browser.');
   const permission=await Notification.requestPermission();
   if(permission!=='granted'){setState('denied');setMessage('Lejo njoftimet për Kokosa te cilësimet e Chrome.');return;}
   const status=await apiClient.get('/me/push');
   if(!status.data?.enabled)throw new Error('Serveri ende nuk ka çelësat VAPID për Web Push.');
   const registration=await registerWorker();
   let subscription=await registration.pushManager.getSubscription();
   if(!subscription)subscription=await registration.pushManager.subscribe({
    userVisibleOnly:true,applicationServerKey:decodeKey(status.data.publicKey)
   });
   await apiClient.post('/me/push',subscription.toJSON());
   setState('on');setMessage('Njoftimet për golat, kornerët dhe kartonët janë aktive.');
   playOriginalChime();
  }catch(error:any){setState('error');setMessage(error?.response?.data?.message??error?.message??'Aktivizimi dështoi.');}
  finally{setBusy(false);}
 };
 const disable=async()=>{
  if(busy)return;setBusy(true);setMessage('');
  try{
   const registration=await navigator.serviceWorker.getRegistration('/app/');
   const subscription=await registration?.pushManager.getSubscription();
   if(subscription){await apiClient.delete('/me/push',{data:{endpoint:subscription.endpoint}});await subscription.unsubscribe();}
   setState('off');setMessage('Njoftimet u çaktivizuan në këtë pajisje.');
  }catch{setMessage('Çaktivizimi nuk u konfirmua.');}
  finally{setBusy(false);}
 };
 if(!isAuthenticated||!user||state==='loading')return null;
 const enabled=state==='on';
 const label=state==='unavailable'?'Njoftimet nuk janë konfiguruar':
  state==='denied'?'Lejo njoftimet te Chrome':
  enabled?'Njoftimet aktive':'Aktivizo njoftimet';
 return <div className="fixed bottom-4 right-3 z-[90] flex max-w-[calc(100vw-24px)] flex-col items-end gap-2" data-testid="push-notification-control">
  {message&&<div role="status" className="max-w-xs rounded-xl border border-tertiary bg-secondary px-3 py-2 text-xs text-white shadow-xl">{message}</div>}
  <div className="flex items-center gap-2 rounded-full border border-tertiary bg-secondary/95 p-1.5 pl-3 shadow-xl backdrop-blur">
   <Volume2 size={15} className="text-accent-green"/>
   <span className="text-xs font-semibold text-white">{label}</span>
   {enabled
    ?<button type="button" onClick={()=>void disable()} disabled={busy} aria-label="Çaktivizo njoftimet" className="rounded-full bg-accent-green px-3 py-2 text-xs font-bold text-primary disabled:opacity-50">{busy?'…':'ON'}</button>
    :<button type="button" onClick={()=>void enable()} disabled={busy||state==='unavailable'} aria-label="Aktivizo njoftimet" className="flex items-center gap-1 rounded-full bg-accent-green px-3 py-2 text-xs font-bold text-primary disabled:opacity-50"><BellRing size={13}/>{busy?'…':'Aktivizo'}</button>}
  </div>
 </div>;
}
