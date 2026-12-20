import type { Span } from './model';
import type { Branch } from './section-model';

/** The two renderers work with offsets in the same immutable Markdown snapshot.
 * The host validates each edit against the current document before writing. */
export interface SectionUI {
  readonly source: string;
  readonly separator: string;
  separatorFor?(node: Branch): string;
  readonly folded: Set<number>; // node.from, ephemeral while this view is active
  readonly canTab: boolean;
  readonly page: { limit: number };
  label(span: Span): string;
  popup(): import('./popup').Popup;
  field(span: Span, label: string): HTMLElement;
  edit(field: HTMLElement, select?: boolean): void;
  check(node: Branch, round?: boolean): HTMLButtonElement;
  image(node: Branch): HTMLElement | null;
  block(node: Branch): HTMLElement;
  mode(mode: 'plain' | 'tabs' | 'map'): void;
  select(tab: Branch): void;
  addTab(): void;
  addTask(): void;
  configure(separator: string): void;
  measure(): void;
}
