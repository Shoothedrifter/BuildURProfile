import test from "node:test";
import assert from "node:assert/strict";
import { listAvatarStyles } from "./avatar-catalog.ts";
import { createSkillRegistry } from "./registry.ts";

test("retired parsing and generation Skills cannot run from the current registry", async () => {
  const registry = createSkillRegistry();
  for (const id of ["resume.extract.v1", "resume.parse.v3", "resume.confirm.v3", "assessment.score.v1", "design.map.v1", "resume.compose.v2", "avatar.wibi.v1"]) {
    await assert.rejects(registry.run(id, {}, { runtime: "browser" }), /未知 Skill/);
  }
});

test("registry aborts a timed-out Skill and reports timeout", async () => {
  const registry = createSkillRegistry();
  let sawAbort = false;
  registry.register({ id: "slow.v1", version: "1", runtime: ["worker"], capabilities: [], timeoutMs: 10,
    license: { id: "internal", commercialAllowed: true }, validateInput: () => true, validateOutput: () => true,
    execute: (_input, _tools, { signal }) => new Promise((resolve) => {
      signal.addEventListener("abort", () => { sawAbort = true; resolve({}); }, { once: true });
    }) });
  await assert.rejects(registry.run("slow.v1", {}, { runtime: "worker" }), /超时/);
  assert.equal(sawAbort, true);
});

test("registry rejects unapproved capabilities and duplicate ids", async () => {
  const registry = createSkillRegistry();
  registry.register({ id: "test.v1", version: "1", runtime: ["worker"], capabilities: ["outputExists"], timeoutMs: 1000,
    license: { id: "internal", commercialAllowed: true }, validateInput: () => true, validateOutput: () => true,
    execute: (_input, tools) => ({ ok: tools.outputExists("x") }) });
  assert.throws(() => registry.register({ id: "test.v1", version: "1", runtime: ["worker"], capabilities: [], timeoutMs: 1000,
    license: { id: "internal", commercialAllowed: true }, validateInput: () => true, validateOutput: () => true, execute: () => ({}) }), /已注册/);
  await assert.rejects(registry.run("test.v1", {}, { runtime: "worker", capabilities: { outputExists: () => true, paymentGateway: {} } }), /未批准的能力/);
  assert.deepEqual(await registry.run("test.v1", {}, {
    runtime: "worker", capabilities: { outputExists: () => true }
  }), { ok: true });
});

test("current avatar styles are listed for their templates", () => {
  assert.deepEqual(listAvatarStyles().map(style => style.id), ["cyber-lofi-print-v1", "pixel-halfbody-v1"]);
});
