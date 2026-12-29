import { useId } from "react";
import type { ResumeDisplayItem, ResumeFact } from "../../../../packages/contracts/src/config";
import { resumeItemHasContent } from "../../../../packages/contracts/src/resume-v2.mjs";
import { ResumeSupplement, type ResumeImageResolver } from "./ResumeDisplay";
import "./CyberEducationTimeline.css";

const schoolField = /^(?:school(?:Name)?|institution|university|学校(?:名称)?|院校(?:名称)?|毕业院校|就读院校)$/iu;
const studyField = /^(?:degree|educationLevel|学历|学位|major|专业(?:名称)?|dateRange|period|就读时间|起止时间|在校时间|时间)$/iu;

function matchesField(fact: ResumeFact, names: RegExp) {
  return names.test(fact.key.trim()) || names.test(fact.label.trim());
}

function EducationRecord({ item, index, resolveResumeImage }: {
  item: ResumeDisplayItem;
  index: number;
  resolveResumeImage: ResumeImageResolver;
}) {
  const facts = item.facts.filter(fact => fact.value.trim());
  const school = facts.find(fact => matchesField(fact, schoolField));
  const title = item.title.trim() || school?.value.trim() || `教育经历 ${index + 1}`;
  // Style an explicit separator in the confirmed title. An unspaced middle dot is part of the name.
  const separator = title.match(/\s+·\s+/u);
  const breakAt = separator?.index ?? title.length;
  const leadingTitle = title.slice(0, breakAt);
  const trailingTitle = title.slice(breakAt + (separator?.[0].length ?? 0));
  const remainingFacts = facts.filter(fact => !(matchesField(fact, schoolField)
    && (fact.value.trim() === title || fact.value.trim() === leadingTitle)));
  const metadata = remainingFacts.filter(fact => matchesField(fact, studyField));
  const otherFacts = remainingFacts.filter(fact => !matchesField(fact, studyField));
  const details = item.details.trim();
  const source = item.sourceText?.trim();
  const showSource = Boolean(source && source !== details);
  const { supplement, presentationHighlights } = item;
  const hasSupplement = Boolean(otherFacts.length || supplement.text.trim() || supplement.links.length || supplement.images.length);
  const hasBody = Boolean(details || hasSupplement || presentationHighlights?.length || showSource);

  return <article className="cyber-education-record" data-item-id={item.itemId}>
    <header className="cyber-education-identity">
      <h3>{leadingTitle}{separator && <span className="cyber-education-title-tail">{separator[0]}{trailingTitle}</span>}</h3>
      {metadata.length > 0 && <dl className="cyber-education-meta">
        {metadata.map(fact => <div key={fact.key}><dt>{fact.label}</dt><dd>{fact.value}</dd></div>)}
      </dl>}
    </header>
    {hasBody && <div className="cyber-education-body">
      {details && <p className="cyber-education-summary cyber-preserve-lines">{item.details}</p>}
      {hasSupplement && <ResumeSupplement item={{ ...item, facts: otherFacts }} resolveImage={resolveResumeImage} />}
      {!!presentationHighlights?.length && <dl className="cyber-education-meta" aria-label="学习成果">
        {presentationHighlights.map(highlight => <div key={highlight.id}><dt>{highlight.label}</dt><dd>{highlight.value}{highlight.unit}</dd></div>)}
      </dl>}
      {showSource && <details className="cyber-text-detail">
        <summary>查看完整原文</summary>
        <div className="cyber-detail-body"><p>{item.sourceText}</p></div>
      </details>}
    </div>}
  </article>;
}

export function CyberEducationTimeline({ items, resolveResumeImage }: {
  items: readonly ResumeDisplayItem[];
  resolveResumeImage: ResumeImageResolver;
}) {
  const headingId = useId();
  const entries = items.filter(resumeItemHasContent);
  if (!entries.length) return null;

  const single = entries.length === 1;
  return <section className="cyber-education cyber-page-width" id="education" aria-labelledby={headingId} data-layout={single ? "single" : "timeline"}>
    <p className="cyber-eyebrow"><span aria-hidden="true">✦</span> EDUCATION</p>
    <h2 id={headingId}>教育背景</h2>
    <div className="cyber-section-rail" aria-hidden="true" />
    {single ? <EducationRecord item={entries[0]} index={0} resolveResumeImage={resolveResumeImage} /> : (
      <ol className="cyber-education-timeline" role="list">
        {entries.map((item, index) => <li className="cyber-education-stop" key={item.itemId}>
          <EducationRecord item={item} index={index} resolveResumeImage={resolveResumeImage} />
        </li>)}
      </ol>
    )}
  </section>;
}
