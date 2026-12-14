import type { HarvestedHunk } from '@codedrill/diff-harvester';
import type { DrillType } from '@codedrill/shared';

export interface LlmGenerateOptions {
  preferredType?: DrillType;
  geminiApiKey?: string;
  geminiModel?: string;
  ollamaUrl?: string;
  ollamaModel?: string;
  timeoutMs?: number;
}

function buildDrillPrompt(hunk: HarvestedHunk, preferredType?: DrillType): string {
  const numberedSnippet = hunk.lines
    .map((line, i) => `${hunk.startLine + i}: ${line}`)
    .join('\n');

  return [
    'You are CodeDrill, generating a single concise, diff-grounded interactive micro-drill JSON object.',
    'STRICT RULES:',
    '- Return ONLY valid JSON matching the MicroDrill schema (no markdown fences).',
    `- "workspacePath" MUST be ${JSON.stringify(hunk.workspacePath)}`,
    `- "filePath" MUST be ${JSON.stringify(hunk.filePath)}`,
    `- "commitOrTurnRef" MUST be ${JSON.stringify(hunk.commitOrTurnRef)}`,
    `- "riskScore" MUST be ${hunk.riskScore}`,
    `- "codeSnippet.startLine" MUST be ${hunk.startLine}`,
    `- "codeSnippet.lines" MUST be the exact array of ${hunk.lines.length} snippet lines provided below.`,
    `- Every line number in highlightedLines, selectableLines, and numeric correctLine MUST be in [${hunk.startLine}, ${hunk.startLine + hunk.lines.length - 1}].`,
    '- "explanation" MUST be <= 50 words.',
    '- No duplicate option IDs or labels.',
    preferredType
      ? `- "type" MUST be "${preferredType}".`
      : '- Prefer rich non-MCQ interactive types: execution_order, invariant_hunter, diff_intent_match, edge_case_toggle, blast_radius_picker (use execution_tracer sparingly).',
    '- For invariant_hunter: set "allowNoDefectOption": true, and if the code is clean set "correctLine": "NO_DEFECT".',
    '- For execution_order: include "prompt", "steps" (3-6 objects { "id", "label", "codeRef"? } in shuffled display order), and "correctOrder" (exact permutation of step IDs in runtime execution order).',
    '',
    `Language: ${hunk.language}`,
    `Symbol: ${hunk.symbolName ?? 'unknown'}`,
    `Risk factors: ${hunk.riskFactors.map((f) => `${f.category}(+${f.points}): ${f.reason}`).join('; ')}`,
    '',
    'Numbered code snippet:',
    numberedSnippet,
    '',
    'Redacted diff:',
    hunk.rawDiff.slice(0, 1500),
  ].join('\n');
}

function parseJsonLoose(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const jsonStr = fenced ? (fenced[1] ?? trimmed) : trimmed;
  return JSON.parse(jsonStr);
}

export async function generateWithGemini(
  hunk: HarvestedHunk,
  options: LlmGenerateOptions,
): Promise<unknown | null> {
  const apiKey = options.geminiApiKey ?? process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const model = options.geminiModel ?? 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const prompt = buildDrillPrompt(hunk, options.preferredType);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.2,
        },
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 3200),
    });

    if (!res.ok) return null;
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) return null;
    return parseJsonLoose(text);
  } catch {
    return null;
  }
}

export async function generateWithOllama(
  hunk: HarvestedHunk,
  options: LlmGenerateOptions,
): Promise<unknown | null> {
  const baseUrl = options.ollamaUrl ?? process.env.OLLAMA_URL;
  if (!baseUrl) return null;

  const model = options.ollamaModel ?? process.env.OLLAMA_MODEL ?? 'qwen2.5-coder:7b';
  const url = `${baseUrl.replace(/\/$/, '')}/api/generate`;
  const prompt = buildDrillPrompt(hunk, options.preferredType);

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        prompt,
        format: 'json',
        stream: false,
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 3200),
    });

    if (!res.ok) return null;
    const data = (await res.json()) as { response?: string };
    if (!data.response) return null;
    return parseJsonLoose(data.response);
  } catch {
    return null;
  }
}
