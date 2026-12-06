import type {PublicResume} from '../../../../packages/contracts/src/config';
import {validPublicResume} from '../../../../packages/contracts/src/public-resume.mjs';

/** Same original attachment in live portfolios and self-contained HTML exports. */
export function ResumeDownload({resume,className}:{resume?:PublicResume;className?:string}) {
  if(!resume||!validPublicResume(resume))return null;
  return <a className={className} href={resume.dataUrl} download={resume.filename} aria-label="下载简历">下载简历 <span aria-hidden="true">↓</span></a>;
}
