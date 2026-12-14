import { harvestDiff } from '@codedrill/diff-harvester';
import { generateDrill } from '@codedrill/drill-engine';
import { MicroDrill } from '@codedrill/shared';
import { DaemonStore, normalizeWorkspacePath } from './store.js';

export interface PreWarmJob {
  workspacePath: string;
  filePath: string;
  commitOrTurnRef?: string;
}

export type DrillPipeline = (job: PreWarmJob) => Promise<MicroDrill | MicroDrill[] | null>;

export interface PreWarmQueueOptions {
  store: DaemonStore;
  debounceMs?: number;
  pipeline?: DrillPipeline;
  onDrillStored?: (workspacePath: string, drill: MicroDrill) => void;
  onError?: (err: unknown, job: PreWarmJob) => void;
}

export function getDefaultDebounceMs(): number {
  const raw = process.env.CODEDRILL_DEBOUNCE_MS;
  if (raw !== undefined) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return 2_000;
}

/**
 * Default pipeline wiring @codedrill/diff-harvester -> @codedrill/drill-engine.
 * Static ESM imports ensure self-contained esbuild plugin bundles include both engines.
 */
export function createDefaultDrillPipeline(): DrillPipeline {
  return async (job: PreWarmJob): Promise<MicroDrill | null> => {
    const hunk = await harvestDiff({
      workspacePath: job.workspacePath,
      filePath: job.filePath,
      commitOrTurnRef: job.commitOrTurnRef,
    });
    if (!hunk || hunk.skipped) return null;

    return generateDrill(hunk);
  };
}

export class PreWarmQueue {
  private readonly store: DaemonStore;
  private readonly debounceMs: number;
  private readonly pipeline: DrillPipeline;
  private readonly onDrillStored?: (workspacePath: string, drill: MicroDrill) => void;
  private readonly onError?: (err: unknown, job: PreWarmJob) => void;
  private readonly pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly inFlight = new Set<Promise<void>>();
  private disposed = false;

  constructor(options: PreWarmQueueOptions) {
    this.store = options.store;
    this.debounceMs = options.debounceMs ?? getDefaultDebounceMs();
    this.pipeline = options.pipeline ?? createDefaultDrillPipeline();
    this.onDrillStored = options.onDrillStored;
    this.onError = options.onError;
  }

  enqueue(job: PreWarmJob): void {
    if (this.disposed) return;
    if (!job.filePath) return;

    const key = `${normalizeWorkspacePath(job.workspacePath)}::${job.filePath.replace(/\\/g, '/')}`;
    const existing = this.pendingTimers.get(key);
    if (existing) {
      clearTimeout(existing);
    }

    const timer = setTimeout(() => {
      this.pendingTimers.delete(key);
      const task = this.processJob(job).finally(() => {
        this.inFlight.delete(task);
      });
      this.inFlight.add(task);
    }, this.debounceMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    this.pendingTimers.set(key, timer);
  }

  private async processJob(job: PreWarmJob): Promise<void> {
    if (this.disposed) return;
    try {
      const result = await this.pipeline(job);
      if (!result || this.disposed) return;

      const drills = Array.isArray(result) ? result : [result];
      for (const drill of drills) {
        this.store.saveDrill(drill);
        this.onDrillStored?.(drill.workspacePath || job.workspacePath, drill);
      }
    } catch (err) {
      if (this.onError) {
        this.onError(err, job);
      }
    }
  }

  getPendingCount(): number {
    return this.pendingTimers.size;
  }

  async flush(): Promise<void> {
    await Promise.all(Array.from(this.inFlight));
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.pendingTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingTimers.clear();
  }
}
