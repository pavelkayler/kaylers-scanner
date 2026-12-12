// Extra image-only attempts for damaged labels. No text guessing or relaxed checksum checks.
(function(root){
  "use strict";
  // Estimate the direction across the bars from gradients, then sample a thin band in that direction.
  // Projective hypotheses compensate changing module widths when a label faces away from the camera.
  function linearAngles(image){
    const {width:w,height:h,data:d}=image, bins=new Float64Array(36), cx=new Float64Array(36), sy=new Float64Array(36);
    const grey=(x,y)=>{const i=(y*w+x)*4;return (77*d[i]+150*d[i+1]+29*d[i+2])/256;};
    for(let y=3;y<h-3;y+=6)for(let x=3;x<w-3;x+=6){
      let gx=0,gy=0;
      for(let n=-3;n<=3;n++){gx+=grey(x+3,y+n)-grey(x-3,y+n);gy+=grey(x+n,y+3)-grey(x+n,y-3);}
      const power=Math.hypot(gx,gy)/7;
      if(power<12)continue;
      const a=(Math.atan2(gy,gx)+Math.PI)%Math.PI, b=Math.floor(a/Math.PI*36)%36;
      const weight=power*(1-.5*Math.min(1,Math.hypot((x-w/2)/w,(y-h/2)/h)));
      bins[b]+=weight;cx[b]+=Math.cos(2*a)*weight;sy[b]+=Math.sin(2*a)*weight;
    }
    const peaks=[];
    for(let k=0;k<2;k++){
      let best=-1,score=0;
      for(let b=0;b<36;b++){
        if(peaks.some(p=>Math.min(Math.abs(p.bin-b),36-Math.abs(p.bin-b))<5))continue;
        let n=0;for(let j=-1;j<=1;j++)n+=bins[(b+j+36)%36];
        if(n>score){best=b;score=n;}
      }
      if(best<0||score<500)break;
      let x=0,y=0;for(let j=-1;j<=1;j++){const b=(best+j+36)%36;x+=cx[b];y+=sy[b];}
      peaks.push({bin:best,angle:.5*Math.atan2(y,x)});
    }
    return peaks.map(p=>p.angle);
  }
  function linearBand(image,angle,offset,q){
    const {width:w,height:h,data:d}=image,ux=Math.cos(angle),uy=Math.sin(angle),nx=-uy,ny=ux;
    const distance=offset*(Math.abs(nx)*w+Math.abs(ny)*h)/2,px=(w-1)/2+nx*distance,py=(h-1)/2+ny*distance;
    let lo=-Infinity,hi=Infinity;
    for(const [p,u,max] of [[px,ux,w-1],[py,uy,h-1]]){
      if(Math.abs(u)<1e-6){if(p<0||p>max)return null;continue;}
      const a=-p/u,b=(max-p)/u;lo=Math.max(lo,Math.min(a,b));hi=Math.min(hi,Math.max(a,b));
    }
    if(hi-lo<100)return null;
    const rawWidth=Math.min(1920,Math.ceil(hi-lo)),profile=new Float32Array(rawWidth);
    let min=255,max=0;
    for(let x=0;x<rawWidth;x++){
      const t=lo+(hi-lo)*x/(rawWidth-1),sx=Math.round(px+ux*t),sy=Math.round(py+uy*t),i=(Math.max(0,Math.min(h-1,sy))*w+Math.max(0,Math.min(w-1,sx)))*4;
      const n=(77*d[i]+150*d[i+1]+29*d[i+2])/256;profile[x]=n;min=Math.min(min,n);max=Math.max(max,n);
    }
    // Warp the label itself, rather than the surrounding empty camera frame. Keep a quiet margin at both ends.
    const threshold=(min+max)/2,inverted=(profile[0]+profile[rawWidth-1])/2<threshold;
    let first=-1,last=-1,transitions=0,previous=false;
    for(let x=0;x<rawWidth;x++){
      const dark=inverted?profile[x]>threshold:profile[x]<threshold;
      if(x&&dark!==previous)transitions++;previous=dark;
      if(dark){if(first<0)first=x;last=x;}
    }
    if(max-min>=6&&transitions>=20&&last-first>=60){
      const oldLo=lo,span=hi-lo,pad=Math.max(16,(last-first)*.05);
      lo=oldLo+span*Math.max(0,first-pad)/(rawWidth-1);hi=oldLo+span*Math.min(rawWidth-1,last+pad)/(rawWidth-1);
    }
    const width=Math.min(1920,Math.ceil((hi-lo)*2)),height=32,out=new ImageData(width,height),a=out.data;
    const point=(x,y)=>{
      const s=Math.max(0,Math.min(1,x/(width-1))),t=lo+(hi-lo)*(1+q)*s/(1+q*s),v=(y/height-.5)*8;
      return {x:Math.max(0,Math.min(w-1,px+ux*t+nx*v)),y:Math.max(0,Math.min(h-1,py+uy*t+ny*v))};
    };
    for(let x=0;x<width;x++){
      let sum=0;
      for(let n=-2;n<=2;n++){
        const p=point(x,height/2+n*4),sx=Math.round(p.x),sy=Math.round(p.y),i=(sy*w+sx)*4;
        sum+=(77*d[i]+150*d[i+1]+29*d[i+2])/256;
      }
      const value=sum/5;
      for(let y=0;y<height;y++){const i=(y*width+x)*4;a[i]=a[i+1]=a[i+2]=value;a[i+3]=255;}
    }
    return {image:out,point};
  }
  async function readLinear(image,read,active,state={}){
    const angles=linearAngles(image);if(!angles.length)return {next:0};
    // Keep the sampling direction stable across the ±90° representation boundary.
    if(state.angle!==undefined&&Math.cos(angles[0]-state.angle)<0)angles[0]+=Math.PI;
    const difference=state.angle===undefined?Infinity:Math.abs(Math.sin(angles[0]-state.angle));
    let next=difference>.18||state.width!==image.width||state.height!==image.height?0:state.next||0;
    const warps=[0,-.5,.5,-.75,1,2],offsets=[0,-.3,.3,-.6,.6],began=Date.now();
    for(let n=0;n<2;n++){
      if(!active()||(n&&Date.now()-began>100))break;
      const i=next++%(angles.length*warps.length*offsets.length),q=warps[i%warps.length];
      const offset=offsets[Math.floor(i/warps.length)%offsets.length],angle=angles[Math.floor(i/(warps.length*offsets.length))];
      await new Promise(resolve=>setTimeout(resolve,0));if(!active())break;
      const band=linearBand(image,angle,offset,q);if(!band)continue;
      const results=await read(band.image,{formats:["EAN13","EAN8","UPCA","UPCE","Code128"],tryHarder:true,tryRotate:true,tryInvert:true,tryDownscale:false,maxNumberOfSymbols:1});
      if(!active())break;
      const r=results.find(r=>r.isValid&&r.text&&r.position);if(!r)continue;
      const xs=Object.values(r.position).map(p=>p.x),left=Math.min(...xs),right=Math.max(...xs);
      const result=Object.assign({},r,{position:{topLeft:band.point(left,0),topRight:band.point(right,0),bottomLeft:band.point(left,32),bottomRight:band.point(right,32)}});
      return {result,next:next-1,angle:angles[0],width:image.width,height:image.height};
    }
    return {next,angle:angles[0],width:image.width,height:image.height};
  }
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
  root.ScanRecovery = { linearAngles, linearBand, readLinear, enhanceQr, smoothLines, unbend, readCurved };
})(globalThis);
