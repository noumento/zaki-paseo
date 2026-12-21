// The people-research session's request (BT-6c/T-0298: PPL-2; critical paths 3, 4 and 5). A pure function. The session
// reads text strangers wrote, so it is given nothing private: its own fresh folder outside the Zaki folder, a run id,
// and for each person a name and an email domain (ruling Q1), each checked again here. The input type has no field for
// an address, a meeting or brain text. The metadata carries the key zaki-paseo, so the brain hooks add nothing and the
// turn recorder never records the session.
import path from "node:path";
import { runIdSchema } from "../../shared/gather";
import type { ZakiSettings } from "../../shared/settings";
import { FIND_RESULT_FILE } from "../connectors/find-permission";
import { checkClaudeCredentials, type EnvLike } from "../env-guard";
import { isInside } from "../folder";
import type { AgentCreateOptions } from "../gather/request";
import { RESEARCH_SYSTEM_PROMPT } from "../templates/research-skill";
import { lookupDomain, lookupName, PEOPLE_PER_PULL } from "./select";

export const RESEARCH_JOB = "people-research";

export interface ResearchRequestInput {
  settings: ZakiSettings;
  runId: string;
  /** Person number n in the prompt and the result file is entry n - 1. */
  people: readonly { name: string; domain: string }[];
  /** The resolved Zaki folder, only to check that the session starts outside it. */
  zakiFolder: string;
  /** The run folder prepareResearchFolder makes. */
  cwd: string;
  env: EnvLike;
}

export type ResearchRequestResult = { ok: true; request: AgentCreateOptions } | { ok: false; message: string };

/** The one file the session writes. */
export const researchResultFile = (runFolder: string): string => path.join(runFolder, FIND_RESULT_FILE);

/** A character that would end a prompt line or hide text. */
const PROMPT_BREAKING = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const refuse = (message: string): ResearchRequestResult => ({ ok: false, message });
const isPlainPerson = (person: { name: string; domain: string }) => lookupName(person.name) === person.name && lookupDomain("x@" + person.domain) === person.domain;

export function buildResearchRequest(input: ResearchRequestInput): ResearchRequestResult {
  const credentials = checkClaudeCredentials(input.env);
  if (!credentials.ok) return refuse(credentials.message);
  if (!runIdSchema.safeParse(input.runId).success) return refuse("The run id is not valid.");
  if (!path.isAbsolute(input.cwd)) return refuse("Zaki's work folder must be an absolute path.");
  if (PROMPT_BREAKING.test(input.cwd)) return refuse("Zaki's work folder's path holds a character Zaki cannot put in a prompt.");
  if (isInside(input.zakiFolder, input.cwd) || isInside(input.cwd, input.zakiFolder)) return refuse("Zaki's work folder must be outside the Zaki folder.");
  if (input.people.length === 0 || input.people.length > PEOPLE_PER_PULL || !input.people.every(isPlainPerson)) return refuse("The people Zaki was given to look up are not valid.");
  return {
    ok: true,
    request: {
      cwd: input.cwd,
      title: "Zaki people research",
      background: true,
      prompt: [
        "Look up these people on the public web, with these values.",
        "run_id: " + input.runId,
        "result_file: " + researchResultFile(input.cwd),
        "people:",
        ...input.people.map((person, index) => JSON.stringify({ person: index + 1, name: person.name, email_domain: person.domain })),
      ].join("\n"),
      // No mcpServers and no toolPolicy: the plugin offers no tool and pre-approves none (work-folder.ts, permission.ts).
      config: { provider: input.settings.models.prep, modeId: "default", systemPrompt: RESEARCH_SYSTEM_PROMPT },
      metadata: { "zaki-paseo": { plugin: "zaki-paseo", job: RESEARCH_JOB, runId: input.runId } },
    },
  };
}
