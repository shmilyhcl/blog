/**
 * File Parser — converts uploaded files (PDF, DOCX, TXT) to Markdown.
 * Supports:
 *   - PDF → text via pdf-parse → structured Markdown
 *   - DOCX → Markdown via mammoth
 *   - TXT → plain text → Markdown
 */
import fs from 'fs';
import path from 'path';

/**
 * Parse a file to Markdown based on its extension.
 * @param filePath - Absolute path to the file
 * @returns { title: string; content: string }
 */
export async function parseFile(filePath: string): Promise<{ title: string; content: string }> {
  const ext = path.extname(filePath).toLowerCase();

  switch (ext) {
    case '.pdf':
      return parsePdf(filePath);
    case '.docx':
      return parseDocx(filePath);
    case '.txt':
    case '.md':
      return parseText(filePath);
    default:
      // Try as plain text fallback
      return parseText(filePath);
  }
}

/**
 * Parse PDF to Markdown using pdf-parse.
 */
async function parsePdf(filePath: string): Promise<{ title: string; content: string }> {
  // pdf-parse v2: PDFParse is a class that takes { data: Buffer }
  const { PDFParse } = await import('pdf-parse');

  const dataBuffer = fs.readFileSync(filePath);
  const parser = new PDFParse({ data: dataBuffer });
  const data = await parser.getText();
  const text = typeof data.text === 'string' ? data.text : '';

  const title = extractTitle(text) || path.basename(filePath, '.pdf');
  const content = convertTextToMarkdown(text);

  return { title, content };
}

/**
 * Parse DOCX to Markdown using mammoth.
 * Note: convertToMarkdown exists at runtime but not in @types/mammoth.
 */
async function parseDocx(filePath: string): Promise<{ title: string; content: string }> {
  const mammothModule = await import('mammoth');
  const mammothAny = mammothModule as any;

  // convertToMarkdown is available at runtime but missing from types
  const convertFn = mammothAny.convertToMarkdown;
  if (!convertFn) {
    // Fallback: convert to HTML then to markdown
    const result = await mammothModule.convertToHtml({ path: filePath });
    const { htmlToMarkdown } = await import('./htmlToMd');
    const markdown = htmlToMarkdown(result.value || '');
    const title = extractTitle(markdown) || path.basename(filePath, '.docx');
    return { title, content: markdown.startsWith('#') ? markdown : `# ${title}\n\n${markdown}` };
  }

  const result = await convertFn({ path: filePath });
  const markdown = result.value || '';
  const messages = result.messages || [];

  if (messages.length > 0) {
    console.log('[fileParser] mammoth conversion messages:', messages);
  }

  const title = extractTitle(markdown) || path.basename(filePath, '.docx');
  // Prepend title if not already present
  const content = markdown.startsWith('#')
    ? markdown
    : `# ${title}\n\n${markdown}`;

  return { title, content };
}

/**
 * Parse plain text / Markdown file.
 */
async function parseText(filePath: string): Promise<{ title: string; content: string }> {
  const text = fs.readFileSync(filePath, 'utf-8');
  const ext = path.extname(filePath).toLowerCase();

  if (ext === '.md') {
    // Already Markdown — just extract title
    const title = extractTitle(text) || path.basename(filePath, '.md');
    return { title, content: text };
  }

  // Plain text → convert to Markdown
  const title = extractTitle(text) || path.basename(filePath, '.txt');
  const content = convertTextToMarkdown(text);

  return { title, content };
}

/**
 * Extract a title from markdown content (first heading) or derive from text.
 */
function extractTitle(content: string): string | null {
  const headingMatch = content.match(/^#\s+(.+)$/m);
  if (headingMatch) return headingMatch[1].trim();
  return null;
}

/**
 * Convert plain text to Markdown:
 * - Detect blank-line-separated paragraphs
 * - Preserve indentation as code blocks
 * - Convert URLs to links
 */
function convertTextToMarkdown(text: string): string {
  const lines = text.split('\n');
  const paragraphs: string[] = [];
  let currentParagraph: string[] = [];

  for (const line of lines) {
    if (line.trim() === '') {
      if (currentParagraph.length > 0) {
        paragraphs.push(currentParagraph.join('\n'));
        currentParagraph = [];
      }
    } else {
      currentParagraph.push(line);
    }
  }
  if (currentParagraph.length > 0) {
    paragraphs.push(currentParagraph.join('\n'));
  }

  // Process each paragraph
  const mdParagraphs = paragraphs.map(para => {
    const trimmed = para.trim();

    // Detect code blocks (indented with 4+ spaces or tabs)
    if (/^(\s{4,}|\t)/m.test(trimmed) && trimmed.split('\n').every(l => l.match(/^(\s{4,}|\t)/) || l.trim() === '')) {
      const code = trimmed
        .split('\n')
        .map(l => l.replace(/^(\s{4,}|\t)/, ''))
        .join('\n');
      return '```\n' + code + '\n```';
    }

    // Convert URLs to markdown links
    const withLinks = trimmed.replace(/(https?:\/\/[^\s<>"')]+)/g, '[$1]($1)');

    return withLinks;
  });

  return mdParagraphs.join('\n\n');
}

/**
 * Supported file extensions.
 */
export const SUPPORTED_EXTENSIONS = ['.pdf', '.docx', '.txt', '.md'];

/**
 * Check if a file extension is supported.
 */
export function isSupportedFile(filePath: string): boolean {
  return SUPPORTED_EXTENSIONS.includes(path.extname(filePath).toLowerCase());
}

/**
 * Extract metadata from file content for better cataloging.
 */
export function extractMetadata(content: string): {
  headings: string[];
  wordCount: number;
  hasCodeBlocks: boolean;
  hasTables: boolean;
} {
  const headings = (content.match(/^#{1,6}\s+.+$/gm) || []).map(h => h.replace(/^#+\s+/, ''));
  const wordCount = content.length;
  const hasCodeBlocks = content.includes('```');
  const hasTables = /^\|[\s\S]+\|$/m.test(content);

  return { headings, wordCount, hasCodeBlocks, hasTables };
}
