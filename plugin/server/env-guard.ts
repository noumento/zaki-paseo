// The credential check (AGT-6). Each of these variables switches Claude Code off the user's claude.ai
// login, and his connectors stop loading, so no job starts while one is set. A pure function over an
// injected environment; the message names the variable, never its value.
export const CREDENTIAL_VARIABLES = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_USE_VERTEX",
] as const;

export type EnvLike = Readonly<Record<string, string | undefined>>;

export type CredentialCheck = { ok: true } | { ok: false; variables: string[]; message: string };

export function checkClaudeCredentials(env: EnvLike): CredentialCheck {
  // Names are compared without case: Windows environment names are case-insensitive. Only an empty
  // value counts as unset; whitespace counts as set.
  const setNames = new Set(
    Object.entries(env)
      .filter(([, value]) => value !== undefined && value !== "")
      .map(([name]) => name.toUpperCase()),
  );
  const variables: string[] = CREDENTIAL_VARIABLES.filter((name) => setNames.has(name));
  if (variables.length === 0) return { ok: true };
  const named = variables.join(" and ");
  return {
    ok: false,
    variables,
    message:
      "Zaki can't start this job because " +
      named +
      (variables.length === 1 ? " is" : " are") +
      " set in the environment Paseo runs in. It switches Claude off your claude.ai login, so Zaki could not reach your tools. Remove " +
      (variables.length === 1 ? "it" : "them") +
      ", then restart Paseo.",
  };
}
