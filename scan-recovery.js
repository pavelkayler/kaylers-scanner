// Extra image-only attempts for damaged labels. No text guessing or relaxed checksum checks.
(function(root){
  "use strict";
  // Local contrast for washed-out QR labels under uneven light. Keep the image dimensions/geometry unchanged.
  // Interpolate neighbouring tiles, so artificial tile edges do not become finder patterns.
  function enhanceQr(image){
    const { width:w, height:h, data:d } = image, size=32, cols=Math.ceil(w/size), rows=Math.ceil(h/size);
    const grey=new Uint8Array(w*h), low=new Uint8Array(cols*rows), high=new Uint8Array(cols*rows);
    low.fill(255);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const i=y*w+x, n=(77*d[i*4]+150*d[i*4+1]+29*d[i*4+2])>>8, tile=(y>>5)*cols+(x>>5);
      grey[i]=n; low[tile]=Math.min(low[tile],n); high[tile]=Math.max(high[tile],n);
    }
    const out=new ImageData(w,h), a=out.data, left=new Uint16Array(w), mix=new Float32Array(w);
    for(let x=0;x<w;x++){ const tx=Math.max(0,Math.min(cols-1,x/size-.5)); left[x]=Math.floor(tx); mix[x]=tx-left[x]; }
    for(let y=0;y<h;y++){
      const ty=Math.max(0,Math.min(rows-1,y/size-.5)), y0=Math.floor(ty), y1=Math.min(rows-1,y0+1), dy=ty-y0;
      for(let x=0;x<w;x++){
        const x0=left[x], x1=Math.min(cols-1,x0+1), dx=mix[x], t0=y0*cols, t1=y1*cols;
        const lo=(low[t0+x0]*(1-dx)+low[t0+x1]*dx)*(1-dy)+(low[t1+x0]*(1-dx)+low[t1+x1]*dx)*dy;
        const hi=(high[t0+x0]*(1-dx)+high[t0+x1]*dx)*(1-dy)+(high[t1+x0]*(1-dx)+high[t1+x1]*dx)*dy;
        const value=hi-lo>=6 ? Math.max(0,Math.min(255,(grey[y*w+x]-lo)*255/(hi-lo))) : grey[y*w+x];
        const i=(y*w+x)*4; a[i]=a[i+1]=a[i+2]=value; a[i+3]=255;
      }
    }
    return out;
  }
  function smoothLines(image, axis){
    const { width:w, height:h, data:d } = image, grey = new Uint8Array(w * h);
    for(let i=0;i<grey.length;i++) grey[i] = (77*d[i*4] + 150*d[i*4+1] + 29*d[i*4+2]) >> 8;
    const out = new ImageData(w,h), a = out.data, vertical = axis === "y";
    const length = vertical ? h : w, lines = vertical ? w : h, radius = Math.min(12, length - 1);
    for(let line=0;line<lines;line++){
      const index = n => vertical ? n*w + line : line*w + n;
      let sum = 0;
      for(let n=0;n<=radius;n++) sum += grey[index(n)];
      for(let n=0;n<length;n++){
        if(n){
          if(n+radius<length) sum += grey[index(n+radius)];
          if(n-radius-1>=0) sum -= grey[index(n-radius-1)];
        }
        const value = sum / (Math.min(length-1,n+radius) - Math.max(0,n-radius) + 1), i = index(n)*4;
        a[i] = a[i+1] = a[i+2] = value; a[i+3] = 255;
      }
    }
    return out;
  }

  // Project the detected quadrilateral to a small square and compensate a gentle bow.
  // Both signs and both local axes are tried; this cannot reconstruct hidden or missing modules.
  const BENDS = [
    { axis:"y", amount:.08 }, { axis:"x", amount:.08 },
    { axis:"y", amount:-.08 }, { axis:"x", amount:-.08 },
    { axis:"y", amount:.16 }, { axis:"x", amount:.16 },
    { axis:"y", amount:-.16 }, { axis:"x", amount:-.16 }
  ];
  function quadrilateral(image, position){
    if(!position) return null;
    const points = [position.topLeft,position.topRight,position.bottomRight,position.bottomLeft];
    if(points.some(p => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < -2 || p.y < -2 || p.x > image.width+2 || p.y > image.height+2)) return null;
    const area = Math.abs(points.reduce((n,p,i) => n + p.x*points[(i+1)%4].y - p.y*points[(i+1)%4].x,0))/2;
    if(area < 100) return null;
    return points;
  }
  function unbend(image, position, bend){
    const points=quadrilateral(image,position);
    if(!points) return null;
    const [p0,p1,p2,p3] = points;
    const dx1=p1.x-p2.x, dx2=p3.x-p2.x, dx3=p0.x-p1.x+p2.x-p3.x;
    const dy1=p1.y-p2.y, dy2=p3.y-p2.y, dy3=p0.y-p1.y+p2.y-p3.y;
    const determinant=dx1*dy2-dx2*dy1;
    if(Math.abs(determinant)<1e-6) return null;
    const g=(dx3*dy2-dx2*dy3)/determinant, h=(dx1*dy3-dx3*dy1)/determinant;
    const ax=p1.x-p0.x+g*p1.x, bx=p3.x-p0.x+h*p3.x;
    const ay=p1.y-p0.y+g*p1.y, by=p3.y-p0.y+h*p3.y;
    const size=300, pad=40, span=size-2*pad, out=new ImageData(size,size), a=out.data;
    a.fill(255);
    for(let y=0;y<size;y++) for(let x=0;x<size;x++){
      let u=(x-pad)/span, v=(y-pad)/span;
      // Finder centres lie near one sixth of the side: keep their baseline approximately fixed.
      if(bend.axis === "y") v += bend.amount*(4*u*(1-u)-.5);
      else u += bend.amount*(4*v*(1-v)-.5);
      const den=g*u+h*v+1;
      if(Math.abs(den)<1e-6) continue;
      const sx=Math.round((ax*u+bx*v+p0.x)/den), sy=Math.round((ay*u+by*v+p0.y)/den);
      if(sx<0 || sy<0 || sx>=image.width || sy>=image.height) continue;
      const from=(sy*image.width+sx)*4, to=(y*size+x)*4;
      a[to]=image.data[from]; a[to+1]=image.data[from+1]; a[to+2]=image.data[from+2];
    }
    return out;
  }
  async function readCurved(image, detections, read, active, start=0){
    // Failed payloads can contain arbitrary bytes. Only their geometry is used.
    const candidate = detections.find(r => !r.isValid && /^QRCode(?:Model2)?$/.test(r.format) && quadrilateral(image,r.position));
    if(!candidate) return { next:start };
    const began=Date.now(); let next=start;
    for(let n=0;n<4;n++){
      if(!active() || (n && Date.now()-began>120)) break;
      const input=unbend(image,candidate.position,BENDS[next++ % BENDS.length]);
      if(!input) break;
      // Yield between attempts so Close, backgrounding and zoom changes can cancel this frame.
      await new Promise(resolve => setTimeout(resolve,0));
      if(!active()) break;
      const results=await read(input,{ formats:["QRCodeModel2"], tryHarder:true, tryRotate:true, tryInvert:true, tryDownscale:true, maxNumberOfSymbols:1 });
      if(!active()) break;
      const result=results.find(r => r.isValid && r.text);
      if(result) return { result:Object.assign({},result,{ position:candidate.position }), next };
    }
    return { next };
  }
  root.ScanRecovery = { enhanceQr, smoothLines, unbend, readCurved };
})(globalThis);
