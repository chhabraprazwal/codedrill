export interface HighlightToken {
  text: string;
  className: string;
}

const KEYWORDS = new Set([
  'async', 'await', 'const', 'let', 'var', 'function', 'return', 'if', 'else',
  'for', 'while', 'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally',
  'throw', 'new', 'class', 'extends', 'import', 'export', 'from', 'default', 'type',
  'interface', 'enum', 'true', 'false', 'null', 'undefined', 'void', 'typeof', 'in',
  'of', 'def', 'None', 'True', 'False', 'elif', 'except', 'with', 'as', 'pass',
  'lambda', 'yield', 'func', 'package', 'struct', 'go', 'defer', 'chan', 'select',
  'range', 'nil', 'err', 'SELECT', 'FROM', 'WHERE', 'INSERT', 'UPDATE', 'DELETE',
  'AND', 'OR', 'NOT', 'JOIN', 'ON', 'LIMIT', 'ORDER', 'BY',
]);

const TOKEN_REGEX =
  /(\/\/.*$|#.*$|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/gm;

export function tokenizeLine(line: string): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let lastIndex = 0;
  TOKEN_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TOKEN_REGEX.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({
        text: line.slice(lastIndex, match.index),
        className: 'text-slate-300',
      });
    }

    const raw = match[0];
    let className = 'text-slate-200';
    if (raw.startsWith('//') || raw.startsWith('#')) {
      className = 'text-slate-500 italic';
    } else if (raw.startsWith("'") || raw.startsWith('"') || raw.startsWith('`')) {
      className = 'text-emerald-300';
    } else if (/^\d/.test(raw)) {
      className = 'text-amber-300';
    } else if (KEYWORDS.has(raw)) {
      className = 'text-indigo-300 font-medium';
    } else if (/^[A-Z]/.test(raw)) {
      className = 'text-sky-300';
    }

    tokens.push({ text: raw, className });
    lastIndex = match.index + raw.length;
  }

  if (lastIndex < line.length) {
    tokens.push({
      text: line.slice(lastIndex),
      className: 'text-slate-300',
    });
  }

  return tokens.length > 0 ? tokens : [{ text: ' ', className: 'text-slate-300' }];
}
