import { describe, it, expect } from 'vitest';
import { chunkDocument, estimateChunkCount } from '../rag/chunker';

describe('chunkDocument', () => {
  it('splits a document with multiple headings', () => {
    const content = `## Introduction

This is the intro paragraph.

## Methods

First method description.

Second method description.

## Conclusion

Wrap up here.`;

    const chunks = chunkDocument(content, { chunkSize: 500, overlap: 50 });
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    for (const chunk of chunks) {
      expect(chunk.content.length).toBeGreaterThan(0);
    }
  });

  it('respects chunk size limit for multi-paragraph content', () => {
    // Create content with many short paragraphs separated by blank lines
    const paragraphs = Array.from({ length: 20 }, (_, i) =>
      `Paragraph ${i + 1}: This is a test paragraph with some words to increase token count.`
    );
    const content = `## Test\n\n${paragraphs.join('\n\n')}`;
    const chunks = chunkDocument(content, { chunkSize: 100, overlap: 10 });
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.tokenEstimate).toBeLessThanOrEqual(150); // Some tolerance for overlap
    }
  });

  it('handles empty content', () => {
    const chunks = chunkDocument('');
    expect(chunks.length).toBe(1);
    expect(chunks[0].content).toBe('');
  });

  it('handles single-line content', () => {
    const content = 'Just a single line.';
    const chunks = chunkDocument(content);
    expect(chunks.length).toBe(1);
    expect(chunks[0].content).toBe('Just a single line.');
  });

  it('assigns sequential chunk indices', () => {
    const content = `## A\n\nContent A.\n\n## B\n\nContent B.\n\n## C\n\nContent C.`;
    const chunks = chunkDocument(content);
    for (let i = 0; i < chunks.length; i++) {
      expect(chunks[i].chunkIndex).toBe(i);
    }
  });

  it('preserves heading context in chunks', () => {
    const content = `## API Reference\n\nThis describes the API.\n\nMore details here about endpoints.`;
    const chunks = chunkDocument(content, { chunkSize: 500 });
    const combined = chunks.map(c => c.content).join('\n');
    expect(combined).toContain('## API Reference');
  });

  it('handles mixed Chinese and English content', () => {
    const content = `## 概述

这是一个测试文档。

## Features

- Feature one
- Feature two
- Feature three`;
    const chunks = chunkDocument(content, { chunkSize: 500 });
    expect(chunks.length).toBeGreaterThanOrEqual(1);
  });

  it('splits Chinese content with sentence boundaries', () => {
    // Chinese text with sentence-ending punctuation for the chunker to split on
    const sentences = Array.from({ length: 20 }, (_, i) =>
      `第${i + 1}句是一段测试文本。`
    );
    const content = `## 测试\n\n${sentences.join('')}`;
    const chunks = chunkDocument(content, { chunkSize: 50, overlap: 5 });
    expect(chunks.length).toBeGreaterThan(1);
  });
});

describe('estimateChunkCount', () => {
  it('returns correct count for small content', () => {
    const count = estimateChunkCount('Short text.', { chunkSize: 500 });
    expect(count).toBe(1);
  });

  it('returns higher count for multi-paragraph large content', () => {
    // Multiple paragraphs to ensure the chunker can actually split
    const paragraphs = Array.from({ length: 30 }, (_, i) =>
      `Paragraph number ${i + 1} with enough words to exceed the chunk size limit when combined.`
    );
    const largeContent = paragraphs.join('\n\n');
    const count = estimateChunkCount(largeContent, { chunkSize: 100 });
    expect(count).toBeGreaterThan(1);
  });
});
