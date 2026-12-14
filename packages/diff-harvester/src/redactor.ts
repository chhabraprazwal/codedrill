import path from 'node:path';

export const REDACTED_PLACEHOLDER = '[REDACTED_SECRET]';

export interface RedactResult {
  text: string;
  redactedCount: number;
  categories: string[];
}

/**
 * Detect files that must NEVER be harvested (e.g., .env files, private key files).
 */
export function isSensitiveFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  const base = path.posix.basename(normalized);

  if (base === '.env' || base.startsWith('.env.')) {
    return true;
  }
  if (
    base.endsWith('.pem') ||
    base.endsWith('.key') ||
    base.endsWith('.p12') ||
    base.endsWith('.pfx') ||
    base === 'id_rsa' ||
    base === 'id_ed25519' ||
    base === 'id_ecdsa'
  ) {
    return true;
  }
  return false;
}

function shannonEntropy(str: string): number {
  if (str.length === 0) return 0;
  const freq = new Map<string, number>();
  for (const ch of str) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / str.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function isLikelySecretValue(val: string): boolean {
  if (val.includes(REDACTED_PLACEHOLDER)) return false;
  if (val.length < 16) return false;
  // Ignore obvious URLs/paths or placeholder strings
  if (/^(https?:\/\/|\/[a-z0-9/_-]+|your[_-]|example|placeholder|changeme)/i.test(val)) {
    return false;
  }
  const entropy = shannonEntropy(val);
  const hasDigits = /\d/.test(val);
  const hasUpper = /[A-Z]/.test(val);
  const hasLower = /[a-z]/.test(val);
  const charClasses = [hasDigits, hasUpper, hasLower].filter(Boolean).length;
  return entropy >= 3.3 || (charClasses >= 3 && val.length >= 20);
}

interface SecretPattern {
  category: string;
  regex: RegExp;
  replace: (match: string, ...args: string[]) => string;
}

const SECRET_PATTERNS: SecretPattern[] = [
  {
    category: 'private_key',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replace: () => REDACTED_PLACEHOLDER,
  },
  {
    category: 'jwt',
    regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
    replace: () => REDACTED_PLACEHOLDER,
  },
  {
    category: 'canary_token',
    regex: /\bTRW_[A-Za-z0-9_-]{8,}\b/g,
    replace: () => REDACTED_PLACEHOLDER,
  },
  {
    category: 'api_key',
    regex: /\b(?:sk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{16,}|sk_(?:live|test)_[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[0-9A-Za-z-]{10,})\b/g,
    replace: () => REDACTED_PLACEHOLDER,
  },
  {
    category: 'bearer_token',
    regex: /(\bBearer\s+)([A-Za-z0-9._~+/=-]{16,})/gi,
    replace: (_match, prefix) => `${prefix}${REDACTED_PLACEHOLDER}`,
  },
  {
    category: 'connection_string',
    regex: /(\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqps?|mssql):\/\/[^:\s/'"]+:)(?!\[REDACTED_SECRET\])([^@\s'"]+)(@)/gi,
    replace: (_match, prefix, _pwd, at) => `${prefix}${REDACTED_PLACEHOLDER}${at}`,
  },
  {
    category: 'high_entropy_assignment',
    regex: /(\b(?:[A-Za-z0-9_]*(?:secret|api[_-]?key|access[_-]?key|auth[_-]?token|token|password|passwd|pwd|private[_-]?key|client[_-]?secret)[A-Za-z0-9_]*)\s*[:=]\s*)(['"`])([^'"`\r\n]{16,})\2/gi,
    replace: (match, prefix, quote, value) => {
      if (!isLikelySecretValue(value)) return match;
      return `${prefix}${quote}${REDACTED_PLACEHOLDER}${quote}`;
    },
  },
  {
    category: 'high_entropy_env_assignment',
    regex: /(\b[A-Z0-9_]*(?:SECRET|API_KEY|ACCESS_KEY|TOKEN|PASSWORD|PRIVATE_KEY)[A-Z0-9_]*=)([^\s'"`\r\n]{16,})/g,
    replace: (match, prefix, value) => {
      if (!isLikelySecretValue(value)) return match;
      return `${prefix}${REDACTED_PLACEHOLDER}`;
    },
  },
];

/**
 * Mandatory secret redactor: scrubs private keys, API keys, JWTs, bearer tokens,
 * connection strings with passwords, and high-entropy secret assignments.
 */
export function redactSecrets(input: string): RedactResult {
  if (!input) {
    return { text: input, redactedCount: 0, categories: [] };
  }

  let text = input;
  let redactedCount = 0;
  const categories = new Set<string>();

  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern.regex, (match, ...args) => {
      const replacement = pattern.replace(match, ...args);
      if (replacement !== match) {
        redactedCount += 1;
        categories.add(pattern.category);
      }
      return replacement;
    });
  }

  return {
    text,
    redactedCount,
    categories: Array.from(categories),
  };
}

/**
 * Redacts secrets across an array of source lines while strictly preserving
 * the line count (so absolute line numbers never shift, even for multi-line
 * private key blocks).
 */
export function redactLinesPreserveCount(lines: string[]): {
  lines: string[];
  redactedCount: number;
  categories: string[];
} {
  if (lines.length === 0) {
    return { lines: [], redactedCount: 0, categories: [] };
  }

  let redactedCount = 0;
  const categories = new Set<string>();

  // Step 1: Handle multi-line private key blocks while preserving exact line count
  const joined = lines.join('\n');
  const multiLineKeyRe =
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
  const afterMultiline = joined.replace(multiLineKeyRe, (match) => {
    redactedCount += 1;
    categories.add('private_key');
    const lineCount = match.split('\n').length;
    return Array.from({ length: lineCount }, () => REDACTED_PLACEHOLDER).join('\n');
  });

  // Step 2: Redact remaining single-line secrets on each line
  const resultLines = afterMultiline.split('\n').map((line) => {
    const r = redactSecrets(line);
    redactedCount += r.redactedCount;
    for (const c of r.categories) categories.add(c);
    return r.text;
  });

  return {
    lines: resultLines,
    redactedCount,
    categories: Array.from(categories),
  };
}
