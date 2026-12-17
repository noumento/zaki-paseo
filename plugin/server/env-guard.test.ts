import { describe, expect, it } from "vitest";
import { CREDENTIAL_VARIABLES, checkClaudeCredentials } from "./env-guard";

const SENTINEL = "sentinel-secret-value-7f3a";

describe("checkClaudeCredentials (AGT-6)", () => {
  it("CREDENTIAL_VARIABLES are the five variables that switch Claude off the claude.ai login", () => {
    expect(CREDENTIAL_VARIABLES).toEqual([
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_AUTH_TOKEN",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDE_CODE_USE_BEDROCK",
      "CLAUDE_CODE_USE_VERTEX",
    ]);
  });

  it("checkClaudeCredentials refuses when ANTHROPIC_API_KEY is set", () => {
    expect(checkClaudeCredentials({ PATH: "/usr/bin", ANTHROPIC_API_KEY: SENTINEL })).toMatchObject({ ok: false, variables: ["ANTHROPIC_API_KEY"] });
  });

  it("checkClaudeCredentials refuses when ANTHROPIC_AUTH_TOKEN is set", () => {
    expect(checkClaudeCredentials({ ANTHROPIC_AUTH_TOKEN: SENTINEL })).toMatchObject({ ok: false, variables: ["ANTHROPIC_AUTH_TOKEN"] });
  });

  it("checkClaudeCredentials refuses when CLAUDE_CODE_OAUTH_TOKEN is set", () => {
    expect(checkClaudeCredentials({ CLAUDE_CODE_OAUTH_TOKEN: SENTINEL })).toMatchObject({ ok: false, variables: ["CLAUDE_CODE_OAUTH_TOKEN"] });
  });

  it("checkClaudeCredentials refuses when CLAUDE_CODE_USE_BEDROCK is set", () => {
    expect(checkClaudeCredentials({ CLAUDE_CODE_USE_BEDROCK: "1" })).toMatchObject({ ok: false, variables: ["CLAUDE_CODE_USE_BEDROCK"] });
  });

  it("checkClaudeCredentials refuses when CLAUDE_CODE_USE_VERTEX is set", () => {
    expect(checkClaudeCredentials({ CLAUDE_CODE_USE_VERTEX: "1" })).toMatchObject({ ok: false, variables: ["CLAUDE_CODE_USE_VERTEX"] });
  });

  it("checkClaudeCredentials allows the job when a credential variable is set to an empty value", () => {
    expect(checkClaudeCredentials({ ANTHROPIC_API_KEY: "", CLAUDE_CODE_USE_VERTEX: undefined })).toEqual({ ok: true });
  });

  it("checkClaudeCredentials allows the job when only unrelated variables are set", () => {
    expect(
      checkClaudeCredentials({ ANTHROPIC_BASE_URL: SENTINEL, ANTHROPIC_API_KEY_HELPER: SENTINEL, CLAUDE_CODE_USE_BEDROCK_X: "1", HOME: "/home/u" }),
    ).toEqual({ ok: true });
  });

  it("checkClaudeCredentials refuses when the value is only whitespace", () => {
    expect(checkClaudeCredentials({ ANTHROPIC_API_KEY: " " })).toMatchObject({ ok: false, variables: ["ANTHROPIC_API_KEY"] });
  });

  it("checkClaudeCredentials refuses under the canonical name when the variable name differs only in case (Windows)", () => {
    expect(checkClaudeCredentials({ Anthropic_Api_Key: SENTINEL })).toMatchObject({ ok: false, variables: ["ANTHROPIC_API_KEY"] });
  });

  it("checkClaudeCredentials names every offending variable in the fixed order when several are set", () => {
    expect(checkClaudeCredentials({ CLAUDE_CODE_USE_VERTEX: "1", ANTHROPIC_API_KEY: SENTINEL })).toMatchObject({
      ok: false,
      variables: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_USE_VERTEX"],
    });
  });

  it("checkClaudeCredentials names the variable and never its value when it refuses", () => {
    const result = checkClaudeCredentials({ ANTHROPIC_AUTH_TOKEN: SENTINEL });
    expect(result).toEqual({
      ok: false,
      variables: ["ANTHROPIC_AUTH_TOKEN"],
      message:
        "Zaki can't start this job because ANTHROPIC_AUTH_TOKEN is set in the environment Paseo runs in. It switches Claude off your claude.ai login, so Zaki could not reach your tools. Remove it, then restart Paseo.",
    });
    expect(JSON.stringify(result).includes(SENTINEL)).toBe(false);
  });
});
