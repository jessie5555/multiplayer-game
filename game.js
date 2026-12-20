/* Pure game-state functions, independent of the network. */
(function(root){
const WIDTH=12, HEIGHT=8;
const initial=()=>({revision:0,players:[{x:2,y:4},{x:9,y:4}]});
function move(state,player,dx,dy){
  if((player!==0&&player!==1)||!Number.isInteger(dx)||!Number.isInteger(dy)||Math.abs(dx)+Math.abs(dy)!==1)return state;
  const p=state.players[player], x=p.x+dx,y=p.y+dy;
  if(x<0||x>=WIDTH||y<0||y>=HEIGHT||state.players.some((q,i)=>i!==player&&q.x===x&&q.y===y))return state;
  return {revision:state.revision+1,players:state.players.map((q,i)=>i===player?{x,y}:q)};
}
function valid(state){return !!state&&Number.isSafeInteger(state.revision)&&state.revision>=0&&Array.isArray(state.players)&&state.players.length===2&&state.players.every(p=>p&&Number.isInteger(p.x)&&Number.isInteger(p.y)&&p.x>=0&&p.x<WIDTH&&p.y>=0&&p.y<HEIGHT)&&!(state.players[0].x===state.players[1].x&&state.players[0].y===state.players[1].y);}
root.Game={WIDTH,HEIGHT,initial,move,valid};
})(globalThis);