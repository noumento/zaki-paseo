// BT-5f/T-0195 (EPI-4): the episode calls' input schemas refuse every shape that is not the plugin's own, and
// accept the legitimate ones (controls).
import { describe, expect, it } from "vitest";
import { episodesForgetRpc, episodesListRpc, episodesReadRpc, episodesRemoveRpc } from "./episodes-rpc";

const ok = (schema: { safeParse: (value: unknown) => { success: boolean } }, value: unknown) => schema.safeParse(value).success;

describe("EPI-4: episodes.read input", () => {
  it.each([
    [{ id: "../e-0123456789ab" }],
    [{ id: "e-0123456789ab/.." }],
    [{ id: "E-0123456789AB" }],
    [{ id: "e-0123456789a" }],
    [{ id: "" }],
    [{ id: null }],
    [{ id: 5 }],
    [{}],
    [null],
    [{ id: "e-0123456789ab", month: "2026-12" }],
  ])("episodes.read refuses %j at the schema", (input) => {
    expect(ok(episodesReadRpc.input, input)).toBe(false);
  });

  it("episodes.read accepts an episode id of the plugin's shape (control)", () => {
    expect(ok(episodesReadRpc.input, { id: "e-0123456789ab" })).toBe(true);
  });
});

describe("EPI-4: episodes.forget input", () => {
  it.each([[{ sessionId: "a".repeat(201) }], [{ sessionId: "a/b" }], [{ sessionId: "a b" }], [{ sessionId: "" }], [{ sessionId: null }], [{ sessionId: 5 }], [{}], [null], [{ sessionId: "agent-1", id: "e-0123456789ab" }]])(
    "episodes.forget refuses %j at the schema",
    (input) => {
      expect(ok(episodesForgetRpc.input, input)).toBe(false);
    },
  );

  it("episodes.forget accepts a session id of 200 characters and a Paseo agent id (controls)", () => {
    expect([ok(episodesForgetRpc.input, { sessionId: "a".repeat(200) }), ok(episodesForgetRpc.input, { sessionId: "agent-1" })]).toEqual([true, true]);
  });
});

describe("EPI-4: episodes.list input", () => {
  it("episodes.list refuses a key and null, and accepts an empty object", () => {
    expect([ok(episodesListRpc.input, { folder: "/tmp" }), ok(episodesListRpc.input, null), ok(episodesListRpc.input, {})]).toEqual([false, false, true]);
  });
});

describe("EPI-7: the list answer carries only the named fields", () => {
  const row = { id: "e-0123456789ab", title: "Pay", date: "2026-12-10T10:00:00.000Z", kind: "chat", taskType: null, sessionId: "agent-1" };
  const answer = (rows: unknown[]) => ({ ok: true, learnFromWork: true, episodes: rows, unreadable: 0, more: false });

  it("the list answer refuses a row with any field beyond id, title, date, kind, task type and session id", () => {
    expect([ok(episodesListRpc.output, answer([row])), ok(episodesListRpc.output, answer([{ ...row, words: ["x"] }])), ok(episodesListRpc.output, answer([{ ...row, month: "2026-12" }]))]).toEqual([true, false, false]);
  });
});

// BT-5g/T-0218 (EPI-7, TTY-6): a history row has no chat, and only a history row; Remove takes an episode id only.
describe("EPI-7: a history row in the list answer (T-0218)", () => {
  const chat = { id: "e-0123456789ab", title: "Pay", date: "2026-12-10T10:00:00.000Z", kind: "chat", taskType: null, sessionId: "agent-1" };
  const history = { ...chat, id: "e-0123456789ac", kind: "history", sessionId: null };
  const answer = (rows: unknown[]) => ({ ok: true, learnFromWork: true, episodes: rows, unreadable: 0, more: false });

  it("the list answer takes a history row with no chat and a chat row with one, and refuses a chat row with none and a history row with one", () => {
    expect([
      ok(episodesListRpc.output, answer([history, chat])),
      ok(episodesListRpc.output, answer([{ ...chat, sessionId: null }])),
      ok(episodesListRpc.output, answer([{ ...history, sessionId: "agent-1" }])),
      ok(episodesListRpc.output, answer([{ ...chat, kind: "task", sessionId: null }])),
    ]).toEqual([true, false, false, false]);
  });
});

describe("EPI-4: episodes.remove input (T-0218)", () => {
  it.each([
    [{ id: "../e-0123456789ab" }],
    [{ id: "e-0123456789ab/.." }],
    [{ id: "E-0123456789AB" }],
    [{ id: "e-0123456789a" }],
    [{ id: "episodes/2026-12/e-0123456789ab.md" }],
    [{ id: "" }],
    [{ id: null }],
    [{ id: 5 }],
    [{}],
    [null],
    [{ id: "e-0123456789ab", month: "2026-12" }],
    [{ sessionId: "agent-1" }],
  ])("episodes.remove refuses %j at the schema", (input) => {
    expect(ok(episodesRemoveRpc.input, input)).toBe(false);
  });

  it("episodes.remove accepts an episode id of the plugin's shape (control)", () => {
    expect(ok(episodesRemoveRpc.input, { id: "e-0123456789ab" })).toBe(true);
  });
});
