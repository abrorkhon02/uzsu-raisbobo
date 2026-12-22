const HIDDEN = '[hidden]';

/** From here on nothing this process prints carries one of the values: they are cut out of every write. */
export function hideInOutput(values: readonly (string | null)[]): void {
  const secrets = values.filter((value): value is string => value !== null && value !== '');
  const clean = (text: string): string => secrets.reduce((left, secret) => left.replaceAll(secret, HIDDEN), text);
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream) as (...args: unknown[]) => boolean;
    stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]) =>
      write(clean(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')), ...rest));
  }
}

/** What must never be printed: the two keys and the database password. */
export function secretsOf(settings: { databaseUrl: string; anthropicKey: string | null; speechKey: string | null }): (string | null)[] {
  const { password } = new URL(settings.databaseUrl);
  return [settings.anthropicKey, settings.speechKey, password, decodeURIComponent(password)];
}
