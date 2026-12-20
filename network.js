/* Lightweight room transport. No game-specific state. */
(function(root){
class Room {
  constructor({onStatus=()=>{},onOpen=()=>{},onData=()=>{},onClose=()=>{}}={}){
    Object.assign(this,{onStatus,onOpen,onData,onClose}); this.peer=null; this.conn=null; this.timer=null; this.serial=0;
  }
  static code(){return Array.from(crypto.getRandomValues(new Uint8Array(6)),b=>b.toString(16).padStart(2,'0')).join('').toUpperCase();}
  static valid(code){return /^[0-9A-F]{12}$/.test(code);}
  static id(code){return 'j5555-multiplayer-v1-'+code.toLowerCase();}
  host(code=Room.code()){if(!Room.valid(code))throw Error('Invalid room code');this.start('host',code);return code;}
  join(code){if(!Room.valid(code))throw Error('Invalid room code');this.start('guest',code);}
  start(role,code){
    this.close(); if(typeof root.Peer!=='function')throw Error('PeerJS failed to load. Refresh and try again.');
    this.role=role; this.code=code; const serial=this.serial;
    this.onStatus('Connecting to signaling service…');
    const peer=this.peer=role==='host'?new root.Peer(Room.id(code)):new root.Peer();
    const active=()=>serial===this.serial;
    peer.on('open',()=>{
      if(!active())return;
      clearTimeout(this.timer);
      if(role==='host'){this.onStatus('Room ready. Share your invite.');}
      else{this.bind(peer.connect(Room.id(code),{reliable:true,serialization:'json'}));}
    });
    peer.on('connection',conn=>{if(!active()||role!=='host'||this.conn){conn.close();return;}this.bind(conn);});
    peer.on('error',err=>{if(active())this.fail('Connection error: '+(err.type||err.message||'unknown'));});
    peer.on('disconnected',()=>{if(active()&&!peer.destroyed){this.onStatus(this.conn?.open?'Signaling disconnected; game channel remains open.':'Signaling disconnected; attempting reconnect…');try{peer.reconnect();}catch{this.fail('Signaling unavailable.');}}});
    this.timer=setTimeout(()=>{if(active())this.fail('Signaling timed out. Try again.');},18000);
  }
  bind(conn){
    this.conn=conn; const serial=this.serial; const active=()=>serial===this.serial&&this.conn===conn;
    clearTimeout(this.timer); this.onStatus('Establishing data channel…');
    this.timer=setTimeout(()=>{if(active())this.fail('Connection timed out. A network relay may be required.');},22000);
    conn.on('open',()=>{if(!active())return;clearTimeout(this.timer);this.onStatus('Connected');this.onOpen();});
    conn.on('data',data=>{if(active())this.onData(data);});
    conn.on('close',()=>{if(active())this.fail('Other player disconnected. Create or join a new room.');});
    conn.on('error',()=>{if(active())this.fail('Data channel error. Try again.');});
  }
  send(data){if(!this.conn?.open)return false;try{this.conn.send(data);return true;}catch{this.fail('Unable to send data.');return false;}}
  fail(message){this.close();this.onStatus(message);this.onClose();}
  close(){this.serial++;clearTimeout(this.timer);const peer=this.peer;this.peer=null;this.conn=null;if(peer&&!peer.destroyed)peer.destroy();}
}
root.Room=Room;
})(globalThis);