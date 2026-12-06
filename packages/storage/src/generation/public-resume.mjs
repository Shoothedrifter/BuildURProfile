import { validPublicResume } from '../../../contracts/src/public-resume.mjs';

/** Web delivery only: source PDF never enters generation input or checkpoint config. */
export async function attachOriginalResume({db,owner,resumeId,config,readResumeSource,now}) {
  if(!['pixel-world-v1','cyber-creator-v1','warm-macaron-v1'].includes(config.templateId)||config.publicResume||!resumeId||!readResumeSource)return config;
  const row=await db.prepare(`SELECT f.file_name FROM resumes r JOIN resume_files f ON f.id=r.file_id
    WHERE r.id=? AND r.owner_session_id=? AND f.owner_session_id=? AND f.expires_at>?`).get(resumeId,owner,owner,now());
  if(!row)return config;
  let bytes;
  try{bytes=await readResumeSource(owner,resumeId);}catch(error){if(error.status===404||error.status===410||error.code==='ENOENT')return config;throw error;}
  const filename=(row.file_name||'简历.pdf').replace(/[/\\\x00-\x1f]/g,'_').replace(/\.pdf$/i,'').slice(0,100)+'.pdf';
  const publicResume={filename,dataUrl:`data:application/pdf;base64,${bytes.toString('base64')}`};
  if(!validPublicResume(publicResume))throw new Error('Original resume attachment is invalid');
  return {...config,publicResume};
}
