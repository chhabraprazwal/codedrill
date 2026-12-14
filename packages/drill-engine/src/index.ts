import type { HarvestedHunk } from '@codedrill/diff-harvester';
import type { DrillType, MicroDrill } from '@codedrill/shared';
import { generateWithGemini, generateWithOllama } from './llm.js';
import { synthesizeOfflineDrill, resetInvariantCounter } from './synthesizer.js';
import { verifyDrill } from './verifier.js';

export { computeNextSm2State, type Sm2State } from './sm2.js';
export {
  verifyDrill,
  MAX_EXPLANATION_WORDS,
  type VerifyDrillContext,
  type VerificationResult,
} from './verifier.js';
export {
  synthesizeOfflineDrill,
  selectArchetype,
  resetInvariantCounter,
  type SynthesizeOptions,
} from './synthesizer.js';
export { generateWithGemini, generateWithOllama, type LlmGenerateOptions } from './llm.js';

export interface GenerateDrillOptions {
  preferredType?: DrillType;
  geminiApiKey?: string;
  geminiModel?: string;
  ollamaUrl?: string;
  ollamaModel?: string;
  disableRemoteLlm?: boolean;
  timeoutMs?: number;
  checkDiskFile?: boolean;
  invariantSequenceIndex?: number;
}

/**
 * Generates a verified MicroDrill from a HarvestedHunk.
 * - Returns null if the hunk was skipped (lockfile, formatting-only, .env, etc.).
 * - Tries Gemini Flash (if GEMINI_API_KEY set) -> Ollama (if OLLAMA_URL set) -> deterministic offline synthesizer.
 * - Every candidate MUST pass the deterministic `verifyDrill` gate; invalid LLM outputs are discarded and fall back.
 */
export async function generateDrill(
  hunk: HarvestedHunk,
  options?: GenerateDrillOptions,
): Promise<MicroDrill | null> {
  if (hunk.skipped || hunk.lines.length === 0) {
    return null;
  }

  const verifyCtx = {
    workspacePath: hunk.workspacePath,
    hunk,
    checkDiskFile: options?.checkDiskFile ?? false,
  };

  if (!options?.disableRemoteLlm) {
    const geminiCandidate = await generateWithGemini(hunk, {
      preferredType: options?.preferredType,
      geminiApiKey: options?.geminiApiKey,
      geminiModel: options?.geminiModel,
      timeoutMs: options?.timeoutMs,
    });
    if (geminiCandidate) {
      const check = verifyDrill(geminiCandidate, verifyCtx);
      if (check.valid && check.drill) {
        return check.drill;
      }
    }

    const ollamaCandidate = await generateWithOllama(hunk, {
      preferredType: options?.preferredType,
      ollamaUrl: options?.ollamaUrl,
      ollamaModel: options?.ollamaModel,
      timeoutMs: options?.timeoutMs,
    });
    if (ollamaCandidate) {
      const check = verifyDrill(ollamaCandidate, verifyCtx);
      if (check.valid && check.drill) {
        return check.drill;
      }
    }
  }

  // Deterministic diff-grounded offline synthesizer fallback
  const offline = synthesizeOfflineDrill(hunk, {
    preferredType: options?.preferredType,
    invariantSequenceIndex: options?.invariantSequenceIndex,
  });
  const verified = verifyDrill(offline, verifyCtx);
  if (verified.valid && verified.drill) {
    return verified.drill;
  }

  return null;
}
