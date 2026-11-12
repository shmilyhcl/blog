/**
 * Git-tree mutex — the shared working tree is ONE checkout used by
 * concurrent settlements and dispatches. Anything that switches branches or
 * commits on it (task-context auto-append, integration merge, dirty-worktree
 * commit) must hold this per-directory lock, or two concurrent settles can
 * interleave checkouts and land commits on the wrong branch.
 *
 * FIFO per working directory; failures never deadlock (finally releases).
 * The chain entry per dir is a tiny promise — no cleanup needed.
 */
const locks = new Map<string, Promise<void>>();

export async function withGitTreeLock<T>(workingDir: string, fn: () => Promise<T>): Promise<T> {
  const key = String(workingDir || 'default');
  const previous = locks.get(key) || Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  locks.set(key, previous.then(() => gate).catch(() => { /* prior holder failed */ }));
  await previous.catch(() => { /* prior holder failed — proceed anyway */ });
  try {
    return await fn();
  } finally {
    release();
  }
}
