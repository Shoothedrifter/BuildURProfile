import { expect, it } from "vitest";
import { normalizeResumeDraft, projectConfirmedResumeV3 } from "../../../../packages/contracts/src/resume-draft";
import fixture from "../../../../packages/contracts/fixtures/resume-draft.v1.json";
import { applyManualFact } from "./resumeFacts";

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
