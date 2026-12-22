export function listMotion(page: { msgs: unknown; stage: unknown; field: unknown; reduced: () => boolean }): {
  begin(): void;
  end(change?: { moves?: boolean; sent?: boolean }): void;
  height(): number;
  shift(node: unknown): number;
};
