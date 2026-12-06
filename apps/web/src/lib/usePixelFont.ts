import {useEffect} from 'react';
import {pixelFontHeadingCss} from './pixelFontLabels.mjs';

/** Picker, live preview and share pages use the same public heading glyphs.
 * Offline exports already embed their subset and must not request a runtime font. */
export function usePixelFont(text:string,enabled=true){
  useEffect(()=>{
    if(!enabled)return;
    const style=document.createElement('style');
    style.dataset.pixelFont='headings';
    style.textContent=pixelFontHeadingCss(text);
    document.head.appendChild(style);
    return ()=>style.remove();
  },[text,enabled]);
}
