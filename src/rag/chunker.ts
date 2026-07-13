/**
 * Document chunker — recursive character splitting with overlap.
 * Splits markdown documents into semantically meaningful chunks.
 */
import { ChunkerOptions } from '../types';

export interface ChunkResult {
  id: string;
  chunkIndex: number;
  content: string;
  tokenEstimate: number;
}

const DEFAULT_CHUNK_SIZE = 500;
const DEFAULT_OVERLAP = 50;
const DEFAULT_SEPARATOR = '\n\n';

/**
 * Rough token count estimate (1 token ≈ 4 chars for English, ~1.5 chars for Chinese).
 */
function estimateTokens(text: string): number {
  // Chinese characters count as ~1 token each, English words ~0.25 tokens per char
  let chineseCount = 0;
  let otherCount = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= 0x4e00 && code <= 0x9fff) {
      chineseCount++;
    } else {
      otherCount++;
    }
  }
  return Math.ceil(chineseCount + otherCount / 4);
}

/**
 * Split text by a separator, keeping only non-empty segments.
 */
function splitBySeparator(text: string, separator: string): string[] {
  return text.split(separator).filter(s => s.trim().length > 0);
}

/**
 * Split text hierarchically: by headings first, then paragraphs, then sentences.
 */
function hierarchicalSplit(text: string): string[] {
  const segments: string[] = [];

  // Split by markdown headings (## or ###)
  const headingRegex = /^(#{2,4})\s+.+$/gm;
  const parts = text.split(headingRegex);

  // Re-attach headings to their content
  let currentHeading = '';
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (/^(#{2,4})$/.test(part)) {
      currentHeading = part + ' ' + (parts[i + 1] || '');
      i++; // skip next (heading text)
    } else {
      if (currentHeading && part.trim()) {
        segments.push(currentHeading + '\n\n' + part.trim());
      } else if (part.trim()) {
        segments.push(part.trim());
      }
      currentHeading = '';
    }
  }

  return segments.length > 0 ? segments : [text];
}

/**
 * Chunk a document into smaller pieces for embedding.
 */
export function chunkDocument(content: string, options?: ChunkerOptions): ChunkResult[] {
  const chunkSize = options?.chunkSize ?? DEFAULT_CHUNK_SIZE;
  const overlap = options?.overlap ?? DEFAULT_OVERLAP;
  const separator = options?.separator ?? DEFAULT_SEPARATOR;

  const chunks: ChunkResult[] = [];

  // Hierarchical split first
  const segments = hierarchicalSplit(content);

  for (const segment of segments) {
    const segmentTokens = estimateTokens(segment);

    if (segmentTokens <= chunkSize) {
      // Segment fits in one chunk
      chunks.push({
        id: '',
        chunkIndex: chunks.length,
        content: segment.trim(),
        tokenEstimate: segmentTokens,
      });
    } else {
      // Need to further split this segment
      const subChunks = splitLargeSegment(segment, chunkSize, overlap, separator);
      chunks.push(...subChunks);
    }
  }

  // Assign IDs
  for (let i = 0; i < chunks.length; i++) {
    chunks[i].id = `chunk_${Date.now()}_${i}`;
    chunks[i].chunkIndex = i;
  }

  return chunks;
}

/**
 * Split a segment that exceeds chunk size.
 */
function splitLargeSegment(text: string, chunkSize: number, overlap: number, separator: string): ChunkResult[] {
  const chunks: ChunkResult[] = [];

  // Try splitting by paragraph first
  const paragraphs = splitBySeparator(text, separator);
  let currentChunk = '';
  let currentTokens = 0;

  for (const para of paragraphs) {
    const paraTokens = estimateTokens(para);

    if (currentTokens + paraTokens > chunkSize && currentChunk) {
      // Save current chunk
      chunks.push({
        id: '',
        chunkIndex: chunks.length,
        content: currentChunk.trim(),
        tokenEstimate: currentTokens,
      });

      // Start new chunk with overlap
      if (overlap > 0) {
        const overlapText = getOverlapText(currentChunk, overlap);
        currentChunk = overlapText + '\n\n' + para;
        currentTokens = estimateTokens(currentChunk);
      } else {
        currentChunk = para;
        currentTokens = paraTokens;
      }
    } else {
      currentChunk = currentChunk ? currentChunk + '\n\n' + para : para;
      currentTokens += paraTokens + 1; // +1 for separator
    }
  }

  // Save last chunk
  if (currentChunk.trim()) {
    chunks.push({
      id: '',
      chunkIndex: chunks.length,
      content: currentChunk.trim(),
      tokenEstimate: currentTokens,
    });
  }

  // If still too large, split by sentences
  if (chunks.length === 1 && chunks[0].tokenEstimate > chunkSize) {
    return splitBySentences(chunks[0].content, chunkSize, overlap);
  }

  return chunks;
}

/**
 * Get the last N tokens worth of text for overlap.
 */
function getOverlapText(text: string, overlapTokens: number): string {
  // Rough: take last overlapTokens * 4 characters
  const charCount = overlapTokens * 4;
  if (text.length <= charCount) return text;
  // Try to break at a sentence boundary
  const candidate = text.slice(-charCount);
  const lastPeriod = candidate.lastIndexOf('.');
  const lastNewline = candidate.lastIndexOf('\n');
  const breakPoint = Math.max(lastPeriod, lastNewline);
  if (breakPoint > charCount * 0.5) {
    return candidate.slice(breakPoint + 1);
  }
  return candidate;
}

/**
 * Split text by sentences as a fallback.
 */
function splitBySentences(text: string, chunkSize: number, overlap: number): ChunkResult[] {
  const chunks: ChunkResult[] = [];
  // Split by common sentence endings
  const sentences = text.split(/(?<=[。！？.!?])\s*/).filter(s => s.trim());

  let currentChunk = '';
  let currentTokens = 0;

  for (const sentence of sentences) {
    const sentenceTokens = estimateTokens(sentence);

    if (currentTokens + sentenceTokens > chunkSize && currentChunk) {
      chunks.push({
        id: '',
        chunkIndex: chunks.length,
        content: currentChunk.trim(),
        tokenEstimate: currentTokens,
      });

      if (overlap > 0) {
        const overlapText = getOverlapText(currentChunk, overlap);
        currentChunk = overlapText + ' ' + sentence;
        currentTokens = estimateTokens(currentChunk);
      } else {
        currentChunk = sentence;
        currentTokens = sentenceTokens;
      }
    } else {
      currentChunk = currentChunk ? currentChunk + ' ' + sentence : sentence;
      currentTokens += sentenceTokens + 1;
    }
  }

  if (currentChunk.trim()) {
    chunks.push({
      id: '',
      chunkIndex: chunks.length,
      content: currentChunk.trim(),
      tokenEstimate: currentTokens,
    });
  }

  return chunks;
}

/**
 * Estimate total chunks for a given content.
 */
export function estimateChunkCount(content: string, options?: ChunkerOptions): number {
  const chunks = chunkDocument(content, options);
  return chunks.length;
}
