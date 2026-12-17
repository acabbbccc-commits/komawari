(() => {
  'use strict';

  const LAYER_WIDTH=680, STAGE_IMAGE_HEIGHT=Studio.PANEL_DISPLAY_HEIGHT;
  const MAX_DURATION=6000;
  const graphemes=new Intl.Segmenter('ja',{granularity:'grapheme'});

  async function convert(data,filename){
    if(![1,2].includes(data.version))throw Error('このyonkoma連携JSONのバージョンには対応していません。');
    if(!Array.isArray(data.panels)||!data.panels.length||data.panels.length%4!==0)
      throw Error('yonkoma連携JSONには4コマ単位の編集枠が必要です。');
    if(data.version===1&&data.panels.length!==4)throw Error('旧形式のyonkoma連携JSONには4コマが必要です。');
    if(data.title!==undefined&&typeof data.title!=='string')throw Error('タイトルは文字列で指定してください。');

    const spriteLayers=[], keys=[], lines=[];
    let time=0;
    for(const [index,panel] of data.panels.entries()){
      const name=`${index+1}コマ目`;
      const id=`panel-${index+1}`;
      const start=time;
      const keyTimes=[];
      let overflow, size;
      try{
        if(!Array.isArray(panel?.captions)||panel.captions.some(caption=>typeof caption!=='string'))
          throw Error('字幕は文字列の配列で指定してください。');
        for(const caption of panel.captions){
          const text=caption.replace(/\r\n?/g,'\n').trim();
          if(!text)continue;
          const maxCount=Math.floor((MAX_DURATION-time)*8/100);
          let count=0;
          for(const {segment} of graphemes.segment(text)){
            if(segment==='\n')continue;
            count++;
            if(count>maxCount)break;
          }
          const end=time+Math.max(150,Math.ceil(count*100/8));
          keyTimes.push(time/100);
          lines.push({start:time/100,end:end/100,speaker:0,text,audio:null,gain:1,cameraAtStart:true});
          time=end;
          if(time>MAX_DURATION)throw Error(`動画の初期尺が60秒を超えます（少なくとも${(time/100).toFixed(2)}秒）。`);
        }
        time=Math.max(time,start+300);
        if(time>MAX_DURATION)throw Error(`動画の初期尺が60秒を超えます（少なくとも${(time/100).toFixed(2)}秒）。`);
        size=await Studio.preparePanelPNG(panel.png);
        if(panel.overflow!==undefined)overflow=await Studio.preparePanelOverflow(panel.overflow,panel.png);
      }catch(error){
        throw Error(`${name}・${error.message}`);
      }
      const displayWidth=Studio.panelDisplayWidth(size.width,size.height);
      const width=displayWidth<LAYER_WIDTH*.05?displayWidth:LAYER_WIDTH;
      spriteLayers.push({id,assetId:'local',name,data:panel.png,width,...(overflow?{overflow}:{})});
      const panelKey={...Studio.initialKey(),sprites:{[id]:{
        x:360,y:STAGE_IMAGE_HEIGHT/2,scale:displayWidth/width,
        rotation:0,opacity:1,layer:'front'
      }}};
      if(data.version===2){
        if(size.width!==800||size.height!==450||!Array.isArray(panel.parts)||!panel.parts.length)
          throw Error(name+'・素材またはコマの寸法が正しくありません。');
        if(spriteLayers.length+panel.parts.length>Studio.MAX_SPRITES)
          throw Error(name+'・PNGレイヤーの上限を超えています。');
        const ratio=displayWidth/size.width;
        for(const [i,part] of panel.parts.entries()){
          const label=name+'・'+(i+1)+'番';
          if(typeof part?.name!=='string'||![part.x,part.y].every(Number.isSafeInteger))
            throw Error(label+'の素材名または位置が正しくありません。');
          let dim;
          try{dim=await Studio.preparePanelPNG(part.png);}
          catch(e){throw Error(label+'・'+e.message);}
          const partId=id+'-part-'+i;
          const x=360+(part.x+(dim.width-size.width)/2)*ratio;
          const y=STAGE_IMAGE_HEIGHT/2+(part.y+(dim.height-size.height)/2)*ratio;
          if(Math.abs(x)>4096||Math.abs(y)>4096)throw Error(label+'の位置が遠すぎます。');
          const w=ratio*dim.width;
          const base=Math.min(w,LAYER_WIDTH);
          spriteLayers.push({id:partId,assetId:'local',name:name+'・'+part.name.slice(0,70),data:part.png,width:base});
          panelKey.sprites[partId]={x,y,scale:w/base,rotation:0,opacity:1,layer:'front'};
        }
      }
      if(!keyTimes.length)keyTimes.push(start/100);
      for(const t of keyTimes)keys.push({...structuredClone(panelKey),t});
    }
    const title=data.title?.trim()||filename.replace(/\.json$/i,'');
    return {version:1,title:title.slice(0,75),duration:time/100,layout:'wide',spriteLayers,keys,lines};
  }

  window.YonkomaImport={convert};
})();
