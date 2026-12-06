import {EditorPanel} from './EditorPanel';
import {fireEvent,render,screen} from '@testing-library/react';
import {afterEach,expect,it,vi} from 'vitest';
import {templateToConfig} from '../../../../packages/skills/src/mapping';
import {PixelTools} from './PixelTools';
import {cleanConfig} from '../../../../packages/contracts/src/validation.mjs';
const base=()=>{const config=templateToConfig('pixel-world-v1','ui-ux-designer');return {...config,content:{...config.content,resume:{version:'resume-v3' as const,sections:[]}}};};
const pdf='data:application/pdf;base64,JVBERi0xLjcKJSVFT0Y=';
afterEach(()=>vi.unstubAllGlobals());
it('starts silent, exposes volume and reports unsupported audio without crashing',async()=>{
 render(<PixelTools />);
 fireEvent.click(screen.getByRole('button',{name:'声音设置'}));
 expect(screen.getByRole('button',{name:'播放音乐'})).toHaveAttribute('aria-pressed','false');
 expect(screen.getByRole('slider',{name:'音量'})).toHaveValue('25');
 fireEvent.click(screen.getByRole('button',{name:'播放音乐'}));
 expect(await screen.findByText(/当前浏览器无法播放/)).toBeVisible();
 fireEvent.click(screen.getByRole('button',{name:'声音设置'}));
 expect(screen.queryByRole('slider')).toBeNull();
});
it('downloads only an explicitly supplied PDF and explains an absent file',()=>{
 const {rerender}=render(<PixelTools />);
 fireEvent.click(screen.getByRole('button',{name:'简历下载'}));
 expect(screen.getByRole('status')).toHaveTextContent('作者尚未提供');
 rerender(<PixelTools resume={{filename:'简历.pdf',dataUrl:pdf}} />);
 expect(screen.getByRole('link',{name:'下载简历'})).toHaveAttribute('href',pdf);
 expect(screen.getByRole('link',{name:'下载简历'})).toHaveAttribute('download','简历.pdf');
 rerender(<PixelTools resume={{filename:'bad.pdf',dataUrl:'javascript:alert(1)'}} />);
 expect(screen.queryByRole('link',{name:'下载简历'})).toBeNull();
});
it('preserves a valid opted-in PDF through server cleaning and rejects forged documents',()=>{
 const config=base();
 expect(JSON.parse(cleanConfig({...config,publicResume:{filename:'简历.pdf',dataUrl:pdf}})).publicResume).toEqual({filename:'简历.pdf',dataUrl:pdf});
 for(const dataUrl of ['https://example.test/private.pdf','data:application/pdf;base64,SGVsbG8=','javascript:alert(1)'])expect(()=>cleanConfig({...config,publicResume:{filename:'x.pdf',dataUrl}})).toThrow();
});
it('plays after a gesture, changes gain, stops in the background and releases resources',async()=>{
 const gain={gain:{value:0,setTargetAtTime:vi.fn()},connect:vi.fn(),disconnect:vi.fn()};
 const source={buffer:null,loop:false,connect:vi.fn(),start:vi.fn(),stop:vi.fn(),disconnect:vi.fn()};
 const audio={createBuffer:()=>({getChannelData:()=>new Float32Array(132300)}),createBufferSource:()=>source,createGain:()=>gain,destination:{},currentTime:0,resume:vi.fn().mockResolvedValue(undefined),suspend:vi.fn().mockResolvedValue(undefined),close:vi.fn().mockResolvedValue(undefined)};
 vi.stubGlobal('AudioContext',class{constructor(){return audio;}});
 const {unmount}=render(<PixelTools/>);
 expect(source.start).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'声音设置'}));
 fireEvent.click(screen.getByRole('button',{name:'播放音乐'}));
 await screen.findByRole('button',{name:'暂停音乐'});
 expect(audio.resume).toHaveBeenCalledOnce();
 fireEvent.change(screen.getByRole('slider'),{target:{value:'70'}});
 expect(gain.gain.setTargetAtTime).toHaveBeenLastCalledWith(.7,0,.03);
 fireEvent(window,new Event('pagehide'));
 expect(screen.getByRole('button',{name:'播放音乐'})).toHaveAttribute('aria-pressed','false');
 expect(audio.suspend).toHaveBeenCalled();
 unmount();expect(source.stop).toHaveBeenCalledOnce();expect(audio.close).toHaveBeenCalledOnce();
});
it('rejects oversized and non-PDF attachments during server cleaning',()=>{
 const config=base();
 for(const dataUrl of ['data:application/pdf;base64,JVBERi0'+ 'A'.repeat(14000000),'data:text/html;base64,JVBERi0xLjcK'])expect(()=>cleanConfig({...config,publicResume:{filename:'x.pdf',dataUrl}})).toThrow();
 expect(()=>cleanConfig({...config,publicResume:{filename:'../x.pdf',dataUrl:pdf}})).toThrow();
});

it('uses the delivered PDF without asking authors to upload the same resume again',()=>{
 const {container}=render(<EditorPanel config={base()} onChange={()=>{}} isTouch={false}/>);
 expect(screen.queryByText('像素工具区 · 简历下载')).toBeNull();
 expect(container.querySelector('input[type="file"][accept="application/pdf,.pdf"]')).toBeNull();
});
it('keeps an old portfolio readable if its source expires during attachment backfill',async()=>{
 const {attachOriginalResume}=await import('../../../../packages/storage/src/generation/public-resume.mjs');
 const config={...base(),templateId:'pixel-world-v1'};
 const db={prepare:()=>({get:async()=>({file_name:'resume.pdf'})})};
 const result=await attachOriginalResume({db,config,owner:'owner',resumeId:'resume',now:()=>0,
  readResumeSource:async()=>{throw Object.assign(new Error('RESUME_EXPIRED'),{status:410});}});
 expect(result).toBe(config);
});
it.each(['cyber-creator-v1','pixel-world-v1','warm-macaron-v1'] as const)('offers the original resume directly to visitors in %s',async templateId=>{
 const {ShowcasePage}=await import('../ShowcasePage');
 const config={...base(),templateId,publicResume:{filename:'简历.pdf',dataUrl:pdf}};
 render(<ShowcasePage config={config}/>);
 const links=screen.getAllByRole('link',{name:'下载简历'});
 expect(links[0]).toHaveAttribute('href',pdf);expect(links[0]).toHaveAttribute('download','简历.pdf');
 expect(JSON.parse(cleanConfig(config)).publicResume).toEqual(config.publicResume);
});
