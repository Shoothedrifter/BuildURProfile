import {useEffect,useRef,useState,type ChangeEvent} from 'react';
import type {DesignConfig} from '../../../../packages/contracts/src/config';
import {MAX_PUBLIC_RESUME_BYTES,validPublicResume} from '../../../../packages/contracts/src/public-resume.mjs';

type Props={config:DesignConfig;onChange:(update:(current:DesignConfig)=>DesignConfig)=>void};
export function PixelDownloadSettings({config,onChange}:Props){
  const [consent,setConsent]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const revision=useRef(0);
  useEffect(()=>()=>{revision.current++;},[]);
  async function upload(event:ChangeEvent<HTMLInputElement>){
    const file=event.currentTarget.files?.[0];event.currentTarget.value='';
    if(!file||!consent||busy)return;
    const token=++revision.current;setBusy(true);setError('');
    try{
      if(file.size>MAX_PUBLIC_RESUME_BYTES)throw new Error('请选择 2 MB 以内的 PDF。');
      if(!/\.pdf$/i.test(file.name))throw new Error('仅支持 PDF 文件。');
      const dataUrl=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result));reader.onerror=()=>reject(new Error('文件读取失败，请重试。'));reader.readAsDataURL(new Blob([file],{type:'application/pdf'}));});
      const resume={filename:file.name.replace(/[/\\\x00-\x1f]/g,'_').slice(-104),dataUrl};
      if(!validPublicResume(resume))throw new Error('文件不是有效的 PDF，或文件名过长。');
      if(token!==revision.current)return;
      onChange(current=>({...current,publicResume:resume}));
    }catch(cause){if(token===revision.current)setError(cause instanceof Error?cause.message:'文件读取失败，请重试。');}
    finally{if(token===revision.current)setBusy(false);}
  }
  return <details className="editor-group" open><summary>像素工具区 · 简历下载</summary><div className="editor-group-body">
    <p className="editor-hint">选择可公开的原简历 PDF（最多 2 MB）。保存、分享和导出的作品会包含完整文件，请先检查电话、地址等个人信息。</p>
    <label className="editor-field"><span><input type="checkbox" checked={consent} disabled={busy} onChange={event=>setConsent(event.currentTarget.checked)}/> 我确认此 PDF 可公开下载</span></label>
    <label className="editor-upload"><span>公开下载的 PDF</span><input type="file" accept="application/pdf,.pdf" disabled={!consent||busy} onChange={event=>void upload(event)}/></label>
    {busy&&<p role="status">正在读取 PDF…</p>}
    {config.publicResume&&<><p className="editor-hint">已配置：{config.publicResume.filename}</p><button type="button" className="editor-remove" disabled={busy} onClick={()=>{onChange(current=>{const {publicResume:removed,...rest}=current;void removed;return rest;});setConsent(false);setError('');}}>移除公开简历</button><p className="editor-hint">移除并保存后，后续作品不再提供下载；访客已经下载的文件无法收回。</p></>}
    {error&&<p role="alert" className="editor-error">{error}</p>}
  </div></details>;
}
