export type AiMarkdownInline =
    | { type: 'text'; value: string }
    | { type: 'code'; value: string }
    | { type: 'strong'; children: AiMarkdownInline[] }
    | { type: 'em'; children: AiMarkdownInline[] }
    | { type: 'del'; children: AiMarkdownInline[] }
    | { type: 'link'; href: string; children: AiMarkdownInline[] }
    | { type: 'break' };

export type AiMarkdownTableAlign = 'left' | 'center' | 'right' | null;

export interface AiMarkdownListItem {
    checked?: boolean;
    children: AiMarkdownInline[];
}

export type AiMarkdownBlock =
    | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; children: AiMarkdownInline[] }
    | { type: 'paragraph'; children: AiMarkdownInline[] }
    | { type: 'code'; lang: string; code: string; closed: boolean }
    | { type: 'blockquote'; blocks: AiMarkdownBlock[] }
    | { type: 'list'; ordered: boolean; start: number; items: AiMarkdownListItem[] }
    | { type: 'table'; headers: AiMarkdownInline[][]; alignments: AiMarkdownTableAlign[]; rows: AiMarkdownInline[][][] }
    | { type: 'hr' };

export const sanitizeMarkdownHref = (raw: string): string | null => {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return null;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:') {
            return parsed.href;
        }
        return null;
    } catch {
        return null;
    }
};

const pushText = (out: AiMarkdownInline[], value: string) => {
    if (!value) return;
    const last = out[out.length - 1];
    if (last && last.type === 'text') {
        last.value += value;
    } else {
        out.push({ type: 'text', value });
    }
};

const findClosingDelimiter = (text: string, from: number, delim: string): number => {
    let i = from;
    while (i < text.length) {
        if (text[i] === '\\' && i + 1 < text.length) {
            i += 2;
            continue;
        }
        if (text[i] === '`') {
            let ticks = 0;
            while (i + ticks < text.length && text[i + ticks] === '`') ticks += 1;
            const end = text.indexOf('`'.repeat(ticks), i + ticks);
            if (end !== -1) {
                i = end + ticks;
                continue;
            }
            i += ticks;
            continue;
        }
        if (text.startsWith(delim, i)) {
            if (delim === '*' && text[i + 1] === '*') {
                i += 2;
                continue;
            }
            return i;
        }
        i += 1;
    }
    return -1;
};

export const parseMarkdownInline = (input: string, depth = 0): AiMarkdownInline[] => {
    if (!input) return [];
    if (depth > 6) return [{ type: 'text', value: input }];
    const out: AiMarkdownInline[] = [];
    let i = 0;

    while (i < input.length) {
        // Explicit line breaks inside paragraphs
        if (input[i] === '\n') {
            out.push({ type: 'break' });
            i += 1;
            continue;
        }

        // Backslash escape for ASCII punctuation
        if (input[i] === '\\' && i + 1 < input.length && /[\\`*_{}[\]()#+\-.!~|>]/.test(input[i + 1])) {
            pushText(out, input[i + 1]);
            i += 2;
            continue;
        }

        // Inline code spans: `code` or ``code with `tick` ``
        if (input[i] === '`') {
            let ticks = 0;
            while (i + ticks < input.length && input[i + ticks] === '`') ticks += 1;
            const marker = '`'.repeat(ticks);
            const closeIdx = input.indexOf(marker, i + ticks);
            if (closeIdx !== -1) {
                let code = input.slice(i + ticks, closeIdx);
                if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim().length > 0) {
                    code = code.slice(1, -1);
                }
                out.push({ type: 'code', value: code });
                i = closeIdx + ticks;
                continue;
            }
            pushText(out, marker);
            i += ticks;
            continue;
        }

        // Links: [label](url)
        if (input[i] === '[') {
            const labelEnd = input.indexOf(']', i + 1);
            if (labelEnd !== -1 && input[labelEnd + 1] === '(') {
                const urlEnd = input.indexOf(')', labelEnd + 2);
                if (urlEnd !== -1) {
                    const label = input.slice(i + 1, labelEnd);
                    const rawUrl = input.slice(labelEnd + 2, urlEnd).trim();
                    const safeHref = sanitizeMarkdownHref(rawUrl);
                    if (safeHref) {
                        out.push({
                            type: 'link',
                            href: safeHref,
                            children: parseMarkdownInline(label || safeHref, depth + 1),
                        });
                    } else {
                        pushText(out, label || rawUrl);
                    }
                    i = urlEnd + 1;
                    continue;
                }
            }
        }

        // Bold: **text** (intentionally supports CJK quotes/punctuation like **「全局定义」** and **执行顺序**：)
        if (input.startsWith('**', i) && !input.startsWith('***', i)) {
            const closeIdx = findClosingDelimiter(input, i + 2, '**');
            if (closeIdx > i + 2) {
                const inner = input.slice(i + 2, closeIdx);
                if (inner.trim().length > 0) {
                    out.push({ type: 'strong', children: parseMarkdownInline(inner, depth + 1) });
                    i = closeIdx + 2;
                    continue;
                }
            }
        }

        // Bold + Italic: ***text***
        if (input.startsWith('***', i)) {
            const closeIdx = findClosingDelimiter(input, i + 3, '***');
            if (closeIdx > i + 3) {
                const inner = input.slice(i + 3, closeIdx);
                if (inner.trim().length > 0) {
                    out.push({
                        type: 'strong',
                        children: [{ type: 'em', children: parseMarkdownInline(inner, depth + 1) }],
                    });
                    i = closeIdx + 3;
                    continue;
                }
            }
        }

        // Bold: __text__ (avoid breaking snake_case identifiers)
        if (input.startsWith('__', i) && (i === 0 || !/[A-Za-z0-9]/.test(input[i - 1]))) {
            const closeIdx = findClosingDelimiter(input, i + 2, '__');
            if (closeIdx > i + 2 && (closeIdx + 2 >= input.length || !/[A-Za-z0-9]/.test(input[closeIdx + 2]))) {
                const inner = input.slice(i + 2, closeIdx);
                if (inner.trim().length > 0) {
                    out.push({ type: 'strong', children: parseMarkdownInline(inner, depth + 1) });
                    i = closeIdx + 2;
                    continue;
                }
            }
        }

        // Strikethrough: ~~text~~
        if (input.startsWith('~~', i)) {
            const closeIdx = findClosingDelimiter(input, i + 2, '~~');
            if (closeIdx > i + 2) {
                const inner = input.slice(i + 2, closeIdx);
                if (inner.trim().length > 0) {
                    out.push({ type: 'del', children: parseMarkdownInline(inner, depth + 1) });
                    i = closeIdx + 2;
                    continue;
                }
            }
        }

        // Italic: *text* (never match loose spaced multiplication like 2 * 3 * 4)
        if (input[i] === '*' && input[i + 1] && !/\s/.test(input[i + 1]) && input[i + 1] !== '*') {
            const closeIdx = findClosingDelimiter(input, i + 1, '*');
            if (closeIdx > i + 1 && !/\s/.test(input[closeIdx - 1])) {
                const inner = input.slice(i + 1, closeIdx);
                out.push({ type: 'em', children: parseMarkdownInline(inner, depth + 1) });
                i = closeIdx + 1;
                continue;
            }
        }

        // Bare HTTPS/HTTP autolinks
        if (input.startsWith('https://', i) || input.startsWith('http://', i)) {
            const match = input.slice(i).match(/^https?:\/\/[^\s<>()]+/);
            if (match) {
                const rawUrl = match[0].replace(/[.,;:!?。，；：！？）】》]+$/, '');
                const safeHref = sanitizeMarkdownHref(rawUrl);
                if (safeHref) {
                    out.push({ type: 'link', href: safeHref, children: [{ type: 'text', value: rawUrl }] });
                    i += rawUrl.length;
                    continue;
                }
            }
        }

        pushText(out, input[i]);
        i += 1;
    }

    return out;
};

const isHrLine = (line: string): boolean => /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);

const matchHeading = (line: string): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null => {
    const match = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!match) return null;
    return { level: match[1].length as 1 | 2 | 3 | 4 | 5 | 6, text: match[2] };
};

const matchFenceStart = (line: string): { marker: string; lang: string } | null => {
    const match = line.match(/^\s{0,3}(`{3,}|~{3,})\s*([^\s`~]*)\s*$/);
    if (!match) return null;
    return { marker: match[1], lang: match[2] || '' };
};

const splitTableRow = (line: string): string[] => {
    let trimmed = line.trim();
    if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
    if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
    const cells: string[] = [];
    let current = '';
    for (let i = 0; i < trimmed.length; i += 1) {
        if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
            current += '|';
            i += 1;
        } else if (trimmed[i] === '|') {
            cells.push(current.trim());
            current = '';
        } else {
            current += trimmed[i];
        }
    }
    cells.push(current.trim());
    return cells;
};

const parseTableSeparator = (line: string): AiMarkdownTableAlign[] | null => {
    if (!line.includes('|')) return null;
    const cells = splitTableRow(line);
    if (cells.length === 0) return null;
    const aligns: AiMarkdownTableAlign[] = [];
    for (const cell of cells) {
        if (!/^:?-{3,}:?$/.test(cell)) return null;
        if (cell.startsWith(':') && cell.endsWith(':')) aligns.push('center');
        else if (cell.endsWith(':')) aligns.push('right');
        else if (cell.startsWith(':')) aligns.push('left');
        else aligns.push(null);
    }
    return aligns;
};

const matchUnorderedList = (line: string): { content: string; checked?: boolean } | null => {
    const match = line.match(/^\s{0,3}[-*+]\s+(.*)$/);
    if (!match) return null;
    const task = match[1].match(/^\[([ xX])\]\s+(.*)$/);
    if (task) {
        return { checked: task[1].toLowerCase() === 'x', content: task[2] };
    }
    return { content: match[1] };
};

const matchOrderedList = (line: string): { index: number; content: string } | null => {
    const match = line.match(/^\s{0,3}(\d+)[.)]\s+(.*)$/);
    if (!match) return null;
    return { index: Number.parseInt(match[1], 10) || 1, content: match[2] };
};

const isBlockStarter = (lines: string[], idx: number): boolean => {
    const line = lines[idx];
    if (!line.trim()) return true;
    if (matchFenceStart(line)) return true;
    if (matchHeading(line)) return true;
    if (isHrLine(line)) return true;
    if (/^\s{0,3}>\s?/.test(line)) return true;
    if (matchUnorderedList(line) || matchOrderedList(line)) return true;
    if (idx + 1 < lines.length && line.includes('|') && parseTableSeparator(lines[idx + 1])) return true;
    return false;
};

export const parseAiMarkdown = (markdown: string): AiMarkdownBlock[] => {
    const normalized = String(markdown || '').replace(/\r\n?/g, '\n');
    if (!normalized.trim()) return [];
    const lines = normalized.split('\n');
    const blocks: AiMarkdownBlock[] = [];
    let i = 0;

    while (i < lines.length) {
        const line = lines[i];

        if (!line.trim()) {
            i += 1;
            continue;
        }

        // Fenced code block (supports streaming unclosed fence cleanly)
        const fence = matchFenceStart(line);
        if (fence) {
            const fenceChar = fence.marker[0];
            const fenceLen = fence.marker.length;
            const codeLines: string[] = [];
            i += 1;
            let closed = false;
            while (i < lines.length) {
                const closeMatch = lines[i].match(new RegExp(`^\\s{0,3}${fenceChar}{${fenceLen},}\\s*$`));
                if (closeMatch) {
                    closed = true;
                    i += 1;
                    break;
                }
                codeLines.push(lines[i]);
                i += 1;
            }
            blocks.push({
                type: 'code',
                lang: fence.lang,
                code: codeLines.join('\n'),
                closed,
            });
            continue;
        }

        // Horizontal rule
        if (isHrLine(line)) {
            blocks.push({ type: 'hr' });
            i += 1;
            continue;
        }

        // ATX Heading
        const heading = matchHeading(line);
        if (heading) {
            blocks.push({
                type: 'heading',
                level: heading.level,
                children: parseMarkdownInline(heading.text),
            });
            i += 1;
            continue;
        }

        // Blockquote
        if (/^\s{0,3}>\s?/.test(line)) {
            const quoteLines: string[] = [];
            while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
                quoteLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
                i += 1;
            }
            blocks.push({
                type: 'blockquote',
                blocks: parseAiMarkdown(quoteLines.join('\n')),
            });
            continue;
        }

        // GFM Table
        if (i + 1 < lines.length && line.includes('|')) {
            const alignments = parseTableSeparator(lines[i + 1]);
            if (alignments) {
                const headerCells = splitTableRow(line);
                const colCount = Math.max(headerCells.length, alignments.length);
                const padRow = (cells: string[]) => {
                    const out = cells.slice(0, colCount);
                    while (out.length < colCount) out.push('');
                    return out.map(cell => parseMarkdownInline(cell));
                };
                const headers = padRow(headerCells);
                const rows: AiMarkdownInline[][][] = [];
                i += 2;
                while (i < lines.length && lines[i].trim() && lines[i].includes('|') && !matchFenceStart(lines[i])) {
                    rows.push(padRow(splitTableRow(lines[i])));
                    i += 1;
                }
                blocks.push({ type: 'table', headers, alignments, rows });
                continue;
            }
        }

        // Unordered list
        const ulFirst = matchUnorderedList(line);
        if (ulFirst) {
            const items: AiMarkdownListItem[] = [];
            while (i < lines.length) {
                const ul = matchUnorderedList(lines[i]);
                if (!ul) break;
                const itemLines = [ul.content];
                i += 1;
                while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !matchUnorderedList(lines[i]) && !matchOrderedList(lines[i])) {
                    itemLines.push(lines[i].trim());
                    i += 1;
                }
                items.push({
                    checked: ul.checked,
                    children: parseMarkdownInline(itemLines.join('\n')),
                });
            }
            blocks.push({ type: 'list', ordered: false, start: 1, items });
            continue;
        }

        // Ordered list
        const olFirst = matchOrderedList(line);
        if (olFirst) {
            const start = olFirst.index;
            const items: AiMarkdownListItem[] = [];
            while (i < lines.length) {
                const ol = matchOrderedList(lines[i]);
                if (!ol) break;
                const itemLines = [ol.content];
                i += 1;
                while (i < lines.length && /^\s{2,}\S/.test(lines[i]) && !matchUnorderedList(lines[i]) && !matchOrderedList(lines[i])) {
                    itemLines.push(lines[i].trim());
                    i += 1;
                }
                items.push({ children: parseMarkdownInline(itemLines.join('\n')) });
            }
            blocks.push({ type: 'list', ordered: true, start, items });
            continue;
        }

        // Paragraph (consumes consecutive plain text lines until blank line or block starter)
        const paraLines: string[] = [line];
        i += 1;
        while (i < lines.length && !isBlockStarter(lines, i)) {
            paraLines.push(lines[i]);
            i += 1;
        }
        blocks.push({
            type: 'paragraph',
            children: parseMarkdownInline(paraLines.join('\n')),
        });
    }

    return blocks;
};
