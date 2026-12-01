import type { DraftFact, ResumeDraftSectionV2 } from "../../../../packages/contracts/src/resume-draft";

function identityKey(label: string): string | undefined {
  const normalized = label.trim().toLowerCase().replace(/[\s-]+/g, "");
  if (["姓名", "名字", "name"].includes(normalized)) return "name";
  if (["邮箱", "电子邮箱", "电子邮件", "邮件", "email"].includes(normalized)) return "email";
  if (["电话", "手机", "手机号", "手机号码", "联系电话", "phone", "tel", "mobile"].includes(normalized)) return "phone";
}

/** Canonical contact keys are required by both privacy controls and publication. */
export function applyManualFact(section: ResumeDraftSectionV2, itemId: string, fact: DraftFact): ResumeDraftSectionV2 {
  const key = section.kind === "basicInfo" ? identityKey(fact.label) ?? fact.key : fact.key;
  const target = key !== fact.key ? section.items.find(item => item.facts.some(entry => entry.key === key)) : undefined;
  const existing = target?.facts.find(entry => entry.key === key);
  if (existing?.value.trim() && fact.value.trim() && existing.value.trim() !== fact.value.trim()) {
    throw new Error(`已有${fact.label.trim()}字段，请直接编辑现有字段，避免覆盖已填写的内容。`);
  }
  const value = fact.value.trim() || existing?.value || "";
  const next = { ...fact, key, label: fact.label.trim(), value,
    // Converting a previously private custom field requires fresh consent.
    included: key !== fact.key ? Boolean(existing?.value.trim() && existing.included) : fact.included };
  return { ...section, items: section.items.map(item => {
    const source = item.itemId === itemId, destination = item.itemId === (target?.itemId ?? itemId);
    if (!source && !destination) return item;
    let facts = source ? item.facts.filter(entry => entry.key !== fact.key) : item.facts;
    if (destination) {
      facts = facts.some(entry => entry.key === key)
        ? facts.map(entry => entry.key === key ? next : entry) : [...facts, next];
    }
    return { ...item, facts, editedFields: [...new Set([...item.editedFields,
      ...(source ? [`fact:${fact.key}`] : []), ...(destination ? [`fact:${key}`] : [])])] };
  }) };
}
