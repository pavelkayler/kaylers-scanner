// Label evidence stays on this device, separately from the small inventory JSON.
(function(root){
  "use strict";
  const pending=new Map(), cap=root.Capacitor, native=!!(cap&&cap.isNativePlatform&&cap.isNativePlatform());
  const files=native&&cap.Plugins&&cap.Plugins.Filesystem;
  let opening=null;
  const deadline=(promise,ms=5000)=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(new Error("Photo storage timed out")),ms);
    Promise.resolve(promise).then(v=>{clearTimeout(timer);resolve(v);},e=>{clearTimeout(timer);reject(e);});
  });
  function database(){
    if(opening)return opening;
    opening=deadline(new Promise((resolve,reject)=>{
      const request=indexedDB.open("cs.scan.photos.v1",1);
      request.onupgradeneeded=()=>request.result.createObjectStore("photos");
      request.onerror=()=>reject(request.error);request.onblocked=()=>reject(new Error("Photo storage is blocked"));
      request.onsuccess=()=>{const db=request.result;db.onversionchange=()=>{db.close();opening=null;};resolve(db);};
    })).catch(e=>{opening=null;throw e;});
    return opening;
  }
  async function transaction(mode,action){
    const db=await database();
    return deadline(new Promise((resolve,reject)=>{
      const tx=db.transaction("photos",mode),request=action(tx.objectStore("photos"));
      tx.oncomplete=()=>resolve(request.result);tx.onerror=tx.onabort=()=>reject(tx.error||new Error("Photo storage failed"));
    }));
  }
  const path=id=>"kaylers-scanner/photos/"+encodeURIComponent(id)+".jpg";
  async function base64(blob){
    const bytes=new Uint8Array(await blob.arrayBuffer());let text="";
    for(let i=0;i<bytes.length;i+=8192)text+=String.fromCharCode(...bytes.subarray(i,i+8192));
    return btoa(text);
  }
  function fromBase64(value){const text=atob(value),bytes=new Uint8Array(text.length);for(let i=0;i<text.length;i++)bytes[i]=text.charCodeAt(i);return new Blob([bytes],{type:"image/jpeg"});}
  function frame(source,rect,target){
    const w=source&&(source.videoWidth||source.width),h=source&&(source.videoHeight||source.height);
    if(!w||!h)throw new Error("Camera frame is unavailable");
    const r=rect||{x:0,y:0,w,h},scale=Math.min(1,1280/Math.max(r.w,r.h));
    const canvas=target||document.createElement("canvas");canvas.width=Math.max(1,Math.round(r.w*scale));canvas.height=Math.max(1,Math.round(r.h*scale));
    canvas.getContext("2d").drawImage(source,r.x,r.y,r.w,r.h,0,0,canvas.width,canvas.height);
    return canvas;
  }
  function capture(source){
    try{
      const canvas=frame(source);
      return deadline(new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error("Could not capture photo")),"image/jpeg",.6)));
    }catch(e){return Promise.reject(e);}
  }
  async function put(id,blob){
    if(!(blob instanceof Blob)||!blob.size)return false;
    pending.set(id,blob);
    try{
      if(files)await deadline(files.writeFile({path:path(id),directory:"LIBRARY",data:await base64(blob),recursive:true}));
      else await transaction("readwrite",store=>store.put(blob,id));
      if(pending.get(id)===blob)pending.delete(id);
      return true;
    }catch(e){return false;}
  }
  async function get(id){
    if(pending.has(id))return pending.get(id);
    if(files){const value=await deadline(files.readFile({path:path(id),directory:"LIBRARY"}));return fromBase64(value.data);}
    return await transaction("readonly",store=>store.get(id))||null;
  }
  async function remove(id){
    pending.delete(id);
    try{if(files)await deadline(files.deleteFile({path:path(id),directory:"LIBRARY"}));else await transaction("readwrite",store=>store.delete(id));}catch(e){}
  }
  async function retry(){let ok=true;for(const [id,blob] of [...pending])if(!await put(id,blob))ok=false;return ok;}
  // Clean orphaned web photos after explicit deletion, including when a page closed before its Undo timer fired.
  async function prune(ids){
    try{
      let keys;
      if(files){
        if(!files.readdir)return;
        const listing=await deadline(files.readdir({path:"kaylers-scanner/photos",directory:"LIBRARY"}));
        keys=listing.files.map(f=>typeof f==="string"?f:f.name).filter(n=>/\.jpg$/.test(n)&&!n.includes("/")).map(n=>decodeURIComponent(n.slice(0,-4)));
      }else keys=await transaction("readonly",store=>store.getAllKeys());
      // Resolve live inventory after reading the keys: a scan can complete while the database opens.
      const keep=new Set(typeof ids==="function"?ids():ids);
      for(const id of keys)if(!keep.has(id))await remove(id);
    }catch(e){}
  }
  root.ScanPhotos={frame,capture,put,get,remove,retry,prune,isPending:id=>pending.has(id)};
})(globalThis);
