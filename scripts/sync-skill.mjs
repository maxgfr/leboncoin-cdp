#!/usr/bin/env node
// Copy the bundle and its example annonce into skills/leboncoin/, the only folder
// `npx skills add` installs. Run by `pnpm run build`, after tsup.
import { cpSync, rmSync } from "node:fs";

const SKILL = "skills/leboncoin";
for (const path of ["scripts/leboncoin.mjs", "assets/example-annonce"]) {
  rmSync(`${SKILL}/${path}`, { recursive: true, force: true });
  cpSync(path, `${SKILL}/${path}`, { recursive: true });
}
