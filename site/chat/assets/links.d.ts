export function webAddress(raw: unknown): URL | null;
export function knownSite(url: URL): boolean;
export const KNOWN_SITES: { hosts: string[]; domains: string[]; googleHosts: string[]; googleRedirect: RegExp };
