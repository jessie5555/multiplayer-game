'use strict';
const $=id=>document.getElementById(id);
const G=globalThis.Game;
let state=G.initial(), role=null, ready=false, pingTimer=null, lastGuestMove=0, receivedState=false;
const status=message=>{$('status').textContent=message;};
const room=new Room({
 onStatus:status,
 onOpen(){ready=true;controls();if(role==='host')publish();sendPing();pingTimer=setInterval(sendPing,2500);},
 onData:receive,
 onClose(){clearInterval(pingTimer);ready=false;showLobby();}
});
function controls(){document.querySelectorAll('[data-move]').forEach(b=>b.disabled=!ready);$('reset').hidden=role!=='host';$('reset').disabled=!ready;}
function draw(){state.players.forEach((p,i)=>{const el=$('p'+(i+1));el.style.left=(p.x/G.WIDTH*100)+'%';el.style.top=(p.y/G.HEIGHT*100)+'%';});}
function showRoom(code){$('lobby').hidden=true;$('room').hidden=false;$('roomcode').textContent=code;$('role').textContent=role==='host'?'You: Player 1 · Host':'You: Player 2 · Guest';$('latency').textContent='Ping: —';controls();draw();}
function showLobby(){role=null;$('room').hidden=true;$('lobby').hidden=false;$('host').disabled=false;$('join').disabled=false;}
function leave(){room.close();clearInterval(pingTimer);ready=false;showLobby();status('Room closed.');}
function start(nextRole,code){ready=false;role=nextRole;state=G.initial();receivedState=false;lastGuestMove=0;try{if(role==='host')code=room.host();else room.join(code);showRoom(code);}catch(e){room.close();showLobby();status(e.message);}}
function publish(){room.send({type:'state',state});draw();}
function act(dx,dy){if(!ready)return;if(role==='host'){const next=G.move(state,0,dx,dy);if(next!==state){state=next;publish();}}else room.send({type:'move',dx,dy});}
function sendPing(){room.send({type:'ping',at:performance.now()});}
function receive(data){if(!data||typeof data!=='object')return;
 if(data.type==='ping'&&Number.isFinite(data.at)){room.send({type:'pong',at:data.at});return;}
 if(data.type==='pong'&&Number.isFinite(data.at)){const ms=performance.now()-data.at;if(ms>=0&&ms<60000)$('latency').textContent='Ping: '+Math.round(ms)+' ms';return;}
 if(role==='host'&&data.type==='move'){const now=performance.now();if(now-lastGuestMove<45)return;lastGuestMove=now;const next=G.move(state,1,data.dx,data.dy);if(next!==state){state=next;publish();}}
 if(role==='guest'&&data.type==='state'&&G.valid(data.state)&&(!receivedState||data.state.revision>=state.revision)){state=data.state;receivedState=true;draw();}
}
$('host').onclick=()=>start('host');
$('join').onclick=()=>{const code=$('code').value.trim().toUpperCase();if(!Room.valid(code)){status('Enter the 12-character room code.');return;}start('guest',code);};
$('leave').onclick=leave;
$('reset').onclick=()=>{if(role==='host'&&ready){const next=G.initial();next.revision=state.revision+1;state=next;publish();}};
$('copy').onclick=async()=>{const url=new URL(location.href);url.searchParams.set('room',room.code);try{await navigator.clipboard.writeText(url.href);status('Invite link copied. Send it privately.');}catch{status('Clipboard unavailable. Share room code '+room.code);}};
document.querySelectorAll('[data-move]').forEach(b=>b.onclick=()=>act(...b.dataset.move.split(',').map(Number)));
document.addEventListener('keydown',e=>{if(!ready||e.target.tagName==='INPUT')return;const keys={ArrowUp:[0,-1],w:[0,-1],ArrowDown:[0,1],s:[0,1],ArrowLeft:[-1,0],a:[-1,0],ArrowRight:[1,0],d:[1,0]};const delta=keys[e.key]||keys[e.key.toLowerCase()];if(delta){e.preventDefault();act(...delta);}});
const invite=new URLSearchParams(location.search).get('room')?.toUpperCase();if(invite&&Room.valid(invite)){$('code').value=invite;status('Invite loaded. Tap Join room.');}
draw();controls();
