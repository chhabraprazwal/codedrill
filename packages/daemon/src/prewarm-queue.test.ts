import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MicroDrillSchema } from '@codedrill/shared';
import { createDefaultDrillPipeline, PreWarmQueue } from './prewarm-queue.js';
import { DaemonStore } from './store.js';

describe('PreWarmQueue real pipeline integration (@codedrill/diff-harvester -> @codedrill/drill-engine)', () => {
  const tempDirs: string[] = [];
  const stores: DaemonStore[] = [];

  afterEach(() => {
    while (stores.length > 0) {
      stores.pop()?.close();
    }
    while (tempDirs.length > 0) {
      fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('harvests a real git diff, generates a verified MicroDrill, and caches it in SQLite', async () => {
    const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codedrill-prewarm-e2e-'));
    tempDirs.push(repoDir);

    execFileSync('git', ['init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@codedrill.dev'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'CodeDrill Test'], { cwd: repoDir, stdio: 'ignore' });

    const srcDir = path.join(repoDir, 'src');
    fs.mkdirSync(srcDir, { recursive: true });
    const targetFile = path.join(srcDir, 'auth.ts');

    fs.writeFileSync(
      targetFile,
      [
        'export async function verifySession(token: string) {',
        '  if (!token) return null;',
        '  return { userId: "anon" };',
        '}',
        '',
      ].join('\n'),
    );
    execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

    // Mutate file with async + auth + error handling
    fs.writeFileSync(
      targetFile,
      [
        'export async function verifySession(token: string, fetchUser: (t: string) => Promise<{ id: string } | null>) {',
        '  if (!token || !token.startsWith("Bearer ")) {',
        '    throw new Error("Unauthorized: invalid token format");',
        '  }',
        '  try {',
        '    const user = await fetchUser(token.slice(7));',
        '    if (!user) throw new Error("Session expired");',
        '    return { userId: user.id, verified: true };',
        '  } catch (err) {',
        '    throw new Error(`Auth failed: ${String(err)}`);',
        '  }',
        '}',
        '',
      ].join('\n'),
    );

    const store = new DaemonStore(':memory:');
    stores.push(store);

    const storedIds: string[] = [];
    const queue = new PreWarmQueue({
      store,
      debounceMs: 20,
      pipeline: createDefaultDrillPipeline(),
      onDrillStored: (_ws, drill) => {
        storedIds.push(drill.id);
      },
    });

    try {
      queue.enqueue({
        workspacePath: repoDir,
        filePath: 'src/auth.ts',
        commitOrTurnRef: 'turn-real-1',
      });

      await new Promise((resolve) => setTimeout(resolve, 60));
      await queue.flush();

      expect(storedIds.length).toBeGreaterThanOrEqual(1);
      const pending = store.getNextPendingDrill(repoDir);
      expect(pending).not.toBeNull();
      const validated = MicroDrillSchema.parse(pending);
      expect(validated.filePath).toBe('src/auth.ts');
      expect(validated.riskScore).toBeGreaterThan(0);
    } finally {
      queue.dispose();
    }
  });
});
