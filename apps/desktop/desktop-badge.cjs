"use strict";
// Only an unread count, never a title, body, URL or school record.
function createDesktopBadge({app,nativeImage,platform}){
 let previousWindow=null,previousCount=-1,icon=null;
 function overlay(){
  if(icon)return icon;
  const size=16,pixels=Buffer.alloc(size*size*4);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
   if((x-7.5)**2+(y-7.5)**2<=42){
    const i=(y*size+x)*4; pixels[i]=216;pixels[i+1]=99;pixels[i+2]=37;pixels[i+3]=255;
   }
  }
  icon=nativeImage.createFromBitmap(pixels,{width:size,height:size});
  return icon;
 }
 function set(win,count){
  if(!Number.isSafeInteger(count)||count<0||count>99)return false;
  if(previousWindow===win&&previousCount===count)return true;
  try{
   if(platform==="darwin")app.setBadgeCount(count);
   else if(platform==="win32"){
    if(previousWindow&&previousWindow!==win&&!previousWindow.isDestroyed())previousWindow.setOverlayIcon(null,"");
    if(win&&!win.isDestroyed())win.setOverlayIcon(count?overlay():null,count?"Unread Adminerva notifications":"");
   }else return false;
   previousWindow=win;previousCount=count;return true;
  }catch{return false;}
 }
 return {set,clear:()=>set(null,0)};
}
module.exports={createDesktopBadge};
