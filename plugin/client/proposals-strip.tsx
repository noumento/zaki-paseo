// The suggested-projects strip above the board's columns (BT-4/T-0104: PRJ-7). It shows while any
// suggestion is open, or while the suggestions cannot be listed (the server's sentence, as sent). Each
// suggestion shows its title in an editable field, its reason as Markdown only after the note escaping,
// its sources (SourceCard: no path or link text, T-0172), how many cards name it, and
// Accept (off while the edited title is empty) and Dismiss. Every sentence comes from project-filter.ts.
// The board runs Accept and Dismiss and lists again after each, whatever they answered.
// BT-5c/T-0137 (UI-11, PRJ-7): SuggestionCards shows the same suggestions in the Projects tab as "Zaki suggests"
// cards with Create and Not now, on the same calls; the board's strip stays until T-0132 retires it.
import { Markdown, TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { ProposalsListOutput } from "../shared/projects-rpc";
import type { Task } from "../shared/tasks";
import type { TasksListOutput } from "../shared/tasks-rpc";
import {
  acceptTitle,
  namingCount,
  namingLine,
  openProposals,
  proposalsStripLines,
  reasonMarkdown,
  SUGGESTIONS_HEADING,
  suggestionNamingLine,
} from "./project-filter";
import type { RunViewStyles } from "./run-view";
import type { SourceTarget } from "./source-target";
import { LINK_REFUSED_LINE } from "./task-labels";
import { PROJECTS_LABELS, type SuggestionSourceCard, suggestionSourceCards } from "./project-labels";
import { Button, SectionHeader } from "./ui/components";

export interface StripStyles extends RunViewStyles {
  card: object;
  input: object;
}

function StripButton(props: { label: string; a11y: string; disabled?: boolean; onPress: () => void; styles: StripStyles }) {
  const { label, a11y, disabled, onPress, styles } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={a11y}
      accessibilityState={{ disabled: disabled === true }}
      disabled={disabled === true}
      style={styles.button}
      onPress={onPress}
    >
      <Text style={styles.buttonText}>{label}</Text>
    </Pressable>
  );
}

/**
 * A source link by where it leads (R2): a page or a web address is pressable and handed to `onOpen`;
 * anything else is plain text beside the refused-link sentence. A page link is never opened as a URL.
 */
export function SourceLink(props: { link: string; target: SourceTarget; onOpen: (target: SourceTarget) => void; styles: RunViewStyles }) {
  const { link, target, onOpen, styles } = props;
  if (target.kind === "none") {
    return (
      <>
        <Text style={styles.muted}>{link}</Text>
        <Text style={styles.muted}>{LINK_REFUSED_LINE}</Text>
      </>
    );
  }
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={target.kind === "page" ? "Open the page" : "Open the source"}
      onPress={() => onOpen(target)}
    >
      <Text style={styles.text}>{link}</Text>
    </Pressable>
  );
}

/**
 * BT-5d/T-0172 (PRJ-7, UI-11): one source of a suggestion, as the Tasks preview shows one: "Open original" or "Open
 * page", pressed to open it, or the refused sentence. Neither the note's path nor the link's text is shown.
 */
function SourceCard(props: { source: SuggestionSourceCard; onOpen: (target: SourceTarget) => void; styles: RunViewStyles }) {
  const { source, onOpen, styles } = props;
  if (source.open === null) return <Text style={styles.muted}>{source.refused}</Text>;
  const { label, target } = source.open;
  return (
    <Pressable accessibilityRole="link" accessibilityLabel={label} onPress={() => onOpen(target)}>
      <Text style={styles.muted}>{label + " \u2197"}</Text>
    </Pressable>
  );
}

export function ProposalsStrip(props: {
  answer: ProposalsListOutput | null;
  /** Every task the board listed, whatever the filter, so the count matches the cards' project lines. */
  tasks: readonly Task[];
  busy: boolean;
  styles: StripStyles;
  onAccept: (id: string, title: string) => void;
  onDismiss: (id: string, title: string) => void;
  onOpenSource: (target: SourceTarget) => void;
}) {
  const { answer, tasks, busy, styles, onAccept, onDismiss, onOpenSource } = props;
  /** His edits of each suggestion's title, by id; an untouched title is the suggestion's own. */
  const [edits, setEdits] = useState<Record<string, string>>({});
  const lines = proposalsStripLines(answer);
  const open = openProposals(answer);
  if (lines.length === 0 && open.length === 0) return null;
  return (
    <View style={{ gap: 8 }}>
      <Text style={styles.heading}>{SUGGESTIONS_HEADING}</Text>
      {lines.map((line, i) => (
        <Text key={"strip|" + i} style={styles.text}>
          {line}
        </Text>
      ))}
      {open.map((proposal) => {
        const edited = edits[proposal.id] ?? proposal.title;
        const title = acceptTitle(edited);
        return (
          <View key={proposal.id} style={styles.card}>
            <TextInput
              accessibilityLabel={"Title for the suggested project: " + proposal.title}
              style={styles.input}
              value={edited}
              onChangeText={(text) => setEdits((before) => ({ ...before, [proposal.id]: text }))}
            />
            <Markdown>{reasonMarkdown(proposal.reason)}</Markdown>
            {suggestionSourceCards(proposal).map((source, i) => (
              <SourceCard key={"source|" + i} source={source} onOpen={onOpenSource} styles={styles} />
            ))}
            <Text style={styles.muted}>{namingLine(namingCount(proposal.id, tasks, answer))}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <StripButton
                label="Accept"
                a11y={"Accept the suggested project: " + proposal.title}
                disabled={busy || title === null}
                onPress={() => {
                  if (title !== null) onAccept(proposal.id, title);
                }}
                styles={styles}
              />
              <StripButton
                label="Dismiss"
                a11y={"Dismiss the suggested project: " + proposal.title}
                disabled={busy}
                onPress={() => onDismiss(proposal.id, proposal.title)}
                styles={styles}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

/**
 * UI-11, PRJ-7: the open suggestions as "Zaki suggests" cards in the Projects tab. Create sends the edited
 * title (off while it is empty), Not now dismisses; the Projects tab runs both and lists again after each.
 * The reason is Markdown only after the note escaping; sources as SourceCard; how many tasks name it, once listed.
 */
export function SuggestionCards(props: {
  answer: ProposalsListOutput | null;
  /** The server's task list answer, so the naming count reads the same rule as the board's; null while it loads or cannot be reached. */
  tasks: TasksListOutput | null;
  busy: boolean;
  styles: StripStyles;
  onCreate: (id: string, title: string) => void;
  onNotNow: (id: string, title: string) => void;
  onOpenSource: (target: SourceTarget) => void;
}) {
  const { answer, tasks, busy, styles, onCreate, onNotNow, onOpenSource } = props;
  // T-0172: says how many tasks name a suggestion only once the tasks were listed.
  const naming = (id: string) => suggestionNamingLine(id, tasks, answer);
  const [edits, setEdits] = useState<Record<string, string>>({});
  const lines = proposalsStripLines(answer);
  const open = openProposals(answer);
  if (lines.length === 0 && open.length === 0) return null;
  return (
    <View style={{ gap: 8 }}>
      <SectionHeader title={PROJECTS_LABELS.suggestsHeading} count={open.length} />
      {lines.map((line, i) => (
        <Text key={"suggests|" + i} style={styles.text}>
          {line}
        </Text>
      ))}
      {open.map((proposal) => {
        const edited = edits[proposal.id] ?? proposal.title;
        const title = acceptTitle(edited);
        return (
          <View key={proposal.id} style={styles.card}>
            <TextInput
              accessibilityLabel={"Title for the suggested project: " + proposal.title}
              style={styles.input}
              value={edited}
              onChangeText={(text) => setEdits((before) => ({ ...before, [proposal.id]: text }))}
            />
            <Markdown>{reasonMarkdown(proposal.reason)}</Markdown>
            {suggestionSourceCards(proposal).map((source, i) => (
              <SourceCard key={"source|" + i} source={source} onOpen={onOpenSource} styles={styles} />
            ))}
            {naming(proposal.id) !== null ? <Text style={styles.muted}>{naming(proposal.id)}</Text> : null}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button
                label={PROJECTS_LABELS.create}
                accessibilityLabel={"Create the suggested project: " + proposal.title}
                disabled={busy || title === null}
                onPress={() => {
                  if (title !== null) onCreate(proposal.id, title);
                }}
              />
              <Button
                variant="quiet"
                label={PROJECTS_LABELS.notNow}
                accessibilityLabel={"Not now: the suggested project " + proposal.title}
                disabled={busy}
                onPress={() => onNotNow(proposal.id, proposal.title)}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}
