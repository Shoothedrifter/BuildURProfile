import { readSiteIdentityFacts } from "../../../../packages/contracts/src/resume-draft";
import type { ResumeDraftItemV2, ResumeDraftV2 } from "../../../../packages/contracts/src/resume-draft";
import { editBasicInfo } from "../lib/resumeFacts";
import { resumeApi } from "../lib/resumeApi";
import { BasicInfoEntry } from "./AgentEditor";
import { skillShortLabels } from "../../../../packages/contracts/src/resume-draft";
import { resumeDisplayContent, RESUME_KINDS, RESUME_LABELS } from '../../../../packages/contracts/src/resume-v2.mjs';
import { useState } from "react";
import type { ChangeEvent, ReactNode } from "react";
import type { DesignConfig, MarqueeItem, ResumeContent, ResumeDisplayItem } from "../../../../packages/contracts/src/config";
import { projectPresentation } from "../lib/presentation";

type Update = (current: DesignConfig) => DesignConfig;
type Props = { config: DesignConfig; onChange: (update: Update) => void };
type ProfileKey = keyof ResumeContent["profile"];
type ExpertiseKey = "eyebrow" | "headline" | "summary";
type ProjectKey = "index" | "title" | "category" | "year" | "description" | "tags" | "link";
type ListKey = "workExperience" | "campusExperience" | "education";

function withoutSourceRef(content: ResumeContent, key: string): ResumeContent {
  if (!content.sourceRefs?.[key]) return content;
  const sourceRefs = { ...content.sourceRefs };
  delete sourceRefs[key];
  return { ...content, sourceRefs };
}

function marqueeItems(config: DesignConfig): readonly MarqueeItem[] {
  return config.marquee.items ?? config.content.expertise.skills;
}

function itemLabel(item: MarqueeItem): string {
  return typeof item === "string" ? item : item.label;
}

async function imageDataUrl(file: File): Promise<string> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
    throw new Error("图片仅支持 PNG、JPEG 或 WebP 格式。");
  }
  if (file.size > 12_000_000) throw new Error("图片过大，请选择小于 12 MB 的文件。");
  const original = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("图片读取失败，请重试。"));
    reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("图片读取失败，请重试。"));
    reader.readAsDataURL(file);
  });
  if (file.size < 600_000 || typeof createImageBitmap === "undefined") return original;
  try {
    const bitmap = await createImageBitmap(file);
    const ratio = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const context = canvas.getContext("2d");
    if (!context) return original;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const compact = canvas.toDataURL("image/webp", 0.82);
    return compact.length < original.length ? compact : original;
  } catch {
    return original;
  }
}

function TextField({ label, value, onChange, multiline = false }: { label: string; value: string; onChange: (value: string) => void; multiline?: boolean }) {
  return <label className="editor-field"><span>{label}</span>{multiline
    ? <textarea value={value} rows={3} onChange={(event) => onChange(event.currentTarget.value)} />
    : <input value={value} onChange={(event) => onChange(event.currentTarget.value)} />}</label>;
}

function PanelGroup({ title, children }: { title: string; children: ReactNode }) {
  return <details className="editor-group" open><summary>{title}<span aria-hidden="true">＋</span></summary><div className="editor-group-body">{children}</div></details>;
}

function LegacyEditorPanel({ config, onChange }: Props) {
  const [imageError, setImageError] = useState("");
  const items = marqueeItems(config);
  const legacyResume = config.content.resume?.version === "resume-v1" ? config.content.resume : undefined;
  const editProfile = (key: ProfileKey, value: string) => onChange((current) => {
    const content = withoutSourceRef(current.content, "profile." + key);
    const resume = content.resume;
    if (!resume || resume.version !== "resume-v1") return { ...current, content: { ...content, profile: { ...content.profile, [key]: value } } };
    const updateFacts = (facts: typeof resume.basicInfo, factKey: string, label: string) => {
      const exists = facts.some((fact) => fact.key === factKey);
      return exists ? facts.map((fact) => fact.key === factKey ? { ...fact, value } : fact)
        : value.trim() ? [...facts, { key: factKey, label, value }] : facts;
    };
    const basicKey = key === "name" || key === "email" || key === "location" ? key : null;
    const intentKey = key === "availability" ? "availability" : key === "role" && resume.jobIntent.some((fact) => fact.key === "targetRole") ? "targetRole" : null;
    const updatedResume = { ...resume,
      basicInfo: basicKey ? updateFacts(resume.basicInfo, basicKey, { name: "姓名", email: "邮箱", location: "所在地" }[basicKey]) : resume.basicInfo,
      jobIntent: intentKey ? updateFacts(resume.jobIntent, intentKey, intentKey === "availability" ? "到岗时间" : "目标岗位") : resume.jobIntent,
      selfEvaluation: key === "summary" ? (value.trim() ? [{ title: "自我评价", details: value, facts: [] }] : []) : resume.selfEvaluation
    };
    return { ...current, content: { ...content, profile: { ...content.profile, [key]: value }, resume: updatedResume } };
  });
  const editExpertise = (key: ExpertiseKey, value: string) => onChange((current) => ({
    ...current, content: { ...withoutSourceRef(current.content, "expertise." + key), expertise: { ...current.content.expertise, [key]: value } }
  }));
  const editExpertiseList = (key: "skills" | "disciplines", index: number, value: string) => onChange((current) => {
    const next = [...current.content.expertise[key]];
    next[index] = value;
    const content = withoutSourceRef(current.content, key + "." + index);
    return { ...current, content: { ...content, expertise: { ...current.content.expertise, [key]: next } } };
  });
  const editList = (key: ListKey, index: number, value: string) => onChange((current) => {
    const next = [...(current.content[key] ?? [])];
    next[index] = value;
    const content = withoutSourceRef(current.content, key + "." + index);
    return { ...current, content: { ...content, [key]: next } };
  });
  const editProject = (index: number, key: ProjectKey, value: string) => onChange((current) => {
    const projects = current.content.projects.map((project, projectIndex) => projectIndex === index
      ? { ...project, ...projectPresentation(project), [key]: key === "tags" ? value.split(",").map((tag) => tag.trim()).filter(Boolean) : value }
      : project);
    return { ...current, content: { ...withoutSourceRef(current.content, "projects." + index), projects } };
  });
  const editResumeEntry = (key: "awards" | "other" | "selfEvaluation", index: number, field: "title" | "details", value: string) => onChange((current) => {
    const resume = current.content.resume;
    if (!resume || resume.version !== "resume-v1") return current;
    const entries = resume[key].map((entry, at) => at === index ? { ...entry, [field]: value } : entry);
    return { ...current, content: { ...current.content,
      ...(key === "selfEvaluation" && field === "details" ? { profile: { ...current.content.profile, summary: entries.map((entry) => entry.details).join("\n") } } : {}),
      resume: { ...resume, [key]: entries } } };
  });
  const editResumeFact = (key: "basicInfo" | "jobIntent", index: number, value: string) => onChange((current) => {
    const resume = current.content.resume;
    if (!resume || resume.version !== "resume-v1") return current;
    const facts = resume[key].map((fact, at) => at === index ? { ...fact, value } : fact);
    const editedFact = resume[key][index];
    const profileKey = editedFact?.key === "location" ? "location" : editedFact?.key === "targetRole" ? "role" : editedFact?.key === "availability" ? "availability" : null;
    return { ...current, content: { ...current.content,
      ...(profileKey ? { profile: { ...current.content.profile, [profileKey]: value } } : {}),
      resume: { ...resume, [key]: facts } } };
  });
  const editMarqueeLabel = (index: number, value: string) => onChange((current) => {
    const next = [...marqueeItems(current)];
    const previous = next[index];
    next[index] = typeof previous === "string" ? value : { ...previous, label: value };
    return { ...current, marquee: { ...current.marquee, items: next } };
  });
  const upload = async (event: ChangeEvent<HTMLInputElement>, apply: (current: DesignConfig, url: string) => DesignConfig) => {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    event.currentTarget.value = "";
    setImageError("");
    try {
      const url = await imageDataUrl(file);
      if (url.length > 4_000_000) throw new Error("处理后的图片仍过大，请选择更小的图片。");
      onChange((current) => apply(current, url));
    } catch (cause) {
      setImageError(cause instanceof Error ? cause.message : "图片读取失败，请重试。");
    }
  };
  const uploadMarquee = (event: ChangeEvent<HTMLInputElement>, index: number) => upload(event, (current, image) => {
    const next = [...marqueeItems(current)];
    next[index] = { label: itemLabel(next[index]), image };
    return { ...current, marquee: { ...current.marquee, items: next } };
  });
  const uploadProject = (event: ChangeEvent<HTMLInputElement>, index: number) => upload(event, (current, image) => ({
    ...current, content: { ...current.content, projects: current.content.projects.map((project, projectIndex) => projectIndex === index ? { ...project, image } : project) }
  }));
  return <aside className="editor-panel" aria-label="编辑面板">
    <PanelGroup title="个人信息与介绍">
      <TextField label="展示姓名" value={config.content.profile.name} onChange={(value) => editProfile("name", value)} />
      <TextField label="展示方向" value={config.content.profile.role} onChange={(value) => editProfile("role", value)} />
      <TextField label="地点" value={config.content.profile.location} onChange={(value) => editProfile("location", value)} />
      <TextField label="合作状态" value={config.content.profile.availability} onChange={(value) => editProfile("availability", value)} />
      <TextField label="开场文案" value={config.content.profile.intro} onChange={(value) => editProfile("intro", value)} multiline />
      <TextField label="个人摘要" value={config.content.profile.summary} onChange={(value) => editProfile("summary", value)} multiline />
      <TextField label="联系邮箱" value={config.content.profile.email} onChange={(value) => editProfile("email", value)} />
    </PanelGroup>
    <PanelGroup title="技能与专长">
      <TextField label="专长眉题" value={config.content.expertise.eyebrow} onChange={(value) => editExpertise("eyebrow", value)} />
      <TextField label="专长标题" value={config.content.expertise.headline} onChange={(value) => editExpertise("headline", value)} />
      <TextField label="专长摘要" value={config.content.expertise.summary} onChange={(value) => editExpertise("summary", value)} multiline />
      {config.content.expertise.skills.map((skill, index) => <TextField key={"skill-" + index} label={"技能 " + (index + 1)} value={skill} onChange={(value) => editExpertiseList("skills", index, value)} />)}
      {config.content.expertise.disciplines.map((discipline, index) => <TextField key={"discipline-" + index} label={"领域 " + (index + 1)} value={discipline} onChange={(value) => editExpertiseList("disciplines", index, value)} />)}
    </PanelGroup>
    <PanelGroup title="跑马灯文案与图片">
      <p className="editor-hint">完整技能说明始终显示在静态列表。跑马灯仅显示简短标签，可在这里增删。</p>
      {items.map((item, index) => <div className="editor-item" key={"marquee-" + index}>
        <TextField label={"跑马灯 " + (index + 1) + " 文案"} value={itemLabel(item)} onChange={(value) => editMarqueeLabel(index, value)} />
        {typeof item !== "string" && item.image && <img className="editor-thumb" src={item.image} alt={item.label + " 预览"} />}
        <label className="editor-upload"><span>{"跑马灯 " + (index + 1) + " 图片"}</span><input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => void uploadMarquee(event, index)} /></label>
        {typeof item !== "string" && <button type="button" className="editor-remove" onClick={() => onChange((current) => { const next = [...marqueeItems(current)]; next[index] = itemLabel(next[index]); return { ...current, marquee: { ...current.marquee, items: next } }; })}>移除图片</button>}
      </div>)}
      <button type="button" className="editor-add" onClick={() => onChange((current) => ({ ...current, marquee: { ...current.marquee, items: [...marqueeItems(current), "新条目"] } }))}>＋ 添加跑马灯条目</button>
    </PanelGroup>
    <PanelGroup title="项目卡片">
      {config.content.projects.map((project, index) => <div className="editor-item" key={project.id}>
        <h3>{project.index} / {project.title}</h3>
        <TextField label={"项目 " + (index + 1) + " 序号"} value={project.index} onChange={(value) => editProject(index, "index", value)} />
        <TextField label={"项目 " + (index + 1) + " 标题"} value={project.title} onChange={(value) => editProject(index, "title", value)} />
        <TextField label={"项目 " + (index + 1) + " 分类"} value={projectPresentation(project).category} onChange={(value) => editProject(index, "category", value)} />
        <TextField label={"项目 " + (index + 1) + " 链接（仅 http/https）"} value={projectPresentation(project).link ?? ""} onChange={(value) => editProject(index, "link", value)} />
        <TextField label={"项目 " + (index + 1) + " 年份"} value={project.year} onChange={(value) => editProject(index, "year", value)} />
        <TextField label={"项目 " + (index + 1) + " 描述"} value={project.description} onChange={(value) => editProject(index, "description", value)} multiline />
        <TextField label={"项目 " + (index + 1) + " 标签"} value={project.tags.join(", ")} onChange={(value) => editProject(index, "tags", value)} />
        {project.image && <img className="editor-thumb" src={project.image} alt={project.title + " 封面预览"} />}
        <label className="editor-upload"><span>{"项目 " + (index + 1) + " 图片"}</span><input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => void uploadProject(event, index)} /></label>
        {project.image && <button type="button" className="editor-remove" onClick={() => onChange((current) => ({ ...current, content: { ...current.content, projects: current.content.projects.map((entry, entryIndex) => entryIndex === index ? { ...entry, image: undefined } : entry) } }))}>移除图片</button>}
      </div>)}
    </PanelGroup>
    <PanelGroup title="经历与教育">
      {(["workExperience", "campusExperience", "education"] as const).map((key) => (config.content[key] ?? []).map((entry, index) => <TextField key={key + "-" + index} label={(key === "workExperience" ? "工作经历" : key === "campusExperience" ? "校园经历" : "教育") + " " + (index + 1)} value={entry} onChange={(value) => editList(key, index, value)} multiline />))}
    </PanelGroup>
    {legacyResume && <PanelGroup title="其他简历模块">
      {legacyResume.basicInfo.map((fact, index) => ["name", "email"].includes(fact.key) ? null :
        <TextField key={`basic-${index}`} label={`个人信息 ${fact.label}`} value={fact.value} onChange={(value) => editResumeFact("basicInfo", index, value)} />)}
      {legacyResume.jobIntent.map((fact, index) => <TextField key={`intent-${index}`} label={`求职意向 ${fact.label}`} value={fact.value} onChange={(value) => editResumeFact("jobIntent", index, value)} />)}
      {(["selfEvaluation", "awards", "other"] as const).map((key) => legacyResume[key].map((entry, index) => {
        const title = key === "selfEvaluation" ? "自我评价" : key === "awards" ? "荣誉奖项" : "其他内容";
        return <div className="editor-item" key={`${key}-${index}`}>
          <TextField label={`${title} ${index + 1} 标题`} value={entry.title} onChange={(value) => editResumeEntry(key, index, "title", value)} />
          <TextField label={`${title} ${index + 1} 内容`} value={entry.details} onChange={(value) => editResumeEntry(key, index, "details", value)} multiline />
        </div>;
      }))}
    </PanelGroup>}
    {imageError && <p className="editor-error" role="alert">{imageError}</p>}
  </aside>;
}


export function EditorPanel(props: Props) {
  const {config,onChange}=props;
  const resume=config.content.resume;
  if(resume?.version !== 'resume-v2' && resume?.version !== 'resume-v3') return <LegacyEditorPanel {...props}/>;
  const editItem=(itemId:string,change:(item:ResumeDisplayItem)=>ResumeDisplayItem)=>onChange(current=>{
    if(current.content.resume?.version!=='resume-v2' && current.content.resume?.version!=='resume-v3')return current;
    const updated={...current.content.resume,sections:current.content.resume.sections.map(s=>({...s,items:s.items.map(i=>i.itemId===itemId?change(i):i)}))};
    const content = resumeDisplayContent(updated) as ResumeContent;
    return {...current, content, marquee: {...current.marquee, items: skillShortLabels(content.expertise.skills)}};
  });
  return <aside className="editor-panel" aria-label="编辑面板">
    {resume.sections.map(s=><PanelGroup key={s.kind} title={RESUME_LABELS[RESUME_KINDS.indexOf(s.kind)]}>{s.items.map(i=><div key={i.itemId} className="editor-item">
      {!['basicInfo','jobIntent'].includes(s.kind) && <><TextField label="标题" value={i.title} onChange={value=>editItem(i.itemId,item=>({...item,title:value}))}/><TextField label="内容" value={i.details} multiline onChange={value=>editItem(i.itemId,item=>({...item,details:value}))}/></>}
      {i.facts.map(f=><TextField key={f.key} label={f.label} value={f.value} onChange={value=>editItem(i.itemId,item=>({...item,facts:item.facts.map(fact=>fact.key===f.key?{...fact,value}:fact)}))}/>)}
      <TextField label="补充说明" value={i.supplement.text} multiline onChange={value=>editItem(i.itemId,item=>({...item,supplement:{...item.supplement,text:[...value].slice(0,500).join('')}}))}/>
      {i.supplement.links.map((l,n)=><div key={n}><TextField label={`链接名称 ${n+1}`} value={l.label} onChange={value=>editItem(i.itemId,item=>({...item,supplement:{...item.supplement,links:item.supplement.links.map((link,k)=>k===n?{...link,label:[...value].slice(0,80).join('')}:link)}}))}/><TextField label={`链接地址 ${n+1}`} value={l.url} onChange={value=>editItem(i.itemId,item=>({...item,supplement:{...item.supplement,links:item.supplement.links.map((link,k)=>k===n?{...link,url:value}:link)}}))}/></div>)}
      {i.supplement.images.map((m,n)=><div key={m.imageId}><img className="editor-thumb" src={`/api/showcase-media/${encodeURIComponent(m.imageId)}`} alt={m.caption || '补充图片'}/><TextField label={`图片说明 ${n+1}`} value={m.caption} onChange={value=>editItem(i.itemId,item=>({...item,supplement:{...item.supplement,images:item.supplement.images.map(image=>image.imageId===m.imageId?{...image,caption:[...value].slice(0,80).join('')}:image)}}))}/></div>)}
    </div>)}</PanelGroup>)}
  </aside>;
}

type UpdateResumeDraft = (update: (draft: ResumeDraftV2) => ResumeDraftV2) => void;

export function ResumeDraftContentEditor({ draft, onChange }: { draft: ResumeDraftV2; onChange: UpdateResumeDraft }) {
  const basic = draft.sections.find(section => section.kind === "basicInfo");
  const values = Object.fromEntries([...readSiteIdentityFacts(basic)].map(([key, entry]) => [key, entry.fact.value]));
  const editItem = (itemId: string, field: string, update: (item: ResumeDraftItemV2) => Partial<ResumeDraftItemV2>) =>
    onChange(current => ({ ...current, sections: current.sections.map(section => ({
      ...section, items: section.items.map(item => item.itemId === itemId ? {
        ...item, ...update(item), editedFields: [...new Set([...item.editedFields, field])]
      } : item)
    })) }));
  const editSupplement = (item: ResumeDraftItemV2, update: (supplement: NonNullable<ResumeDraftItemV2["supplements"]>) =>
    NonNullable<ResumeDraftItemV2["supplements"]>) =>
    editItem(item.itemId, "supplements", current => ({
      supplements: update(current.supplements ?? { text: "", links: [], images: [] })
    }));

  return <div className="editor-panel" aria-label="编辑面板">
    {basic && <PanelGroup title="基本信息"><BasicInfoEntry values={values} onEdit={(field, value) => {
      const newItemId = `manual-${crypto.randomUUID()}`;
      onChange(current => ({ ...current, sections: current.sections.map(section =>
        section.kind === "basicInfo" ? editBasicInfo(section, field, value, newItemId) : section) }));
    }} /></PanelGroup>}
    {draft.sections.filter(section => section.kind !== "basicInfo" && section.visible && section.items.length)
      .sort((a, b) => a.order - b.order).map(section =>
        <PanelGroup key={section.kind} title={RESUME_LABELS[RESUME_KINDS.indexOf(section.kind)]}>
          {[...section.items].sort((a, b) => a.order - b.order).map(item => <div className="editor-item" key={item.itemId}>
            {section.kind !== "jobIntent" && <>
              <TextField label="标题" value={item.title} onChange={title => editItem(item.itemId, "title", () => ({ title }))} />
              <TextField label="内容" value={item.details} multiline onChange={details => editItem(item.itemId, "details", () => ({ details }))} />
            </>}
            {item.facts.filter(fact => fact.included).map(fact => <TextField key={fact.key} label={fact.label}
              value={fact.value} onChange={value => editItem(item.itemId, `fact:${fact.key}`, current => ({
                facts: current.facts.map(entry => entry.key === fact.key ? { ...entry, value } : entry)
              }))} />)}
            <TextField label="补充说明" multiline value={item.supplements?.text ?? ""}
              onChange={value => editSupplement(item, supplement => ({ ...supplement, text: [...value].slice(0, 500).join("") }))} />
            {item.supplements?.links.map((link, index) => <div key={index}>
              <TextField label={`链接名称 ${index + 1}`} value={link.label ?? ""} onChange={value => editSupplement(item, supplement => ({
                ...supplement, links: supplement.links.map((entry, at) => at === index ? { ...entry, label: [...value].slice(0, 80).join("") } : entry)
              }))} />
              <TextField label={`链接地址 ${index + 1}`} value={link.url} onChange={url => editSupplement(item, supplement => ({
                ...supplement, links: supplement.links.map((entry, at) => at === index ? { ...entry, url } : entry)
              }))} />
            </div>)}
            {item.supplements?.images.map((image, index) => <div key={image.imageId}>
              <img className="editor-thumb" src={resumeApi.imageUrl(draft.resumeId, image.imageId)} alt={image.caption || "补充图片"} />
              <TextField label={`图片说明 ${index + 1}`} value={image.caption}
                onChange={value => editSupplement(item, supplement => ({
                  ...supplement, images: supplement.images.map(entry => entry.imageId === image.imageId
                    ? { ...entry, caption: [...value].slice(0, 80).join("") } : entry)
                }))} />
            </div>)}
          </div>)}
        </PanelGroup>)}
  </div>;
}
