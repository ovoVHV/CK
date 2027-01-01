import type { CompileSourceConfidence, CompileSourceSection } from './compile_source_map';

export const SOURCE_ARTIFACT_REGISTRIES = [
    'includes_',
    'definitions_',
    'variables_',
    'macros_',
    'functions_',
    'customGlobals_',
    'setups_',
    'customSetups_',
    'customLoops_',
] as const;

export type SourceArtifactRegistry = typeof SOURCE_ARTIFACT_REGISTRIES[number];

export interface GeneratedArtifactOrigin {
    blockId: string;
    blockType: string;
    value: string;
}

export interface GeneratedSourceEntry {
    tag: string;
    code: string;
    origin: GeneratedArtifactOrigin | null;
}

type WrapFragment = (
    code: string,
    source: GeneratedArtifactOrigin | null,
    section: CompileSourceSection,
    confidence: CompileSourceConfidence,
    prefix: string,
) => string;

/**
 * Lightweight C++ Formatter (Auto-Indentation)
 * O(N) performance, no external deps.
 */
function formatCpp(code: string): string {
    const lines = code.split('\n');
    let indentLevel = 0;
    const indentStr = '  '; // 2 spaces
    const formatted: string[] = [];

    for (let line of lines) {
        line = line.trim();
        if (!line) {
            formatted.push('');
            continue;
        }

        // Preprocessor directives always stay at column 0.
        if (line.startsWith('#')) {
            formatted.push(line);
            continue;
        }

        const codeOnly = line.replace(/\\./g, '').replace(/"[^"]*"/g, '').replace(/'[^']*'/g, '').replace(/\/\/.*$/, '').replace(/\/\*[\s\S]*?\*\//g, '');

        // Dedent closing braces / access specifiers.
        if (codeOnly.startsWith('}') || line.startsWith('private:') || line.startsWith('public:') || line.startsWith('protected:')) {
            indentLevel = Math.max(0, indentLevel - 1);
        }

        formatted.push(indentStr.repeat(indentLevel) + line);

        // Adjust indent level based on brace balance.
        const openCount = (codeOnly.match(/\{/g) || []).length;
        const closeCount = (codeOnly.match(/\}/g) || []).length;
        const net = openCount - closeCount;
        if (codeOnly.startsWith('}') || line.startsWith('private:') || line.startsWith('public:') || line.startsWith('protected:')) {
            // We already decremented once for the leading '}'. Compensate by +1.
            indentLevel = Math.max(0, indentLevel + net + 1);
        } else {
            indentLevel = Math.max(0, indentLevel + net);
        }
    }

    // Collapse runs of >2 consecutive blank lines down to 1.
    const cleaned: string[] = [];
    let blankRun = 0;
    for (const l of formatted) {
        if (l === '') {
            blankRun++;
            if (blankRun <= 1) cleaned.push(l);
        } else {
            blankRun = 0;
            cleaned.push(l);
        }
    }
    return cleaned.join('\n');
}

const normalizeSetupStatement = (stmt: string): string => String(stmt || '').trim().replace(/\s+/g, ' ');

const isSimpleSerialBeginStatement = (stmt: string): boolean => {
    const normalized = normalizeSetupStatement(stmt);
    return /^Serial\s*\.\s*begin\s*\([^;]+\)\s*;$/i.test(normalized);
};

const isSimpleWireBeginStatement = (stmt: string): boolean => {
    const normalized = normalizeSetupStatement(stmt);
    return /^Wire\s*\.\s*begin\s*\(\s*\)\s*;$/i.test(normalized);
};

const joinUniqueIncludeLines = (entries: GeneratedSourceEntry[], wrapGeneratedFragment: WrapFragment): string => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
        const lines = String(entry.code || '')
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(Boolean);
        if (lines.length === 0) continue;

        // Legacy helpers often register a complete conditional support block
        // through addInclude (for example the non-AVR MsTimer2 shim). Treat
        // those entries as atomic C++: line-level de-duplication would remove
        // repeated `}` lines and silently corrupt the generated program.
        const isPureIncludeEntry = lines.every(line => /^#\s*include\b/i.test(line));
        if (!isPureIncludeEntry) {
            const code = String(entry.code || '').trim();
            const norm = `block:${code.replace(/\s+/g, ' ')}`;
            if (seen.has(norm)) continue;
            seen.add(norm);
            out.push(wrapGeneratedFragment(
                code,
                entry.origin,
                'definition',
                'high',
                'd',
            ));
            continue;
        }

        for (const rawLine of lines) {
            const line = rawLine.trim();
            const norm = `include:${line.replace(/\s+/g, ' ')}`;
            if (seen.has(norm)) continue;
            seen.add(norm);
            out.push(wrapGeneratedFragment(
                line,
                entry.origin,
                'definition',
                'high',
                'd',
            ));
        }
    }
    return out.join('\n');
};

const splitDefinitionsForIncludes = (
    entries: GeneratedSourceEntry[],
): { includeEntries: GeneratedSourceEntry[]; definitionEntries: GeneratedSourceEntry[] } => {
    const includeEntries: GeneratedSourceEntry[] = [];
    const definitionEntries: GeneratedSourceEntry[] = [];
    const includeLineRe = /^\s*#\s*include\b/i;

    for (const entry of entries) {
        const includeLines: string[] = [];
        const definitionLines: string[] = [];
        for (const rawLine of entry.code.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line) continue;
            if (includeLineRe.test(line)) {
                includeLines.push(line);
            } else {
                definitionLines.push(rawLine);
            }
        }
        if (includeLines.length > 0) {
            includeEntries.push({ ...entry, code: includeLines.join('\n') });
        }
        const definitionBlock = definitionLines.join('\n').trim();
        if (definitionBlock) {
            definitionEntries.push({ ...entry, code: definitionBlock });
        }
    }

    return { includeEntries, definitionEntries };
};

const sanitizeSetupStatements = (entries: GeneratedSourceEntry[]): GeneratedSourceEntry[] => {
    const out: GeneratedSourceEntry[] = [];
    const seenBlocks = new Set<string>();
    let wireBegin: GeneratedSourceEntry | null = null;
    let preferredSerialBegin: GeneratedSourceEntry | null = null;
    let fallbackSerialBegin: GeneratedSourceEntry | null = null;

    for (const entry of entries) {
        const rawCode = String(entry.code || '');
        if (!rawCode.trim()) continue;

        const keptLines: string[] = [];
        for (const rawLine of rawCode.split(/\r?\n/)) {
            const line = rawLine.trim();
            if (!line) continue;

            if (isSimpleSerialBeginStatement(line)) {
                const serialEntry = { ...entry, code: line };
                if (entry.tag === 'serial') {
                    preferredSerialBegin = serialEntry;
                } else {
                    fallbackSerialBegin = serialEntry;
                }
                continue;
            }
            if (isSimpleWireBeginStatement(line)) {
                if (!wireBegin) wireBegin = { ...entry, code: 'Wire.begin();' };
                continue;
            }
            keptLines.push(line);
        }

        const filteredCode = keptLines.join('\n').trim();
        if (!filteredCode) continue;
        const blockNorm = normalizeSetupStatement(filteredCode);
        if (seenBlocks.has(blockNorm)) continue;
        seenBlocks.add(blockNorm);
        out.push({ ...entry, code: filteredCode });
    }

    const prepend: GeneratedSourceEntry[] = [];
    const serialBegin = preferredSerialBegin || fallbackSerialBegin;
    if (serialBegin) {
        prepend.push(serialBegin);
    }
    if (wireBegin) {
        prepend.push(wireBegin);
    }

    return [...prepend, ...out];
};

/** Assemble deterministic compiler input from a generation's tagged fragments. */
export function emitArduinoSketch(
    code: string,
    entries: (registry: SourceArtifactRegistry) => GeneratedSourceEntry[],
    wrapGeneratedFragment: WrapFragment,
): string {
    const includeEntries = entries('includes_');
    const definitionEntries = entries('definitions_');
    const { includeEntries: definitionIncludes, definitionEntries: definitionBlocks } =
        splitDefinitionsForIncludes(definitionEntries);

    const includes = joinUniqueIncludeLines([...includeEntries, ...definitionIncludes], wrapGeneratedFragment);
    const wrapDefinitions = (entries: GeneratedSourceEntry[], separator = '\n'): string => entries
        .map(entry => wrapGeneratedFragment(
            entry.code,
            entry.origin,
            'definition',
            'high',
            'd',
        ))
        .filter(fragment => fragment.trim().length > 0)
        .join(separator);
    const macros = wrapDefinitions(entries('macros_'));
    const customGlobals = wrapDefinitions(entries('customGlobals_'));
    const variables = wrapDefinitions(entries('variables_'));
    const definitions = wrapDefinitions(definitionBlocks);
    const functions = wrapDefinitions(entries('functions_'), '\n\n');

    const setupEntries = entries('setups_');
    const customSetupEntries = entries('customSetups_');
    const setupBody = sanitizeSetupStatements([...setupEntries, ...customSetupEntries])
        .map(entry => wrapGeneratedFragment(
            entry.code,
            entry.origin,
            'setup',
            'high',
            's',
        ))
        .join('\n');
    const customLoops = entries('customLoops_')
        .map(entry => wrapGeneratedFragment(
            entry.code,
            entry.origin,
            'loop',
            'high',
            'l',
        ))
        .join('\n');
    const loopBody = [customLoops, code].filter((part) => String(part).trim().length > 0).join('\n').trimEnd();

    const headers = [includes, macros, customGlobals, variables, definitions, functions].filter((part) => String(part).trim().length > 0).join('\n\n');
    const headerSection = headers ? `${headers}\n\n` : '';

    const setupSection = setupBody ? `void setup() {\n${setupBody}\n}` : 'void setup() {\n}';
    const loopSection = loopBody ? `void loop() {\n${loopBody}\n}` : 'void loop() {\n}';
    const finalCode = `${headerSection}${setupSection}\n\n${loopSection}`;

    return formatCpp(finalCode);
}
