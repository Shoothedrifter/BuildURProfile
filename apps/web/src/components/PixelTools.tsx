import {useEffect,useId,useRef,useState} from 'react';
import type {PublicResume} from '../../../../packages/contracts/src/config';
import {validPublicResume} from '../../../../packages/contracts/src/public-resume.mjs';
import {createPixelAudio} from '../lib/pixelAudio';
import './PixelTools.css';

function Icon({folder=false,playing=false}:{folder?:boolean;playing?:boolean}) {
  return <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" shapeRendering="crispEdges">
    {folder?<path fill="currentColor" d="M2 5h7v2h4v2h9v12H2V5zm2 6v8h16v-8H4z"/>:<><path fill="currentColor" d="M2 9h4V7h2V5h3v14H8v-2H6v-2H2V9z"/>
      <path fill="currentColor" d={playing?'M14 8h2v8h-2zm4-3h2v14h-2z':'M15 8h2v2h2V8h2v2h-2v4h2v2h-2v-2h-2v2h-2v-2h2v-4h-2z'}/></>}
  </svg>;
}
export function PixelTools({resume}:{resume?:PublicResume}) {
  const [panel,setPanel]=useState<'sound'|'resume'>();
  const [playing,setPlaying]=useState(false);
  const [volume,setVolume]=useState(25);
  const [error,setError]=useState('');
  const id=useId();
  const engine=useRef<{context:AudioContext;audio:ReturnType<typeof createPixelAudio>}|undefined>(undefined);
  const generation=useRef(0);
  const busy=useRef(false);
  const valid=validPublicResume(resume);
  function stop(){generation.current++;engine.current?.audio.setVolume(0);if(engine.current)void engine.current.context.suspend().catch(()=>{});setPlaying(false);}
  useEffect(()=>{
    function hidden(){if(document.hidden)stop();}
    document.addEventListener('visibilitychange',hidden);
    window.addEventListener('pagehide',stop);
    return ()=>{generation.current++;document.removeEventListener('visibilitychange',hidden);window.removeEventListener('pagehide',stop);engine.current?.audio.dispose();engine.current=undefined;};
  },[]);
  useEffect(()=>{engine.current?.audio.setVolume(playing?volume/100:0);},[volume,playing]);
  async function toggle(){
    if(playing){stop();return;}
    if(busy.current)return;
    busy.current=true;setError('');const token=++generation.current;
    try{
      if(!engine.current){if(typeof window.AudioContext!=='function')throw new Error();const context=new AudioContext();try{engine.current={context,audio:createPixelAudio(context)};}catch(cause){void context.close().catch(()=>{});throw cause;}}
      await engine.current.context.resume();
      if(token!==generation.current)return;
      engine.current.audio.setVolume(volume/100);setPlaying(true);
    }catch{if(token===generation.current)setError('当前浏览器无法播放，请稍后重试。');}
    finally{busy.current=false;}
  }
  return <div className="pixel-tools-wrap"><aside className="pixel-tools" aria-label="作品集工具" onKeyDown={event=>{if(event.key==='Escape'){setPanel(undefined);document.getElementById(id+'-sound')?.focus();}}}>
    {panel&&<div className="pixel-tools-panel" id={id+'-panel'}>
      {panel==='sound'?<><div className="pixel-tools-heading"><strong>像素电台</strong><span aria-hidden="true">♫</span></div><p>一段轻轻的像素旋律</p>
        <button type="button" aria-pressed={playing} onClick={()=>void toggle()}>{playing?'暂停音乐':'播放音乐'}</button>
        <label className="pixel-tools-volume">音量 <output>{volume}%</output><input aria-label="音量" type="range" min="0" max="100" value={volume} onChange={event=>setVolume(Number(event.currentTarget.value))}/></label>
        {error&&<p role="status">{error}</p>}</>:<p role="status">作者尚未提供可下载的简历。</p>}
    </div>}
    <button id={id+'-sound'} className="pixel-tool" type="button" aria-label="声音设置" aria-expanded={panel==='sound'} aria-controls={panel==='sound'?id+'-panel':undefined} onClick={()=>setPanel(panel==='sound'?undefined:'sound')}>
      <Icon playing={playing}/><span>声音{playing?' · ON':' · OFF'}</span><i className="pixel-tools-meter" data-playing={playing||undefined} aria-hidden="true"><b/><b/><b/></i>
    </button>
    <span className="pixel-tools-divider" aria-hidden="true"/>
    {valid&&resume?<a className="pixel-tool" aria-label="下载简历" href={resume.dataUrl} download={resume.filename}><Icon folder/><span>简历 ↓</span></a>:
      <button className="pixel-tool" type="button" aria-label="简历下载" aria-expanded={panel==='resume'} onClick={()=>setPanel(panel==='resume'?undefined:'resume')}><Icon folder/><span>简历 ↓</span></button>}
  </aside></div>;
}
