// Shape my brain on the Zaki screen (BT-5/T-0116: ONB-6, ONB-7, ONB-8, US-ONB-1 (PRD)): the button, the
// latest run's status line, and one card per open suggestion with its heading and description editable,
// its reason and source titles as plain Text (never Markdown: they are text a session wrote from pages
// strangers wrote), its source links (http or https only, by openableLink), and Keep (UI-2's word for Accept) and Skip. Every
// sentence comes from onboarding-view.ts, a failed call's included (T-0169: never an error's own text). After Accept or Skip the suggestions are listed again, whatever
// they answered; after an Accept that added a type, onTypesChanged lets the screen re-read the brain types.
import { useRpc } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { suggestionsAcceptRpc, suggestionsListRpc, suggestionsSkipRpc, type SuggestionsListOutput } from "../shared/onboarding-result";
import { onboardingStatusRpc, type OnboardingStatusOutput, startOnboardingRpc } from "../shared/onboarding-rpc";
import { LINK_FAILED_LINE, unreachableLine } from "./failure-lines";
import {
  acceptInput,
  acceptNotice,
  onboardingButton,
  onboardingStartLine,
  onboardingStatusLine,
  skipNotice,
  startLabel,
  stripWords,
  type StripWordsOverride,
  suggestionCards,
  suggestionsLines,
} from "./onboarding-view";
import { SourceLink, type StripStyles } from "./proposals-strip";
import { latestRequestGate } from "./run-labels";
import { POLL_MS } from "./run-view";
import type { SetupStatus } from "./setup-view";
import type { SourceTarget } from "./source-target";
import { Button } from "./ui/components";
import { openExternal } from "./web";

/**
 * `words`: a page's own heading, intro and start label (first run, BT-5c/T-0139). `entry: "link"` (the status page,
 * BT-5c/T-0146, UI-20): no heading or intro, and the start is a quiet button with the start label.
 */
export function OnboardingPanel(props: { setup: SetupStatus | null; styles: StripStyles; onTypesChanged: () => void; words?: StripWordsOverride; entry?: "link" }) {
  const { setup, styles, onTypesChanged } = props;
  const words = stripWords(props.words);
  const start = useRpc(startOnboardingRpc);
  const getStatus = useRpc(onboardingStatusRpc);
  const list = useRpc(suggestionsListRpc);
  const accept = useRpc(suggestionsAcceptRpc);
  const skip = useRpc(suggestionsSkipRpc);
  // The RPC callers are held in a ref so the effects below run once per mount.
  const rpc = useRef({ start, getStatus, list, accept, skip, onTypesChanged });
  rpc.current = { start, getStatus, list, accept, skip, onTypesChanged };

  const [status, setStatus] = useState<OnboardingStatusOutput | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [startLine, setStartLine] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<SuggestionsListOutput | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** His edits of each suggestion's heading and description, by id; an untouched field is the suggestion's own. */
  const [edits, setEdits] = useState<Record<string, { heading?: string; description?: string }>>({});
  const [busy, setBusy] = useState(false);
  // Set before the first await, so a second press in the same tick finds it (busy state lands only on the next render).
  const acting = useRef(false);

  // Nothing lands after the panel unmounts (it is remounted when the folder in use changes), and only the
  // newest status answer and the newest list answer land.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const statusGate = useRef(latestRequestGate());
  const listGate = useRef(latestRequestGate());

  const refreshList = useCallback(() => {
    const token = listGate.current.next();
    const current = () => alive.current && listGate.current.isLatest(token);
    rpc.current.list({}).then(
      (answer) => {
        if (!current()) return;
        setSuggestions(answer);
        setListError(null);
      },
      (error) => {
        if (current()) setListError(unreachableLine(error));
      },
    );
  }, []);

  const refreshStatus = useCallback(() => {
    const token = statusGate.current.next();
    const current = () => alive.current && statusGate.current.isLatest(token);
    rpc.current.getStatus({}).then(
      (answer) => {
        if (!current()) return;
        setStatus(answer);
        setStatusError(null);
      },
      (error) => {
        if (current()) setStatusError(unreachableLine(error));
      },
    );
  }, []);

  useEffect(() => {
    refreshStatus();
    refreshList();
  }, [refreshStatus, refreshList]);

  // Polling: only while the server says a run is going, or a start is pending.
  const running = status !== null && status.ok && status.running;
  const live = pending || running;
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(refreshStatus, POLL_MS);
    return () => clearInterval(timer);
  }, [live, refreshStatus]);

  // When the latest run's id or status changes (a run ending between two polls included), list again: a
  // succeeded run's kept suggestions are in the file by the time its status says so.
  const last = status !== null && status.ok ? status.last : null;
  const runKey = last === null ? "" : last.runId + "|" + last.status;
  const seenRunKey = useRef(runKey);
  useEffect(() => {
    if (seenRunKey.current === runKey) return;
    seenRunKey.current = runKey;
    refreshList();
  }, [runKey, refreshList]);

  function pressStart() {
    setPending(true);
    setStartLine(null);
    rpc.current
      .start({})
      .then(
        (answer) => {
          if (alive.current) setStartLine(onboardingStartLine(answer));
        },
        (error) => {
          if (alive.current) setStartLine(unreachableLine(error));
        },
      )
      .finally(() => {
        if (!alive.current) return;
        setPending(false);
        refreshStatus();
      });
  }

  /** Runs one Accept or Skip at a time, shows its sentence, then lists again whatever it answered. */
  function act(run: () => Promise<string>) {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setNotice(null);
    run()
      .then(
        (line) => {
          if (alive.current) setNotice(line);
        },
        (error) => {
          if (alive.current) setNotice(unreachableLine(error));
        },
      )
      .finally(() => {
        acting.current = false;
        if (!alive.current) return;
        setBusy(false);
        refreshList();
      });
  }

  function pressAccept(id: string, heading: string, description: string) {
    act(async () => {
      const answer = await rpc.current.accept(acceptInput(id, heading, description));
      if (answer.ok) rpc.current.onTypesChanged();
      return acceptNotice(answer);
    });
  }

  function pressSkip(id: string) {
    act(async () => skipNotice(await rpc.current.skip({ id })));
  }

  function openSource(target: SourceTarget) {
    if (target.kind !== "web") return;
    openExternal(target.url).catch(() => {
      if (alive.current) setNotice(LINK_FAILED_LINE);
    });
  }

  const button = onboardingButton(running, pending, setup);
  const lines = listError !== null ? [listError] : suggestionsLines(suggestions);

  return (
    <View style={{ gap: 8 }}>
      {props.entry === "link" ? (
        <View style={{ alignItems: "flex-start" }}>
          <Button variant="quiet" label={startLabel(button, words)} accessibilityLabel={words.start} disabled={button.disabled} onPress={pressStart} />
        </View>
      ) : (
        <>
          <Text style={styles.heading}>{words.heading}</Text>
          <Text style={styles.muted}>{words.intro}</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={words.start}
            accessibilityState={{ disabled: button.disabled }}
            disabled={button.disabled}
            style={styles.button}
            onPress={pressStart}
          >
            <Text style={styles.buttonText}>{startLabel(button, words)}</Text>
          </Pressable>
        </>
      )}
      {button.note !== null ? <Text style={styles.muted}>{button.note}</Text> : null}
      {startLine !== null ? <Text style={styles.text}>{startLine}</Text> : null}
      <Text style={styles.text}>{statusError ?? onboardingStatusLine(status)}</Text>
      {notice !== null ? <Text style={styles.text}>{notice}</Text> : null}
      {lines.map((line, i) => (
        <Text key={"lines|" + i} style={styles.text}>
          {line}
        </Text>
      ))}
      {suggestionCards(suggestions).map((card) => {
        const heading = edits[card.id]?.heading ?? card.heading;
        const description = edits[card.id]?.description ?? card.description;
        const edit = (field: "heading" | "description", text: string) =>
          setEdits((before) => ({ ...before, [card.id]: { ...before[card.id], [field]: text } }));
        // BT-5c/T-0148 (UI-26, ONB-8): the card form of screenshot 17, on both pages: the name and description
        // (still editable), the reason and sources in grey, and Keep and Skip at the right.
        return (
          <View key={card.id} style={[styles.card, { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 12 }]}>
            <View style={{ flex: 1, minWidth: 240, gap: 4 }}>
              <TextInput
                accessibilityLabel={"Name for the suggested page type: " + card.heading}
                style={[styles.input, styles.heading]}
                value={heading}
                onChangeText={(text) => edit("heading", text)}
              />
              <TextInput
                accessibilityLabel={"Description for the suggested page type: " + card.heading}
                style={[styles.input, styles.muted]}
                multiline
                value={description}
                onChangeText={(text) => edit("description", text)}
              />
              <Text style={styles.muted}>{card.reason}</Text>
              {card.sources.map((source, i) => (
                <View key={"source|" + i} style={{ gap: 4 }}>
                  <Text style={styles.muted}>{source.title}</Text>
                  <SourceLink link={source.url} target={source.target} onOpen={openSource} styles={styles} />
                </View>
              ))}
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Button label={words.keep} accessibilityLabel={words.keep + " the suggested page type: " + card.heading} disabled={busy} onPress={() => pressAccept(card.id, heading, description)} />
              <Button variant="quiet" label={words.skip} accessibilityLabel={words.skip + " the suggested page type: " + card.heading} disabled={busy} onPress={() => pressSkip(card.id)} />
            </View>
          </View>
        );
      })}
    </View>
  );
}
