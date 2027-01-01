export interface ListNode {
  tag: string;
  attrs?: Record<string, string>;
  children?: Array<ListNode | string>;
}
export function keyedList(page: { msgs: unknown; build: (nodes: ListNode[]) => unknown[] }): {
  sync(items: ListNode[], idOf: (id: string) => string): void;
  mark(node: unknown, item: ListNode | null): unknown;
  clear(): void;
};
