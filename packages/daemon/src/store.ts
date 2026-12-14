import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ComprehensionDebtItem,
  ComprehensionDebtSummary,
  MicroDrill,
  MicroDrillSchema,
} from '@codedrill/shared';
import { computeNextSm2State, Sm2State } from './sm2.js';

export type DrillStatus = 'pending' | 'served' | 'completed' | 'skipped';

export interface StoredDrillRow {
  id: string;
  workspace_path: string;
  file_path: string;
  symbol_name: string | null;
  risk_score: number;
  kind: string;
  payload_json: string;
  created_at: number;
  served_at: number | null;
  status: DrillStatus;
}

export interface DrillAttemptRecord {
  id: string;
  drillId: string;
  workspacePath: string;
  filePath: string;
  conceptTag: string;
  correct: boolean;
  elapsedMs: number;
  answeredAt: number;
}

export interface RecordAttemptInput {
  drillId: string;
  workspacePath?: string;
  correct: boolean;
  elapsedMs: number;
  skipped?: boolean;
  answeredAtMs?: number;
}

export interface RecordAttemptResult {
  attempt: DrillAttemptRecord;
  sm2: Sm2State;
  streak: number;
  debtSummary: ComprehensionDebtSummary;
}

export interface WaitMetricRow {
  id: number;
  session_id: string;
  started_at: number;
  ended_at: number | null;
  duration_ms: number | null;
  drill_served: number;
}

export function normalizeWorkspacePath(input: string): string {
  if (!input) return '';
  const unified = input.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? unified.toLowerCase() : unified;
}

export function getDefaultDbPath(): string {
  return process.env.CODEDRILL_DB_PATH || path.join(os.homedir(), '.codedrill', 'state.db');
}

export class DaemonStore {
  private readonly db: DatabaseSync;
  public readonly dbPath: string;
  private closed = false;

  constructor(dbPath: string = getDefaultDbPath()) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    if (dbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
    }
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS drills (
        id TEXT PRIMARY KEY,
        workspace_path TEXT NOT NULL,
        file_path TEXT NOT NULL,
        symbol_name TEXT,
        risk_score REAL NOT NULL,
        kind TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        served_at INTEGER,
        status TEXT NOT NULL DEFAULT 'pending'
      );

      CREATE INDEX IF NOT EXISTS idx_drills_workspace_status
        ON drills (workspace_path, status, risk_score DESC);

      CREATE TABLE IF NOT EXISTS drill_attempts (
        id TEXT PRIMARY KEY,
        drill_id TEXT NOT NULL,
        workspace_path TEXT NOT NULL,
        file_path TEXT NOT NULL,
        concept_tag TEXT NOT NULL,
        correct INTEGER NOT NULL,
        elapsed_ms INTEGER NOT NULL,
        answered_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_attempts_workspace_time
        ON drill_attempts (workspace_path, answered_at DESC);

      CREATE TABLE IF NOT EXISTS sm2_schedule (
        drill_id TEXT PRIMARY KEY,
        workspace_path TEXT NOT NULL,
        file_path TEXT NOT NULL,
        ease_factor REAL NOT NULL,
        interval_days REAL NOT NULL,
        repetitions INTEGER NOT NULL,
        next_review_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_sm2_workspace_due
        ON sm2_schedule (workspace_path, next_review_at ASC);

      CREATE TABLE IF NOT EXISTS wait_metrics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        duration_ms INTEGER,
        drill_served INTEGER NOT NULL DEFAULT 0
      );
    `);
  }

  saveDrill(
    drill: MicroDrill,
    createdAtMs: number = Date.now(),
    options?: { resetStatus?: boolean },
  ): void {
    const validated = MicroDrillSchema.parse(drill);
    const normWs = normalizeWorkspacePath(validated.workspacePath);
    const resetStatus = options?.resetStatus === true;
    const stmt = this.db.prepare(
      resetStatus
        ? `
      INSERT INTO drills (
        id, workspace_path, file_path, symbol_name, risk_score, kind, payload_json, created_at, served_at, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending')
      ON CONFLICT(id) DO UPDATE SET
        workspace_path = excluded.workspace_path,
        file_path = excluded.file_path,
        symbol_name = excluded.symbol_name,
        risk_score = excluded.risk_score,
        kind = excluded.kind,
        payload_json = excluded.payload_json,
        created_at = excluded.created_at,
        served_at = NULL,
        status = 'pending'
    `
        : `
      INSERT INTO drills (
        id, workspace_path, file_path, symbol_name, risk_score, kind, payload_json, created_at, served_at, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 'pending')
      ON CONFLICT(id) DO UPDATE SET
        workspace_path = excluded.workspace_path,
        file_path = excluded.file_path,
        symbol_name = excluded.symbol_name,
        risk_score = excluded.risk_score,
        kind = excluded.kind,
        payload_json = excluded.payload_json
    `,
    );
    stmt.run(
      validated.id,
      normWs,
      validated.filePath,
      validated.symbolName ?? null,
      validated.riskScore,
      validated.type,
      JSON.stringify(validated),
      createdAtMs,
    );

    if (resetStatus) {
      this.db.prepare('DELETE FROM sm2_schedule WHERE drill_id = ?').run(validated.id);
    }
  }

  isDrillPlayable(id: string, nowMs: number = Date.now()): boolean {
    const row = this.db
      .prepare(
        `SELECT d.status, s.next_review_at
         FROM drills d
         LEFT JOIN sm2_schedule s ON s.drill_id = d.id
         WHERE d.id = ?`,
      )
      .get(id) as { status: DrillStatus; next_review_at: number | null } | undefined;
    if (!row) return false;
    if (row.status === 'pending' || row.status === 'served') return true;
    if (row.status === 'completed' && row.next_review_at !== null && row.next_review_at <= nowMs) {
      return true;
    }
    return false;
  }

  getDrillsByWorkspace(workspacePath?: string): MicroDrill[] {
    const normWs = workspacePath ? normalizeWorkspacePath(workspacePath) : null;
    const rows = (
      normWs
        ? this.db
            .prepare('SELECT payload_json FROM drills WHERE workspace_path = ? ORDER BY risk_score DESC, created_at DESC')
            .all(normWs)
        : this.db
            .prepare('SELECT payload_json FROM drills ORDER BY risk_score DESC, created_at DESC')
            .all()
    ) as Array<{ payload_json: string }>;

    const result: MicroDrill[] = [];
    for (const row of rows) {
      try {
        result.push(MicroDrillSchema.parse(JSON.parse(row.payload_json)));
      } catch {
        // skip corrupted rows
      }
    }
    return result;
  }

  getDrilledFilePaths(workspacePath?: string): Set<string> {
    const normWs = workspacePath ? normalizeWorkspacePath(workspacePath) : null;
    const rows = (
      normWs
        ? this.db
            .prepare('SELECT DISTINCT file_path FROM drill_attempts WHERE workspace_path = ?')
            .all(normWs)
        : this.db
            .prepare('SELECT DISTINCT file_path FROM drill_attempts')
            .all()
    ) as Array<{ file_path: string }>;

    return new Set(rows.map((r) => r.file_path.replace(/\\/g, '/')));
  }

  getDrillById(id: string): MicroDrill | null {
    const row = this.db
      .prepare('SELECT payload_json FROM drills WHERE id = ?')
      .get(id) as { payload_json: string } | undefined;
    if (!row) return null;
    return MicroDrillSchema.parse(JSON.parse(row.payload_json));
  }

  getDrillRowById(id: string): StoredDrillRow | null {
    const row = this.db
      .prepare('SELECT * FROM drills WHERE id = ?')
      .get(id) as StoredDrillRow | undefined;
    return row ?? null;
  }

  markDrillServed(id: string, nowMs: number = Date.now()): void {
    this.db
      .prepare(
        `UPDATE drills
         SET served_at = ?,
             status = CASE WHEN status = 'pending' THEN 'served' ELSE status END
         WHERE id = ?`,
      )
      .run(nowMs, id);
  }

  /**
   * Returns the highest-risk unplayed drill OR due SM-2 review drill for the given workspace.
   * Unplayed drills ('pending' or 'served') are prioritized on risk_score ties.
   */
  getNextPendingDrill(workspacePath?: string, nowMs: number = Date.now()): MicroDrill | null {
    const normWs = workspacePath ? normalizeWorkspacePath(workspacePath) : null;

    const sql = normWs
      ? `
        SELECT d.payload_json, d.risk_score, d.created_at,
               CASE WHEN d.status IN ('pending', 'served') THEN 0 ELSE 1 END AS is_review
        FROM drills d
        LEFT JOIN sm2_schedule s ON s.drill_id = d.id
        WHERE d.workspace_path = ?
          AND (
            d.status IN ('pending', 'served')
            OR (d.status = 'completed' AND s.next_review_at IS NOT NULL AND s.next_review_at <= ?)
          )
        ORDER BY d.risk_score DESC, is_review ASC, d.created_at DESC
        LIMIT 1
      `
      : `
        SELECT d.payload_json, d.risk_score, d.created_at,
               CASE WHEN d.status IN ('pending', 'served') THEN 0 ELSE 1 END AS is_review
        FROM drills d
        LEFT JOIN sm2_schedule s ON s.drill_id = d.id
        WHERE (
          d.status IN ('pending', 'served')
          OR (d.status = 'completed' AND s.next_review_at IS NOT NULL AND s.next_review_at <= ?)
        )
        ORDER BY d.risk_score DESC, is_review ASC, d.created_at DESC
        LIMIT 1
      `;

    const row = (
      normWs
        ? this.db.prepare(sql).get(normWs, nowMs)
        : this.db.prepare(sql).get(nowMs)
    ) as { payload_json: string } | undefined;

    if (!row) return null;
    return MicroDrillSchema.parse(JSON.parse(row.payload_json));
  }

  getPendingDrillCount(workspacePath?: string, nowMs: number = Date.now()): number {
    const normWs = workspacePath ? normalizeWorkspacePath(workspacePath) : null;
    const sql = normWs
      ? `
        SELECT COUNT(*) AS cnt
        FROM drills d
        LEFT JOIN sm2_schedule s ON s.drill_id = d.id
        WHERE d.workspace_path = ?
          AND (
            d.status IN ('pending', 'served')
            OR (d.status = 'completed' AND s.next_review_at IS NOT NULL AND s.next_review_at <= ?)
          )
      `
      : `
        SELECT COUNT(*) AS cnt
        FROM drills d
        LEFT JOIN sm2_schedule s ON s.drill_id = d.id
        WHERE (
          d.status IN ('pending', 'served')
          OR (d.status = 'completed' AND s.next_review_at IS NOT NULL AND s.next_review_at <= ?)
        )
      `;

    const row = (
      normWs
        ? this.db.prepare(sql).get(normWs, nowMs)
        : this.db.prepare(sql).get(nowMs)
    ) as { cnt: number };

    return Number(row?.cnt ?? 0);
  }

  getSm2State(drillId: string): Sm2State | null {
    const row = this.db
      .prepare(
        'SELECT ease_factor, interval_days, repetitions, next_review_at FROM sm2_schedule WHERE drill_id = ?',
      )
      .get(drillId) as
      | {
          ease_factor: number;
          interval_days: number;
          repetitions: number;
          next_review_at: number;
        }
      | undefined;

    if (!row) return null;
    return {
      easeFactor: row.ease_factor,
      intervalDays: row.interval_days,
      repetitions: row.repetitions,
      nextReviewAtMs: row.next_review_at,
    };
  }

  recordAttempt(input: RecordAttemptInput): RecordAttemptResult | null {
    const drillRow = this.getDrillRowById(input.drillId);
    if (!drillRow) return null;

    const drill = MicroDrillSchema.parse(JSON.parse(drillRow.payload_json));
    const answeredAt = input.answeredAtMs ?? Date.now();
    const normWs = input.workspacePath
      ? normalizeWorkspacePath(input.workspacePath)
      : drillRow.workspace_path;

    const attemptId = randomUUID();
    const effectiveCorrect = input.skipped ? false : input.correct;

    this.db
      .prepare(
        `INSERT INTO drill_attempts (
          id, drill_id, workspace_path, file_path, concept_tag, correct, elapsed_ms, answered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        attemptId,
        drill.id,
        normWs,
        drill.filePath,
        drill.conceptTag,
        effectiveCorrect ? 1 : 0,
        Math.max(0, Math.round(input.elapsedMs)),
        answeredAt,
      );

    const newStatus: DrillStatus = input.skipped ? 'skipped' : 'completed';
    this.db
      .prepare('UPDATE drills SET status = ? WHERE id = ?')
      .run(newStatus, drill.id);

    const prevSm2 = this.getSm2State(drill.id);
    const nextSm2 = computeNextSm2State(prevSm2, effectiveCorrect, answeredAt);

    this.db
      .prepare(
        `INSERT INTO sm2_schedule (
          drill_id, workspace_path, file_path, ease_factor, interval_days, repetitions, next_review_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(drill_id) DO UPDATE SET
          ease_factor = excluded.ease_factor,
          interval_days = excluded.interval_days,
          repetitions = excluded.repetitions,
          next_review_at = excluded.next_review_at`,
      )
      .run(
        drill.id,
        normWs,
        drill.filePath,
        nextSm2.easeFactor,
        nextSm2.intervalDays,
        nextSm2.repetitions,
        nextSm2.nextReviewAtMs,
      );

    const debtSummary = this.getComprehensionDebt(drill.workspacePath || input.workspacePath || '');

    return {
      attempt: {
        id: attemptId,
        drillId: drill.id,
        workspacePath: drill.workspacePath,
        filePath: drill.filePath,
        conceptTag: drill.conceptTag,
        correct: effectiveCorrect,
        elapsedMs: Math.max(0, Math.round(input.elapsedMs)),
        answeredAt,
      },
      sm2: nextSm2,
      streak: debtSummary.currentStreak,
      debtSummary,
    };
  }

  getCurrentStreak(workspacePath?: string): number {
    const normWs = workspacePath ? normalizeWorkspacePath(workspacePath) : null;
    const rows = (
      normWs
        ? this.db
            .prepare(
              'SELECT correct FROM drill_attempts WHERE workspace_path = ? ORDER BY answered_at DESC, rowid DESC LIMIT 100',
            )
            .all(normWs)
        : this.db
            .prepare(
              'SELECT correct FROM drill_attempts ORDER BY answered_at DESC, rowid DESC LIMIT 100',
            )
            .all()
    ) as Array<{ correct: number }>;

    let streak = 0;
    for (const row of rows) {
      if (row.correct === 1) {
        streak++;
      } else {
        break;
      }
    }
    return streak;
  }

  getComprehensionDebt(workspacePath: string = '', nowMs: number = Date.now()): ComprehensionDebtSummary {
    const normWs = workspacePath ? normalizeWorkspacePath(workspacePath) : null;

    const attemptStats = (
      normWs
        ? this.db
            .prepare(
              `SELECT COUNT(*) AS total, COALESCE(SUM(correct), 0) AS correct_cnt
               FROM drill_attempts WHERE workspace_path = ?`,
            )
            .get(normWs)
        : this.db
            .prepare(
              `SELECT COUNT(*) AS total, COALESCE(SUM(correct), 0) AS correct_cnt
               FROM drill_attempts`,
            )
            .get()
    ) as { total: number; correct_cnt: number };

    const totalDrillsCompleted = Number(attemptStats?.total ?? 0);
    const correctCount = Number(attemptStats?.correct_cnt ?? 0);
    const accuracyRate = totalDrillsCompleted > 0 ? Number((correctCount / totalDrillsCompleted).toFixed(4)) : 0;
    const currentStreak = this.getCurrentStreak(workspacePath || undefined);
    const pendingDrillCount = this.getPendingDrillCount(workspacePath || undefined, nowMs);

    const highRiskRow = (
      normWs
        ? this.db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM drills
               WHERE workspace_path = ? AND status IN ('pending', 'served') AND risk_score >= 50`,
            )
            .get(normWs)
        : this.db
            .prepare(
              `SELECT COUNT(*) AS cnt FROM drills
               WHERE status IN ('pending', 'served') AND risk_score >= 50`,
            )
            .get()
    ) as { cnt: number };

    const highRiskUnreviewedCount = Number(highRiskRow?.cnt ?? 0);

    // Aggregate per file/directory
    const drillRows = (
      normWs
        ? this.db
            .prepare('SELECT id, file_path, risk_score, payload_json, created_at, status FROM drills WHERE workspace_path = ?')
            .all(normWs)
        : this.db
            .prepare('SELECT id, file_path, risk_score, payload_json, created_at, status FROM drills')
            .all()
    ) as Array<{
      id: string;
      file_path: string;
      risk_score: number;
      payload_json: string;
      created_at: number;
      status: DrillStatus;
    }>;

    const attemptRows = (
      normWs
        ? this.db
            .prepare('SELECT file_path, concept_tag, correct, answered_at FROM drill_attempts WHERE workspace_path = ?')
            .all(normWs)
        : this.db
            .prepare('SELECT file_path, concept_tag, correct, answered_at FROM drill_attempts')
            .all()
    ) as Array<{
      file_path: string;
      concept_tag: string;
      correct: number;
      answered_at: number;
    }>;

    const byFile = new Map<
      string,
      {
        filePath: string;
        conceptTag: string;
        maxRisk: number;
        unreviewed: number;
        attempts: number;
        correct: number;
        lastMutatedAtMs: number;
      }
    >();

    for (const row of drillRows) {
      let conceptTag = 'general';
      try {
        const parsed = JSON.parse(row.payload_json) as { conceptTag?: string };
        if (parsed.conceptTag) conceptTag = parsed.conceptTag;
      } catch {
        // ignore
      }

      const existing = byFile.get(row.file_path) ?? {
        filePath: row.file_path,
        conceptTag,
        maxRisk: 0,
        unreviewed: 0,
        attempts: 0,
        correct: 0,
        lastMutatedAtMs: 0,
      };
      existing.maxRisk = Math.max(existing.maxRisk, row.risk_score);
      if (row.status === 'pending' || row.status === 'served') {
        existing.unreviewed += 1;
      }
      if (row.created_at > existing.lastMutatedAtMs) {
        existing.lastMutatedAtMs = row.created_at;
        existing.conceptTag = conceptTag;
      }
      byFile.set(row.file_path, existing);
    }

    for (const row of attemptRows) {
      const existing = byFile.get(row.file_path) ?? {
        filePath: row.file_path,
        conceptTag: row.concept_tag,
        maxRisk: 0,
        unreviewed: 0,
        attempts: 0,
        correct: 0,
        lastMutatedAtMs: row.answered_at,
      };
      existing.attempts += 1;
      existing.correct += row.correct === 1 ? 1 : 0;
      if (row.answered_at > existing.lastMutatedAtMs) {
        existing.lastMutatedAtMs = row.answered_at;
      }
      byFile.set(row.file_path, existing);
    }

    const items: ComprehensionDebtItem[] = Array.from(byFile.values())
      .map((entry) => ({
        filePath: entry.filePath,
        conceptTag: entry.conceptTag,
        riskScore: Math.min(100, Math.max(0, Math.round(entry.maxRisk))),
        unreviewedCommitsOrTurns: entry.unreviewed,
        masteryScore: entry.attempts > 0 ? Number((entry.correct / entry.attempts).toFixed(4)) : 0,
        lastMutatedAtMs: entry.lastMutatedAtMs,
      }))
      .sort((a, b) => b.riskScore - a.riskScore || b.unreviewedCommitsOrTurns - a.unreviewedCommitsOrTurns);

    // Overall debt score (0 = zero debt, 100 = high unreviewed risk / low mastery)
    let overallDebtScore = 0;
    if (items.length > 0) {
      const totalRiskWeightedDebt = items.reduce((acc, item) => {
        const unreviewedFactor = item.unreviewedCommitsOrTurns > 0 ? 1 : 1 - item.masteryScore;
        return acc + item.riskScore * unreviewedFactor;
      }, 0);
      overallDebtScore = Math.min(100, Math.max(0, Math.round(totalRiskWeightedDebt / items.length)));
    }

    return {
      workspacePath,
      totalDrillsCompleted,
      correctCount,
      accuracyRate,
      currentStreak,
      pendingDrillCount,
      highRiskUnreviewedCount,
      overallDebtScore,
      items,
    };
  }

  startWaitMetric(sessionId: string, startedAtMs: number = Date.now()): number {
    const res = this.db
      .prepare('INSERT INTO wait_metrics (session_id, started_at, drill_served) VALUES (?, ?, 0)')
      .run(sessionId, startedAtMs);
    return Number(res.lastInsertRowid);
  }

  markWaitMetricDrillServed(metricId: number): void {
    this.db.prepare('UPDATE wait_metrics SET drill_served = 1 WHERE id = ?').run(metricId);
  }

  finishWaitMetric(metricId: number, endedAtMs: number = Date.now()): void {
    const row = this.db
      .prepare('SELECT started_at FROM wait_metrics WHERE id = ?')
      .get(metricId) as { started_at: number } | undefined;
    if (!row) return;
    const durationMs = Math.max(0, endedAtMs - row.started_at);
    this.db
      .prepare('UPDATE wait_metrics SET ended_at = ?, duration_ms = ? WHERE id = ?')
      .run(endedAtMs, durationMs, metricId);
  }

  getWaitMetrics(sessionId?: string): WaitMetricRow[] {
    if (sessionId) {
      return this.db
        .prepare('SELECT * FROM wait_metrics WHERE session_id = ? ORDER BY id ASC')
        .all(sessionId) as unknown as WaitMetricRow[];
    }
    return this.db
      .prepare('SELECT * FROM wait_metrics ORDER BY id ASC')
      .all() as unknown as WaitMetricRow[];
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.db.close();
    }
  }
}
