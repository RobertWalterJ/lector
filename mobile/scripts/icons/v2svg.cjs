// Converts the Android vector drawable (our subset) to SVG, so every PNG comes from the same source.
const fs=require('fs');
module.exports=function(xmlPath,{bg=null,mono=false,tint='#fff'}={}){
 const x=fs.readFileSync(xmlPath,'utf8');
 const g=x.match(/<group ([^>]*)>/)[1];const a=k=>parseFloat((g.match(new RegExp(k+'="([-\\d.]+)"'))||[])[1]||0);
 const tf=`translate(${a('android:translateX')} ${a('android:translateY')}) translate(${a('android:pivotX')} ${a('android:pivotY')}) scale(${a('android:scaleX')} ${a('android:scaleY')}) translate(${-a('android:pivotX')} ${-a('android:pivotY')})`;
 const paths=[...x.matchAll(/<path ([^>]*)\/>/g)].map(m=>{const at=m[1];const v=k=>(at.match(new RegExp('android:'+k+'="([^"]*)"'))||[])[1];
  const d=v('pathData').replace(/,/g,' ');
  if(v('fillColor'))return `<path d="${d}" fill="${mono?tint:v('fillColor')}" fill-opacity="${v('fillAlpha')||1}"/>`;
  return `<path d="${d}" fill="none" stroke="${mono?tint:v('strokeColor')}" stroke-opacity="${v('strokeAlpha')||1}" stroke-width="${v('strokeWidth')}" stroke-linecap="${v('strokeLineCap')||'butt'}"/>`}).join('');
 return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108">${bg?`<rect width="108" height="108" fill="${bg}"/>`:''}<g transform="${tf}">${paths}</g></svg>`};
