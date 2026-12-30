// Renders every launcher PNG and splash image from the vector source of truth:
// android/app/src/main/res/drawable-v24/ic_launcher_foreground.xml (and ic_launcher_monochrome.xml).
// Usage: node mobile/scripts/icons/make-launcher-icons.cjs write   (needs Playwright with Chromium)
const { chromium } = require('playwright');const fs=require('fs');const v2svg=require('./v2svg.cjs');
const path=require('path');const R=path.join(__dirname,'../../android/app/src/main/res')+'/';
const FG=R+'drawable-v24/ic_launcher_foreground.xml', MO=R+'drawable-v24/ic_launcher_monochrome.xml', INK='#1D2433';
(async()=>{const b=await chromium.launch();const p=await b.newPage();
 const u=s=>'data:image/svg+xml;base64,'+Buffer.from(s).toString('base64');
 const full=v2svg(FG,{bg:INK}), fgOnly=v2svg(FG), monoS=v2svg(MO,{mono:true,tint:'#2a2050'});
 const crop=s=>s.replace('viewBox="0 0 108 108"','viewBox="18 18 72 72"');
 // shape: 'square' (rounded), 'circle', or 'none'; returns PNG buffer of size px
 const png=async(svg,px,shape)=>{await p.setViewportSize({width:px,height:px});
  await p.setContent(`<body style="margin:0;background:transparent"><div style="width:${px}px;height:${px}px;overflow:hidden;border-radius:${shape==='circle'?'50%':shape==='square'?Math.round(px*.22)+'px':'0'}"><img src="${u(svg)}" style="width:${px}px;height:${px}px;display:block"></div></body>`);
  return p.screenshot({omitBackground:true,clip:{x:0,y:0,width:px,height:px}})};
 const mode=process.argv[2];
 if(mode==='write'){
  const dens={mdpi:1,hdpi:1.5,xhdpi:2,xxhdpi:3,xxxhdpi:4};
  for(const [d,s] of Object.entries(dens)){
   fs.writeFileSync(R+`mipmap-${d}/ic_launcher.png`,await png(crop(full),48*s,'square'));
   fs.writeFileSync(R+`mipmap-${d}/ic_launcher_round.png`,await png(crop(full),48*s,'circle'));
   fs.writeFileSync(R+`mipmap-${d}/ic_launcher_foreground.png`,await png(fgOnly,108*s,'none'));
  }
  // splash PNGs for older Android: same sizes as before, ink with the mark centred at about a third of the short side
  const { execSync }=require('child_process');
  const files=execSync(`ls ${R}drawable*/splash.png`).toString().trim().split('\n');
  for(const f of files){const [w,h]=execSync(`python3 -c "from PIL import Image;print(*Image.open('${f}').size)"`).toString().trim().split(' ').map(Number);
   const m=Math.round(Math.min(w,h)*.42);await p.setViewportSize({width:w,height:h});
   await p.setContent(`<body style="margin:0;background:${INK};width:${w}px;height:${h}px;display:flex;align-items:center;justify-content:center"><img src="${u(crop(fgOnly))}" style="width:${m}px;height:${m}px"></body>`);
   fs.writeFileSync(f,await p.screenshot({clip:{x:0,y:0,width:w,height:h}}));}
  
  console.log('wrote',files.length,'splash files');
 }
 await b.close()})();
