import { copyFileSync, cpSync, mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DefaultPackageManager,
  loadSkillsFromDir,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { expect, it } from "vite-plus/test";
import manifest from "../package.json" with { type: "json" };

it("lets Pi discover the Socials skills without loading the extension", async () => {
  using sandbox = mkdtempDisposableSync(join(tmpdir(), "socials-skills-"));
  const cwd = sandbox.path;
  copyFileSync("package.json", join(cwd, "package.json"));
  if (manifest.files.includes("skills")) cpSync("skills", join(cwd, "skills"), { recursive: true });

  const manager = new DefaultPackageManager({
    cwd,
    agentDir: join(cwd, "agent"),
    settingsManager: SettingsManager.inMemory(),
  });
  const resources = await manager.resolveExtensionSources([cwd]);
  const enabled = new Set(resources.skills.filter((item) => item.enabled).map((item) => item.path));
  const { skills } = loadSkillsFromDir({ dir: join(cwd, "skills"), source: "package" });
  const available = skills.filter((skill) => enabled.has(skill.filePath));
  expect(available.map((skill) => skill.name).sort()).toEqual([
    "socials-library",
    "socials-read",
    "socials-search",
    "socials-telegram",
  ]);
  for (const skill of available) expect(skill.description).toMatch(/\S/u);
});
