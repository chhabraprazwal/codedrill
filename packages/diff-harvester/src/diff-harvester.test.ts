import { describe, expect, it } from 'vitest';
import {
  harvestDiff,
  isSensitiveFile,
  redactSecrets,
  scoreComprehensionRisk,
  sliceEnclosingScope,
  REDACTED_PLACEHOLDER,
} from './index.js';

describe('@codedrill/diff-harvester', () => {
  describe('secret redactor', () => {
    it('scrubs .env files completely without leaking content', async () => {
      const hunk = await harvestDiff({
        workspacePath: '/repo',
        filePath: '.env.production',
        rawDiff: '@@ -1,2 +1,2 @@\n+OPENAI_API_KEY=sk-proj-1234567890abcdef1234567890abcdef\n',
      });

      expect(hunk.skipped).toBe(true);
      expect(hunk.redaction.skippedEnvFile).toBe(true);
      expect(hunk.lines).toEqual([]);
      expect(hunk.rawDiff).toBe('');
      expect(isSensitiveFile('.env')).toBe(true);
      expect(isSensitiveFile('config/.env.local')).toBe(true);
      expect(isSensitiveFile('src/app.ts')).toBe(false);
    });

    it('redacts API keys, JWTs, bearer tokens, connection strings, private keys, and high-entropy secrets', () => {
      const sample = [
        'const openai = "sk-proj-9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d";',
        'const gcp = "AIzaSyD4xK9mN2pQ7rS1tU6vW3xY8zA0bC5dE";',
        'const gh = "ghp_1234567890abcdefghijklmnopqrstuvwx";',
        'const aws = "AKIAIOSFODNN7EXAMPLE";',
        'const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";',
        'const auth = "Bearer abcdef1234567890_secretTokenValue";',
        'const db = "postgresql://admin:Sup3rS3cr3tPass!@db.internal:5432/prod";',
        'const signingSecret = "9f8e7d6c5b4a392817263544aBcDeFgH";',
        '-----BEGIN RSA PRIVATE KEY-----',
        'MIIEowIBAAKCAQEA7VJTUt9Us8cKjMzEfYyjiWA4R4/M2bS1GB4t7',
        '-----END RSA PRIVATE KEY-----',
      ].join('\n');

      const res = redactSecrets(sample);
      expect(res.redactedCount).toBeGreaterThanOrEqual(8);
      expect(res.text).not.toContain('sk-proj-');
      expect(res.text).not.toContain('AIzaSy');
      expect(res.text).not.toContain('ghp_1234');
      expect(res.text).not.toContain('AKIAIOSFODNN7EXAMPLE');
      expect(res.text).not.toContain('eyJhbGciOiJIUzI1NiI');
      expect(res.text).not.toContain('Sup3rS3cr3tPass!');
      expect(res.text).not.toContain('MIIEowIBAAKCAQEA');
      expect(res.text).not.toContain('9f8e7d6c5b4a3928');
      expect(res.text).toContain(REDACTED_PLACEHOLDER);
    });

    it('preserves snippet line count when redacting multi-line private keys in harvestDiff', async () => {
      const fileContent = [
        'export function loadKey() {',
        '  const key = `',
        '-----BEGIN PRIVATE KEY-----',
        'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC',
        '-----END PRIVATE KEY-----',
        '`;',
        '  return key;',
        '}',
      ].join('\n');

      const rawDiff = [
        '@@ -1,5 +1,8 @@',
        ' export function loadKey() {',
        '+  const key = `',
        '+-----BEGIN PRIVATE KEY-----',
        '+MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC',
        '+-----END PRIVATE KEY-----',
        '+`;',
        '   return key;',
        ' }',
      ].join('\n');

      const hunk = await harvestDiff({
        workspacePath: '/repo',
        filePath: 'src/keys.ts',
        rawDiff,
        fileContent,
      });

      expect(hunk.lines.length).toBe(8);
      expect(hunk.lines.join('\n')).not.toContain('MIIEvQIBADAN');
      expect(hunk.rawDiff).not.toContain('MIIEvQIBADAN');
      expect(hunk.redaction.redactedCount).toBeGreaterThan(0);
    });

    it('redacts tripwire-mcp TRW_ canary tokens alongside all secret classes in harvestDiff', async () => {
      const canary = 'TRW_CANARY_9f8e7d6c5b4a3210';
      const fileContent = [
        'export async function callPartnerApi(url: string) {',
        `  const canary = "${canary}";`,
        '  const apiKey = "sk-proj-9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d";',
        '  const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";',
        '  const header = "Bearer abcdef1234567890_secretTokenValue";',
        '  const dsn = "postgresql://admin:Sup3rS3cr3tPass!@db.internal:5432/prod";',
        '  return fetch(url, { headers: { Authorization: header, "X-Key": apiKey, "X-Canary": canary, "X-Jwt": jwt, "X-Dsn": dsn } });',
        '}',
      ].join('\n');

      const rawDiff = [
        '@@ -1,4 +1,8 @@',
        ' export async function callPartnerApi(url: string) {',
        `+  const canary = "${canary}";`,
        '+  const apiKey = "sk-proj-9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d";',
        '+  const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";',
        '+  const header = "Bearer abcdef1234567890_secretTokenValue";',
        '+  const dsn = "postgresql://admin:Sup3rS3cr3tPass!@db.internal:5432/prod";',
        '+  return fetch(url, { headers: { Authorization: header, "X-Key": apiKey, "X-Canary": canary, "X-Jwt": jwt, "X-Dsn": dsn } });',
        ' }',
      ].join('\n');

      const hunk = await harvestDiff({
        workspacePath: '/repo',
        filePath: 'src/partner.ts',
        rawDiff,
        fileContent,
      });

      const serialized = JSON.stringify(hunk);
      expect(serialized).not.toContain('TRW_CANARY_');
      expect(serialized).not.toContain('sk-proj-');
      expect(serialized).not.toContain('eyJhbGciOiJIUzI1NiI');
      expect(serialized).not.toContain('abcdef1234567890_secretTokenValue');
      expect(serialized).not.toContain('Sup3rS3cr3tPass!');
      expect(hunk.redaction.categories).toContain('canary_token');
      expect(hunk.redaction.redactedCount).toBeGreaterThanOrEqual(5);
    });
  });

  describe('comprehension risk scorer', () => {
    it('skips lockfiles, snapshots, generated files, comment-only, and formatting-only diffs', () => {
      expect(
        scoreComprehensionRisk({
          filePath: 'package-lock.json',
          rawDiff: '+ "version": "1.0.0"',
          addedLines: ['"version": "1.0.0"'],
          removedLines: [],
        }).skipped,
      ).toBe(true);

      expect(
        scoreComprehensionRisk({
          filePath: 'src/__snapshots__/App.test.tsx.snap',
          rawDiff: '+<div>hi</div>',
          addedLines: ['<div>hi</div>'],
          removedLines: [],
        }).skipped,
      ).toBe(true);

      expect(
        scoreComprehensionRisk({
          filePath: 'src/api.generated.ts',
          rawDiff: '+export const x = 1;',
          addedLines: ['export const x = 1;'],
          removedLines: [],
        }).skipped,
      ).toBe(true);

      expect(
        scoreComprehensionRisk({
          filePath: 'src/util.ts',
          rawDiff: '+// updated comment',
          addedLines: ['// updated comment'],
          removedLines: ['// old comment'],
        }).skipped,
      ).toBe(true);

      expect(
        scoreComprehensionRisk({
          filePath: 'src/util.ts',
          rawDiff: '-const x=1+2;\n+const x = 1 + 2;',
          addedLines: ['const x = 1 + 2;'],
          removedLines: ['const x=1+2;'],
        }).skipped,
      ).toBe(true);
    });

    it('scores async (+30), data/auth (+25), error/branching (+20), signature (+15) and clamps to 100', () => {
      const res = scoreComprehensionRisk({
        filePath: 'src/auth.ts',
        rawDiff: '',
        addedLines: [
          'export async function verifySession(token: string) {',
          '  try {',
          '    const user = await db.query("SELECT * FROM users WHERE id = $1", [token]);',
          '    return verifyToken(user.jwt);',
          '  } catch (err) { throw err; }',
          '}',
        ],
        removedLines: [],
        multiFile: true,
      });

      expect(res.skipped).toBe(false);
      expect(res.riskScore).toBe(90); // 30 + 25 + 20 + 15
      expect(res.factors.length).toBe(4);
    });
  });

  describe('enclosing scope slicer (TS, Python, Go)', () => {
    it('slices TypeScript enclosing function with accurate startLine and highlightedLines', () => {
      const fileContent = [
        'import { db } from "./db";',
        '',
        'export async function transferFunds(from: string, to: string, amount: number) {',
        '  if (amount <= 0) {',
        '    throw new Error("Invalid amount");',
        '  }',
        '  await db.transaction(async (tx) => {',
        '    await tx.debit(from, amount);',
        '    await tx.credit(to, amount);',
        '  });',
        '  return { ok: true };',
        '}',
      ].join('\n');

      const rawDiff = [
        '@@ -6,4 +6,5 @@ export async function transferFunds',
        '   await db.transaction(async (tx) => {',
        '+    await tx.debit(from, amount);',
        '+    await tx.credit(to, amount);',
        '   });',
      ].join('\n');

      const sliced = sliceEnclosingScope({
        filePath: 'src/transfer.ts',
        language: 'typescript',
        fileContent,
        rawDiff,
      });

      expect(sliced.symbolName).toBe('transferFunds');
      expect(sliced.startLine).toBe(3);
      expect(sliced.lines.length).toBeGreaterThanOrEqual(5);
      expect(sliced.lines.length).toBeLessThanOrEqual(16);
      const endLine = sliced.startLine + sliced.lines.length - 1;
      for (const h of sliced.highlightedLines) {
        expect(h).toBeGreaterThanOrEqual(sliced.startLine);
        expect(h).toBeLessThanOrEqual(endLine);
      }
    });

    it('slices Python enclosing async def', () => {
      const fileContent = [
        'import asyncio',
        '',
        'async def fetch_user_profile(client, user_id: str):',
        '    try:',
        '        resp = await client.get(f"/users/{user_id}")',
        '        resp.raise_for_status()',
        '        return resp.json()',
        '    except TimeoutError:',
        '        return None',
      ].join('\n');

      const rawDiff = [
        '@@ -4,4 +4,5 @@ async def fetch_user_profile',
        '     try:',
        '+        resp = await client.get(f"/users/{user_id}")',
        '         resp.raise_for_status()',
      ].join('\n');

      const sliced = sliceEnclosingScope({
        filePath: 'app/users.py',
        language: 'python',
        fileContent,
        rawDiff,
      });

      expect(sliced.symbolName).toBe('fetch_user_profile');
      expect(sliced.startLine).toBe(3);
      expect(sliced.lines.length).toBe(7);
      expect(sliced.highlightedLines).toEqual([5]);
    });

    it('slices Go enclosing func with receiver', () => {
      const fileContent = [
        'package cache',
        '',
        'func (c *Store) Set(key string, val string) {',
        '    c.mu.Lock()',
        '    defer c.mu.Unlock()',
        '    c.data[key] = val',
        '}',
      ].join('\n');

      const rawDiff = [
        '@@ -3,3 +3,5 @@ func (c *Store) Set',
        ' func (c *Store) Set(key string, val string) {',
        '+    c.mu.Lock()',
        '+    defer c.mu.Unlock()',
        '     c.data[key] = val',
      ].join('\n');

      const sliced = sliceEnclosingScope({
        filePath: 'internal/cache/store.go',
        language: 'go',
        fileContent,
        rawDiff,
      });

      expect(sliced.symbolName).toBe('Set');
      expect(sliced.startLine).toBe(3);
      expect(sliced.lines.length).toBe(5);
      expect(sliced.highlightedLines).toEqual([4, 5]);
    });
  });
});
