/**
 * HTML to Markdown converter using Turndown.
 */
import TurndownService from 'turndown';

let turndownService: TurndownService | null = null;

function getTurndown(): TurndownService {
  if (!turndownService) {
    turndownService = new TurndownService({
      headingStyle: 'atx',
      codeBlockStyle: 'fenced',
      bulletListMarker: '-',
      emDelimiter: '*',
      strongDelimiter: '**',
    });

    // Preserve code blocks with language hints
    turndownService.addRule('codeBlock', {
      filter: (node) => {
        return node.nodeName === 'PRE' && node.firstChild?.nodeName === 'CODE';
      },
      replacement: (_content, node) => {
        const code = node.firstChild as HTMLElement;
        const lang = (code.className || '').replace(/^language-/, '');
        const text = code.textContent || '';
        return `\n\`\`\`${lang}\n${text}\n\`\`\`\n`;
      },
    });

    // Convert tables to markdown tables
    turndownService.addRule('table', {
      filter: 'table',
      replacement: (content, node) => {
        const table = node as HTMLTableElement;
        const rows = Array.from(table.rows);
        if (rows.length === 0) return '';

        const mdRows: string[] = [];
        const headers = Array.from(rows[0].cells).map(cell => cell.textContent.trim());
        mdRows.push(`| ${headers.join(' | ')} |`);
        mdRows.push(`| ${headers.map(() => '---').join(' | ')} |`);

        for (let i = 1; i < rows.length; i++) {
          const cells = Array.from(rows[i].cells).map(cell => cell.textContent.trim());
          mdRows.push(`| ${cells.join(' | ')} |`);
        }

        return '\n' + mdRows.join('\n') + '\n';
      },
    });
  }
  return turndownService;
}

/**
 * Convert HTML string to Markdown.
 */
export function htmlToMarkdown(html: string): string {
  const td = getTurndown();
  return td.turndown(html);
}

/**
 * Clean up extracted markdown: remove excessive blank lines, trim.
 */
export function cleanMarkdown(md: string): string {
  return md
    .replace(/\n{3,}/g, '\n\n')  // Max 2 consecutive newlines
    .replace(/^\s+/, '')          // Trim start
    .replace(/\s+$/, '');         // Trim end
}
