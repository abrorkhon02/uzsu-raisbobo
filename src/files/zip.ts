import { fromBuffer, type Entry, type ZipFile } from 'yauzl';
import { MAX_ENTRIES, MAX_UNPACKED_BYTES, Refusal } from './types';

// A ZIP package held in memory. Entry names are only keys to look parts up by; nothing is written to disk.

export class Package {
  private unpacked = 0;

  private constructor(
    private readonly zip: ZipFile,
    private readonly entries: ReadonlyMap<string, Entry>,
  ) {}

  /** Lists the entries without unpacking any. */
  static open(bytes: Uint8Array): Promise<Package> {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return new Promise((resolve, reject) => {
      // The declared sizes are not checked against: they are the sender's claim, and `read` counts the real bytes.
      fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: false }, (error, zip) => {
        if (error !== null) return reject(error);
        const entries = new Map<string, Entry>();
        let seen = 0;
        zip.on('error', reject);
        zip.on('end', () => resolve(new Package(zip, entries)));
        zip.on('entry', (entry: Entry) => {
          seen += 1;
          if (seen > MAX_ENTRIES) return reject(new Refusal('too_big'));
          const key = entry.fileName.toLowerCase();
          // Two parts under one name: which one counts would depend on the reader.
          if (entries.has(key)) return reject(new Refusal('broken'));
          entries.set(key, entry);
          zip.readEntry();
        });
        zip.readEntry();
      });
    });
  }

  /** Lower-case names of all entries. */
  names(): string[] {
    return [...this.entries.keys()];
  }

  has(name: string): boolean {
    return this.entries.has(name.toLowerCase());
  }

  /** Unpacks one entry piece by piece. The limit holds for everything read from the package so far. */
  read(name: string, onChunk: (chunk: Buffer) => void): Promise<void> {
    const entry = this.entries.get(name.toLowerCase());
    if (entry === undefined) return Promise.reject(new Refusal('broken'));
    return new Promise((resolve, reject) => {
      this.zip.openReadStream(entry, (error, stream) => {
        if (error !== null) return reject(error);
        stream.on('error', reject);
        stream.on('end', resolve);
        stream.on('data', (chunk: Buffer) => {
          try {
            this.unpacked += chunk.length;
            if (this.unpacked > MAX_UNPACKED_BYTES) throw new Refusal('too_big');
            onChunk(chunk);
          } catch (failure) {
            stream.removeAllListeners('data');
            stream.destroy();
            reject(failure instanceof Error ? failure : new Refusal('broken'));
          }
        });
      });
    });
  }
}
