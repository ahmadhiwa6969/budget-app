/**
 * A stand-in for expo-file-system 58 on Android, as in its sources (File.ts, FileSystemModule.kt, FileSystemFile.kt): `create`, `delete`,
 * `rename`, `list` and `info` work at once; `write`, `text` and `bytes` run on another thread and end later. `write` empties the file
 * first. A size that can't be read is 0. Text is stored as UTF-8.
 */
export function phoneFiles() {
  const disk = new Map<string, { bytes: Buffer; at: number }>();
  const log: string[] = [];
  /** `space`: how many bytes fit into one file. `isSilent`: the disk is full and nobody says so. `hold`: a write waits for it. */
  const state = { space: Infinity, isSilent: false, hold: null as Promise<void> | null, isDeleteBroken: false };
  const later = () => new Promise<void>((r) => setTimeout(r, 5));
  class File {
    path: string;
    constructor(dir: { path: string }, name: string) {
      this.path = `${dir.path}/${name}`;
    }
    get name() {
      return this.path.split('/').pop()!;
    }
    get uri() {
      return `file://${this.path}`;
    }
    get size() {
      return disk.get(this.path)?.bytes.length ?? 0;
    }
    create(o?: { overwrite?: boolean }) {
      if (disk.has(this.path) && !o?.overwrite) throw new Error(`it already exists: ${this.path}`);
      disk.set(this.path, { bytes: Buffer.alloc(0), at: Date.now() });
    }
    async write(text: string) {
      log.push('write begins');
      disk.set(this.path, { bytes: Buffer.alloc(0), at: Date.now() });
      await (state.hold ?? later());
      const bytes = Buffer.from(text, 'utf8');
      disk.set(this.path, { bytes: bytes.subarray(0, state.space), at: Date.now() });
      if (bytes.length > state.space && !state.isSilent) throw new Error(`ENOSPC: ${this.path}`);
      log.push('write ends');
    }
    async text() {
      await later();
      return disk.get(this.path)!.bytes.toString('utf8');
    }
    async bytes() {
      await later();
      return new Uint8Array(disk.get(this.path)!.bytes);
    }
    rename(name: string) {
      const to = this.path.replace(/[^/]+$/, name);
      if (disk.has(to)) throw new Error('exists');
      disk.set(to, disk.get(this.path)!);
      disk.delete(this.path);
    }
    delete() {
      if (state.isDeleteBroken || !disk.delete(this.path)) throw new Error(`failed to delete ${this.path}`);
    }
    info() {
      const f = disk.get(this.path);
      return f ? { exists: true, size: f.bytes.length, modificationTime: f.at } : { exists: false };
    }
  }
  const dir = (path: string) => ({
    path,
    list: () => [...disk.keys()].filter((p) => p.startsWith(`${path}/`)).map((p) => new File({ path }, p.slice(path.length + 1))),
  });
  const cache = dir('/cache');
  const put = (path: string, text: string, at = Date.now()) => void disk.set(path, { bytes: Buffer.from(text), at });
  return { fs: { File, Paths: { cache, document: dir('/documents') } } as never, disk, log, state, put, names: () => [...disk.keys()] };
}
