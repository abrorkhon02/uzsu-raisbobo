export interface UnsentItem {
  clientId: string;
  text: string;
}

export function unsentStore(
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): unknown; removeItem(key: string): unknown },
  user: number | undefined,
): { read(): UnsentItem[]; write(items: UnsentItem[]): void };
