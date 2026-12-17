import webpush from 'npm:web-push@3.6.7';

// This endpoint is authenticated by a high-entropy dispatch secret held only in
// Postgres. It never accepts recipient addresses, messages or URLs from callers.
const base=Deno.env.get('SUPABASE_URL')!;
const key=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
async function rest(path:string,method='GET',body?:unknown){
 const response=await fetch(base+'/rest/v1/'+path,{method,headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json',Prefer:'return=representation'},body:body===undefined?undefined:JSON.stringify(body)});
 if(!response.ok)throw Error('Database request failed: '+response.status);
 return response.status===204?null:await response.json();
}
async function equalSecret(a:string,b:string){
 const enc=new TextEncoder();const [x,y]=await Promise.all([crypto.subtle.digest('SHA-256',enc.encode(a)),crypto.subtle.digest('SHA-256',enc.encode(b))]);
 const u=new Uint8Array(x),v=new Uint8Array(y);let diff=0;for(let i=0;i<u.length;i++)diff|=u[i]^v[i];return diff===0;
}
function validEndpoint(endpoint:string){try{const u=new URL(endpoint);return u.protocol==='https:'&&(u.hostname==='fcm.googleapis.com'||u.hostname==='updates.push.services.mozilla.com'||u.hostname==='web.push.apple.com'||u.hostname.endsWith('.push.apple.com')||u.hostname.endsWith('.notify.windows.com'))}catch{return false}}
Deno.serve(async req=>{
 if(req.method!=='POST')return new Response('Method not allowed',{status:405});
 let step='authorization';
 try{
  const supplied=req.headers.get('x-avelon-dispatch')||'';if(supplied.length<40)return new Response('Unauthorized',{status:401});
  const configs=await rest('notification_push_config?select=*&singleton=eq.true');const config=configs?.[0];
  if(!config||!await equalSecret(supplied,config.dispatch_secret))return new Response('Unauthorized',{status:401});
  // A database advisory-lock lease prevents overlapping cron/trigger deliveries.
  step='lease';const lease=await rest('rpc/notification_dispatch_lease','POST',{});if(!lease)return Response.json({busy:true});
  step='vapid';
  webpush.setVapidDetails('mailto:contato.avelontextil@gmail.com',config.public_key,config.private_key);
  step='outbox';const events=await rest('app_notifications?select=id,recipient_id,module,kind&visible=eq.true&pushed_at=is.null&order=id.asc&limit=500');
  const groups=new Map<string,any[]>();for(const event of events){const group=groups.get(event.recipient_id)||[];group.push(event);groups.set(event.recipient_id,group)}
  let sent=0,failed=0;
  for(const [recipient,rows] of groups){
   step='permissions';const profile=await rest('rpc/notification_dispatch_permissions','POST',{p_recipient:recipient});
   const allowed=rows.filter(n=>profile?.active&&(profile.is_owner||(profile.permissions?.[n.module]?.view??(profile.role==='admin'))||n.kind==='access'));
   step='devices';const devices=await rest('notification_devices?select=id,subscription,endpoint&active=eq.true&recipient_id=eq.'+recipient);
   let retry=false;
   if(allowed.length)for(const device of devices){
    if(!validEndpoint(device.endpoint)){await rest('notification_devices?id=eq.'+device.id,'PATCH',{active:false});continue}
    try{await webpush.sendNotification(device.subscription,JSON.stringify({kind:allowed.some(n=>n.kind==='reminder')?'reminder':'movement'}),{TTL:3600,timeout:10000});sent++}
    catch(err){const code=(err as any).statusCode;if(code===404||code===410)await rest('notification_devices?id=eq.'+device.id,'PATCH',{active:false});else{retry=true;failed++}}
   }
   step='acknowledge';if(!retry&&rows.length)await rest('app_notifications?id=in.('+rows.map(n=>n.id).join(',')+')','PATCH',{pushed_at:new Date().toISOString()});
  }
  return Response.json({sent,failed,processed:events.length});
 }catch(err){const code=/Database request failed: (\d+)/.exec(String((err as Error).message))?.[1]||'runtime';console.error('Notification dispatch failed at '+step+' ('+code+'); private data omitted.');return Response.json({error:'Delivery temporarily unavailable',step,code},{status:503})}
});
