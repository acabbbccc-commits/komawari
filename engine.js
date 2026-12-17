/* Browser-local rendering and audio. No uploads or external dependencies. */
(() => {
  'use strict';
  const SW=720,SH=405, TAU=Math.PI*2;
  const stageTop=p=>p.layout==='wide'?0:432;
  const PANEL_DISPLAY_HEIGHT=280;
  const copy=o=>JSON.parse(JSON.stringify(o));
  const num=(v,d=0)=>typeof v==='number'&&Number.isFinite(v)?v:d;
  const cap=(v,l,h)=>Math.max(l,Math.min(h,v));
  const duration=p=>cap(num(p.duration,10),.5,120);
  function initialKey(){
    return {t:0,tween:'hold',camera:{x:0,y:0,zoom:1},sprites:{}};
  }
  function newProject(){
    return {version:1,title:'',duration:10,layout:'short',keys:[initialKey()],spriteLayers:[],lines:[]};
  }
  function blend(a,b,f){
    if(typeof a==='number'&&typeof b==='number')return a+(b-a)*f;
    if(a&&typeof a==='object')return Object.fromEntries(Object.keys(a).map(k=>[k,blend(a[k],b?.[k],f)]));
    return a;
  }
  const FAST_CAMERA_SECONDS=.2;
  function sampleFrame(p,time,editingKey=false){
    const keys=(p.keys||[]).filter(q=>q&&typeof q.t==='number').sort((a,b)=>a.t-b.t);
    if(!keys.length)return {state:initialKey(),keys,index:-1};
    let index=0;
    while(index+1<keys.length&&keys[index+1].t<=time+.000001)index++;
    const a=keys[index],b=keys[index+1];
    const progress=b&&b.t>a.t?cap((time-a.t)/(b.t-a.t),0,1):0;
    // Finish the previous move at the original framing, then cut to the wide shot.
    let target=index+1;
    while(keys[target]?.widePause)target++;
    const next=keys[target]||b;
    // Keep embedded PNGs out of interpolation and newly sampled keys.
    const {spriteAnimations,...scene}=a;
    const state=a.tween==='linear'&&progress>0?blend(scene,next,progress):copy(scene);
    if(a.tween==='camera'&&progress>0){
      const eased=progress*progress*(3-2*progress);
      state.camera=blend(a.camera,next.camera,eased);
    }
    // Start the incoming move on this cue. Show the target directly when editing it.
    const previous=keys[index-1];
    if(!editingKey&&!a.widePause&&previous?.tween==='cameraFast'){
      const travel=Math.min(FAST_CAMERA_SECONDS,(b?.t??duration(p))-a.t);
      if(travel>0&&time<a.t+travel){
        const fraction=cap((time-a.t)/travel,0,1);
        state.camera=blend(previous.camera,state.camera,1-(1-fraction)**2);
      }
    }
    return {state,keys,index};
  }
  const frame=(p,time)=>sampleFrame(p,time).state;
  function insertWidePause(p,at,seconds){
    const ms=t=>Math.round(t*1000);
    const shift=t=>(ms(t)+ms(seconds))/1000;
    if(!Number.isFinite(seconds)||seconds<.1||!Number.isInteger(seconds*10))
      throw Error('長さは0.1秒単位で指定してください。');
    if(shift(p.duration)>60)throw Error('挿入すると動画が60秒を超えます。');
    const t=cap(ms(at)/1000,0,p.duration);
    const exact=p.keys.find(k=>k.t===t);
    const {spriteAnimations,...scene}=exact||frame(p,t);
    const keys=p.keys.map(k=>k.t<t?k:{...k,t:shift(k.t)});
    keys.push({...copy(scene),t,widePause:true,camera:{x:0,y:0,zoom:1},tween:'hold'});
    if(!exact)keys.push({...scene,t:shift(t)});
    if(keys.length>400)throw Error('挿入するとキーの上限（400個）を超えます。');
    const lines=p.lines.map(l=>{
      const move=x=>x>=t?shift(x):x;
      const start=move(l.start),end=l.end>t?shift(l.end):l.end;
      const timing=l.stretchTiming;
      if(!timing)return {...l,start,end};
      const previousEnd=timing.previousEnd>t?shift(timing.previousEnd):timing.previousEnd;
      return {...l,start,end,stretchTiming:{start,end,previousEnd}};
    });
    return {duration:shift(p.duration),keys:keys.sort((a,b)=>a.t-b.t),lines};
  }

  // Keep one editable line and one recording across any number of pauses.
  function lineSegments(p,line){
    const parts=[];
    let start=line.start,elapsed=0;
    function append(end){
      if(end<=start)return;
      parts.push({start,end,elapsed});
      elapsed+=end-start;
    }
    for(const [i,key] of p.keys.entries()){
      if(key.t>=line.end)break;
      if(!key.widePause)continue;
      const until=p.keys[i+1]?.t??p.duration;
      if(until<=start)continue;
      append(key.t);
      start=until;
    }
    append(line.end);
    for(const part of parts)part.total=elapsed;
    return parts;
  }
  const stage=document.createElement('canvas');stage.width=SW;stage.height=SH;
  const art=stage.getContext('2d');
  let ac=null;
  const cache=new Map();
  function getAC(){if(!ac){const AC=window.AudioContext||window.webkitAudioContext;if(!AC)throw Error('このブラウザは音声処理に対応していません。');ac=new AC();}return ac;}
  function put(audio,buf){
    if(cache.size>=36&&!cache.has(audio.data))cache.delete(cache.keys().next().value);
    const entry={buffer:buf};cache.set(audio.data,entry);return entry;
  }
  async function readAudio(audio){
    if(!audio?.data)return null;
    if(cache.has(audio.data))return cache.get(audio.data);
    const dat=audio.data;
    if(typeof dat!=='string'||!dat.startsWith('data:')||dat.length>42e6||!dat.includes(';base64,'))throw Error('保存された音声の形式が正しくありません。');
    const bytes=atob(dat.slice(dat.indexOf(',')+1));const raw=new Uint8Array(bytes.length);
    for(let i=0;i<bytes.length;i++)raw[i]=bytes.charCodeAt(i);
    return put(audio,await getAC().decodeAudioData(raw.buffer));
  }
  async function loadAudio(file){
    if(!file||file.size>30e6)throw Error('音声ファイルは1本につき30 MBまでです。');
    try {
      const buf=await getAC().decodeAudioData(await file.arrayBuffer());
      const data=await new Promise((res,rej)=>{const fr=new FileReader();fr.onload=()=>res(fr.result);fr.onerror=rej;fr.readAsDataURL(file);});
      const out={name:file.name,data,duration:buf.duration};put(out,buf);return out;
    } catch(e){throw Error('音声を読み込めません。PCM WAVまたはMP3でお試しください。');}
  }
  // PNG assets persist inside saved projects when imported, and ship with the
  // app when selected from its catalog. Never load external or project URLs.
  const spriteImages=new Map();
  const layerImages=new WeakMap();
  const SPRITE_ANIMATION=Object.freeze({maxFrames:26,defaultIntervalMs:250,minIntervalMs:50,maxIntervalMs:5000});
  const MAX_PNG_BYTES=4*1024*1024;
  const MAX_OVERFLOW_PNG_BYTES=16*1024*1024;
  const PNG_HEADER=[137,80,78,71,13,10,26,10];
  const safePNG=(src,maxLength=5600000)=>typeof src==='string'&&src.length<=maxLength&&/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/i.test(src);
  function getSpriteAsset(layer){
    if(!layer||typeof layer!=='object')return null;
    if(layer.data){
      if(!safePNG(layer.data))return null;
      const minWidth=isImportedPanel(layer)||partPanel(layer.id) ? .05 : 18;
      return {name:String(layer.name||'読み込みPNG').slice(0,80),src:layer.data,width:cap(num(layer.width,160),minWidth,680)};
    }
    const a=(window.PropCatalog||[]).find(a=>a.id===layer.assetId);
    if(!a||!/^props\/[\w-]+\.png$/.test(a.src))return null;
    return {name:String(layer.name||a.name),src:a.src,width:cap(num(layer.width,num(a.width,140)),18,680)};
  }
  function loadSprite(src){
    if(spriteImages.has(src))return spriteImages.get(src);
    if(spriteImages.size>=90)spriteImages.delete(spriteImages.keys().next().value);
    const img=new Image();const entry={img,ready:false,wait:null,failed:false};
    entry.wait=new Promise(resolve=>{
      img.onload=()=>{
        entry.ready=img.naturalWidth>0;resolve(entry.ready);
        if(typeof window.dispatchEvent==='function'&&typeof CustomEvent!=='undefined')window.dispatchEvent(new CustomEvent('studio:assetready'));
      };
      img.onerror=()=>{entry.failed=true;resolve(false);};
      img.src=src;
    });
    spriteImages.set(src,entry);return entry;
  }
  function loadLayerImage(asset,src,embedded=false){
    const cached=layerImages.get(asset);
    if(cached&&cached.src===src)return cached.entry;
    if(embedded&&!safePNG(src))return null;
    const entry=loadSprite(src);
    layerImages.set(asset,{src,entry});
    return entry;
  }
  function normalizeSpriteAnimation(value){
    if(!Array.isArray(value?.frames))return null;
    const frames=value.frames.slice(0,SPRITE_ANIMATION.maxFrames-1).flatMap(frame=>
      safePNG(frame?.data)?[{name:String(frame.name||'PNG').slice(0,80),data:frame.data}]:[]);
    if(!frames.length)return null;
    const {defaultIntervalMs,minIntervalMs,maxIntervalMs}=SPRITE_ANIMATION;
    const intervalMs=cap(Math.round(num(value.intervalMs,defaultIntervalMs)),minIntervalMs,maxIntervalMs);
    return {intervalMs,frames};
  }
  async function prepareSprites(p){
    const layers=Array.isArray(p?.spriteLayers)?p.spriteLayers.slice(0,MAX_SPRITES):[];
    const pending=layers.flatMap(layer=>{
      const a=getSpriteAsset(layer);
      if(!a)return [false];
      const images=[loadLayerImage(layer,a.src).wait];
      if(isImportedPanel(layer)&&layer.overflow)images.push(loadLayerImage(layer.overflow,layer.overflow.png).wait);
      for(const frame of layer.animation?.frames||[])
        images.push(frame&&loadLayerImage(frame,frame.data,true)?.wait);
      return images;
    });
    for(const key of p.keys||[]){
      for(const animation of Object.values(key.spriteAnimations||{})){
        for(const frame of animation?.frames||[])pending.push(frame&&loadLayerImage(frame,frame.data,true)?.wait);
      }
    }
    return (await Promise.all(pending)).every(Boolean);
  }
  function pngDimensions(bytes){
    if(bytes.length<24||PNG_HEADER.some((n,i)=>bytes[i]!==n)||String.fromCharCode(...bytes.slice(12,16))!=='IHDR')
      throw Error('PNG画像を選んでください。');
    const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    return {width:v.getUint32(16),height:v.getUint32(20)};
  }
  function panelPNGSize(data,maxBytes){
    if(!safePNG(data,22+4*Math.ceil(maxBytes/3)))throw Error('PNGの形式または容量が正しくありません。');
    const body=data.slice(data.indexOf(',')+1);
    const padding=body.endsWith('==')?2:body.endsWith('=')?1:0;
    if(body.length%4)throw Error('PNGのBase64データが正しくありません。');
    if(body.length/4*3-padding>maxBytes)throw Error(`PNGは1枚につき${maxBytes/1024/1024} MiBまでです。`);
    const png=pngDimensions(Uint8Array.from(atob(body.slice(0,32)),char=>char.charCodeAt(0)));
    if(!atob(body.slice(-20)).endsWith('\0\0\0\0IEND\xAE\x42\x60\x82'))throw Error('PNGデータが途中で切れています。');
    return png;
  }
  async function decodePanelPNG(data,width,height){
    const entry=loadSprite(data);
    if(!await entry.wait||entry.img.naturalWidth!==width||entry.img.naturalHeight!==height)
      throw Error('PNGを読み込めませんでした。');
  }
  async function preparePanelPNG(data){
    const png=panelPNGSize(data,MAX_PNG_BYTES);
    const {width,height}=png;
    if(!width||!height||width>4096||height>4096)
      throw Error('コマ画像の幅・高さはそれぞれ1〜4096ピクセルにしてください。');
    await decodePanelPNG(data,width,height);
    return png;
  }
  function panelDisplayWidth(width,height){
    return Math.min(SW,width*PANEL_DISPLAY_HEIGHT/height);
  }
  function panelOverflow(value,panelData){
    const frame=panelPNGSize(panelData,MAX_PNG_BYTES);
    const {png,x,y}=value||{};
    const {width,height}=panelPNGSize(png,MAX_OVERFLOW_PNG_BYTES);
    if(!Number.isInteger(x)||!Number.isInteger(y)||x>0||y>0||
       width>4096||height>4096||x+width<frame.width||y+height<frame.height)
      throw Error('枠外付きPNGの寸法または初期枠の位置が正しくありません。');
    return {png,x,y,width,height};
  }
  async function preparePanelOverflow(value,panelData){
    const overflow=panelOverflow(value,panelData);
    await decodePanelPNG(overflow.png,overflow.width,overflow.height);
    return overflow;
  }
  async function loadPNG(file){
    if(!file||file.size<24||file.size>MAX_PNG_BYTES)throw Error('PNGは1枚につき4 MBまで読み込めます。');
    const bytes=new Uint8Array(await file.slice(0,24).arrayBuffer());
    const {width:w,height:h}=pngDimensions(bytes);
    if(!w||!h||w>4096||h>4096)throw Error('PNGの幅・高さは4096ピクセルまでです。');
    const blob=new Blob([file],{type:'image/png'});
    const data=await new Promise((resolve,reject)=>{const fr=new FileReader();fr.onload=()=>resolve(fr.result);fr.onerror=()=>reject(Error('PNGを読み込めませんでした。'));fr.readAsDataURL(blob);});
    if(!safePNG(data)||!await loadSprite(data).wait)throw Error('PNGを読み込めませんでした。');
    return {name:String(file.name||'画像').replace(/\.png$/i,'').slice(0,80),data,width:Math.round(cap(Math.min(230,w/h*175),30,230))};
  }
  // Imported panels keep these layer IDs when saved as a komawari project.
  const MAX_SPRITES=128;
  const partPanel=id=>/^(panel-[1-9]\d*)-part-\d+$/.exec(id)?.[1];
  const isImportedPanel=layer=>layer?.assetId==='local'&&/^panel-[1-9]\d*$/.test(layer.id);
  const spriteMotions=Object.freeze({
    bounce:'ゆっくり跳ね',quick:'急ぎ跳ね',shake:'小刻み上下震え',
    roll90:'横転（90度回転）',roll:'横転（180度向きが変わる）',rollShake:'横転後震え'
  });
  function spriteMotion(keys,index,id,time,height){
    const motion=keys[index].sprites[id].motion;
    let start=index;
    while(start>0){
      const prev=keys[start-1].sprites?.[id];
      if(prev?.motion!==motion||prev.visible===false)break;
      start--;
    }
    const t=Math.max(0,time-keys[start].t);
    const shake=s=>cap(height*.025,2,6)*Math.sin(TAU*8*s);
    if(motion==='bounce'||motion==='quick'){
      const phase=(t/(motion==='quick' ? .34 : 1))%1;
      return {dy:-cap(height*.18,10,46)*4*phase*(1-phase),angle:0};
    }
    if(motion==='shake')return {dy:shake(t),angle:0};
    const u=Math.min(1,t/.45);
    const angle=motion==='roll90'?Math.PI/2:Math.PI;
    return {dy:motion==='rollShake'&&t>.45?shake(t-.45):0,angle:angle*u*u*(3-2*u)};
  }
  function spriteAnimationFrame(layer,keys,index,time){
    const overrides=keys[index]?.spriteAnimations;
    const local=Object.hasOwn(overrides||{},layer.id);
    const animation=local?overrides[layer.id]:layer.animation;
    if(!animation?.frames?.length)return null;
    let start=index;
    while(!local&&start>0){
      const sprites=keys[start-1].sprites;
      const placement=Object.hasOwn(sprites||{},layer.id)?sprites[layer.id]:null;
      if(!placement||placement.visible===false)break;
      start--;
    }
    const elapsedMs=Math.max(0,(time-keys[start].t)*1000);
    const frameIndex=Math.floor((elapsedMs+.000001)/animation.intervalMs)%(animation.frames.length+1);
    return animation.frames[frameIndex-1];
  }
  function visibleSprites(p,{state:st,keys,index},time){
    const list=Array.isArray(p.spriteLayers)?p.spriteLayers.slice(0,MAX_SPRITES):[];
    const fillPanels=p.layout==='wide'&&p.fillPanels===true;
    const sprites=[];
    for(const layer of list){
      if(typeof layer?.id!=='string'||!Object.hasOwn(st.sprites||{},layer.id))continue;
      const q=st.sprites[layer.id];
      if(!q||q.visible===false)continue;
      const alpha=cap(num(q.opacity,1),0,1);if(alpha<=0)continue;
      const a=getSpriteAsset(layer);if(!a)continue;
      const {img,ready}=loadLayerImage(layer,a.src);if(!ready)continue;
      const imported=isImportedPanel(layer);
      let w=a.width*cap(num(q.scale,1),.03,8), h=w*img.naturalHeight/img.naturalWidth;
      const parentId=partPanel(layer.id);
      let y=cap(num(q.y,200),parentId?-4096:-1000,parentId?4096:1405);
      if(fillPanels&&imported){
        // Keep position and scale edits relative to the imported placement.
        const scale=w/panelDisplayWidth(img.naturalWidth,img.naturalHeight);
        w=SW*scale;h=SH*scale;
        y+=(SH-PANEL_DISPLAY_HEIGHT)/2;
      }
      const x=cap(num(q.x,360),parentId?-4096:-1000,parentId?4096:1700);
      let rotation=num(q.rotation)*Math.PI/180;
      if(Object.hasOwn(spriteMotions,q.motion)){
        const offset=spriteMotion(keys,index,layer.id,time,h);
        y+=offset.dy;
        rotation+=offset.angle;
      }
      const base={img,left:-w/2,top:-h/2,width:w,height:h};
      const frame=spriteAnimationFrame(layer,keys,index,time);
      const alternate=frame&&loadLayerImage(frame,frame.data,true);
      let animationFrame;
      if(alternate?.ready){
        // Fit the alternate image inside A's bounds before applying the stage scale.
        const ratio=(alternate.img.naturalWidth/alternate.img.naturalHeight)/(img.naturalWidth/img.naturalHeight);
        const width=w*Math.min(1,ratio),height=h*Math.min(1,1/ratio);
        animationFrame={img:alternate.img,left:-width/2,top:-height/2,width,height};
      }
      let expanded;
      if(imported&&layer.overflow){
        const {png,x,y}=layer.overflow;
        const extra=loadLayerImage(layer.overflow,png);
        if(extra.ready){
          const sx=w/img.naturalWidth, sy=h/img.naturalHeight;
          expanded={img:extra.img,left:base.left+x*sx,top:base.top+y*sy,
            width:extra.img.naturalWidth*sx,height:extra.img.naturalHeight*sy};
        }
      }
      const frameOverlay=parentId && layer.name===parentId.slice('panel-'.length)+'コマ目・枠・固定字幕';
      sprites.push({id:layer.id,parentId,frameOverlay,base,expanded,animationFrame,imported,x,y,rotation,alpha,plane:q.layer==='back'?'back':'front'});
    }
    const panels=new Map(sprites.filter(s=>s.imported).map(s=>[s.id,s]));
    for(const sprite of sprites){
      const parent=panels.get(sprite.parentId);
      if(!parent)continue;
      sprite.parent=parent;
      // Keep the white panel behind parts sent to the back plane.
      if(sprite.plane==='back')parent.plane='back';
      const scale=parent.base.height/PANEL_DISPLAY_HEIGHT;
      const x=(sprite.x-SW/2)*scale,y=(sprite.y-PANEL_DISPLAY_HEIGHT/2)*scale;
      const cos=Math.abs(Math.cos(sprite.rotation)),sin=Math.abs(Math.sin(sprite.rotation));
      const dx=(sprite.base.width*cos+sprite.base.height*sin)*scale/2;
      const dy=(sprite.base.width*sin+sprite.base.height*cos)*scale/2;
      const box=parent.panBounds||parent.base;
      const left=Math.min(box.left,x-dx),top=Math.min(box.top,y-dy);
      parent.panBounds={left,top,width:Math.max(box.left+box.width,x+dx)-left,
        height:Math.max(box.top+box.height,y+dy)-top};
    }
    return sprites;
  }
  const unframedOverlays=new WeakMap();
  function withoutPanelBorder(img){
    if(unframedOverlays.has(img))return unframedOverlays.get(img);
    // Yonkoma v2 paints a 3px border at 2x on the same PNG as fixed captions.
    // Copy the interior once so resampling cannot pull in dark edge pixels.
    const canvas=document.createElement('canvas'), inset=6;
    canvas.width=img.naturalWidth;
    canvas.height=img.naturalHeight;
    const w=canvas.width-2*inset,h=canvas.height-2*inset;
    canvas.getContext('2d').drawImage(img,inset,inset,w,h,inset,inset,w,h);
    unframedOverlays.set(img,canvas);
    return canvas;
  }
  function drawSprites(ctx,sprites,plane,zoom){
    for(const sprite of sprites){
      if(sprite.plane!==plane)continue;
      const {img,left,top,width,height}=sprite.animationFrame||(zoom>1&&sprite.expanded)||sprite.base;
      ctx.save();ctx.globalAlpha=sprite.alpha;
      const parent=sprite.parent;
      if(parent){
        // Part keys use the original 16:9 panel placement as their coordinate system.
        ctx.translate(parent.x,parent.y);
        ctx.rotate(parent.rotation);
        const {width:w,height:h}=parent.base;
        if(zoom<=1){
          ctx.beginPath();ctx.rect(-w/2,-h/2,w,h);ctx.clip();
        }
        ctx.scale(h/PANEL_DISPLAY_HEIGHT,h/PANEL_DISPLAY_HEIGHT);
        ctx.translate(-SW/2,-PANEL_DISPLAY_HEIGHT/2);
        ctx.globalAlpha*=parent.alpha;
      }
      ctx.translate(sprite.x,sprite.y);
      ctx.rotate(sprite.rotation);
      const hideBorder=zoom>1&&parent&&sprite.frameOverlay&&!sprite.animationFrame
        &&img.naturalWidth===800&&img.naturalHeight===450;
      ctx.drawImage(hideBorder?withoutPanelBorder(img):img,left,top,width,height);
      ctx.restore();
    }
  }
  const visiblePanel=sprites=>sprites.findLast(s=>s.imported&&s.plane==='front')||sprites.findLast(s=>s.imported);
  function overlaps(l,t){return num(l.start)<=t&&t<num(l.end);}
  const audioStart=(l,part)=>part.start-part.elapsed+Math.max(0,num(l.audioDelayMs))/1000;
  const FONT='"Yu Gothic", "Noto Sans CJK JP", "Hiragino Kaku Gothic ProN", Meiryo, sans-serif';
  const CAPTION_WIDTH=620, CAPTION_LINES=2;
  const DEFAULT_CAPTION_COLOR='#ffffff';
  const normalizeCaptionColor=color=>typeof color==='string'&&/^#[0-9a-f]{6}$/i.test(color)?color.toLowerCase():null;
  const graphemes=new Intl.Segmenter('ja',{granularity:'grapheme'});
  const captionCache=new WeakMap();
  function text(ctx,words,x,y,size,maxW,edge,col='#fff'){
    ctx.font='900 '+size+'px '+FONT;ctx.lineJoin='round';ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.strokeStyle=edge;ctx.lineWidth=size*.18;ctx.strokeText(words,x,y,maxW);
    ctx.fillStyle=col;ctx.fillText(words,x,y,maxW);
  }
  function wrap(ctx,s,max,n=2){
    const lines=[];let line='';
    for (const {segment:c} of graphemes.segment(s)){
      if(c==='\n'||(line&&ctx.measureText(line+c).width>max)){lines.push(line);line=c==='\n'?'':c;if(lines.length>=n)return lines;}
      else line+=c;
    }
    if(line)lines.push(line);return lines.slice(0,n);
  }
  function captionLayout(ctx,line){
    const words=String(line.text);
    const cached=captionCache.get(line);
    if(cached?.words===words)return cached;
    const size=words.length>28?34:42;
    ctx.font='900 '+size+'px '+FONT;
    const rows=wrap(ctx,words.replace(/\r\n?/g,'\n'),CAPTION_WIDTH,Infinity);
    const pages=[];
    for(let i=0;i<rows.length;i+=CAPTION_LINES){
      const page=rows.slice(i,i+CAPTION_LINES);
      if(page.some(row=>row.trim()))pages.push(page);
    }
    const layout={words,size,pages};
    captionCache.set(line,layout);
    return layout;
  }
  const renderTime=(p,t)=>cap(num(t),0,Math.max(0,duration(p)-1/1200));
  function stageCamera(c){
    return {x:cap(num(c?.x),-900,900),y:cap(num(c?.y),-600,600),zoom:cap(num(c?.zoom,1),.25,4)};
  }
  function fitCameraToPanel(camera,panel){
    const {x,y,zoom}=camera;
    if(!panel||zoom<=1)return camera;
    const {left,top,width,height}=panel.panBounds||panel.expanded||panel.base;
    const cos=Math.cos(panel.rotation), sin=Math.sin(panel.rotation);
    const cx=SW/2-x/zoom-panel.x, cy=SH/2-y/zoom-panel.y;
    // Project the output frame into the panel's local axes, including rotation.
    const halfW=Math.min(width/2,(SW*Math.abs(cos)+SH*Math.abs(sin))/(2*zoom));
    const halfH=Math.min(height/2,(SW*Math.abs(sin)+SH*Math.abs(cos))/(2*zoom));
    const localX=cx*cos+cy*sin, localY=-cx*sin+cy*cos;
    const u=cap(localX,left+halfW,left+width-halfW);
    const v=cap(localY,top+halfH,top+height-halfH);
    if(u===localX&&v===localY)return camera;
    return {x:(SW/2-panel.x-u*cos+v*sin)*zoom,y:(SH/2-panel.y-u*sin-v*cos)*zoom,zoom};
  }
  function cameraProgress(p,keys,index,time,effect){
    let start=index,end=index+1;
    while(keys[start-1]?.camera?.[effect])start--;
    while(keys[end]?.camera?.[effect])end++;
    const span=(keys[end]?.t??duration(p))-keys[start].t;
    return cap((time-keys[start].t)/Math.max(.001,span),0,1);
  }
  function cameraView(p,{state,keys,index},time,panel){
    const camera=stageCamera(state.camera);
    const effects=keys[index]?.camera;
    if(effects?.stepZoom){
      const progress=cameraProgress(p,keys,index,time,'stepZoom');
      const ease=t=>t*t*(3-2*t);
      const steps=ease(cap(progress*4,0,1))+ease(cap((progress-.5)*4,0,1));
      // Keep the selected focal point centered and reserve room for both steps.
      const limit=4/(effects.pan?1.12:1);
      const target=Math.max(camera.zoom,Math.min(camera.zoom*1.5,limit));
      const zoom=camera.zoom+(target-camera.zoom)*steps/2;
      const factor=zoom/camera.zoom;
      camera.x*=factor;
      camera.y*=factor;
      camera.zoom=zoom;
    }
    if(!effects?.pan)return fitCameraToPanel(camera,panel);
    const u=cameraProgress(p,keys,index,time,'pan');
    // Leave room for a horizontal sweep when starting at normal magnification.
    camera.zoom=Math.min(4,camera.zoom*1.12);
    const center=fitCameraToPanel(camera,panel);
    const view={...center,x:center.x+SW*.05*(1-2*u*u*(3-2*u))};
    const bounds=panel?.panBounds||panel?.expanded||panel?.base;
    return bounds?.width*camera.zoom>SW ? fitCameraToPanel(view,panel) : view;
  }
  function cameraForPoint(p,t,x,y,zoom,editingKey=false){
    y-=stageTop(p);
    if(x<0||x>=SW||y<0||y>=SH)return null;
    const time=renderTime(p,t),sample=sampleFrame(p,time,editingKey);
    const panel=visiblePanel(visibleSprites(p,sample,time));
    const c=cameraView(p,sample,time,panel);
    const scale=zoom/c.zoom;
    const target=fitCameraToPanel({x:(SW/2+c.x-x)*scale,y:(SH/2+c.y-y)*scale,zoom},panel);
    return {
      x:cap(Math.round(target.x),-720,720),
      y:cap(Math.round(target.y),-405,405),
      zoom
    };
  }
  function render(canvas,p,t,editingKey=false){
    if(!canvas||!p)return;
    t=renderTime(p,t);
    const sample=sampleFrame(p,t,editingKey);
    art.setTransform(1,0,0,1,0,0);
    art.fillStyle='#29272d';art.fillRect(0,0,SW,SH);
    art.save();
    const sprites=visibleSprites(p,sample,t), panel=visiblePanel(sprites);
    const c=cameraView(p,sample,t,panel);
    art.translate(SW/2+c.x,SH/2+c.y);
    art.scale(c.zoom,c.zoom);art.translate(-SW/2,-SH/2);
    drawSprites(art,sprites,'back',c.zoom);
    drawSprites(art,sprites,'front',c.zoom);
    art.restore();
    const short=p.layout!=='wide', height=short?1280:SH, top=stageTop(p);
    if(canvas.width!==SW)canvas.width=SW;
    if(canvas.height!==height)canvas.height=height;
    const ctx=canvas.getContext('2d');
    ctx.setTransform(1,0,0,1,0,0);
    ctx.fillStyle='#29272d';ctx.fillRect(0,0,SW,height);
    if(short){
      const s=1280/405;
      ctx.save();
      ctx.filter='blur(11px) brightness(0.29)';
      ctx.drawImage(stage,(SW-SW*s)/2,-4,SW*s,1288);
      ctx.restore();
      ctx.drawImage(stage,0,top);
      const title=String(p.title||'').slice(0,75);ctx.font='900 58px '+FONT;
      const tl=wrap(ctx,title,555,2);tl.forEach((v,i)=>text(ctx,v,360,tl.length===1?350:310+64*i,58,640,'#202026'));
    }else ctx.drawImage(stage,0,0);
    const l=p.lines?.findLast(line=>line.text&&overlaps(line,t));
    const part=l&&lineSegments(p,l).find(segment=>overlaps(segment,t));
    if(part){
      const {size,pages}=captionLayout(ctx,l);
      const color=normalizeCaptionColor(l.captionColor)||DEFAULT_CAPTION_COLOR;
      const progress=(t-part.start+part.elapsed)/part.total;
      const ls=pages[Math.min(pages.length-1,Math.floor(progress*pages.length))]||[];
      if(panel){
        const scale=panel.base.width/(CAPTION_WIDTH+60);
        ctx.save();
        ctx.beginPath();ctx.rect(0,top,SW,SH);ctx.clip();
        ctx.translate(panel.x,top+panel.y);ctx.rotate(panel.rotation);
        ctx.translate(0,panel.base.height/2);ctx.scale(scale,scale);
      }
      const x=panel?0:SW/2, base=panel?-35:top+358;
      ls.forEach((v,i)=>{
        const yy=base-((ls.length-1-i)*45);
        text(ctx,v,x,yy,size,660,l.speaker===0?'#a17bc3':'#74a987',color);
        ctx.lineWidth=3.5;ctx.strokeStyle='#262228';
        ctx.strokeText(v,x,yy,660);ctx.fillText(v,x,yy,660);
      });
      if(panel)ctx.restore();
    }
  }
  async function prepare(p){
    const track=(p.lines||[]).filter(l=>l.audio?.data);
    return Promise.all(track.map(async l=>({l,e:await readAudio(l.audio),parts:lineSegments(p,l)})));
  }
  function schedule(ctx,entries,dst,start,startOffset,until){
    const sources=[];
    for(const {l,e,parts} of entries)for(const part of parts){
      const ls=audioStart(l,part),end=Math.min(part.end,until),real=Math.max(startOffset,part.start,ls),off=real-ls;
      const interval=Math.min(end-real,e.buffer.duration-off);
      if(interval<=0)continue;
      const src=ctx.createBufferSource();src.buffer=e.buffer;
      const g=ctx.createGain();const volume=cap(num(l.gain,1),0,2);
      const onset=start+real-startOffset;
      g.gain.setValueAtTime(0,onset);g.gain.linearRampToValueAtTime(volume,onset+Math.min(.008,interval/3));
      g.gain.setValueAtTime(volume,onset+interval-Math.min(.015,interval/3));g.gain.linearRampToValueAtTime(0,onset+interval);
      src.connect(g);g.connect(dst);src.start(onset,off,interval);
      src.onended=()=>{src.disconnect();g.disconnect();};
      sources.push(src);
    }
    return sources;
  }
  async function play(canvas,p,time,onTime=()=>{},onEnd=()=>{}){
    const stopAt=duration(p);const from=cap(num(time),0,stopAt-.001);
    const hasAudio=(p.lines||[]).some(l=>l.audio?.data);
    const ctx=hasAudio?getAC():null;
    if(ctx)await ctx.resume();
    const [entries]=await Promise.all([prepare(p),prepareSprites(p)]);
    const begin=ctx?ctx.currentTime+.04:performance.now()/1000;
    const srcs=ctx?schedule(ctx,entries,ctx.destination,begin,from,stopAt):[];
    let id=0,stopped=false;
    const stop=()=>{if(stopped)return;stopped=true;cancelAnimationFrame(id);for(const s of srcs)try{s.stop();}catch{}};
    const tick=()=>{if(stopped)return;const t=cap(from+(ctx?ctx.currentTime:performance.now()/1000)-begin,from,stopAt);
      render(canvas,p,t);onTime(t);if(t>=stopAt){stop();onEnd();}else id=requestAnimationFrame(tick);};
    render(canvas,p,from);id=requestAnimationFrame(tick);return stop;
  }
  async function exportVideo(canvas,p,onProgress=()=>{}){
    if(!('MediaRecorder' in window)||!HTMLCanvasElement.prototype.captureStream)throw Error('動画書き出しは Chrome または Edge でお試しください。');
    const hasAudio=(p.lines||[]).some(l=>l.audio?.data);
    const ctx=hasAudio?getAC():null;if(ctx)await ctx.resume();
    const [entries,imagesReady]=await Promise.all([prepare(p),prepareSprites(p)]);
    if(!imagesReady)throw Error('読み込めないPNG素材があります。素材を確認してください。');
    const times=duration(p);
    // A file: catalog image can leave both canvases tainted across projects.
    if(window.location?.protocol==='file:'){
      stage.width=SW;
      canvas.width=SW;
    }
    render(canvas,p,0);
    let stream;
    try{stream=canvas.captureStream(24);}
    catch(error){
      if(error.name==='SecurityError'&&window.location?.protocol==='file:')
        throw Error('同梱PNGを使う場合はローカルサーバー経由で開くか、「端末のPNGを追加」で画像を読み込んでください。');
      throw error;
    }
    const dst=ctx?ctx.createMediaStreamDestination():null;
    if(dst)dst.stream.getAudioTracks().forEach(t=>stream.addTrack(t));
    const mime=['video/webm;codecs=vp8,opus','video/webm;codecs=vp9,opus','video/webm'].find(t=>MediaRecorder.isTypeSupported(t));
    if(!mime){stream.getTracks().forEach(t=>t.stop());throw Error('WebM書き出しは Chrome または Edge でお試しください。');}
    let rec;
    try{rec=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:3500000,audioBitsPerSecond:128000});}
    catch(e){stream.getTracks().forEach(t=>t.stop());throw e;}
    return new Promise((resolve,reject)=>{
      const chunks=[];let sources=[],req=0,timeout=0,settled=false,begin=0,vstart=0;
      const clean=()=>{cancelAnimationFrame(req);clearTimeout(timeout);for(const s of sources)try{s.stop();}catch{}stream.getTracks().forEach(track=>track.stop());};
      const fail=e=>{if(settled)return;settled=true;try{if(rec.state!=='inactive')rec.stop();}catch{}clean();reject(e);};
      rec.ondataavailable=e=>{if(e.data?.size)chunks.push(e.data);};
      rec.onerror=e=>fail(e.error||Error('動画の書き出しに失敗しました。'));
      rec.onstop=()=>{if(settled)return;settled=true;clean();if(!chunks.length){reject(Error('空の動画が生成されました。もう一度お試しください。'));return;}onProgress(1);resolve(new Blob(chunks,{type:'video/webm'}));};
      const loop=()=>{if(settled)return;const t=cap(ctx?ctx.currentTime-begin:(performance.now()-vstart)/1000,0,times);
        render(canvas,p,t);onProgress(t/times);
        if(t>=times){if(rec.state!=='inactive')rec.stop();}
        else req=requestAnimationFrame(loop);
      };
      try{
        rec.start(250);begin=ctx?ctx.currentTime+.035:0;vstart=performance.now();
        if(ctx)sources=schedule(ctx,entries,dst,begin,0,times);
        timeout=setTimeout(()=>{if(rec.state!=='inactive')fail(Error('書き出し中はこのタブを手前に表示してください。'));},(times+7)*1000);
        req=requestAnimationFrame(loop);
      }catch(e){fail(e);}
    });
  }
  function download(blob,name){
    const href=URL.createObjectURL(blob);
    const a=document.createElement('a');a.href=href;a.download=name;
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(href),30000);
  }
  window.Studio={insertWidePause,lineSegments,spriteMotions,MAX_SPRITES,partPanel,initialKey,newProject,duration,frame,render,cameraForPoint,loadAudio,play,exportVideo,download,readAudio,loadPNG,prepareSprites,getSpriteAsset,preparePanelPNG,panelOverflow,preparePanelOverflow,isImportedPanel,panelDisplayWidth,PANEL_DISPLAY_HEIGHT,DEFAULT_CAPTION_COLOR,normalizeCaptionColor,SPRITE_ANIMATION,normalizeSpriteAnimation};
})();
