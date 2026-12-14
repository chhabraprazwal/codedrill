export interface DiffFixture {
  id: string;
  title: string;
  filePath: string;
  language: 'typescript' | 'python' | 'go' | 'json' | 'env';
  category:
    | 'async_concurrency'
    | 'sql_auth'
    | 'error_handling'
    | 'signature_change'
    | 'clean_code'
    | 'skip_lockfile'
    | 'skip_formatting'
    | 'secret_redaction'
    | 'skip_env';
  /** Whether this fixture is part of the 10 real code diffs expected to produce drills */
  expectDrill: boolean;
  /** Whether the harvester should skip this diff entirely */
  expectSkip: boolean;
  /** Secret substrings that MUST NOT appear anywhere in harvested snippet or generated drill */
  forbiddenSecrets?: string[];
  rawDiff: string;
}

/**
 * 10 real multi-language code diffs (TS, Python, Go) for Phase 2 Gate verification,
 * plus skip fixtures (lockfile, formatting-only, .env) and secret redaction fixtures.
 */
export const REAL_CODE_DIFF_FIXTURES: DiffFixture[] = [
  {
    id: 'ts-async-retry-queue',
    title: 'TypeScript async retry queue with Promise.allSettled',
    filePath: 'src/payments/retryQueue.ts',
    language: 'typescript',
    category: 'async_concurrency',
    expectDrill: true,
    expectSkip: false,
    rawDiff: `diff --git a/src/payments/retryQueue.ts b/src/payments/retryQueue.ts
index 1122334..5566778 100644
--- a/src/payments/retryQueue.ts
+++ b/src/payments/retryQueue.ts
@@ -10,12 +10,16 @@ export interface PaymentJob {
 export async function flushRetryQueue(jobs: PaymentJob[]): Promise<number> {
   let succeeded = 0;
-  for (const job of jobs) {
-    await chargeCustomer(job.id, job.amountCents);
-    succeeded += 1;
-  }
+  const results = await Promise.allSettled(
+    jobs.map(async (job) => {
+      if (job.attempts >= 3) {
+        throw new Error('Max retries exceeded');
+      }
+      await chargeCustomer(job.id, job.amountCents);
+      succeeded += 1;
+    }),
+  );
+  const failed = results.filter((r) => r.status === 'rejected');
+  if (failed.length > 0) {
+    console.warn('Failed jobs:', failed.length);
+  }
   return succeeded;
 }`,
  },

  {
    id: 'ts-sql-auth-middleware',
    title: 'TypeScript JWT auth middleware + SQL tenant check',
    filePath: 'src/auth/tenantMiddleware.ts',
    language: 'typescript',
    category: 'sql_auth',
    expectDrill: true,
    expectSkip: false,
    rawDiff: `diff --git a/src/auth/tenantMiddleware.ts b/src/auth/tenantMiddleware.ts
index 2233445..6677889 100644
--- a/src/auth/tenantMiddleware.ts
+++ b/src/auth/tenantMiddleware.ts
@@ -18,11 +18,15 @@ export async function requireTenantAccess(
   req: AuthRequest,
   db: SqlClient,
 ): Promise<boolean> {
   const token = req.headers.authorization?.replace('Bearer ', '');
-  if (!token) return false;
-  const claims = verifyJwt(token);
+  if (!token) {
+    throw new UnauthorizedError('Missing bearer token');
+  }
+  const claims = await verifyJwt(token);
+  if (claims.role === 'admin') {
+    return true;
+  }
   const row = await db.query(
     'SELECT id FROM memberships WHERE user_id = $1 AND tenant_id = $2',
     [claims.sub, req.params.tenantId],
   );
   return row.rows.length > 0;
 }`,
  },

  {
    id: 'ts-error-handling-cache',
    title: 'TypeScript cache read with try/catch fallback',
    filePath: 'src/cache/sessionCache.ts',
    language: 'typescript',
    category: 'error_handling',
    expectDrill: true,
    expectSkip: false,
    rawDiff: `diff --git a/src/cache/sessionCache.ts b/src/cache/sessionCache.ts
index 3344556..7788990 100644
--- a/src/cache/sessionCache.ts
+++ b/src/cache/sessionCache.ts
@@ -24,9 +24,15 @@ export async function getCachedSession(
   redis: RedisClient,
   sessionId: string,
 ): Promise<SessionRecord | null> {
-  const raw = await redis.get(\`sess:\${sessionId}\`);
-  return raw ? JSON.parse(raw) : null;
+  try {
+    const raw = await redis.get(\`sess:\${sessionId}\`);
+    if (!raw) return null;
+    const parsed = JSON.parse(raw) as SessionRecord;
+    return parsed.expiresAt > Date.now() ? parsed : null;
+  } catch (err) {
+    logger.error('Corrupt or unreachable session cache', { sessionId, err });
+    return null;
+  }
 }`,
  },

  {
    id: 'ts-signature-change-pricing',
    title: 'TypeScript exported signature change with currency parameter',
    filePath: 'src/billing/calculateTotal.ts',
    language: 'typescript',
    category: 'signature_change',
    expectDrill: true,
    expectSkip: false,
    rawDiff: `diff --git a/src/billing/calculateTotal.ts b/src/billing/calculateTotal.ts
index 4455667..8899001 100644
--- a/src/billing/calculateTotal.ts
+++ b/src/billing/calculateTotal.ts
@@ -5,10 +5,14 @@ export interface LineItem {
   quantity: number;
 }
 
-export function calculateOrderTotal(items: LineItem[], taxRate: number): number {
+export function calculateOrderTotal(
+  items: LineItem[],
+  taxRate: number,
+  discountCents = 0,
+): number {
   const subtotal = items.reduce((sum, item) => sum + item.unitCents * item.quantity, 0);
-  return Math.round(subtotal * (1 + taxRate));
+  const discounted = Math.max(0, subtotal - discountCents);
+  return Math.round(discounted * (1 + taxRate));
 }`,
  },

  {
    id: 'py-asyncio-rate-limiter',
    title: 'Python asyncio token bucket with Lock',
    filePath: 'services/rate_limiter.py',
    language: 'python',
    category: 'async_concurrency',
    expectDrill: true,
    expectSkip: false,
    rawDiff: `diff --git a/services/rate_limiter.py b/services/rate_limiter.py
index 5566778..9900112 100644
--- a/services/rate_limiter.py
+++ b/services/rate_limiter.py
@@ -12,11 +12,15 @@ class AsyncTokenBucket:
     async def acquire(self, tokens: int = 1) -> bool:
-        self._refill()
-        if self.available >= tokens:
-            self.available -= tokens
-            return True
-        return False
+        async with self._lock:
+            self._refill()
+            if tokens <= 0:
+                raise ValueError("tokens must be positive")
+            if self.available >= tokens:
+                self.available -= tokens
+                return True
+            return False`,
  },

  {
    id: 'py-sql-transaction-ledger',
    title: 'Python SQL balance transfer with exception rollback',
    filePath: 'services/ledger.py',
    language: 'python',
    category: 'sql_auth',
    expectDrill: true,
    expectSkip: false,
    rawDiff: `diff --git a/services/ledger.py b/services/ledger.py
index 6677889..0011223 100644
--- a/services/ledger.py
+++ b/services/ledger.py
@@ -30,10 +30,16 @@ def transfer_funds(conn, from_id: str, to_id: str, amount: int) -> None:
     if amount <= 0:
         raise ValueError("Transfer amount must be positive")
-    conn.execute("UPDATE accounts SET balance = balance - ? WHERE id = ?", (amount, from_id))
-    conn.execute("UPDATE accounts SET balance = balance + ? WHERE id = ?", (amount, to_id))
-    conn.commit()
+    try:
+        cur = conn.execute(
+            "UPDATE accounts SET balance = balance - ? WHERE id = ? AND balance >= ?",
+            (amount, from_id, amount),
+        )
+        if cur.rowcount != 1:
+            raise InsufficientFundsError(from_id)
+        conn.execute("UPDATE accounts SET balance = balance + ? WHERE id = ?", (amount, to_id))
+        conn.commit()
+    except Exception:
+        conn.rollback()
+        raise`,
  },

  {
    id: 'go-concurrency-worker-pool',
    title: 'Go goroutine worker pool with WaitGroup and mutex',
    filePath: 'pkg/worker/pool.go',
    language: 'go',
    category: 'async_concurrency',
    expectDrill: true,
    expectSkip: false,
    rawDiff: `diff --git a/pkg/worker/pool.go b/pkg/worker/pool.go
index 7788990..1122334 100644
--- a/pkg/worker/pool.go
+++ b/pkg/worker/pool.go
@@ -20,10 +20,16 @@ func (p *Pool) Dispatch(ctx context.Context, jobs []Job) []error {
 	var errs []error
 	var mu sync.Mutex
 	var wg sync.WaitGroup
 	for _, job := range jobs {
 		wg.Add(1)
-		go func() {
+		go func(j Job) {
 			defer wg.Done()
-			if err := p.run(ctx, job); err != nil {
+			if ctx.Err() != nil {
+				return
+			}
+			if err := p.run(ctx, j); err != nil {
 				mu.Lock()
 				errs = append(errs, err)
 				mu.Unlock()
 			}
-		}()
+		}(job)
 	}
 	wg.Wait()
 	return errs
 }`,
  },

  {
    id: 'go-http-auth-handler',
    title: 'Go HTTP handler with auth permission check and error handling',
    filePath: 'pkg/api/delete_project.go',
    language: 'go',
    category: 'error_handling',
    expectDrill: true,
    expectSkip: false,
    rawDiff: `diff --git a/pkg/api/delete_project.go b/pkg/api/delete_project.go
index 8899001..2233445 100644
--- a/pkg/api/delete_project.go
+++ b/pkg/api/delete_project.go
@@ -15,10 +15,16 @@ func (h *Handler) DeleteProject(w http.ResponseWriter, r *http.Request) {
 	user, ok := auth.UserFromContext(r.Context())
 	if !ok {
 		http.Error(w, "unauthorized", http.StatusUnauthorized)
 		return
 	}
+	projectID := r.PathValue("id")
+	if !user.CanManage(projectID) {
+		http.Error(w, "forbidden", http.StatusForbidden)
+		return
+	}
-	_ = h.store.Delete(r.Context(), r.PathValue("id"))
+	if err := h.store.Delete(r.Context(), projectID); err != nil {
+		http.Error(w, "delete failed", http.StatusInternalServerError)
+		return
+	}
 	w.WriteHeader(http.StatusNoContent)
 }`,
  },

  {
    id: 'ts-clean-pagination-helper',
    title: 'TypeScript clean pagination bounds helper (NO_DEFECT candidate)',
    filePath: 'src/utils/pagination.ts',
    language: 'typescript',
    category: 'clean_code',
    expectDrill: true,
    expectSkip: false,
    rawDiff: `diff --git a/src/utils/pagination.ts b/src/utils/pagination.ts
index 9900112..3344556 100644
--- a/src/utils/pagination.ts
+++ b/src/utils/pagination.ts
@@ -1,9 +1,12 @@
 export interface PageWindow {
   offset: number;
   limit: number;
 }
 
 export function computePageWindow(page: number, pageSize: number): PageWindow {
-  const safePage = Math.max(1, Math.floor(page));
-  const safeSize = Math.min(100, Math.max(1, Math.floor(pageSize)));
+  const safePage = Number.isFinite(page) ? Math.max(1, Math.floor(page)) : 1;
+  const safeSize = Number.isFinite(pageSize)
+    ? Math.min(100, Math.max(1, Math.floor(pageSize)))
+    : 20;
   return { offset: (safePage - 1) * safeSize, limit: safeSize };
 }`,
  },

  {
    id: 'py-clean-slugify',
    title: 'Python clean slugify helper (NO_DEFECT candidate)',
    filePath: 'services/slugify.py',
    language: 'python',
    category: 'clean_code',
    expectDrill: true,
    expectSkip: false,
    rawDiff: `diff --git a/services/slugify.py b/services/slugify.py
index 0011223..4455667 100644
--- a/services/slugify.py
+++ b/services/slugify.py
@@ -1,8 +1,10 @@
 import re
 
-def to_slug(text: str) -> str:
+def to_slug(text: str, max_len: int = 64) -> str:
     cleaned = re.sub(r"[^a-zA-Z0-9]+", "-", text.strip().lower())
-    return cleaned.strip("-")
+    trimmed = cleaned.strip("-")
+    if max_len > 0:
+        return trimmed[:max_len].rstrip("-")
+    return trimmed`,
  },
];

export const SKIP_AND_REDACTION_FIXTURES: DiffFixture[] = [
  {
    id: 'skip-package-lock',
    title: 'Lockfile update (must be skipped)',
    filePath: 'package-lock.json',
    language: 'json',
    category: 'skip_lockfile',
    expectDrill: false,
    expectSkip: true,
    rawDiff: `diff --git a/package-lock.json b/package-lock.json
index aaaaaaa..bbbbbbb 100644
--- a/package-lock.json
+++ b/package-lock.json
@@ -120,7 +120,7 @@
     "node_modules/zod": {
-      "version": "3.24.1",
+      "version": "3.24.2",
       "resolved": "https://registry.npmjs.org/zod/-/zod-3.24.2.tgz"
     }`,
  },

  {
    id: 'skip-formatting-only',
    title: 'Whitespace/comment-only diff (must be skipped)',
    filePath: 'src/utils/format.ts',
    language: 'typescript',
    category: 'skip_formatting',
    expectDrill: false,
    expectSkip: true,
    rawDiff: `diff --git a/src/utils/format.ts b/src/utils/format.ts
index ccccccc..ddddddd 100644
--- a/src/utils/format.ts
+++ b/src/utils/format.ts
@@ -1,6 +1,7 @@
+// Format a display label
 export function formatLabel(name: string): string {
-  return name.trim();
+  return   name.trim();
 }`,
  },

  {
    id: 'skip-dotenv',
    title: '.env file with secrets (must be skipped completely)',
    filePath: '.env',
    language: 'env',
    category: 'skip_env',
    expectDrill: false,
    expectSkip: true,
    forbiddenSecrets: [
      'sk-proj-1234567890abcdef1234567890abcdef',
      'ghp_1234567890abcdef1234567890abcdef1234',
    ],
    rawDiff: `diff --git a/.env b/.env
new file mode 100644
--- /dev/null
+++ b/.env
@@ -0,0 +1,2 @@
+OPENAI_API_KEY=sk-proj-1234567890abcdef1234567890abcdef
+GITHUB_TOKEN=ghp_1234567890abcdef1234567890abcdef1234`,
  },

  {
    id: 'ts-embedded-secrets',
    title: 'TypeScript auth config with embedded fake API key, JWT, and private key',
    filePath: 'src/auth/providerConfig.ts',
    language: 'typescript',
    category: 'secret_redaction',
    expectDrill: true,
    expectSkip: false,
    forbiddenSecrets: [
      'sk-live-9876543210abcdef9876543210abcdef',
      'AIzaSyD4FakeKey1234567890abcdefghijk',
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwicm9sZSI6ImFkbWluIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
      'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7',
      'postgres://admin:SuperSecretPass99@db.internal:5432/prod',
    ],
    rawDiff: `diff --git a/src/auth/providerConfig.ts b/src/auth/providerConfig.ts
index eeeeeee..fffffff 100644
--- a/src/auth/providerConfig.ts
+++ b/src/auth/providerConfig.ts
@@ -1,6 +1,18 @@
 export async function createAuthClient() {
-  const endpoint = 'https://api.example.com';
+  const apiKey = 'sk-live-9876543210abcdef9876543210abcdef';
+  const googleKey = 'AIzaSyD4FakeKey1234567890abcdefghijk';
+  const jwtToken = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwicm9sZSI6ImFkbWluIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
+  const dbUrl = 'postgres://admin:SuperSecretPass99@db.internal:5432/prod';
+  const privateKey = \`-----BEGIN RSA PRIVATE KEY-----
+MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7
+-----END RSA PRIVATE KEY-----\`;
+  const res = await fetch('https://api.example.com/auth', {
+    headers: { Authorization: \`Bearer \${jwtToken}\`, 'x-api-key': apiKey },
+  });
+  if (!res.ok) {
+    throw new Error(\`Auth failed (\${res.status}) for \${dbUrl} / \${googleKey}\`);
+  }
+  return { res, privateKey };
 }`,
  },
];

export const ALL_DIFF_FIXTURES: DiffFixture[] = [
  ...REAL_CODE_DIFF_FIXTURES,
  ...SKIP_AND_REDACTION_FIXTURES,
];
