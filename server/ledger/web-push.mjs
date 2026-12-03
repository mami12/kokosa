import {createHash,createHmac,createPrivateKey,sign,createECDH,randomBytes,createCipheriv} from 'node:crypto';
import {pool} from '../db.mjs';

let schemaReady=null;
const b64u=value=>Buffer.from(value).toString('base64url');
const fromB64u=value=>Buffer.from(String(value??''),'base64url');
const configured=()=>!!(process.env.WEB_PUSH_VAPID_PUBLIC_KEY&&process.env.WEB_PUSH_VAPID_PRIVATE_KEY);
const vapidPublic=()=>String(process.env.WEB_PUSH_VAPID_PUBLIC_KEY??'').trim();
const vapidPrivate=()=>String(process.env.WEB_PUSH_VAPID_PRIVATE_KEY??'').trim();
const subject=()=>String(process.env.WEB_PUSH_VAPID_SUBJECT??'mailto:admin@kokosa.app').trim();

export async function ensureWebPushSchema(){
 if(!schemaReady)schemaReady=pool.query(`
  create table if not exists app_web_push_subscription(
   id bigserial primary key,user_id text not null,endpoint text not null unique,
   p256dh text not null,auth text not null,created_at timestamptz not null default now(),
   updated_at timestamptz not null default now(),last_used_at timestamptz
  );
  create index if not exists app_web_push_subscription_user_idx on app_web_push_subscription(user_id);
  create table if not exists app_web_push_delivery(
   event_key text not null,subscription_id bigint not null references app_web_push_subscription(id) on delete cascade,
   created_at timestamptz not null default now(),primary key(event_key,subscription_id)
  );
 `).catch(error=>{schemaReady=null;throw error;});
 await schemaReady;
 return true;
}

function vapidJwt(audience){
 const pub=fromB64u(vapidPublic());
 const d=fromB64u(vapidPrivate());
 if(pub.length!==65||pub[0]!==4||d.length!==32)throw new Error('Invalid Web Push VAPID key format');
 const unsigned=b64u(JSON.stringify({typ:'JWT',alg:'ES256'}))+'.'+
  b64u(JSON.stringify({aud:audience,exp:Math.floor(Date.now()/1000)+12*60*60,sub:subject()}));
 const key=createPrivateKey({key:{kty:'EC',crv:'P-256',x:b64u(pub.subarray(1,33)),y:b64u(pub.subarray(33,65)),d:b64u(d)},format:'jwk'});
 const signature=sign('sha256',Buffer.from(unsigned),{key,dsaEncoding:'ieee-p1363'});
 return unsigned+'.'+b64u(signature);
}
const hmac=(key,data)=>createHmac('sha256',key).update(data).digest();
function hkdfExpand(prk,info,length){
 let previous=Buffer.alloc(0),output=Buffer.alloc(0),counter=1;
 while(output.length<length){
  previous=hmac(prk,Buffer.concat([previous,info,Buffer.from([counter++])]));
  output=Buffer.concat([output,previous]);
 }
 return output.subarray(0,length);
}
function encryptPayload(subscription,payload){
 const uaPublic=fromB64u(subscription.keys?.p256dh);
 const authSecret=fromB64u(subscription.keys?.auth);
 if(uaPublic.length!==65||uaPublic[0]!==4||authSecret.length!==16)throw new Error('Invalid browser push subscription keys');
 const ecdh=createECDH('prime256v1');ecdh.generateKeys();
 const serverPublic=ecdh.getPublicKey();
 const sharedSecret=ecdh.computeSecret(uaPublic);
 const keyInfo=Buffer.concat([Buffer.from('WebPush: info\0'),uaPublic,serverPublic]);
 const inputKeyMaterial=hkdfExpand(hmac(authSecret,sharedSecret),keyInfo,32);
 const salt=randomBytes(16);
 const prk=hmac(salt,inputKeyMaterial);
 const cek=hkdfExpand(prk,Buffer.from('Content-Encoding: aes128gcm\0'),16);
 const nonce=hkdfExpand(prk,Buffer.from('Content-Encoding: nonce\0'),12);
 const plain=Buffer.concat([Buffer.from(JSON.stringify(payload)),Buffer.from([2])]);
 const cipher=createCipheriv('aes-128-gcm',cek,nonce);
 const encrypted=Buffer.concat([cipher.update(plain),cipher.final(),cipher.getAuthTag()]);
 const header=Buffer.alloc(21);
 salt.copy(header,0);header.writeUInt32BE(4096,16);header[20]=serverPublic.length;
 return Buffer.concat([header,serverPublic,encrypted]);
}

async function deliver(subscription,payload){
 const endpoint=new URL(subscription.endpoint);
 const token=vapidJwt(endpoint.origin);
 const body=encryptPayload(subscription,payload);
 const response=await fetch(subscription.endpoint,{
  method:'POST',headers:{
   Authorization:'vapid t='+token+', k='+vapidPublic(),
   'Content-Type':'application/octet-stream','Content-Encoding':'aes128gcm',TTL:'90',Urgency:'high'
  },body,signal:AbortSignal.timeout(9000)
 });
 if(response.status===404||response.status===410)return {expired:true};
 if(!response.ok)throw new Error('Push service HTTP '+response.status);
 return {sent:true};
}

export async function saveWebPushSubscription(userId,subscription){
 await ensureWebPushSchema();
 const endpoint=String(subscription?.endpoint??'').trim();
 const p256dh=String(subscription?.keys?.p256dh??'').trim();
 const auth=String(subscription?.keys?.auth??'').trim();
 let parsed;
 try{parsed=new URL(endpoint);}catch{throw Object.assign(new Error('Invalid push endpoint'),{status:400});}
 if(!['https:'].includes(parsed.protocol)||!p256dh||!auth)
  throw Object.assign(new Error('Incomplete push subscription'),{status:400});
 await pool.query(`insert into app_web_push_subscription(user_id,endpoint,p256dh,auth)
  values($1,$2,$3,$4) on conflict(endpoint) do update set user_id=excluded.user_id,
  p256dh=excluded.p256dh,auth=excluded.auth,updated_at=now()`,
  [String(userId),endpoint,p256dh,auth]);
 return {ok:true};
}

export async function removeWebPushSubscription(userId,endpoint){
 await ensureWebPushSchema();
 if(endpoint)await pool.query('delete from app_web_push_subscription where user_id=$1 and endpoint=$2',[String(userId),String(endpoint)]);
 else await pool.query('delete from app_web_push_subscription where user_id=$1',[String(userId)]);
 return {ok:true};
}

export async function webPushStatus(userId){
 await ensureWebPushSchema();
 const result=await pool.query('select count(*)::int as count from app_web_push_subscription where user_id=$1',[String(userId)]);
 return {enabled:configured(),publicKey:configured()?vapidPublic():null,subscribed:Number(result.rows?.[0]?.count??0)>0};
}

export async function sendDashboardPushNotifications(payload){
 const changes=Array.isArray(payload?.changes)?payload.changes.filter(change=>
  ['goal','corner','card'].includes(change?.kind)&&Number.isSafeInteger(Number(change.delta))&&Number(change.delta)>0
 ): [];
 if(!configured()||payload?.source!=='zizobet-dashboard'||!changes.length)return {sent:0};
 await ensureWebPushSchema();
 const subscriptions=(await pool.query('select id,user_id,endpoint,p256dh,auth from app_web_push_subscription')).rows??[];
 if(!subscriptions.length)return {sent:0};
 const home=String(payload.homeTeam??'Home'),away=String(payload.awayTeam??'Away');
 const clock=payload.observedClock&&Number.isInteger(payload.observedClock.minute)
  ?String(payload.observedClock.minute)+'′'+(Number.isInteger(payload.observedClock.second)?String(payload.observedClock.second).padStart(2,'0')+'″':''):'LIVE';
 const score=payload.score&&Number.isInteger(payload.score.home)&&Number.isInteger(payload.score.away)
  ?payload.score.home+'–'+payload.score.away:null;
 let sent=0;
 for(const change of changes){
  const delta=Number(change.delta);
  if(!['goal','corner','card'].includes(change.kind)||!Number.isSafeInteger(delta)||delta<=0)continue;
  const team=change.team==='home'?home:change.team==='away'?away:null;
  if(!team)continue;
  const color=change.kind==='card'?(change.cardColor==='red'?'red':'yellow'):null;
  const unit=change.kind==='goal'?'gol':change.kind==='corner'?'korner':color==='red'?'karton i kuq':'karton i verdhë';
  const title=change.kind==='goal'?'⚽ GOL · '+team:
   change.kind==='corner'?'⚑ KORNER · '+team:
   color==='red'?'🟥 KARTON I KUQ · '+team:'🟨 KARTON I VERDHË · '+team;
  const countText=delta>1?delta+' '+(change.kind==='goal'?'gola':change.kind==='corner'?'kornera':'kartona')+' të regjistruar':unit;
  const body=[home+' – '+away,score?'Rezultati '+score:null,countText,clock].filter(Boolean).join(' · ');
  const eventKey=createHash('sha256').update([
   payload.matchId,change.kind,change.team,color??'',change.afterCount??'',payload.phase??'',
   payload.observedClock?.minute??'',payload.observedClock?.second??'',payload.observedAt??''
  ].join('|')).digest('hex');
  for(const sub of subscriptions){
   const claim=await pool.query('insert into app_web_push_delivery(event_key,subscription_id) values($1,$2) on conflict do nothing returning subscription_id',[eventKey,sub.id]);
   if(!claim.rowCount)continue;
   try{
    const result=await deliver({endpoint:sub.endpoint,keys:{p256dh:sub.p256dh,auth:sub.auth}},{
     id:eventKey,title,body,tag:'kokosa-'+eventKey,kind:change.kind,matchId:String(payload.matchId),
     url:'/app/',vibrate:[220,100,220],timestamp:Date.now()
    });
    if(result.expired){
     await pool.query('delete from app_web_push_subscription where id=$1',[sub.id]);
    }else{
     await pool.query('update app_web_push_subscription set last_used_at=now() where id=$1',[sub.id]);
     sent++;
    }
   }catch(error){
    await pool.query('delete from app_web_push_delivery where event_key=$1 and subscription_id=$2',[eventKey,sub.id]).catch(()=>{});
    console.warn('[web-push] delivery failed:',error?.message??error);
   }
  }
 }
 return {sent};
}
