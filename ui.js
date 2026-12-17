(() => {
'use strict';
const Q=(id)=>document.getElementById(id);
const fields=Q('fields'), canvas=Q('preview'), rail=Q('rail'), scrub=Q('scrub');
const fillPanels=Q('fillPanels');
const btn=(t,action,cls='')=>el('button',{type:'button',onclick:action,className:cls},t);
const el=(tag,attrs={},text)=>{const n=document.createElement(tag);Object.assign(n,attrs);if(text!==undefined)n.textContent=text;return n;};
const copy=(o)=>JSON.parse(JSON.stringify(o));
const speakers=['話者A','話者B'];
const projectSizeLimit=130*1024*1024;
const lineLimit=200;
const recordingDragType='application/x-komawari-recording';
const stretch=window.StudioStretch;
const state={tab:'camera',sprite:null,propQuery:'',line:0,t:0,stop:null,playId:0,starting:false,exporting:false};
let p, openRequest=0, draggedRecording;
function msg(s,fail=false){Q('status').textContent=s;Q('status').classList.toggle('warning',fail);}
if(typeof Studio==='undefined'){
 msg('編集機能を読み込めませんでした。ページを再読み込みしてください。',true);return;
}
p=Studio.newProject();
const recentCaptionColorKey='komawari.recentCaptionColors';
const recentCaptionColorLimit=6;
let recentCaptionColors=[];
try{
 const stored=JSON.parse(window.localStorage.getItem(recentCaptionColorKey));
 if(Array.isArray(stored)){
  recentCaptionColors=[...new Set(stored.map(Studio.normalizeCaptionColor).filter(Boolean))].slice(0,recentCaptionColorLimit);
 }
}catch{}
const len=()=>Math.max(.1,Number(Studio.duration(p))||Number(p.duration)||10);
const clamp=(v,l,h)=>Math.max(l,Math.min(h,v));
const rounded=(v)=>Math.round(v*1000)/1000;
const near=(a,b)=>Math.abs(a-b)<.0005;
const selectedKey=()=>p.keys.find(k=>near(k.t,state.t))||null;
const timeText=(x)=>{
 const ms=Math.round(x*1000);return `${String(Math.floor(ms/60000)).padStart(2,'0')}:${String(Math.floor(ms/1000)%60).padStart(2,'0')}.${String(ms%1000).padStart(3,'0')}`;
};
function setClock(t,focus=false){
 state.t=clamp(t,0,len());scrub.value=state.t;
 Q('clock').value=timeText(state.t);Q('playhead').style.left=`${state.t/len()*100}%`;
 const k=selectedKey();
 Q('keyState').textContent=k?`◆ ${k.t.toFixed(3)} 秒のキー`:`${state.t.toFixed(3)} 秒`;
 [...Q('keys').children].forEach(item=>item.classList.toggle('active',k!==null&&near(+item.dataset.time,k.t)));
 if(focus) ins();
}
function paint(){
 Studio.render(canvas,p,state.t,!!selectedKey());
 const wide=p.layout==='wide';
 canvas.classList.toggle('wide',wide);
 Q('formatBadge').textContent=wide?'16:9 / 横型':'9:16 / 縦型';
 fillPanels.hidden=!p.spriteLayers?.some(Studio.isImportedPanel);
 fillPanels.setAttribute('aria-pressed',wide&&p.fillPanels===true);
 Q('audioNotice').textContent=p.lines.some(l=>l.audio)?'取り込んだ録音を再生できます。':'録音を追加するまで無音です。';
}
function stop(){
 state.playId++;
 if(state.stop) state.stop();
 state.stop=null;state.starting=false;
 Q('play').textContent='▶ 再生';Q('play').setAttribute('aria-label','再生');
 Q('play').disabled=state.exporting;
}
function seek(t){
 if(state.exporting)return;
 stop();setClock(t,true);paint();
}
async function play(){
 if(state.exporting||state.starting)return;
 if(state.stop){stop();setClock(state.t,true);paint();return;}
 if(state.t>=len()-.01)setClock(0,true);
 const id=++state.playId;state.starting=true;
 Q('play').disabled=true;
 try{
  const end=()=>{
   if(id!==state.playId)return;
   stop();setClock(len(),true);paint();
  };
  const fn=await Studio.play(canvas,p,state.t,(t)=>{if(id===state.playId)setClock(t);},end);
  if(id!==state.playId){if(typeof fn==='function')fn();return;}
  state.stop=typeof fn==='function'?fn:()=>{};
  Q('play').textContent='Ⅱ 停止';Q('play').setAttribute('aria-label','一時停止');
 }catch(e){if(id===state.playId){stop();msg('再生できませんでした: '+e.message,true);}}
 finally{if(id===state.playId){state.starting=false;Q('play').disabled=false;}}
}
function redraft(){
 scrub.max=len();setClock(state.t);
 timeline();ins();paint();
}
function timeline(){
 const max=len();
 const ticks=Q('ticks'), keys=Q('keys'), lanes=[Q('lineA'),Q('lineB')];
 ticks.replaceChildren();keys.replaceChildren();lanes.forEach(q=>q.replaceChildren());
 rail.querySelectorAll('.tickline').forEach(q=>q.remove());
 const step=max>45?10:max>20?5:max>10?2:1;
 const marks=[];
 for(let t=0;t<max-.15;t+=step) marks.push(t);
 marks.push(max);
 for(const t of marks){
  const last=near(t,max), place=`${t/max*100}%`;
  const n=el('span',{className:'tick'+(last?' last':'')},`${rounded(t)}`);n.style.left=place;ticks.append(n);
  const l=el('span',{className:'tickline'});l.style.left=place;rail.insertBefore(l,Q('playhead'));
 }
 p.keys.forEach((k,i)=>{
  const transition={linear:'次へ補間',camera:'カメラ移動',cameraFast:'カメラ高速移動',hold:'次まで固定'};
  const title=`${k.t.toFixed(3)} 秒・${k.widePause?'引き（字幕なし）':transition[k.tween]}`;
  if(k.widePause){
   const band=el('span',{className:'pause-band',title},'引き');
   band.style.left=`${k.t/max*100}%`;
   band.style.width=`${((p.keys[i+1]?.t??max)-k.t)/max*100}%`;
   keys.append(band);
  }
  const b=btn('◆',(e)=>{e.stopPropagation();if(state.exporting)return; if(state.tab==='lines'||state.tab==='project')tab('camera',false);seek(k.t);},'marker');
  b.title=title;b.setAttribute('aria-label',title);b.style.left=`${k.t/max*100}%`;b.dataset.time=k.t;
  if(i===0&&k.t===0)b.classList.add('first');
  else enableKeyDrag(b,k,max);
  if(k.t>max*.97)b.classList.add('last');
  if(near(k.t,state.t))b.classList.add('active');
  keys.append(b);
 });
 p.lines.forEach((l,i)=>Studio.lineSegments(p,l).forEach(part=>{
  const title=`${speakers[l.speaker]} ${l.start.toFixed(3)} 秒: ${l.text||'（字幕なし）'}`;
  const b=btn(`${l.audio?'♫ ':''}${l.text||'（台詞）'}`,(e)=>{e.stopPropagation();if(state.exporting)return;state.line=i;tab('lines',false);seek(part.start);},'line-mark'+(l.speaker?' b':''));
  b.title=title+'\n'+(l.audio?l.audio.name+'（ドロップで差し替え）':'音声ファイルをドロップして割り当て');b.setAttribute('aria-label',title);b.style.left=`${part.start/max*100}%`;
  b.style.width=`${(part.end-part.start)/max*100}%`;
  b.dataset.lineIndex=i;
  if(l.captionColor)b.style.setProperty('--caption-color',l.captionColor);
  const project=p;
  if(l.audio)makeRecordingDraggable(b,project,l.audio,l);
  recordingDropTarget(b,project,l);
  if(state.tab==='lines'&&state.line===i)b.classList.add('active');
  lanes[l.speaker].append(b);
 }));
}
function tab(t,re=true){
 state.tab=t;
 document.querySelectorAll('.tabs button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.tab===t)));
 if(re){timeline();ins();}
}
function field(label,input){
 const item=el('label',{className:'field'});
 item.append(el('span',{},label),input);
 return item;
}
function number(label,value,min,max,step,set){
 let committed=Number.isFinite(+value)?+value:0;
 const q=el('input',{type:'number',value:committed,min,max,step});
 const commit=()=>{
  if(!q.value.trim()){q.value=committed;return;}
  const val=q.valueAsNumber;if(!Number.isFinite(val)){q.value=committed;return;}
  const v=clamp(val,+q.min,+q.max);q.value=v;
  if(v!==committed){committed=v;set(v);}
 };
 q.addEventListener('change',commit);
 q.addEventListener('blur',commit);
 q.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();commit();q.blur();}});
 return field(label,q);
}
function pick(label,current,opts,set){
 const n=el('select');
 opts.forEach(([value,t])=>n.append(el('option',{value},t)));
 n.value=current;n.addEventListener('change',()=>set(n.value));
 return field(label,n);
}
function txt(label,value,set,multi=false){
 const n=multi?el('textarea',{value}):el('input',{value,maxLength:75});
 n.addEventListener('input',()=>set(n.value));return field(label,n);
}
function row(...items){const r=el('div',{className:'row'});r.append(...items);return r;}
function grid(...items){const r=el('div',{className:'mini-grid'});r.append(...items);return r;}
function ensureKey(){
 const exists=selectedKey();if(exists)return exists;
 const t=rounded(state.t);
 const src=Studio.frame(p,t);
 const k={t,camera:copy(src.camera),tween:'hold',sprites:copy(src.sprites||{})};
 p.keys.push(k);p.keys.sort((a,b)=>a.t-b.t);state.t=t;return k;
}
function addKey(){
 if(state.exporting)return;
 if(selectedKey()){msg('この位置にはすでにキーがあります。');return;}
 stop();
 const k=ensureKey(), t=k.t;
 if(state.tab==='lines'||state.tab==='project')tab('camera',false);
 state.t=t;redraft();msg(`${t.toFixed(2)} 秒にキーを追加しました。`);
}
function enableKeyDrag(b,k,max){
 let drag=null;
 b.title+='・左右にドラッグして時刻を変更';
 b.addEventListener('pointerdown',e=>{
  if(state.exporting||drag||!e.isPrimary||e.button!==0)return;
  b.setPointerCapture(e.pointerId);
  drag={id:e.pointerId,x:e.clientX,width:b.parentElement.getBoundingClientRect().width};
 });
 function preview(e){
  const dx=e.clientX-drag.x;
  if(drag.time===undefined){
   if(Math.abs(dx)<3)return;
   stop();
   b.classList.add('moving');
  }
  drag.time=rounded(clamp(k.t+dx/drag.width*max,.001,max));
  b.style.left=`${drag.time/max*100}%`;
  b.classList.toggle('last',drag.time>max*.97);
  b.dataset.preview=drag.time.toFixed(3)+' 秒';
 }
 b.addEventListener('pointermove',e=>{
  if(drag?.id===e.pointerId&&!state.exporting)preview(e);
 });
 function finish(e){
  if(drag?.id!==e.pointerId)return;
  const commit=e.type==='pointerup'&&!state.exporting;
  if(commit)preview(e);
  const {time}=drag;
  drag=null;
  if(time===undefined)return;
  b.classList.remove('moving');
  delete b.dataset.preview;
  b.style.left=`${k.t/max*100}%`;
  b.classList.toggle('last',k.t>max*.97);
  if(commit){
   if(state.tab==='lines'||state.tab==='project')tab('camera',false);
   moveKey(k,time);
  }
 }
 for(const event of ['pointerup','pointercancel','lostpointercapture'])b.addEventListener(event,finish);
}
function moveKey(k,v){
 const t=rounded(v);
 if(p.keys.some(item=>item!==k&&near(item.t,t))){msg('その時刻には別のキーがあります。',true);ins();return;}
 k.t=t;p.keys.sort((a,b)=>a.t-b.t);state.t=t;redraft();
}
function delKey(k){
 if(k.t===0||p.keys.length===1)return;
 p.keys=p.keys.filter(x=>x!==k);redraft();msg('キーを削除しました。');
}
function addLine(){
 if(state.exporting)return;
 stop();
 const start=rounded(clamp(state.t,0,len()-.1));
 if(Studio.frame(p,start).widePause){
  msg('字幕なしの区間です。区間の外に再生位置を移してから台詞を追加してください。',true);return;
 }
 p.lines.push({start,end:rounded(Math.min(len(),start+1.3)),speaker:state.tab==='lines'?(p.lines[state.line]?.speaker??0):0,text:'',audio:null,gain:1});
 state.line=p.lines.length-1;tab('lines',false);redraft();msg('台詞を追加しました。字幕、録音、開始時刻を設定できます。');
}
function attachLineAudio(line,audio,message,checkSize=false){
 const audioMs=Math.ceil(audio.duration*1000-1e-8);
 const wantedEnd=line.start+(Math.max(1,audioMs)+(line.audioDelayMs||0)+(line.audioTailMs||0))/1000;
 const end=rounded(Math.min(wantedEnd,len()));
 const updated={...line,audio,end,stretchTiming:stretch?.rememberLine(line,end)};
 if(checkSize){
  const next={...p,lines:p.lines.map(item=>item===line?updated:item)};
  if(new Blob([JSON.stringify(next,null,2)]).size>projectSizeLimit)throw Error('この音声を追加すると、プロジェクトが読み込み上限の130MBを超えます。');
 }
 stop();Object.assign(line,updated);redraft();
 msg(message+(end<rounded(wantedEnd)?' 動画の尺を超えた部分は再生されません。':''));
}
function collectSplitClips(clips){
 const splitClips=[...(p.splitClips||[]),...clips];
 if(new Blob([JSON.stringify({...p,splitClips},null,2)]).size>projectSizeLimit)throw Error('分割音声を追加すると、プロジェクトが読み込み上限の130MBを超えます。');
 p.splitClips=splitClips;
 ins();msg(`分割音声を${clips.length}件追加しました。割り当てたい台詞へドラッグできます。`);
}
function assignRecording(project,line,audio){
 if(p!==project||!p.lines.includes(line)||state.exporting||line.audio===audio)return;
 const label=line.text.trim()||`${line.start.toFixed(3)}秒の台詞`;
 try{attachLineAudio(line,audio,`「${label}」に ${audio.name} を割り当てました。`,true);}
 catch(error){msg(error.message,true);}
}
function endRecordingDrag(){
 draggedRecording=null;
 document.querySelectorAll('.recording-drop-active').forEach(node=>node.classList.remove('recording-drop-active'));
}
function makeRecordingDraggable(element,project,audio,line){
 element.draggable=true;
 element.addEventListener('dragstart',event=>{
  if(state.exporting||p!==project||!event.dataTransfer){event.preventDefault();return;}
  draggedRecording={project,audio,line};
  event.dataTransfer.effectAllowed='copy';
  event.dataTransfer.setData(recordingDragType,'recording');
 });
 element.addEventListener('dragend',endRecordingDrag);
}
const pendingRecordings=new WeakSet();
async function readRecordingFile(project,l,file){
  if(!file||pendingRecordings.has(l)||state.exporting)return;
  if(file.size>30e6){msg('録音は1ファイル30MB以下にしてください。',true);return;}
  const previousAudio=l.audio;
  pendingRecordings.add(l);msg('録音を読み込んでいます…');
  try{
   const audio=await Studio.loadAudio(file);
   if(p!==project||!p.lines.includes(l)||l.audio!==previousAudio||state.exporting)return;
   assignRecording(project,l,audio);
  }catch(e){msg('音声を読み込めませんでした。WAVやMP3を試してください。 '+e.message,true);}
  finally{pendingRecordings.delete(l);}
 }
function recordingDropTarget(target,project,line){
 const internal=event=>event.dataTransfer?.types.includes(recordingDragType)&&draggedRecording?.project===project;
 const files=event=>event.dataTransfer?.types.includes('Files');
 target.addEventListener('dragover',event=>{
  if(state.exporting||p!==project||(!internal(event)&&!files(event)))return;
  event.preventDefault();
  const differentLine=!internal(event)||draggedRecording.line!==line;
  event.dataTransfer.dropEffect=differentLine?'copy':'none';
  target.classList.toggle('recording-drop-active',differentLine);
 });
 target.addEventListener('dragleave',event=>{
  if(!target.contains(event.relatedTarget))target.classList.remove('recording-drop-active');
 });
 target.addEventListener('drop',event=>{
  target.classList.remove('recording-drop-active');
  if(!internal(event)&&!files(event))return;
  event.preventDefault();
  if(state.exporting||p!==project)return;
  if(internal(event)){
   const {audio}=draggedRecording;
   endRecordingDrag();assignRecording(project,line,audio);
  }else if(event.dataTransfer.files.length===1)readRecordingFile(project,line,event.dataTransfer.files[0]);
  else msg('音声ファイルは1本ずつドロップしてください。',true);
 });
}
function splitClipControls(project,line){
 const clips=project.splitClips;
 if(!clips?.length)return null;
 const section=el('section',{className:'split-clips',ariaLabel:'分割音声'});
 section.append(el('h3',{},`分割音声（${clips.length}件）`),el('p',{},'「録音を読み込む」かタイムラインの台詞にドロップ。クリックでも選択中の台詞に割り当てられます。'));
 const list=el('ul');
 for(const audio of clips){
  const part=audio.name.match(/（(前半|後半|\d+番)）\.wav$/);
  const assign=btn('',()=>assignRecording(project,line,audio),'split-clip');
  assign.append(el('span',{className:'split-clip-grip',ariaHidden:'true'},'⠿'));
  if(part)assign.append(el('span',{className:'split-clip-part'},part[1]));
  assign.append(el('span',{className:'split-clip-name'},part?(audio.name.slice(0,part.index)||'録音'):audio.name),
   el('span',{className:'split-clip-duration'},`${audio.duration.toFixed(2)} 秒`));
  assign.title=audio.name;
  assign.setAttribute('aria-label',`${audio.name} を選択中の台詞に割り当てる`);
  makeRecordingDraggable(assign,project,audio);
  const remove=btn('×',()=>{
   if(p!==project||state.exporting)return;
   project.splitClips=project.splitClips.filter(item=>item!==audio);
   ins();
  },'split-clip-remove');
  remove.setAttribute('aria-label',`${audio.name} を分割音声一覧から外す`);
  const item=el('li');item.append(assign,remove);list.append(item);
 }
 section.append(list);
 return section;
}
function splitLineAudio(line,clips,positionsMs){
 if(p.lines.length+clips.length-1>lineLimit)throw Error('分割すると、台詞が保存できる上限の200件を超えます。');
 const cuts=positionsMs.map(ms=>rounded(line.start+((line.audioDelayMs||0)+ms)/1000));
 if(cuts[0]<=line.start||cuts.at(-1)>=line.end)throw Error('台詞の範囲内で分割位置を選び直してください。');
 const edges=[line.start,...cuts,line.end];
 const parts=clips.map((audio,index)=>{
  const part={...line,start:edges[index],end:edges[index+1],audio};
  if(index!==0){delete part.audioDelayMs;delete part.cameraAtStart;}
  if(index!==clips.length-1)delete part.audioTailMs;
  delete part.stretchTiming;
  return part;
 });
 const index=p.lines.indexOf(line);
 const lines=p.lines.slice();
 lines.splice(index,1,...parts);
 if(new Blob([JSON.stringify({...p,lines},null,2)]).size>projectSizeLimit)throw Error('分割すると、プロジェクトが読み込み上限の130MBを超えます。');
 stop();p.lines=lines;state.line=index+1;state.t=cuts[0];redraft();
 msg(`音声を${clips.length}つの台詞に分けました。`);
}
function stretchHost(project){
 const available=()=>p===project&&!state.exporting;
 return {available,commit(changes,message){
  if(!available())return;
  const next={...p,...changes};
  if(new Blob([JSON.stringify(next,null,2)]).size>projectSizeLimit)throw Error('調整後のプロジェクトが読み込み上限の130MBを超えます。');
  stop();p=next;redraft();msg(message);
 }};
}
function captionColorControls(line){
 const defaultColor=Studio.DEFAULT_CAPTION_COLOR;
 const currentColor=()=>line.captionColor||defaultColor;
 const picker=el('input',{type:'color',value:currentColor()});
 const code=el('span',{className:'caption-color-code'},picker.value.toUpperCase());
 code.setAttribute('aria-hidden','true');
 const pickerRow=el('span',{className:'caption-color-picker'});
 pickerRow.append(picker,code);
 const reset=btn('白に戻す',()=>{
  if(applyColor(defaultColor))picker.focus();
 });
 reset.disabled=currentColor()===defaultColor;
 const actions=row(field('字幕の文字色',pickerRow),reset);
 actions.classList.add('caption-color-actions');
 const recent=el('div',{className:'caption-swatches'});
 recent.setAttribute('role','group');
 recent.setAttribute('aria-label','最近使った色');
 function renderRecent(focusColor){
  const swatches=recentCaptionColors.map(color=>{
   const label=color.toUpperCase();
   const swatch=btn('',()=>selectColor(color,true));
   swatch.value=color;
   swatch.title=label;
   swatch.setAttribute('aria-label',`${label} を適用`);
   swatch.setAttribute('aria-pressed',String(color===currentColor()));
   swatch.style.setProperty('--swatch',color);
   return swatch;
  });
  recent.replaceChildren(...(swatches.length?swatches:[el('p',{},'まだありません')]));
  if(focusColor)swatches.find(swatch=>swatch.value===focusColor)?.focus();
 }
 function applyColor(color){
  if(!picker.isConnected||state.exporting)return false;
  if(color!==currentColor()){
   stop();
   if(color===defaultColor)delete line.captionColor;
   else line.captionColor=color;
   for(const mark of rail.querySelectorAll(`.line-mark[data-line-index="${state.line}"]`)){
    if(line.captionColor)mark.style.setProperty('--caption-color',line.captionColor);
    else mark.style.removeProperty('--caption-color');
   }
   if(state.t<line.start||state.t>=line.end)setClock(line.start);
   paint();
  }
  if(picker.value!==color)picker.value=color;
  code.textContent=color.toUpperCase();
  reset.disabled=color===defaultColor;
  recent.querySelectorAll('button').forEach(swatch=>swatch.setAttribute('aria-pressed',String(swatch.value===color)));
  return true;
 }
 function selectColor(color,fromSwatch=false){
  if(!applyColor(color))return;
  if(recentCaptionColors[0]===color)return;
  recentCaptionColors=[color,...recentCaptionColors.filter(item=>item!==color)].slice(0,recentCaptionColorLimit);
  try{window.localStorage.setItem(recentCaptionColorKey,JSON.stringify(recentCaptionColors));}catch{}
  renderRecent(fromSwatch?color:null);
 }
 picker.addEventListener('input',()=>applyColor(picker.value));
 picker.addEventListener('change',()=>selectColor(picker.value));
 renderRecent();
 const controls=el('div',{className:'caption-colors'});
 controls.append(actions,el('span',{className:'small muted'},'最近使った色'),recent);
 return controls;
}
function renderLine(){
 fields.append(el('h3',{},'台詞と録音'));
 if(!p.lines.length){fields.append(el('p',{},'「＋ 台詞」で新しい台詞を作成してください。'));return;}
 state.line=clamp(state.line,0,p.lines.length-1);
 const l=p.lines[state.line];
 const project=p;
 const set=(k,v,refresh=false)=>{
  if(state.exporting)return;
  stop();l[k]=v;
  if(k==='start'||k==='end')delete l.stretchTiming;
  if(k==='audio'){delete l.audioDelayMs;delete l.audioTailMs;delete l.stretchTiming;}
  timeline();paint();if(refresh)ins();
 };
 fields.append(pick('編集する台詞',state.line,p.lines.map((s,i)=>[i,`${s.start.toFixed(3)}秒　${speakers[s.speaker]}：${s.text||'（台詞）'}`]),v=>{state.line=+v;seek(p.lines[state.line].start);timeline();}));
 const f=el('input',{type:'file',accept:'audio/*,.wav,.mp3,.m4a,.ogg,.flac,.webm',hidden:true});
 const b=btn('録音を読み込む',()=>f.click(),'recording-drop-button');
 b.title='クリックで音声ファイルを選択。分割音声や音声ファイルのドロップにも対応。';
 f.addEventListener('change',()=>{
  const file=f.files?.[0];f.value='';readRecordingFile(project,l,file);
 });
 recordingDropTarget(b,project,l);
 fields.append(row(b,f,...(l.audio?[btn('録音を外す',()=>set('audio',null,true))]:[])));
 fields.append(el('span',{className:'voice-state muted'},l.audio?`${l.audio.name}（${Number(l.audio.duration).toFixed(3)}秒）`:'WAV・MP3などを上のボタンにドロップするか、クリックして選択できます。'));
 const currentAudio=l.audio;
 const checkAudioTarget=()=>{
  if(p!==project||!p.lines.includes(l)||l.audio!==currentAudio||state.exporting)throw Error('台詞の音声が変わりました。画面を閉じてやり直してください。');
 };
 window.StudioRec?.mount(fields,{
  audio:currentAudio,
  playableMs:Math.max(0,Math.round((l.end-l.start)*1000)-(l.audioDelayMs||0)),
  stopPlayback:stop,
  commit(audio,message){checkAudioTarget();attachLineAudio(l,audio,message,true);},
  split(clips,positionsMs){checkAudioTarget();splitLineAudio(l,clips,positionsMs);},
  collect(clips){checkAudioTarget();collectSplitClips(clips);}
 });
 const clips=splitClipControls(project,l);
 if(clips)fields.append(clips);
 const startField=number('開始（秒）',l.start,0,rounded(l.end-.001),.001,v=>{
  set('start',rounded(v));endField.lastElementChild.min=rounded(l.start+.001);setClock(l.start);paint();
 });
 const endField=number('終了（秒）',l.end,rounded(l.start+.001),len(),.001,v=>{
  set('end',rounded(v));startField.lastElementChild.max=rounded(l.end-.001);
 });
 fields.append(grid(pick('話者',l.speaker,[[0,speakers[0]],[1,speakers[1]]],v=>set('speaker',+v,true)),startField,endField));
 fields.append(txt('画面に出す字幕',l.text,v=>set('text',v),true));
 fields.append(captionColorControls(l));
 stretch?.mountLine(fields,project,l,stretchHost(project));
 fields.append(number('音量（1＝元の大きさ）',l.gain,0,2,.05,v=>set('gain',v)));
 fields.append(row(btn('台詞を削除',()=>{p.lines.splice(state.line,1);state.line=Math.max(0,state.line-1);redraft();msg('台詞を削除しました。');},'danger')));
}
const pngBase=()=>({x:360,y:215,scale:1,rotation:0,opacity:1,layer:'front'});
const allSprites=()=>p.spriteLayers||[];
const pendingSpriteFrames=new WeakSet();
const catalog=()=>Array.isArray(window.PropCatalog)?[...window.PropCatalog].sort((a,b)=>(b.batch||1)-(a.batch||1)):[];
const ownProp=(o,key)=>o!=null&&Object.prototype.hasOwnProperty.call(o,key);
function assetInfo(layer){
 const stock=catalog().find(x=>x.id===layer.assetId);
 if(typeof Studio.getSpriteAsset==='function')return Studio.getSpriteAsset(layer)||{name:layer.name||stock?.name||layer.assetId||'PNG素材',src:layer.data||stock?.src,width:layer.width||stock?.width};
 return {name:layer.name||stock?.name||layer.assetId||'PNG素材',src:layer.data||stock?.src,width:layer.width||stock?.width};
}
function spriteThumb(src){
 const box=el('span',{className:'sprite-thumb'});
 if(src){const img=el('img',{src,alt:'',draggable:false,loading:'lazy'});img.addEventListener('error',()=>{box.replaceChildren(el('span',{className:'missing-thumb'},'PNG'));},{once:true});box.append(img);}
 else box.append(el('span',{className:'missing-thumb'},'PNG'));
 return box;
}
function newSprite(entry){
 if(state.exporting)return;
 if(allSprites().length>=Studio.MAX_SPRITES){msg('PNGレイヤーは128点まで配置できます。',true);return;}
 stop();
 const id='s-'+(typeof crypto?.randomUUID==='function'?crypto.randomUUID():Math.random().toString(36).slice(2)+Date.now().toString(36));
 const layer={id,assetId:entry.id||'local',name:entry.name,...(entry.data?{data:entry.data,width:entry.width}:{})};
 (p.spriteLayers??=[]).push(layer);
 const k=ensureKey();
 const n=Object.keys(k.sprites||{}).length;
 (k.sprites??={})[id]={...pngBase(),x:360+Math.min(70,n*15),y:215+Math.min(70,n*12)};
 state.sprite=id;
 tab('sprites',false);
 redraft();
 fields.scrollTop=0;
 msg(`${layer.name} を ${k.t.toFixed(2)} 秒のキーに追加しました。`);
}
function renderSpriteAnimation(layer,key=null){
 const target=key||layer;
 const getAnimation=()=>key?(ownProp(key.spriteAnimations,layer.id)?key.spriteAnimations[layer.id]:undefined):layer.animation;
 const setAnimation=value=>{
  if(!key){
   if(value)layer.animation=value;
   else delete layer.animation;
  }else if(value===undefined){
   delete key.spriteAnimations[layer.id];
   if(!Object.keys(key.spriteAnimations).length)delete key.spriteAnimations;
  }else (key.spriteAnimations??={})[layer.id]=value;
 };
 const {maxFrames,defaultIntervalMs,minIntervalMs,maxIntervalMs}=Studio.SPRITE_ANIMATION;
 const frames=getAnimation()?.frames||[];
 const intervalMs=getAnimation()?.intervalMs??defaultIntervalMs;
 const setFrames=(next)=>{
  if(state.exporting)return;
  stop();
  setAnimation(next.length?{intervalMs:getAnimation()?.intervalMs??defaultIntervalMs,frames:next}:undefined);
  paint();
 };
 if(key){
  const end=p.keys[p.keys.indexOf(key)+1]?.t??p.duration;
  fields.append(el('h3',{className:'section-border'},'画像アニメーション（このキーのみ）'));
  const status=frames.length?'元画像（A）から繰り返します。':getAnimation()===false?'元画像（A）のみ表示します。':'オブジェクト共通の設定を使います。';
  fields.append(el('p',{},`${key.t.toFixed(3)} ～ ${end.toFixed(3)} 秒　${status}`));
  const reset=getAnimation()!==undefined;
  fields.append(row(btn(reset?'共通設定に戻す':'このキーは元画像のみ',()=>{
   if(state.exporting)return;
   stop();setAnimation(reset?undefined:false);paint();ins();
  })));
 }else{
  fields.append(el('h3',{className:'section-border'},'画像アニメーション（オブジェクト共通）'));
  fields.append(el('p',{},'レイヤーが表示されるたびに、元画像（A）から順に繰り返します。キー限定の設定が優先されます。'));
 }
 if(frames.length){
  fields.append(number('1枚の表示時間（ミリ秒）',intervalMs,minIntervalMs,maxIntervalMs,1,v=>{
   if(state.exporting)return;
   stop();getAnimation().intervalMs=Math.round(v);paint();
  }));
  frames.forEach((frame,index)=>{
   const letter=String.fromCharCode(66+index);
   const move=(step)=>{
    const next=frames.slice();
    [next[index],next[index+step]]=[next[index+step],next[index]];
    setFrames(next);ins();
   };
   const up=btn('↑',()=>move(-1)),down=btn('↓',()=>move(1));
   const remove=btn('削除',()=>{setFrames(frames.filter((_,i)=>i!==index));ins();});
   up.disabled=index===0;down.disabled=index===frames.length-1;
   up.setAttribute('aria-label',`画像${letter}を前へ`);
   down.setAttribute('aria-label',`画像${letter}を後ろへ`);
   remove.setAttribute('aria-label',`画像${letter}を削除`);
   const item=el('div',{className:'sprite-active sprite-animation-frame'});
   item.append(spriteThumb(frame.data),el('span',{className:'sprite-name'},`${letter}　${frame.name}`),row(up,down,remove));
   fields.append(item);
  });
 }
 const file=el('input',{type:'file',accept:'image/png,.png',multiple:true,hidden:true});
 const add=btn(key?'このキーに切り替え画像を追加（PNG）':'切り替え画像を追加（PNG）',()=>file.click());
 add.disabled=pendingSpriteFrames.has(target)||frames.length>=maxFrames-1;
 file.addEventListener('change',async()=>{
  const files=[...file.files];file.value='';
  if(!files.length||state.exporting||pendingSpriteFrames.has(target))return;
  const project=p;
  pendingSpriteFrames.add(target);add.disabled=true;
  try{
   if((getAnimation()?.frames?.length||0)+files.length>=maxFrames)throw Error(`元画像を含めて${maxFrames}枚まで追加できます。`);
   const added=[];
   for(const selected of files){
    const {name,data}=await Studio.loadPNG(selected);
    added.push({name,data});
    if(p!==project||state.exporting||!allSprites().includes(layer)||(key&&!p.keys.includes(key)))return;
   }
   const next=[...(getAnimation()?.frames||[]),...added];
   const animation={intervalMs:getAnimation()?.intervalMs??defaultIntervalMs,frames:next};
   const candidate=key
    ?{...project,keys:p.keys.map(k=>k===key?{...k,spriteAnimations:{...k.spriteAnimations,[layer.id]:animation}}:k)}
    :{...project,spriteLayers:allSprites().map(item=>item===layer?{...layer,animation}:item)};
   if(new Blob([JSON.stringify(candidate,null,2)]).size>projectSizeLimit)
    throw Error('画像を追加すると、プロジェクトが読み込み上限の130MBを超えます。');
   setFrames(next);
   msg(`${added.length}枚の切り替え画像を追加しました。`);
  }catch(e){if(p===project&&!state.exporting&&allSprites().includes(layer))msg('切り替え画像を追加できませんでした。 '+e.message,true);}
  finally{
   pendingSpriteFrames.delete(target);
   if(p===project&&!state.exporting&&state.tab==='sprites'&&(state.sprite===layer.id||key===selectedKey()))ins();
  }
 });
 fields.append(row(add,file));
 if(frames.length>=maxFrames-1)fields.append(el('p',{},`元画像を含めて${maxFrames}枚まで追加できます。`));
}
function tweenPicker(k){
 return pick('次のキーまで',k.tween,[
   ['hold','止め絵 → 次で切り替え'],
   ['camera','カメラだけなめらかに移動'],
   ['cameraFast','カメラ高速移動'],
   ['linear','なめらかに補間']
  ],v=>{if(state.exporting)return;stop();k.tween=v;timeline();paint();ins();});
}
function cameraEffect(camera,prop,title){
 const check=el('input',{type:'checkbox',checked:camera?.[prop]===true});
 check.addEventListener('change',()=>{
  if(state.exporting)return;
  stop();
  const key=ensureKey();
  if(check.checked)key.camera[prop]=true;
  else delete key.camera[prop];
  redraft();
 });
 const label=el('label');
 label.append(check,document.createTextNode(' '+title+'（画面全体）'));
 return label;
}
function cameraEffects(camera){
 return [cameraEffect(camera,'pan','画角ゆっくり横滑り'),cameraEffect(camera,'stepZoom','二段階ズーム')];
}
function renderSprites(){
 const libraries=catalog(), layers=allSprites();
 state.sprite=layers.some(l=>l.id===state.sprite)?state.sprite:layers[0]?.id??null;
 const active=layers.find(l=>l.id===state.sprite);
 fields.append(el('h3',{},'PNGレイヤー'));
 fields.append(el('p',{},'独立した透過PNGを配置します。位置や表示はキーごとに保存され、次のキーで変えられます。'));
 if(active){
  const info=assetInfo(active);
  fields.append(pick('編集するレイヤー',active.id,layers.map((l,i)=>[l.id,`${i+1}. ${assetInfo(l).name||l.name}`]),id=>{state.sprite=id;ins();}));
  const frame=Studio.frame(p,state.t);
  const position=frame?.sprites;
  const current=ownProp(position,active.id)?position[active.id]:null;
  const live=current&&current.visible!==false?current:null;
  const thumb=el('div',{className:'sprite-active'});
  thumb.append(spriteThumb(info.src),el('span',{},info.name),el('span',{className:'sprite-state'},live?'表示中':'非表示'));
  fields.append(thumb);
  if(live){
   const key=selectedKey();
   fields.append(pick('オブジェクトの動き',live.motion||'',[['','なし'],...Object.entries(Studio.spriteMotions)],motion=>{
    if(state.exporting)return;
    stop();
    const target=Studio.frame(p,state.t)?.sprites?.[active.id];
    if(!target||target.visible===false){ins();return;}
    const obj=ensureKey().sprites?.[active.id];
    if(!obj){ins();return;}
    if(motion)obj.motion=motion;
    else delete obj.motion;
    redraft();
   }),...cameraEffects(frame.camera));
   fields.append(el('p',{},'このキーから次のキーまで動きます。同じ設定が続く間は動きも続きます。横滑りは少し拡大して左から右へ移動します。'));
   fields.append(key?tweenPicker(key):row(btn('この位置にキーを追加',addKey)));
   fields.append(el('p',{},'同じコマ内で終了位置を設定し、開始キーで「なめらかに補間」を選びます。補間設定は画角と全素材に共通です。'));
  }
  if(live&&selectedKey())renderSpriteAnimation(active,selectedKey());
  renderSpriteAnimation(active);
  fields.append(el('h3',{className:'section-border'},'レイヤーの配置'));
  const toggle=(visible)=>{
   if(state.exporting)return;
   stop();const key=ensureKey();key.sprites??={};
   const prev=p.keys.filter(x=>x.t<=key.t&&ownProp(x.sprites,active.id)).at(-1)?.sprites?.[active.id];
   key.sprites[active.id]={...copy(key.sprites[active.id]||prev||pngBase()),visible};
   redraft();
   msg(`${key.t.toFixed(2)} 秒のキーで ${info.name} を${visible?'表示':'非表示'}にしました。`);
  };
  const edit=(prop,value)=>{
   if(state.exporting)return;
   stop();const key=ensureKey();key.sprites??={};
   const obj=key.sprites[active.id]??=(live?copy(live):pngBase());
   obj[prop]=value;
   setClock(key.t);timeline();paint();
  };
  const placementButtons=[btn(live?'このキーで非表示':'このキーで表示',()=>toggle(!live),live?'':'primary')];
  if(live)placementButtons.push(btn('以降の未設定キーにも表示',()=>{
   if(state.exporting)return;
   stop();const key=ensureKey();key.sprites??={};
   const currentPlacement=key.sprites[active.id]??=copy(live);
   let count=0;
   for(const future of p.keys.filter(k=>k.t>key.t)){
    future.sprites??={};
    if(!ownProp(future.sprites,active.id)){future.sprites[active.id]=copy(currentPlacement);count++;}
   }
   redraft();
   msg(count?`${count}個の後続キーに同じ配置を追加しました。設定済みのキーは変更していません。`:'以降に未設定のキーはありません。');
  }));
  fields.append(row(...placementButtons));
  const part=Studio.partPanel(active.id);
  if(live)fields.append(grid(
   number('横の位置 X',live.x,part?-4096:-720,part?4096:1440,1,v=>edit('x',v)),
   number('縦の位置 Y',live.y,part?-4096:-405,part?4096:810,1,v=>edit('y',v)),
   number('大きさ',live.scale,.05,6,.05,v=>edit('scale',v)),
   number('回転（°）',live.rotation,-360,360,1,v=>edit('rotation',v)),
   number('不透明度（%）',Math.round((live.opacity??1)*100),0,100,5,v=>edit('opacity',v/100)),
   pick('重なり',live.layer??'front',[['front','手前'],['back','奥']],v=>edit('layer',v))
  ));
  fields.append(row(btn('全キーからレイヤーを削除',()=>{
   if(state.exporting||!confirm(`「${info.name}」のこのレイヤーを、すべてのキーから削除しますか？`))return;
   stop();p.spriteLayers=p.spriteLayers.filter(l=>l.id!==active.id);
   for(const key of p.keys){
    delete key.sprites?.[active.id];
    delete key.spriteAnimations?.[active.id];
   }
   state.sprite=null;redraft();msg('このPNGレイヤーを全キーから削除しました。');
  },'danger')));
 }
 fields.append(el('h3',{className:'section-border'},'素材ギャラリー'));
 fields.append(el('p',{},'サムネイルを押すと、今の時刻に新しいレイヤーとして追加します。同じ素材を複数置くこともできます。'));
 if(typeof Studio.loadPNG==='function'){
  const file=el('input',{type:'file',accept:'image/png,.png',hidden:true});
  const importButton=btn('端末のPNGを追加',()=>file.click());
  file.addEventListener('change',async()=>{
   const selected=file.files?.[0];if(!selected||state.exporting)return;
   const project=p;
   importButton.disabled=true;
   try{
    const imported=await Studio.loadPNG(selected);
    if(p===project&&!state.exporting)newSprite(imported);
   }catch(e){msg('PNGを読み込めませんでした。 '+e.message,true);}
   finally{file.value='';importButton.disabled=false;}
  });
  fields.append(row(importButton,file));
 }
 if(!libraries.length){fields.append(el('p',{},'現在、収録素材が見つかりません。端末のPNGは追加できます。'));return;}
 const gal=el('div',{className:'sprite-gallery'});
 const search=el('input',{type:'search',value:state.propQuery,placeholder:'例：スマートフォン、演台'});
 const count=el('p',{className:'prop-search-count'});
 count.setAttribute('aria-live','polite');
 fields.append(field('素材名で絞り込み',search),count);
 const entries=[];
 for(const entry of libraries){
  const b=btn('',()=>newSprite(entry),'sprite-card');
  b.setAttribute('aria-label',`${entry.name}を配置`);
  b.append(spriteThumb(entry.src),el('span',{className:'sprite-name'},entry.name));
  const card=el('div',{className:'sprite-tile'});card.append(b);
  if(/^props\/[a-z0-9_-]+\.png$/i.test(entry.src||'')){
   const link=el('a',{href:entry.src,download:entry.src.split('/').pop(),className:'sprite-download'},'PNGを保存');
   link.setAttribute('aria-label',`${entry.name}のPNGを保存`);card.append(link);
  }
  gal.append(card);
  entries.push([entry,card]);
 }
 const norm=s=>String(s).normalize('NFKC').toLowerCase().replace(/[ァ-ヶ]/g,c=>String.fromCharCode(c.charCodeAt(0)-96));
 const filter=()=>{
  const terms=norm(search.value).trim().split(/\s+/).filter(Boolean);
  state.propQuery=search.value;
  let shown=0;
  for(const [entry,card] of entries){
   const hay=norm([entry.name,entry.id,...(entry.keywords||[])].join(' '));
   card.hidden=!terms.every(t=>hay.includes(t));if(!card.hidden)shown++;
  }
  count.textContent=shown?`${shown} / ${entries.length} 点`:'該当する素材はありません。';
 };
 search.addEventListener('input',filter);
 filter();
 fields.append(gal);
}
function ins(){
 canvas.classList.toggle('camera-pick',state.tab==='camera');
 fields.replaceChildren();
 if(state.tab==='lines'){renderLine();return;}
 if(state.tab==='sprites'){renderSprites();return;}
 if(state.tab==='project'){
  fields.append(el('h3',{},'プロジェクトの設定'));
  fields.append(txt('タイトル',p.title,v=>{stop();p.title=v;paint();}));
  fields.append(grid(pick('出力の向き',p.layout,[['short','縦型（9:16）'],['wide','横型（16:9）']],v=>{stop();p.layout=v;paint();}),number('動画の長さ（秒）',p.duration,1,60,.001,v=>{
   stop();const needed=Math.max(1,...p.keys.map(x=>x.t),...p.lines.map(x=>x.end));
   if(rounded(v)<needed){msg(`${needed.toFixed(3)}秒より先にキーや台詞があります。先に移動・削除してください。`,true);ins();return;}
   p.duration=rounded(v);redraft();
  })));
  stretch?.mountProject(fields,p,stretchHost(p));
  fields.append(el('p',{},'「保存リスト」で複数の編集データを端末内に保存できます。「JSON保存」で録音・PNGの配置・読み込んだPNGを含めて編集データ（JSON）を保存します。「開く」で同じ状態から再開できます。'));
  fields.append(el('p',{},'動画はEdge / ChromeでWebMに書き出します。完了までタブを表示したままにしてください。'));
  const reference=el('p',{},'参考にした画角：');
  const source=(href,text)=>el('a',{href,target:'_blank',rel:'noopener noreferrer'},text);
  reference.append(source('https://www.youtube.com/shorts/lNQEX_pi4m4','ゆるい寄り'),document.createTextNode(' ／ '),source('https://www.youtube.com/shorts/Xl8TS7GJcYQ','瞬間のカット'));
  fields.append(reference);
  return;
 }
 const k=selectedKey();
 if(!k){
  const note=el('p',{},'プレビューで寄りたい位置をクリックすると、この時刻にキーを追加して2倍に拡大します。');
  fields.append(note,row(btn('この位置にキーを追加',addKey,'primary')));return;
 }
 const setCamera=(key,value)=>{if(state.exporting)return;stop();k.camera[key]=value;paint();};
 if(k.widePause){
  const end=p.keys[p.keys.indexOf(k)+1]?.t??len();
  fields.append(el('p',{},`引き（字幕なし）・${rounded(end-k.t)}秒間。次のキー（${end.toFixed(3)}秒）まで字幕と録音を一時停止します。`));
 }
 fields.append(el('h3',{},'画角・次のカット'),...cameraEffects(k.camera));
 fields.append(grid(
  number('横の位置 X',k.camera.x,-720,720,1,v=>setCamera('x',v)),
  number('縦の位置 Y',k.camera.y,-405,405,1,v=>setCamera('y',v)),
  number('寄り倍率',k.camera.zoom,.25,4,.05,v=>setCamera('zoom',v))
 ));
 fields.append(row(
  btn('標準に戻す',()=>{k.camera={x:0,y:0,zoom:1};ins();paint();}),
  el('p',{},'プレビューで寄りたい位置をクリックすると2倍に拡大します。')
 ));
 fields.append(el('h3',{className:'section-border'},'キー共通'));
 fields.append(grid(
   ...(k.t?[number('時刻（秒）',k.t,.001,len(),.001,v=>moveKey(k,v))]:[]),
  tweenPicker(k)
 ));
 fields.append(el('p',{},k.tween==='cameraFast'
  ?'次のキーの時刻に移動を開始し、最長0.2秒でそのキーの画角に寄ります。'
  :'「カメラだけなめらかに移動」を出発点で選ぶと、次のキーまでの時間をかけて位置と倍率が変わります。'));
 if(k.t!==0&&p.keys.length>1)fields.append(row(btn('このキーを削除',()=>delKey(k),'danger')));
}
function normAudio(audio){
 if(typeof audio?.data!=='string'||!/^data:(?:audio\/[\w+.\-]+|video\/webm|application\/octet-stream);base64,[A-Za-z0-9+/]+=*$/i.test(audio.data))return null;
 return {name:String(audio.name??'録音').slice(0,260),data:audio.data,duration:Number.isFinite(audio.duration)?clamp(audio.duration,0,3600):0};
}
function normProject(o){
 const number=(v,f,min,max)=>Number.isFinite(v)?clamp(v,min,max):f;
 if(o?.version!==1||typeof o.title!=='string'||!['short','wide'].includes(o.layout)||!Array.isArray(o.keys)||!o.keys.length||o.keys.length>400||!Array.isArray(o.lines)||o.lines.length>lineLimit)throw new Error('このアプリで保存したプロジェクトJSONを選択してください。');
 const duration=rounded(number(o.duration,10,1,60));
 const spriteIds=new Set();
 const spriteLayers=(Array.isArray(o.spriteLayers)?o.spriteLayers:[]).slice(0,Studio.MAX_SPRITES).flatMap(layer=>{
  if(!layer||typeof layer.id!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(layer.id)||['__proto__','constructor','prototype'].includes(layer.id)||spriteIds.has(layer.id)||typeof layer.assetId!=='string')return [];
  const data=typeof layer.data==='string'&&layer.data.length<=5600000&&/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/i.test(layer.data)?layer.data:null;
  if(layer.assetId==='local'&&!data)return [];
  const overflow=Studio.isImportedPanel(layer)&&layer.overflow!==undefined?Studio.panelOverflow(layer.overflow,layer.data):null;
  const animation=Studio.normalizeSpriteAnimation(layer.animation);
  spriteIds.add(layer.id);
  return [{id:layer.id,assetId:layer.assetId.slice(0,130),...(typeof layer.name==='string'?{name:layer.name.slice(0,180)}:{}),...(data?{data,width:number(layer.width,150,Studio.isImportedPanel(layer)||Studio.partPanel(layer.id) ? .05 : 5,720)}:{}),...(overflow?{overflow}:{}),...(animation?{animation}:{})}];
 });
 const keys=o.keys.map(k=>{
  if(!k||typeof k!=='object'||Array.isArray(k))throw new Error('キーのデータが壊れています。');
  const spriteAnimations=Object.fromEntries(Object.entries(k.spriteAnimations||{}).flatMap(([id,value])=>{
   if(!spriteIds.has(id)||!ownProp(k.sprites,id))return [];
   const animation=value===false?false:Studio.normalizeSpriteAnimation(value);
   return animation===null?[]:[[id,animation]];
  }));
  return {
   ...(Object.keys(spriteAnimations).length?{spriteAnimations}:{}),
   t:rounded(number(k.t,0,0,duration)),...(k.widePause===true?{widePause:true}:{}),
   camera:{x:number(k.camera?.x,0,-720,720),y:number(k.camera?.y,0,-405,405),zoom:number(k.camera?.zoom,1,.25,4),
    ...(k.camera?.pan===true?{pan:true}:{}),...(k.camera?.stepZoom===true?{stepZoom:true}:{})},
   tween:['linear','camera','cameraFast'].includes(k.tween)?k.tween:'hold',
   sprites:Object.fromEntries(Object.entries(k.sprites||{}).filter(([id,v])=>spriteIds.has(id)&&v&&typeof v==='object').map(([id,v])=>[id,{x:number(v.x,360,Studio.partPanel(id)?-4096:-720,Studio.partPanel(id)?4096:1440),y:number(v.y,215,Studio.partPanel(id)?-4096:-405,Studio.partPanel(id)?4096:810),scale:number(v.scale,1,.05,6),rotation:number(v.rotation,0,-360,360),opacity:number(v.opacity,1,0,1),layer:v.layer==='back'?'back':'front',...(Object.hasOwn(Studio.spriteMotions,v.motion)?{motion:v.motion}:{}),...(v.visible===false?{visible:false}:{})}]))
  };
 }).sort((a,b)=>a.t-b.t);
 if(keys[0].t!==0){const {spriteAnimations,...first}=keys[0];keys.unshift({...copy(first),t:0});}
 const lines=o.lines.map(l=>{
  if(!l)throw new Error('台詞のデータが壊れています。');
   const start=rounded(number(l.start,0,0,duration-.001)),end=rounded(number(l.end,Math.min(duration,start+1),start+.001,duration));
   const audio=normAudio(l.audio);
   const captionColor=Studio.normalizeCaptionColor(l.captionColor);
   const rec=audio&&window.StudioRec?.restore(l.audio.rec,normAudio);
   if(rec)audio.rec=rec;
    const audioDelayMs=audio?Math.round(number(l.audioDelayMs,0,0,60000)):0;
    const audioTailMs=audio?Math.round(number(l.audioTailMs,0,0,60000)):0;
    const stretchTiming=audio&&stretch?.restoreLine(l.stretchTiming,start,end,duration);
    return {start,end,speaker:l.speaker===1?1:0,text:String(l.text??''),gain:number(l.gain,1,0,2),audio,
     ...(captionColor?{captionColor}:{}),...(audioDelayMs?{audioDelayMs}:{}),...(audioTailMs?{audioTailMs}:{}),...(stretchTiming?{stretchTiming}:{}),...(l.cameraAtStart===true?{cameraAtStart:true}:{})};
 });
 const splitClips=(Array.isArray(o.splitClips)?o.splitClips:[]).map(normAudio).filter(audio=>audio&&audio.data.length<=42e6);
  return {version:1,title:o.title.slice(0,75),duration,layout:o.layout,...(o.fillPanels===true?{fillPanels:true}:{}),spriteLayers,keys:keys.filter((k,i,all)=>i===0||!near(k.t,all[i-1].t)),lines,...(splitClips.length?{splitClips}:{})};
}
function fileStem(){return (p.title.trim()||'anime').replace(/[\\/:*?"<>|]/g,'_');}
Q('reset').onclick=()=>{
 if(state.exporting)return;
 if(!confirm('新しいプロジェクトを作成しますか？ 保存していない内容は消えます。'))return;
 openRequest++;stop();p=Studio.newProject();state.line=0;state.sprite=null;state.t=0;tab('camera',false);redraft();msg('新しいプロジェクトを作成しました。');
};
Q('open').onclick=()=>Q('openFile').click();
Q('openFile').addEventListener('change',async(e)=>{
 const f=e.target.files?.[0];e.target.value='';if(!f||state.exporting)return;
 const request=++openRequest;
 try{
   if(f.size>projectSizeLimit)throw new Error('130MBを超えるファイルは読み込めません。');
   const data=JSON.parse(await f.text());
   if(request!==openRequest)return;
   const yonkoma=data?.format==='yonkoma-komawari';
   const fresh=yonkoma?await YonkomaImport.convert(data,f.name):normProject(data);
   if(request!==openRequest||state.exporting)return;
   await loadProject(fresh,request,yonkoma);
 }catch(e){if(request===openRequest)msg('開けませんでした。'+e.message,true);}
});
async function loadProject(fresh,request,yonkoma=false){
   stop();p=fresh;state.t=0;state.line=0;state.sprite=null;tab('camera',false);redraft();
   msg(yonkoma?'yonkomaの'+fresh.spriteLayers.filter(Studio.isImportedPanel).length+'コマを取り込みました。':'プロジェクトを開きました。');
  if(Studio.prepareSprites)Promise.resolve(Studio.prepareSprites(fresh)).then(()=>{if(p===fresh&&!state.exporting&&!state.stop&&!state.starting)paint();}).catch(()=>{});
  if(Studio.readAudio){
   const decoded=await Promise.allSettled(fresh.lines.filter(l=>l.audio).map(l=>Studio.readAudio(l.audio)));
   if(p===fresh&&!state.exporting){
    if(!state.stop&&!state.starting)paint();
     if(request===openRequest&&decoded.some(result=>result.status==='rejected'))msg('プロジェクトは開けましたが、読み込めない録音があります。該当する録音をWAVなどで入れ直してください。',true);
   }
  }
}

const library=Q('library'),draftList=Q('draftList'),draftName=Q('draftName');
let busy=false;
async function draftTransaction(mode,action){
 const db=await new Promise((resolve,reject)=>{
  const req=indexedDB.open('komawari.drafts',1);
  req.onupgradeneeded=()=>{
   req.result.createObjectStore('list',{autoIncrement:true});
   req.result.createObjectStore('projects');
  };
  req.onsuccess=()=>resolve(req.result);
  req.onerror=()=>reject(req.error);
 });
 try{
  return await new Promise((resolve,reject)=>{
   const tx=db.transaction(['list','projects'],mode);
   tx.onabort=()=>reject(tx.error);
   try{
    const result=action(tx.objectStore('list'),tx.objectStore('projects'));
    tx.oncomplete=()=>resolve(result?.result);
   }catch(error){tx.abort();reject(error);}
  });
 }finally{db.close();}
}
async function libraryAction(action){
 if(busy)return;
 busy=true;
 library.querySelector('.library-body').inert=true;
 Q('draftStatus').textContent='処理中…';
 try{
  const message=await action();
  Q('draftStatus').textContent=message||'';
 }catch(error){
  Q('draftStatus').textContent=error?.name==='QuotaExceededError'?'空き容量が足りません。JSON保存をご利用ください。':'処理できませんでした。'+(error?.message||'ブラウザーの保存設定を確認してください。');
 }finally{busy=false;library.querySelector('.library-body').inert=false;}
}
async function refreshDrafts(){
 const entries=[];
 await draftTransaction('readonly',list=>{
  const req=list.openCursor();
  req.onsuccess=()=>{
   const cursor=req.result;
   if(cursor){entries.push({...cursor.value,id:cursor.key});cursor.continue();}
  };
 });
 draftList.replaceChildren();
 if(!entries.length)draftList.append(el('p',{className:'muted'},'保存した動画はまだありません。'));
 for(const {id,name,time,duration} of entries.sort((a,b)=>b.time-a.time||b.id-a.id)){
  const row=el('div',{className:'draft-row'});
  const info=el('div');
  info.append(el('strong',{},name),el('div',{className:'small muted'},new Date(time).toLocaleString('ja-JP')+' ・ '+duration+'秒'));
  row.append(info,btn('開く',()=>{
   if(!confirm('「'+name+'」を開きますか？ 現在の未保存の編集内容は失われます。'))return;
   libraryAction(async()=>{
    const data=await draftTransaction('readonly',(_,projects)=>projects.get(id));
    const fresh=normProject(JSON.parse(data));
    library.close();
    await loadProject(fresh,++openRequest);
   });
  }),btn('上書き',()=>{
   if(confirm('「'+name+'」を現在の編集内容で上書きしますか？'))saveDraft(name,id);
  }),btn('削除',()=>{
   if(!confirm('「'+name+'」を削除しますか？ 元に戻せません。'))return;
   libraryAction(async()=>{
    await draftTransaction('readwrite',(list,projects)=>{list.delete(id);projects.delete(id);});
    await refreshDrafts();
    return '削除しました。';
   });
  }));
  draftList.append(row);
 }
}
function saveDraft(name,id){
 libraryAction(async()=>{
  const data=JSON.stringify(p);
  await draftTransaction('readwrite',(list,projects)=>{
   const key=list.put({name,time:Date.now(),duration:p.duration},id);
   key.onsuccess=()=>projects.put(data,key.result);
  });
  await refreshDrafts();
  return '「'+name+'」を保存しました。';
 });
}
Q('newDraft').onsubmit=e=>{
 e.preventDefault();
 const name=draftName.value.trim();
 if(name)saveDraft(name);
 else Q('draftStatus').textContent='保存名を入力してください。';
};
Q('drafts').onclick=()=>{
 if(state.exporting||busy)return;
 openRequest++;stop();
 draftName.value=p.title.trim().slice(0,75)||'無題';
 library.showModal();
 libraryAction(refreshDrafts);
};
Q('closeLibrary').onclick=()=>library.close();
Q('save').onclick=()=>{
 if(state.exporting)return;
 Studio.download(new Blob([JSON.stringify(p,null,2)],{type:'application/json'}),fileStem()+'.json');msg('編集データを保存しました。');
};
fillPanels.onclick=()=>{
 if(state.exporting||fillPanels.hidden)return;
 stop();
 p.fillPanels=!(p.layout==='wide'&&p.fillPanels===true);
 p.layout='wide';
 paint();
 if(state.tab==='project')ins();
 msg(p.fillPanels?'全コマを16:9の画面いっぱいに表示します。':'コマの表示サイズを元に戻しました。');
};
Q('export').onclick=async()=>{
 if(state.exporting)return;
 if(!window.MediaRecorder||!canvas.captureStream){msg('このブラウザーは録画に対応していません。Edge / Chromeをお使いください。',true);return;}
 openRequest++;stop();state.exporting=true;
 const controls=[...document.querySelectorAll('button,input,textarea,select')];
 const disabled=controls.map(x=>x.disabled);
 controls.forEach(x=>x.disabled=true);
 msg('動画を書き出し中です。完了までこのタブを表示してください。');
 try{
  const blob=await Studio.exportVideo(canvas,p,(fraction)=>{
   const n=Number(fraction);
   if(Number.isFinite(n))msg(`書き出し中　${Math.round(clamp(n<=1?n*100:n,0,100))}% ・タブを開いたままお待ちください。`);
  });
  if(!blob||!blob.size)throw new Error('書き出したファイルが空です。');
  Studio.download(blob,fileStem()+'.webm');msg('WebM動画を書き出しました。');
 }catch(e){msg('書き出しに失敗しました。 Edge / Chromeで試してください。 '+e.message,true);}
 finally{state.exporting=false;controls.forEach((x,i)=>x.disabled=disabled[i]);setClock(state.t,true);paint();}
};
Q('play').onclick=play;
Q('start').onclick=()=>seek(0);
Q('addKey').onclick=addKey;
Q('addLine').onclick=addLine;
Q('widePause').onsubmit=e=>{
 e.preventDefault();
 if(state.exporting)return;
 const seconds=Q('pauseSeconds').valueAsNumber;
 const at=rounded(state.t);
 try{
  const changes=Studio.insertWidePause(p,at,seconds);
  stop();Object.assign(p,changes);
  state.t=at;tab('camera',false);redraft();
  msg(`${at.toFixed(3)}秒に字幕なしの引きを${seconds.toFixed(1)}秒挿入しました。`);
 }catch(error){msg(error.message,true);}
};
scrub.addEventListener('input',()=>seek(+scrub.value));
canvas.addEventListener('click',e=>{
 if(state.tab!=='camera'||state.starting||state.exporting)return;
 const box=canvas.getBoundingClientRect();
 const scale=Math.min(box.width/canvas.width,box.height/canvas.height);
 if(!scale)return;
 // The canvas content is centered inside its box by object-fit: contain.
 const x=(e.clientX-box.left-(box.width-canvas.width*scale)/2)/scale;
 const y=(e.clientY-box.top-(box.height-canvas.height*scale)/2)/scale;
 const camera=Studio.cameraForPoint(p,state.t,x,y,2,!state.stop&&!!selectedKey());
 if(!camera)return;
 stop();
 Object.assign(ensureKey().camera,camera);
 redraft();
});
rail.addEventListener('click',e=>{
 if(state.exporting)return;
 const b=rail.getBoundingClientRect();seek(rounded(clamp((e.clientX-b.left)/b.width,0,1)*len()));
});
document.querySelectorAll('.tabs button').forEach(b=>b.onclick=()=>tab(b.dataset.tab));
document.addEventListener('keydown',e=>{
 if(library.open||state.exporting||e.key!==' '||e.repeat||/INPUT|TEXTAREA|SELECT|BUTTON/.test(document.activeElement?.tagName))return;
 e.preventDefault();play();
});
document.addEventListener('studio:assetready',()=>{if(!state.exporting&&!state.stop&&!state.starting)paint();});
window.addEventListener('studio:assetready',e=>{if(e.target===window&&!state.exporting&&!state.stop&&!state.starting)paint();});
try{redraft();}catch(e){msg('編集画面を表示できませんでした: '+e.message,true);console.error(e);}
})();
