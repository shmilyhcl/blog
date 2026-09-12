import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import { parseFile, isSupportedFile, extractMetadata, SUPPORTED_EXTENSIONS } from '../knowledge/fileParser';

// Mock the modules (pdf-parse v2 API: new PDFParse({ data }).getText())
vi.mock('pdf-parse', () => ({
  PDFParse: class {
    async getText() {
      return {
        text: 'PDF extracted text content\n\nThis is a test PDF document with multiple paragraphs.\n\nIt has some structure and formatting.',
        numpages: 1,
      };
    }
  },
}));

vi.mock('mammoth', () => ({
  convertToMarkdown: vi.fn(() =>
    Promise.resolve({
      value: '# Test DOCX Document\n\nThis is a mammoth converted document.\n\n## Section\n\nSome content here.',
      messages: [],
    })
  ),
}));

const TEST_DIR = path.join(process.cwd(), 'test', 'fixtures');

describe('isSupportedFile', () => {
  it('returns true for supported extensions', () => {
    expect(isSupportedFile('test.pdf')).toBe(true);
    expect(isSupportedFile('test.docx')).toBe(true);
    expect(isSupportedFile('test.txt')).toBe(true);
    expect(isSupportedFile('test.md')).toBe(true);
  });

  it('returns false for unsupported extensions', () => {
    expect(isSupportedFile('test.exe')).toBe(false);
    expect(isSupportedFile('test.png')).toBe(false);
    expect(isSupportedFile('test')).toBe(false);
  });

  it('is case-insensitive', () => {
    expect(isSupportedFile('TEST.PDF')).toBe(true);
    expect(isSupportedFile('test.Pdf')).toBe(true);
  });
});

describe('SUPPORTED_EXTENSIONS', () => {
  it('includes expected extensions', () => {
    expect(SUPPORTED_EXTENSIONS).toContain('.pdf');
    expect(SUPPORTED_EXTENSIONS).toContain('.docx');
    expect(SUPPORTED_EXTENSIONS).toContain('.txt');
    expect(SUPPORTED_EXTENSIONS).toContain('.md');
  });
});

describe('extractMetadata', () => {
  it('extracts headings from markdown', () => {
    const content = `# Main Title\n\n## Section 1\n\nSome text\n\n### Subsection\n\nMore text`;
    const meta = extractMetadata(content);
    expect(meta.headings).toEqual(['Main Title', 'Section 1', 'Subsection']);
  });

  it('counts words (characters)', () => {
    const content = 'Hello world';
    const meta = extractMetadata(content);
    expect(meta.wordCount).toBe(11);
  });

  it('detects code blocks', () => {
    const content = 'Some text\n\n```\ncode here\n```';
    const meta = extractMetadata(content);
    expect(meta.hasCodeBlocks).toBe(true);
  });

  it('detects tables', () => {
    const content = '| Header |\n|--------|\n| Cell |';
    const meta = extractMetadata(content);
    expect(meta.hasTables).toBe(true);
  });

  it('returns empty headings when none exist', () => {
    const meta = extractMetadata('Just plain text');
    expect(meta.headings).toEqual([]);
  });
});

describe('parseFile (TXT/MD)', () => {
  beforeEach(() => {
    if (!fs.existsSync(TEST_DIR)) {
      fs.mkdirSync(TEST_DIR, { recursive: true });
    }
  });

  afterEach(() => {
    // Clean up test fixtures
    try {
      fs.rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
  });

  it('parses a plain text file', async () => {
    const filePath = path.join(TEST_DIR, 'test.txt');
    fs.writeFileSync(filePath, 'Line one\nLine two\n\nParagraph two\n\nParagraph three', 'utf-8');
    const result = await parseFile(filePath);
    expect(result.title).toBe('test');
    expect(result.content).toContain('Line one');
    expect(result.content).toContain('Paragraph two');
  });

  it('parses a markdown file and preserves formatting', async () => {
    const filePath = path.join(TEST_DIR, 'test.md');
    const mdContent = `# My Title\n\n## Section\n\nSome **bold** text and *italic* text.\n\n- Item 1\n- Item 2`;
    fs.writeFileSync(filePath, mdContent, 'utf-8');
    const result = await parseFile(filePath);
    expect(result.title).toBe('My Title');
    expect(result.content).toBe(mdContent);
  });

  it('extracts title from first heading in text', async () => {
    const filePath = path.join(TEST_DIR, 'notes.txt');
    fs.writeFileSync(filePath, '# Hello World\n\nSome notes here.', 'utf-8');
    const result = await parseFile(filePath);
    expect(result.title).toBe('Hello World');
  });

  it('converts URLs to links in text', async () => {
    const filePath = path.join(TEST_DIR, 'links.txt');
    fs.writeFileSync(filePath, 'Visit https://example.com for more info', 'utf-8');
    const result = await parseFile(filePath);
    expect(result.content).toContain('[https://example.com](https://example.com)');
  });
});

describe('parseFile (PDF)', () => {
  beforeEach(() => {
    if (!fs.existsSync(TEST_DIR)) {
      fs.mkdirSync(TEST_DIR, { recursive: true });
    }
  });

  afterEach(() => {
    try {
      fs.rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
  });

  it('parses a PDF file', async () => {
    const filePath = path.join(TEST_DIR, 'report.pdf');
    // Write a dummy PDF buffer (pdf-parse mock will handle it)
    fs.writeFileSync(filePath, Buffer.from('%PDF-1.4 fake'), 'utf-8');
    const result = await parseFile(filePath);
    expect(result.title).toBe('report');
    expect(result.content).toContain('PDF extracted text');
  });
});

describe('parseFile (DOCX)', () => {
  beforeEach(() => {
    if (!fs.existsSync(TEST_DIR)) {
      fs.mkdirSync(TEST_DIR, { recursive: true });
    }
  });

  afterEach(() => {
    try {
      fs.rmSync(TEST_DIR, { recursive: true, force: true });
    } catch {}
  });

  it('parses a DOCX file', async () => {
    const filePath = path.join(TEST_DIR, 'article.docx');
    fs.writeFileSync(filePath, 'PK fake docx', 'utf-8');
    const result = await parseFile(filePath);
    expect(result.title).toBe('Test DOCX Document');
    expect(result.content).toContain('mammoth converted document');
  });
});
