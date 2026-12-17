/**
 * BT-5c/T-0129 (UI-17): the shared components of every Zaki surface. Each takes its styles from the look
 * (ui/look.ts) through LookProvider, so no component holds a colour or a size of its own. React Native only.
 *
 * What later tickets use:
 * - LookProvider, useLook: the screen wraps its tree in <LookProvider value={look}>; any component reads it.
 * - Button {label, onPress, variant: "primary" | "secondary" | "quiet", disabled?, accessibilityLabel?}:
 *   one primary button per view.
 * - Row {title, subtitle?, meta?, leading?, trailing?, selected?, onPress?, accessibilityLabel?}
 * - Chip {label, count?, selected?, onPress}
 * - StateDot {tone: "accent" | "success" | "warning" | "danger" | "muted"}
 * - SectionHeader {title, count?, action?: {label, onPress}}: a section label, small grey capitals with its
 *   count ("NEEDS YOU · 3", UI-19). For a page or step title use Heading.
 * - Heading {title}: the big title of a page, a step or a selected item.
 * - Tabs {items: {id, label, count?}[], selected, onSelect(id)}: the segmented tab bar (UI-19).
 * - StatusBesideTabs {tone, words, onPress, accessibilityLabel?}: the dot and words at the right of the tab bar (UI-25).
 * - Columns {children}: side-by-side Column children with a thin divider between them; stacked on a narrow window.
 * - Column {width?, children}: one column, a fixed width or the rest of the row.
 * - ReadingColumn {centered?, children}: reading text in a column of readable width (READING_WIDTH).
 * - Toast {message, action?: {label, onPress}, onDismiss, durationMs = UNDO_WINDOW_MS}: the plugin's own
 *   toast, since the kit's has no action; it calls onDismiss when its time is up or its action is pressed.
 * - SkeletonRows {count = 3}: shown while a tab first loads, instead of a spinner.
 * - EmptyState {title, body?, action?: {label, onPress}}
 */
import { Children, createContext, Fragment, type ReactNode, useContext, useEffect, useRef } from "react";
import { Pressable, Text, View } from "react-native";
import { columnStyle, type DotTone, type Look, sectionLabelText, UNDO_WINDOW_MS } from "./look";

const LookContext = createContext<Look | null>(null);

export function LookProvider(props: { value: Look; children: ReactNode }) {
  return <LookContext.Provider value={props.value}>{props.children}</LookContext.Provider>;
}

/** The look of the surrounding screen. Throws when a component is rendered outside LookProvider. */
export function useLook(): Look {
  const look = useContext(LookContext);
  if (look === null) throw new Error("A Zaki component was rendered outside LookProvider.");
  return look;
}

export type ButtonVariant = "primary" | "secondary" | "quiet";

export function Button(props: { label: string; onPress: () => void; variant?: ButtonVariant; disabled?: boolean; accessibilityLabel?: string }) {
  const { styles } = useLook();
  const variant = props.variant ?? "secondary";
  const box = variant === "primary" ? styles.buttonPrimary : variant === "quiet" ? styles.buttonQuiet : styles.buttonSecondary;
  const text = variant === "primary" ? styles.buttonPrimaryText : variant === "quiet" ? styles.buttonQuietText : styles.buttonSecondaryText;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={props.disabled ? [box, styles.disabled] : box}
    >
      <Text style={text}>{props.label}</Text>
    </Pressable>
  );
}

export function Row(props: {
  title: string;
  subtitle?: string;
  meta?: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  selected?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
}) {
  const { styles } = useLook();
  const body = (
    <>
      {props.leading}
      <View style={styles.rowBody}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {props.title}
        </Text>
        {props.subtitle !== undefined ? (
          <Text style={styles.rowSubtitle} numberOfLines={1}>
            {props.subtitle}
          </Text>
        ) : null}
      </View>
      {props.meta !== undefined ? <Text style={styles.rowMeta}>{props.meta}</Text> : null}
      {props.trailing}
    </>
  );
  const style = props.selected ? [styles.row, styles.rowSelected] : styles.row;
  if (props.onPress === undefined) return <View style={style}>{body}</View>;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.accessibilityLabel ?? props.title} accessibilityState={{ selected: props.selected === true }} onPress={props.onPress} style={style}>
      {body}
    </Pressable>
  );
}

export function Chip(props: { label: string; count?: number; selected?: boolean; onPress: () => void }) {
  const { styles } = useLook();
  const label = props.count !== undefined ? props.label + " " + props.count : props.label;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: props.selected === true }}
      onPress={props.onPress}
      style={props.selected ? [styles.chip, styles.chipSelected] : styles.chip}
    >
      <Text style={props.selected ? styles.chipTextSelected : styles.chipText}>{label}</Text>
    </Pressable>
  );
}

export function StateDot(props: { tone: DotTone }) {
  const { styles } = useLook();
  return <View style={[styles.dot, { backgroundColor: styles.dotColors[props.tone] }]} />;
}

export function SectionHeader(props: { title: string; count?: number; action?: { label: string; onPress: () => void } }) {
  const { styles } = useLook();
  return (
    <View style={styles.sectionHeader}>
      <Text style={styles.sectionLabel} accessibilityRole="header" accessibilityLabel={props.count !== undefined ? props.title + ", " + props.count : props.title}>
        {sectionLabelText(props.title, props.count)}
      </Text>
      {props.action ? <Button variant="quiet" label={props.action.label} onPress={props.action.onPress} /> : null}
    </View>
  );
}

export function Heading(props: { title: string }) {
  const { styles } = useLook();
  return (
    <Text style={styles.heading} accessibilityRole="header">
      {props.title}
    </Text>
  );
}

export function StatusBesideTabs(props: { tone: DotTone; words: string; onPress: () => void; accessibilityLabel?: string }) {
  const { styles } = useLook();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={props.accessibilityLabel ?? props.words} onPress={props.onPress} style={styles.tabStatus}>
      <View style={[styles.tabStatusDot, { backgroundColor: styles.dotColors[props.tone] }]} />
      <Text style={styles.tabStatusText}>{props.words}</Text>
    </Pressable>
  );
}

export function Columns(props: { children: ReactNode }) {
  const { styles } = useLook();
  const columns = Children.toArray(props.children);
  return (
    <View style={styles.columns}>
      {columns.map((column, index) => (
        <Fragment key={index}>
          {index > 0 ? <View style={styles.columnDivider} /> : null}
          {column}
        </Fragment>
      ))}
    </View>
  );
}

export function Column(props: { width?: number; children: ReactNode }) {
  return <View style={columnStyle(useLook(), props.width)}>{props.children}</View>;
}

export function ReadingColumn(props: { centered?: boolean; children: ReactNode }) {
  const { styles } = useLook();
  return <View style={props.centered ? [styles.readingColumn, { alignSelf: "center" as const }] : styles.readingColumn}>{props.children}</View>;
}

export function Tabs<Id extends string>(props: { items: readonly { id: Id; label: string; count?: number }[]; selected: Id | null; onSelect: (id: Id) => void }) {
  const { styles } = useLook();
  return (
    <View style={styles.tabs} accessibilityRole="tablist">
      {props.items.map((item) => {
        const selected = item.id === props.selected;
        const label = item.count !== undefined ? item.label + " " + item.count : item.label;
        return (
          <Pressable
            key={item.id}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected }}
            onPress={() => props.onSelect(item.id)}
            style={selected ? [styles.tab, styles.tabSelected] : styles.tab}
          >
            <Text style={selected ? styles.tabTextSelected : styles.tabText}>{label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Toast(props: { message: string; action?: { label: string; onPress: () => void }; onDismiss: () => void; durationMs?: number }) {
  const { styles } = useLook();
  const dismiss = useRef(props.onDismiss);
  dismiss.current = props.onDismiss;
  const duration = props.durationMs ?? UNDO_WINDOW_MS;
  // A new message restarts the time; the toast goes when it is up.
  useEffect(() => {
    const timer = setTimeout(() => dismiss.current(), duration);
    return () => clearTimeout(timer);
  }, [props.message, duration]);
  const action = props.action;
  return (
    <View style={styles.toast} accessibilityRole="alert" accessibilityLiveRegion="polite">
      <Text style={styles.toastText}>{props.message}</Text>
      {action ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action.label}
          style={styles.toastAction}
          onPress={() => {
            action.onPress();
            dismiss.current();
          }}
        >
          <Text style={styles.toastActionText}>{action.label}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function SkeletonRows(props: { count?: number }) {
  const { styles } = useLook();
  const rows = Array.from({ length: props.count ?? 3 }, (_, index) => index);
  return (
    <View style={styles.skeletonList} accessibilityLabel="Loading">
      {rows.map((index) => (
        <View key={index} style={styles.skeletonRow}>
          <View style={styles.skeletonLine} />
        </View>
      ))}
    </View>
  );
}

export function EmptyState(props: { title: string; body?: string; action?: { label: string; onPress: () => void } }) {
  const { styles } = useLook();
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyTitle}>{props.title}</Text>
      {props.body !== undefined ? <Text style={styles.emptyBody}>{props.body}</Text> : null}
      {props.action ? <Button variant="secondary" label={props.action.label} onPress={props.action.onPress} /> : null}
    </View>
  );
}
