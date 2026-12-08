import { expect, it } from "vitest";
import { normalizeResumeDraft, projectConfirmedResumeV3, validateResumeDraftV2 } from "../../../../packages/contracts/src/resume-draft";
import fixture from "../../../../packages/contracts/fixtures/resume-draft.v1.json";
import sourceFixture from "../../../../packages/contracts/fixtures/resume-source.v1.json";
import { applyManualFact, editBasicInfo } from "./resumeFacts";

it("turns a manually named email into a selectable contact without duplicates", () => {
  const draft = normalizeResumeDraft(fixture), section = draft.sections[0], item = section.items[0];
  item.facts.find(fact => fact.key === "email")!.value = "";
  const updated = applyManualFact(section, item.itemId, {key:"custom-email",label:"邮箱",value:"manual@example.test",included:false});
  expect(updated.items[0].facts.filter(fact => fact.key === "email")).toEqual([
    {key:"email",label:"邮箱",value:"manual@example.test",included:false}
  ]);
  expect(updated.items[0].facts.some(fact => fact.key === "custom-email")).toBe(false);
  expect(updated.items[0].editedFields).toContain("fact:email");
  draft.sections[0] = updated;
  expect(() => projectConfirmedResumeV3(draft)).toThrow(/Name and email or phone required/);
  updated.items[0].facts.find(fact => fact.key === "email")!.included = true;
  expect(projectConfirmedResumeV3(draft).profile.email).toBe("manual@example.test");
});

it("repairs an existing custom phone field and reuses a blank phone in another entry", () => {
  const section = normalizeResumeDraft(fixture).sections[0], item = section.items[0];
  item.facts.find(fact => fact.key === "phone")!.value = "";
  section.items.push({...structuredClone(item),itemId:"manual-entry",facts:[{key:"custom-phone",label:"新字段",value:"139-2468-1357",included:false}]});
  const updated = applyManualFact(section,"manual-entry",{...section.items[1].facts[0],label:"手机号"});
  expect(updated.items[1].facts).toEqual([]);
  expect(updated.items[0].facts.find(fact=>fact.key==="phone")).toMatchObject({value:"139-2468-1357",included:false});
});

it("keeps arbitrary basic fields private and refuses to overwrite an existing contact", () => {
  const section = normalizeResumeDraft(fixture).sections[0], item = section.items[0];
  expect(() => applyManualFact(section,item.itemId,{key:"custom-email",label:"邮箱",value:"different@example.test",included:false})).toThrow(/已有/);
  const updated = applyManualFact(section,item.itemId,{key:"custom-age",label:"年龄",value:"24",included:false});
  expect(updated.items[0].facts.at(-1)).toMatchObject({key:"custom-age",included:false});
});


it("edits a split identity in its original owner without changing private evidence", () => {
  const draft = normalizeResumeDraft(fixture), section = draft.sections[0], primary = section.items[0];
  section.items = primary.facts.map((fact, order) => ({...structuredClone(primary),
    itemId:`identity-${fact.key}`, order, facts:[fact], sourceBlockIds:[`block-${fact.key}`]}));
  section.items.find(item => item.itemId === 'identity-phone')!.facts[0].included = true;
  const before = structuredClone(section);
  const updated = editBasicInfo(section, 'phone', '13800000000', 'unused-manual-id');
  expect(section).toEqual(before);
  expect(updated.items.find(item => item.itemId === 'identity-phone')).toMatchObject({
    facts:[{key:'phone',label:'电话',value:'13800000000',included:true}],
    sourceBlockIds:['block-phone'], editedFields:['fact:phone']
  });
  expect(updated.items[0]).toEqual(before.items[0]);
  expect(updated.items[1]).toEqual(before.items[1]);
  draft.sections[0] = editBasicInfo(updated, 'email', '', 'unused-manual-id');
  const publicContent = projectConfirmedResumeV3(draft);
  expect(publicContent.profile.email).toBe('');
  expect(JSON.stringify(publicContent)).toContain('13800000000');
  expect(JSON.stringify(publicContent)).not.toContain('synthetic@example.test');
});


it('fills an existing private phone when the first legacy record already has 100 facts', () => {
  const draft = normalizeResumeDraft(fixture), section = draft.sections[0], primary = section.items[0];
  const phone = primary.facts.find(fact => fact.key === 'phone')!;
  primary.facts = [...primary.facts.filter(fact => fact.key !== 'phone'),
    ...Array.from({length:98},(_,i) => ({key:`custom-${i}`,label:`私有字段${i}`,value:'私有值',included:false}))];
  section.items.push({...structuredClone(primary),itemId:'private-phone-owner',order:1,facts:[phone]});
  expect(primary.facts).toHaveLength(100);
  validateResumeDraftV2(draft,sourceFixture);
  draft.sections[0] = editBasicInfo(section,'phone','13800000000','unused-id');
  expect(() => validateResumeDraftV2(draft,sourceFixture)).not.toThrow();
  expect(draft.sections[0].items).toHaveLength(2);
  expect(draft.sections[0].items[0].facts).toHaveLength(100);
  expect(draft.sections[0].items[1].facts).toEqual([{key:'phone',label:'电话',value:'13800000000',included:true}]);
});
