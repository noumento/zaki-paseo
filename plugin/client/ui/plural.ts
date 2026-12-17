/**
 * BT-5c/T-0129 (UI-18): a count with the right form of its noun, for every count sentence:
 * plural(0, "task") is "0 tasks", plural(1, "task") is "1 task", plural(2, "person", "people") is "2 people".
 */
export function plural(count: number, singular: string, pluralForm: string = singular + "s"): string {
  return count + " " + (count === 1 ? singular : pluralForm);
}
