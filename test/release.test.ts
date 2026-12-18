/**
 * Release checks: the config, script and assets must agree before a release.
 * Run: bun test
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { verifyScriptSignature } from "../scripts/verify";
import { loadPlugin } from "./runtime";

const ROOT = join(import.meta.dir, "..");
const config = JSON.parse(readFileSync(join(ROOT, "RezkaConfig.json"), "utf8"));
const script = readFileSync(join(ROOT, "RezkaScript.js"), "utf8");

describe("RezkaConfig.json", () => {
  test("has the fields Grayjay needs", () => {
    expect(config.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(Number.isInteger(config.version)).toBe(true);
    expect(config.sourceUrl).toBe("https://raw.githubusercontent.com/VesselWave/grayjay-rezka/main/RezkaConfig.json");
    expect(config.packages).toEqual(["Http", "Utilities"]);
    expect(config.allowEval).toBe(false);
    expect(config.allowUrls).not.toContain("everywhere");
  });

  test("referenced files exist", () => {
    for (const file of [config.scriptUrl, config.iconUrl]) {
      expect(file.startsWith("./")).toBe(true);
      expect(existsSync(join(ROOT, file))).toBe(true);
    }
  });

  test("script is signed with the current contents (run `bun run sign` after editing RezkaScript.js)", () => {
    expect(config.scriptPublicKey).toBeTruthy();
    expect(config.scriptSignature).toBeTruthy();
    expect(verifyScriptSignature(script, config.scriptSignature, config.scriptPublicKey)).toBe(true);
  });

  test("changelog has an entry for this version (add one to `changelog` in RezkaConfig.json)", () => {
    const entry = config.changelog?.[String(config.version)];
    expect(Array.isArray(entry) && entry.length > 0).toBe(true);
  });

  test("settings have valid types and defaults", () => {
    for (const setting of config.settings) {
      expect(setting.variable).toMatch(/^[a-zA-Z]+$/);
      expect(["Boolean", "Dropdown"]).toContain(setting.type);
      if (setting.type === "Boolean") expect(["true", "false"]).toContain(setting.default);
      if (setting.type === "Dropdown") {
        const index = Number(setting.default);
        expect(Number.isInteger(index) && index >= 0 && index < setting.options.length).toBe(true);
      }
    }
  });
});

describe("config and script agree", () => {
  test("dropdown options match the script's tables", async () => {
    const plugin = await loadPlugin();
    const options = (variable: string) => config.settings.find((s: any) => s.variable === variable).options;
    const mirrors: string[] = vm.runInContext("MIRRORS", plugin.context);
    expect(mirrors.map((m) => m.replace("https://", ""))).toEqual(options("mirror"));
    expect(vm.runInContext("HOME_FEEDS.length", plugin.context)).toBe(options("homeFeed").length);
    expect(Object.keys(vm.runInContext("TRANSLATOR_PREF", plugin.context)).length).toBe(options("preferredTranslator").length);
  });

  test("every mirror and CDN host the plugin requests is in allowUrls", async () => {
    const plugin = await loadPlugin();
    const allowed = (host: string) =>
      config.allowUrls.some((rule: string) => rule === host || (rule.startsWith(".") && (host.endsWith(rule) || host === rule.slice(1))));
    const mirrors: string[] = vm.runInContext("MIRRORS", plugin.context);
    for (const mirror of mirrors) expect(allowed(new URL(mirror).hostname)).toBe(true);
    for (const cdn of ["voidviral.org", "stream.voidboost.one", "static.hdrezka.ac"]) expect(allowed(cdn)).toBe(true);
  });
});
