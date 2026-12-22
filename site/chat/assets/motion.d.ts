export function listMotion(page: { msgs: unknown; stage: unknown; field: unknown; reduced: () => boolean }): {
  begin(): void;
  end(change?: { moves?: boolean; sent?: boolean }): void;
  shift(node: unknown): number;
};
