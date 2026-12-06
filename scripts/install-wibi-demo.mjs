import { existsSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { loadStyleRecipe } from "../packages/skills/src/wibi.ts";
import { COMPATIBLE_AVATAR_RECIPE_IDS } from "../packages/skills/src/avatar-catalog.ts";

const root = join(process.cwd(), "data/wibi-style-pinned");
const version = "17880b82ea35c1fe1ec4b8f907a053d314df464f";
function git(...args) {
  const result = spawnSync("git", args, { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (!existsSync(join(root, ".git"))) {
  if (existsSync(root)) throw new Error("data/wibi-style-pinned exists but is not the expected Git checkout.");
  git("clone", "-c", "core.autocrlf=false", "--filter=blob:none", "--sparse", "--depth", "1", "https://github.com/Vieeeeeee/wibi-style.git", root);
}
git("-C", root, "config", "core.autocrlf", "false");
git("-C", root, "fetch", "--filter=blob:none", "--depth", "1", "origin", version);
git("-C", root, "sparse-checkout", "set", "--no-cone", "/LICENSE", "/NOTICE",
  "/skills/retro-flat-anime-head/**", "/skills/lofi-print-anime/**");
git("-C", root, "checkout", "-f", "--detach", version);
for (const id of COMPATIBLE_AVATAR_RECIPE_IDS) loadStyleRecipe(id, root);
process.stdout.write(`Verified ${COMPATIBLE_AVATAR_RECIPE_IDS.length} Wibi Style recipes at ${version}.\n`);
