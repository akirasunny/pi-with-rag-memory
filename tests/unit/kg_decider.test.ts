import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig, type PlatformConfig } from "../../src/config.js";
import { createDecider, loadDeciderScript } from "../../src/pi/decider.js";

function config(): PlatformConfig {
  return loadConfig("config/platform.yaml");
}

function scriptFile(body: string): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-script-"));
  const path = join(dir, "script.yaml");
  writeFileSync(path, body, "utf8");
  return path;
}

describe("Offline decision scripts", () => {
  it("reads each step as one model reply with optional tool calls", () => {
    const steps = loadDeciderScript(
      scriptFile(`
steps:
  - text: 先搜一下登录入口
    tool_calls:
      - name: search_code
        args: { pattern: login, path: src }
  - text: 已经看清楚了，收尾。
`),
    );
    expect(steps).toHaveLength(2);
    expect(steps[0]?.tool_calls?.[0]).toEqual({ name: "search_code", args: { pattern: "login", path: "src" } });
    expect(steps[1]?.text).toBe("已经看清楚了，收尾。");
  });

  it("rejects missing or empty steps before starting the loop", () => {
    expect(() => loadDeciderScript(scriptFile("steps: []\n"))).toThrow("nonempty steps");
    expect(() => loadDeciderScript(scriptFile("something_else: 1\n"))).toThrow("nonempty steps");
  });

  it("rejects a step with neither text nor tool calls", () => {
    const steps = loadDeciderScript(scriptFile("steps:\n  - text: 有内容\n  - {}\n"));
    expect(() => createDecider(config(), steps)).toThrow("requires text or a tool call");
  });
});

describe("Decider selection", () => {
  it("uses the offline provider for scripts and the DeepSeek gateway otherwise", () => {
    const steps = loadDeciderScript(scriptFile("steps:\n  - text: 完成\n"));
    expect(createDecider(config(), steps).kind).toBe("scripted");

    const gateway = createDecider(config());
    expect(gateway.kind).toBe("gateway");
    expect(gateway.model.id).toBe("deepseek-v4-flash");
    expect(gateway.model.provider).toBe("deepseek");
  });

  it("exposes models, model, and registerTo for both entry points", () => {
    const steps = loadDeciderScript(scriptFile("steps:\n  - text: 完成\n"));
    const scripted = createDecider(config(), steps);
    const gateway = createDecider(config());
    for (const decider of [scripted, gateway]) {
      expect(typeof decider.models.streamSimple).toBe("function");
      expect(typeof decider.registerTo).toBe("function");
      expect(decider.model.contextWindow).toBeGreaterThan(0);
      expect(decider.model.maxTokens).toBeGreaterThan(0);
    }
    expect(scripted.model.provider).toBe("managed-script");
    expect(scripted.model.id).toBe("decider");
  });

  it("prices scripted decisions using the live model rates", () => {
    const base = config();
    const scripted = createDecider(base, loadDeciderScript(scriptFile("steps:\n  - text: 完成\n")));
    expect(scripted.model.cost).toEqual({
      input: base.model.inputPerMillion,
      output: base.model.outputPerMillion,
      cacheRead: base.model.cacheReadPerMillion,
      cacheWrite: base.model.inputPerMillion,
    });
  });
});
