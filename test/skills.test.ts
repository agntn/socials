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

it("lets Pi discover the reading skill without loading the extension", async () => {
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
  const reader = skills.find(
    (skill) => skill.name === "socials-read" && enabled.has(skill.filePath),
  );
  expect(reader?.description).toMatch(/\S/u);
});
