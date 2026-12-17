export const notificationDate=value=>new Date(value).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'});
export function freshEvents(rows,cursor){return rows.filter(row=>BigInt(row.id)>BigInt(cursor||0)).sort((a,b)=>BigInt(a.id)<BigInt(b.id)?-1:1)}
export function canRefreshScreen(current,doc=document){
 return !['quote','client-new','product-new','view','receipt','settings'].includes(current)&&!doc.querySelector('dialog[open]')&&!doc.querySelector('[data-live-dirty="true"]')&&!['INPUT','SELECT','TEXTAREA'].includes(doc.activeElement?.tagName);
}
export function realtimeJoin(user,token){return {topic:'realtime:avelon-'+user,event:'phx_join',payload:{access_token:token,config:{broadcast:{ack:false,self:false},presence:{enabled:false},postgres_changes:[{event:'INSERT',schema:'public',table:'app_notifications',filter:'recipient_id=eq.'+user}]}},ref:'1',join_ref:'1'}}
export function install(ctx){
 let socket=null,heartbeat=null,reconnect=null,ref=1,user=null,token=null,cursor='0',ready=false,polling=false,syncing=false,pending=false,timer=null,registration=null;
 let inbox=[],unread=0,status='Conectando…',inboxDraw=null;
 const baseLoad=ctx.load,baseEnd=ctx.endSession,baseLogin=ctx.login;
 const uid=()=>ctx.session?.user?.id||ctx.profile?.id;
 const valid=()=>!!ctx.session&&!!ctx.profile?.active&&ctx.ensureSession();
 const esc=ctx.esc;
 function badge(){
  const b=document.querySelector('[data-notifications]');if(!b)return;
  b.setAttribute('aria-label',`Notificações e alertas${unread?' · '+unread+' não lidos':''}`);
  b.innerHTML=`<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></svg>${unread?`<span class="notification-count">${unread>99?'99+':unread}</span>`:''}`;
  b.title='Notificações e alertas · '+status;b.onclick=openInbox;
 }
 function pendingBanner(){
  let n=document.querySelector('#live-pending');if(!pending){n?.remove();return}
  if(!n){n=document.createElement('div');n.id='live-pending';n.className='live-pending';n.setAttribute('role','status');n.innerHTML='<span>Há dados novos. Seu preenchimento foi preservado.</span><button type="button">Atualizar ao terminar</button>';document.body.append(n);n.querySelector('button').onclick=()=>{if(canRefreshScreen(ctx.current)){applyScreen()}else ctx.toast('Conclua ou feche o formulário para atualizar esta tela sem perder dados.')}}
 }
 function applyScreen(){if(!pending||!valid()||document.hidden||!canRefreshScreen(ctx.current))return;pending=false;const x=window.scrollX,y=window.scrollY;if(ctx.current==='finance')ctx.refreshFinancePage?.();else ctx.render(ctx.current);window.scrollTo(x,y);pendingBanner()}
 async function synchronize(){
  if(syncing){pending=true;return}if(!valid())return;syncing=true;
  try{await ctx.load();pending=true;applyScreen();pendingBanner()}catch(e){if(ctx.profile?.active===false)ctx.endSession('Seu acesso foi atualizado. Entre novamente.');else status='Reconectando…'}finally{syncing=false;badge()}
 }
 function scheduleSync(){pending=true;clearTimeout(timer);timer=setTimeout(synchronize,350)}
 async function readInbox(){
  const data=await ctx.rpc('notification_inbox',{});inbox=data.rows||[];unread=data.unread||0;if(!ready)cursor=String(data.cursor||cursor);badge();inboxDraw?.();return data;
 }
 async function catchUp(){
  if(polling||!valid()||!ready)return;polling=true;let changed=false;
  try{for(let page=0;page<10;page++){const rows=await ctx.api('/rest/v1/app_notifications?select=*&id=gt.'+cursor+'&order=id.asc&limit=200');if(!rows.length)break;for(const row of freshEvents(rows,cursor)){cursor=String(row.id);changed=true}if(rows.length<200)break}if(changed){await readInbox();scheduleSync()}}catch{status='Reconectando…'}finally{polling=false;badge()}
 }
 function closeSocket(){clearInterval(heartbeat);clearTimeout(reconnect);socket?.close();socket=null}
 function connect(){
  if(!valid()||!ready)return;closeSocket();status='Conectando…';badge();token=ctx.session.access_token;
  const ws=new WebSocket(ctx.config.url.replace(/^http/,'ws')+'/realtime/v1/websocket?apikey='+encodeURIComponent(ctx.config.key)+'&vsn=1.0.0');socket=ws;
  ws.onopen=()=>{if(ws!==socket||!valid()){ws.close();return}ws.send(JSON.stringify(realtimeJoin(user,ctx.session.access_token)));heartbeat=setInterval(async()=>{if(ws.readyState!==1)return;try{await ctx.refresh();if(!valid())return;if(token!==ctx.session.access_token){token=ctx.session.access_token;ws.send(JSON.stringify({topic:'realtime:avelon-'+user,event:'access_token',payload:{access_token:token},ref:String(++ref)}))}ws.send(JSON.stringify({topic:'phoenix',event:'heartbeat',payload:{},ref:String(++ref)}))}catch{ws.close()}},25000)};
  ws.onmessage=e=>{if(ws!==socket||!valid())return;try{const m=JSON.parse(e.data);if(m.event==='phx_reply'&&m.ref==='1'){if(m.payload?.status!=='ok'){ws.close();return}status='Em tempo real';badge();catchUp()}if(m.event==='postgres_changes'){catchUp()}if(m.event==='phx_error'||m.event==='phx_close')ws.close()}catch{}};
  ws.onclose=()=>{if(ws!==socket)return;clearInterval(heartbeat);status='Reconectando…';badge();if(valid())reconnect=setTimeout(connect,5000)};ws.onerror=()=>ws.close();
 }
 async function ensureLive(){
  if(!valid())return;if(user===uid()&&ready)return;
  closeSocket();user=uid();ready=false;cursor='0';inbox=[];unread=0;
  try{await readInbox();ready=true;connect();if('serviceWorker'in navigator){registration=await navigator.serviceWorker.register('notification-worker.js',{scope:'./',updateViaCache:'none'});await restoreDevice()}badge()}catch{status='Aguardando conexão';badge()}
 }
 ctx.load=async(...args)=>{const result=await baseLoad(...args);void ensureLive();return result};
 ctx.endSession=(...args)=>{closeSocket();user=null;ready=false;inbox=[];unread=0;cursor='0';pending=false;clearTimeout(timer);document.querySelector('#live-pending')?.remove();void deactivateDevice();return baseEnd(...args)};
 ctx.login=(...args)=>{closeSocket();user=null;ready=false;inbox=[];unread=0;cursor='0';pending=false;clearTimeout(timer);document.querySelector('#live-pending')?.remove();void deactivateDevice();return baseLogin(...args)};
 async function deactivateDevice(){try{if(registration){const sub=await registration.pushManager.getSubscription();await sub?.unsubscribe()}}catch{}}
 async function restoreDevice(){if(typeof Notification==='undefined'||Notification.permission!=='granted'||!registration)return;const sub=await registration.pushManager.getSubscription();if(sub&&valid())await ctx.rpc('notification_device',{p_subscription:sub.toJSON(),p_name:navigator.userAgent.slice(0,150)})}
 function permissionText(){
  if(typeof Notification==='undefined'||!('serviceWorker'in navigator)||!('PushManager'in window))return 'Este navegador não oferece notificações neste modo. No iPhone, adicione o Avelon à Tela de Início pelo Safari e abra pelo ícone. Os alertas continuam disponíveis neste sininho.';
  return Notification.permission==='denied'?'As notificações foram bloqueadas neste aparelho. Libere-as nas configurações do navegador ou do aplicativo para receber avisos.':Notification.permission==='granted'?'Notificações permitidas neste aparelho. Você pode desativá-las abaixo.':'Ative para receber avisos no computador ou celular, inclusive com o Avelon em segundo plano. O aparelho pedirá sua permissão.';
 }
 function urlKey(s){const bytes=atob(s.replace(/-/g,'+').replace(/_/g,'/'));return Uint8Array.from(bytes,c=>c.charCodeAt(0))}
 async function enableDevice(){
  if(typeof Notification==='undefined'||!('PushManager'in window))throw Error(permissionText());
  const permission=await Notification.requestPermission();if(permission!=='granted')throw Error(permissionText());
  registration=await navigator.serviceWorker.register('notification-worker.js',{scope:'./',updateViaCache:'none'});await navigator.serviceWorker.ready;
  const key=await ctx.rpc('notification_public_key',{});if(!key)throw Error('A entrega de notificações está sendo configurada. O histórico no sininho já está disponível.');
  let sub=await registration.pushManager.getSubscription();if(!sub)sub=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:urlKey(key)});
  await ctx.rpc('notification_device',{p_subscription:sub.toJSON(),p_name:navigator.userAgent.slice(0,150)});
  ctx.toast('Notificações ativadas neste aparelho. Faça isso também nos outros dispositivos em que deseja receber avisos.');
 }
 function openInbox(){
  if(!valid())return;const d=ctx.modal('Notificações e alertas','<div id="notification-inbox" aria-live="polite">Carregando…</div>',{wide:true});
  const draw=()=>{if(!d.isConnected)return;const box=d.querySelector('#notification-inbox');box.innerHTML=`<section class="notification-settings"><p><span class="status-dot"></span> ${esc(status)}</p><p>${esc(permissionText())}</p><div class="form-actions"><button type="button" class="secondary" data-notify-enable>Ativar notificações neste aparelho</button><button type="button" class="ghost small" data-notify-disable>Desativar neste aparelho</button></div><p class="muted">Na tela bloqueada, mostramos apenas um aviso geral. Nomes, valores e detalhes ficam protegidos pelo seu login.</p></section><div class="panelhead"><strong>${unread} não lidas</strong><button type="button" class="secondary small" data-notify-read>Marcar todas como lidas</button></div><div class="notification-list">${inbox.filter(n=>n.visible).map(n=>`<article class="notification-item ${n.read_at?'':'unread'}"><div><strong>${esc(n.title)}</strong><small>${esc(notificationDate(n.created_at))} · ${n.kind==='reminder'?'Lembrete':'Movimentação'}</small><p>${esc(n.body)}</p></div><button type="button" class="secondary small" data-notify-open="${n.id}">Ver detalhes</button></article>`).join('')||'<p class="empty">Nenhuma notificação por enquanto. Novas movimentações e lembretes aparecerão aqui.</p>'}</div><p class="muted">Exibindo as últimas 100 notificações permitidas para o seu acesso. Lembretes de vencimento são conferidos diariamente.</p>`;
   box.querySelector('[data-notify-enable]').onclick=async e=>{e.target.disabled=true;try{await enableDevice();draw()}catch(err){ctx.toast(err.message)}finally{if(e.target.isConnected)e.target.disabled=false}};
   box.querySelector('[data-notify-disable]').onclick=async()=>{try{const sub=await registration?.pushManager.getSubscription();if(sub){await ctx.rpc('notification_device_remove',{p_endpoint:sub.endpoint});await sub.unsubscribe()}ctx.toast('Entrega de notificações desativada neste aparelho. O sininho continua funcionando.')}catch(err){ctx.toast(err.message)}};
   box.querySelector('[data-notify-read]').onclick=async()=>{await ctx.rpc('notification_read',{p_id:null});await readInbox();draw()};
   box.querySelectorAll('[data-notify-open]').forEach(b=>b.onclick=async()=>{const n=inbox.find(n=>String(n.id)===b.dataset.notifyOpen);if(!n)return;await ctx.rpc('notification_read',{p_id:n.id});await readInbox();d.close();await ctx.load();if(ctx.routeAllowed(n.route))ctx.render(n.route);if(n.module==='finance'&&n.entity_id){const entry=ctx.business?.entries?.find(e=>e.id===n.entity_id);if(entry)ctx.entryDetails(entry.id)}if(['quotes','workflow'].includes(n.module)&&n.entity_id&&ctx.quotes.some(q=>q.id===n.entity_id))ctx.orderDialog(n.entity_id)});
  };
  inboxDraw=draw;d.addEventListener('close',()=>{if(inboxDraw===draw)inboxDraw=null});
  readInbox().then(draw).catch(e=>{d.querySelector('#notification-inbox').textContent=e.message});
 }
 ctx.mountNotifications=()=>{badge();pendingBanner()};ctx.openNotifications=openInbox;
 document.addEventListener('input',e=>{const form=e.target.closest?.('form');if(form)form.dataset.liveDirty='true'});
 document.addEventListener('focusout',()=>{if(pending)setTimeout(applyScreen,100)});
 document.addEventListener('close',()=>{if(pending)setTimeout(applyScreen,100)},true);
 window.addEventListener('online',()=>{if(ready)connect();catchUp()});
 window.addEventListener('focus',()=>{catchUp();if(pending)applyScreen()});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden){catchUp();if(pending)applyScreen()}});
 navigator.serviceWorker?.addEventListener('message',e=>{if(e.data?.type==='avelon-notification'){catchUp();if(valid())openInbox()}});
 setInterval(()=>{if(valid()){if(!ready)ensureLive();else catchUp();if(pending)applyScreen()}else if(socket)closeSocket()},15000);
 if(location.hash==='#notifications'){history.replaceState(null,'',location.pathname+location.search);setTimeout(()=>{if(valid())openInbox()},1500)}
}
