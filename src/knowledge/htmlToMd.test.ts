import { describe, it, expect } from 'vitest';
import { htmlToMarkdown, cleanMarkdown } from '../knowledge/htmlToMd';

describe('htmlToMarkdown', () => {
  it('converts headings', () => {
    const html = '<h1>Hello World</h1><h2>Subtitle</h2>';
    const md = htmlToMarkdown(html);
    expect(md).toContain('# Hello World');
    expect(md).toContain('## Subtitle');
  });

  it('converts paragraphs', () => {
    const html = '<p>First paragraph.</p><p>Second paragraph.</p>';
    const md = htmlToMarkdown(html);
    expect(md).toContain('First paragraph.');
    expect(md).toContain('Second paragraph.');
  });

  it('converts links', () => {
    const html = '<a href="https://example.com">Example</a>';
    const md = htmlToMarkdown(html);
    expect(md).toContain('[Example](https://example.com)');
  });

  it('converts bold and italic', () => {
    const html = '<strong>Bold</strong> and <em>italic</em> text';
    const md = htmlToMarkdown(html);
    expect(md).toContain('**Bold**');
    expect(md).toContain('*italic*');
  });

  it('converts code blocks', () => {
    const html = '<pre><code class="language-js">const x = 1;</code></pre>';
    const md = htmlToMarkdown(html);
    expect(md).toContain('```js');
    expect(md).toContain('const x = 1;');
    expect(md).toContain('```');
  });

  it('converts tables', () => {
    const html = `
      <table>
        <tr><th>Name</th><th>Age</th></tr>
        <tr><td>Alice</td><td>30</td></tr>
        <tr><td>Bob</td><td>25</td></tr>
      </table>
    `;
    const md = htmlToMarkdown(html);
    expect(md).toContain('| Name | Age |');
    expect(md).toContain('| Alice | 30 |');
  });

  it('converts unordered lists', () => {
    const html = '<ul><li>Item 1</li><li>Item 2</li></ul>';
    const md = htmlToMarkdown(html);
    expect(md).toMatch(/-.*Item 1/);
    expect(md).toMatch(/-.*Item 2/);
  });
});

describe('cleanMarkdown', () => {
  it('removes excessive blank lines', () => {
    const input = 'Hello\n\n\n\n\nWorld';
    const cleaned = cleanMarkdown(input);
    expect(cleaned).toBe('Hello\n\nWorld');
  });

  it('trims leading and trailing whitespace', () => {
    const input = '   \n\n  Content  \n\n   ';
    const cleaned = cleanMarkdown(input);
    expect(cleaned).toBe('Content');
  });

  it('preserves single blank lines', () => {
    const input = 'Para 1\n\nPara 2';
    const cleaned = cleanMarkdown(input);
    expect(cleaned).toBe('Para 1\n\nPara 2');
  });
});
