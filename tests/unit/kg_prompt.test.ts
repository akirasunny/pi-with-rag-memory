import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stringify, parse } from "yaml";
import { renderSystemPrompt } from "../../src/pi/prompt-client.js";
import { createWorkspaceHarness } from "./helpers/workspace.js";

describe("Local prompt rendering", () => {
  it("defaults to local rendering with the actual tenant and user", async () => {
    const harness = createWorkspaceHarness();
    expect(harness.config.prompt.source).toBe("local");

    const bundle = await renderSystemPrompt(harness.config, harness.context());
    expect(bundle.source).toBe("local");
    expect(bundle.version).toBe("v1");
    expect(bundle.prompt).toContain("You are codebase-agent, working on behalf of trainer-1 in a code repository for tenant tenant_a");
    expect(bundle.prompt).toContain("run_command requires human approval");
    expect(bundle.prompt).toContain("[Context compressed]");
  });

  it("computes contentHash as the SHA-256 of the rendered prompt", async () => {
    const harness = createWorkspaceHarness();
    const bundle = await renderSystemPrompt(harness.config, harness.context());
    expect(bundle.contentHash).toBe(createHash("sha256").update(bundle.prompt, "utf8").digest("hex"));

    const again = await renderSystemPrompt(harness.config, harness.context());
    expect(again.contentHash).toBe(bundle.contentHash);

    const otherTenant = await renderSystemPrompt(harness.config, harness.context({ tenantId: "tenant_b" }));
    expect(otherTenant.contentHash).not.toBe(bundle.contentHash);
  });

  it("substitutes {{ name }} while preserving undeclared placeholders", async () => {
    const harness = createWorkspaceHarness();
    writePrompts(harness, {
      prompts: {
        "codebase.agent": {
          versions: {
            v1: { template: "租户={{tenant_id}} 空格={{ tenant_id }} 未知={{ repo_name }}\n" },
          },
        },
      },
    });
    const bundle = await renderSystemPrompt(harness.config, harness.context());
    expect(bundle.prompt).toBe("租户=tenant_a 空格=tenant_a 未知={{ repo_name }}\n");
  });

  it("rejects missing required_variables", async () => {
    const harness = createWorkspaceHarness();
    writePrompts(harness, {
      prompts: {
        "codebase.agent": {
          versions: {
            v9: { required_variables: ["tenant_id"], template: "租户 {{ tenant_id }}\n" },
          },
        },
      },
    });
    harness.config.gateway.promptVersion = "v9";

    await expect(renderSystemPrompt(harness.config, harness.context({ tenantId: "" }))).rejects.toThrow(
      "Missing required prompt variable: tenant_id",
    );
    const ok = await renderSystemPrompt(harness.config, harness.context());
    expect(ok.prompt).toBe("租户 tenant_a\n");
  });

  it("identifies a missing prompt or version in the error", async () => {
    const harness = createWorkspaceHarness();
    harness.config.gateway.promptName = "no.such.prompt";
    await expect(renderSystemPrompt(harness.config, harness.context())).rejects.toThrow(
      "Prompt no.such.prompt not found in prompts.yaml",
    );

    writePrompts(harness, { prompts: { "codebase.agent": { versions: { v1: { template: "x\n" } } } } });
    harness.config.gateway.promptName = "codebase.agent";
    harness.config.gateway.promptVersion = "v2";
    await expect(renderSystemPrompt(harness.config, harness.context())).rejects.toThrow(
      "codebase.agent has no version v2",
    );
  });

  it("rejects missing gateway credentials without falling back to local rendering", async () => {
    const harness = createWorkspaceHarness();
    harness.config.prompt.source = "gateway";
    harness.config.gateway.apiKeyEnv = "KG_TEST_ABSENT_KEY";
    delete process.env.KG_TEST_ABSENT_KEY;
    await expect(renderSystemPrompt(harness.config, harness.context())).rejects.toThrow(
      "Missing KG_TEST_ABSENT_KEY",
    );
  });

  it("finds the configured prompt name and version in the repository", async () => {
    const raw = parse(readFileSync("config/prompts.yaml", "utf8")) as {
      prompts: Record<string, { active_version: string; versions: Record<string, unknown> }>;
    };
    const config = createWorkspaceHarness().config;
    const entry = raw.prompts[config.gateway.promptName];
    expect(entry).toBeDefined();
    expect(entry.versions[config.gateway.promptVersion]).toBeDefined();
    expect(entry.active_version).toBe(config.gateway.promptVersion);
  });
});

function writePrompts(harness: { config: { prompt: { file: string } }, root: string }, value: unknown): void {
  const file = join(harness.root, "config", "prompts-case.yaml");
  writeFileSync(file, stringify(value), "utf8");
  harness.config.prompt.file = file;
}

it("matches the prompt version selected in config/platform.yaml", async () => {
  const raw = parse(readFileSync("config/prompts.yaml", "utf8")) as {
    prompts: Record<string, { active_version: string; versions: Record<string, unknown> }>;
  };
  const config = createWorkspaceHarness().config;
  const entry = raw.prompts[config.gateway.promptName];
  expect(entry).toBeDefined();
  expect(entry.versions[config.gateway.promptVersion]).toBeDefined();
  expect(entry.active_version).toBe(config.gateway.promptVersion);
});
