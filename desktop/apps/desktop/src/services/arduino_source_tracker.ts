import type * as Blockly from 'blockly';
import {
    createBlockMarkerComment,
    stripBlockMarkerComments,
} from './block_markers';
import {
    compileSourceMapToLegacyLineMap,
    freezeCompileSourceMap,
    stripCompileSourceBoundaryMarkers,
    wrapCompileSourceBoundary,
} from './compile_source_map';
import type {
    CompileSourceConfidence,
    CompileSourceMapV1,
    CompileSourceSection,
} from './compile_source_map';
import {
    emitArduinoSketch, SOURCE_ARTIFACT_REGISTRIES,
    type SourceArtifactRegistry, type GeneratedArtifactOrigin, type GeneratedSourceEntry,
} from './arduino_sketch_emission';

const GLOBAL_DEFS_CONTAINER_BLOCK_TYPES = new Set([
    'controls_global_defs_custom',
]);

const SETUP_CONTAINER_BLOCK_TYPES = new Set([
    'controls_setup_custom',
    'arduino_setup',
    'base_setup',
]);

const LOOP_CONTAINER_BLOCK_TYPES = new Set([
    'controls_loop_custom',
    'arduino_loop',
    'base_loop',
]);

export const STRUCTURED_ROOT_BLOCK_TYPES = new Set([
    ...GLOBAL_DEFS_CONTAINER_BLOCK_TYPES,
    ...SETUP_CONTAINER_BLOCK_TYPES,
    ...LOOP_CONTAINER_BLOCK_TYPES,
]);

const DEFINITION_CONTAINER_BLOCK_TYPES = new Set([
    'controls_global_defs_custom',
    'procedures_defnoreturn',
    'procedures_defreturn',
]);

/**
 * Mind+-style active root predicate: when a workspace uses structured roots
 * (Definitions / Setup / Loop), only those containers, function definitions,
 * and true hat blocks (no previous or output connection) participate in code
 * generation. Loose detached blocks parked on the blank canvas stay inactive.
 */
export const isActiveStructuredTopBlock = (block: Blockly.Block): boolean => {
    if (!block) return false;
    const type = String(block.type || '');
    if (STRUCTURED_ROOT_BLOCK_TYPES.has(type) || DEFINITION_CONTAINER_BLOCK_TYPES.has(type)) {
        return true;
    }
    return !block.previousConnection && !block.outputConnection;
};

export const hasStructuredWorkspaceRoots = (workspace: Blockly.Workspace | null | undefined): boolean => {
    if (!workspace || typeof workspace.getTopBlocks !== 'function') return false;
    return workspace.getTopBlocks(false).some((block: Blockly.Block) => (
        STRUCTURED_ROOT_BLOCK_TYPES.has(String(block?.type || ''))
    ));
};

/** Resolve the section from Blockly's structural parentage, not generation order.
 * `scrub_` generates a block's `next` sibling before returning, so the active
 * generator stack alone would incorrectly classify a top-level block following
 * a setup/procedure container as part of that container.
 */
const sourceSectionForStatement = (block: Blockly.Block): CompileSourceSection => {
    let cursor: Blockly.Block | null = block;
    const visited = new Set<Blockly.Block>();
    while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        const type = String(cursor?.type || '');
        if (SETUP_CONTAINER_BLOCK_TYPES.has(type)) return 'setup';
        if (DEFINITION_CONTAINER_BLOCK_TYPES.has(type)) return 'definition';
        cursor = typeof cursor?.getSurroundParent === 'function'
            ? cursor.getSurroundParent()
            : null;
    }
    return 'loop';
};

/** Strip @ck markers from code for clean display in the code preview panel. */
export function stripBlockMarkers(code: string): string {
    return stripCompileSourceBoundaryMarkers(stripBlockMarkerComments(code));
}

/** A generator owns one tracker. Reset between workspaces; do not retain Blockly objects in the map. */
export function createArduinoSourceTracker(registryFor: (name: SourceArtifactRegistry) => unknown) {
    let _lineToBlockMap: Map<number, string> = new Map();
    let _compileSourceMap: Readonly<CompileSourceMapV1> | null = null;
    let _sourceBoundarySequence = 0;

    interface ExpressionEmission {
        code: string;
    }

    let _artifactOrigins = new Map<SourceArtifactRegistry, Map<string, GeneratedArtifactOrigin>>();
    let _activeGenerationBlocks: (Blockly.Block | null)[] = [];
    let _expressionEmissions = new Map<string, ExpressionEmission[]>();

    const resetSourceMapGenerationState = () => {
        _lineToBlockMap = new Map();
        _compileSourceMap = null;
        _sourceBoundarySequence = 0;
        _activeGenerationBlocks = [];
        _expressionEmissions = new Map();
        _artifactOrigins = new Map(
            SOURCE_ARTIFACT_REGISTRIES.map(name => [name, new Map()]),
        );
    };

    resetSourceMapGenerationState();

    const nextSourceBoundaryId = (prefix: string): string => {
        _sourceBoundarySequence += 1;
        return `${prefix}${_sourceBoundarySequence.toString(36)}`;
    };

    const sourceBlockMetadata = (block: Blockly.Block | null): { blockId: string; blockType: string } | null => {
        const blockId = String(block?.id || '');
        if (!blockId) return null;
        return {
            blockId,
            blockType: String(block?.type || 'unknown'),
        };
    };

    const wrapGeneratedFragment = (
        code: string,
        source: { blockId: string; blockType: string } | null | undefined,
        section: CompileSourceSection,
        confidence: CompileSourceConfidence,
        prefix: string,
    ): string => {
        if (!source || !String(code || '').trim()) return String(code || '');
        return wrapCompileSourceBoundary(String(code), {
            boundaryId: nextSourceBoundaryId(prefix),
            blockId: source.blockId,
            blockType: source.blockType,
            section,
            confidence,
        });
    };

    const artifactEntries = (registry: unknown): Array<[string, string]> => {
        if (Array.isArray(registry)) {
            return registry.map((value, index) => [String(index), String(value ?? '')]);
        }
        if (!registry || typeof registry !== 'object') return [];
        return Object.keys(registry as Record<string, unknown>)
            .map(key => [key, String((registry as Record<string, unknown>)[key] ?? '')]);
    };

    type SourceArtifactSnapshot = Map<SourceArtifactRegistry, Map<string, string>>;

    const snapshotSourceArtifacts = (): SourceArtifactSnapshot => new Map(
        SOURCE_ARTIFACT_REGISTRIES.map(name => [
            name,
            new Map(artifactEntries(registryFor(name))),
        ]),
    );

    const captureSourceArtifactOrigins = (
        block: Blockly.Block | null,
        before: SourceArtifactSnapshot,
    ) => {
        const source = sourceBlockMetadata(block);
        if (!source) return;
        const after = snapshotSourceArtifacts();

        for (const registryName of SOURCE_ARTIFACT_REGISTRIES) {
            const beforeEntries = before.get(registryName) || new Map<string, string>();
            const origins = _artifactOrigins.get(registryName) || new Map<string, GeneratedArtifactOrigin>();
            _artifactOrigins.set(registryName, origins);
            for (const [key, value] of after.get(registryName) || []) {
                if (beforeEntries.get(key) === value) continue;
                const existing = origins.get(key);
                // A nested block already attributed this exact final value. The outer
                // block observes the same mutation but must not steal its provenance.
                if (existing?.value === value) continue;
                origins.set(key, { ...source, value });
            }
        }
    };

    const artifactOriginFor = (
        registryName: SourceArtifactRegistry,
        key: string,
        finalValue: unknown,
    ): GeneratedArtifactOrigin | null => {
        const origin = _artifactOrigins.get(registryName)?.get(String(key)) || null;
        return origin && origin.value === String(finalValue ?? '') ? origin : null;
    };

    const generatedSourceEntries = (
        registryName: SourceArtifactRegistry,
        registry: unknown,
    ): GeneratedSourceEntry[] => {
        const entries = artifactEntries(registry);
        if (!Array.isArray(registry)) {
            entries.sort(([left], [right]) => left.localeCompare(right, 'en'));
        }
        return entries.map(([tag, code]) => ({
            tag,
            code,
            origin: artifactOriginFor(registryName, tag, code),
        }));
    };

    const recordExpressionEmission = (ownerBlock: Blockly.Block, generated: unknown) => {
        const owner = sourceBlockMetadata(ownerBlock);
        if (!owner || !Array.isArray(generated) || typeof generated[0] !== 'string') return;
        const code = String(generated[0] || '');
        if (!code.trim()) return;
        const existing = _expressionEmissions.get(owner.blockId) || [];
        existing.push({ code });
        _expressionEmissions.set(owner.blockId, existing);
    };

    const wrapLineRange = (
        code: string,
        lineStart: number,
        lineEnd: number,
        source: { blockId: string; blockType: string },
    ): string => {
        const lines = String(code || '').split('\n');
        const startIndex = Math.max(0, lineStart - 1);
        const endIndex = Math.min(lines.length - 1, lineEnd - 1);
        if (startIndex > endIndex) return code;
        const wrapped = wrapGeneratedFragment(
            lines.slice(startIndex, endIndex + 1).join('\n'),
            source,
            'expression',
            'medium',
            'e',
        ).split('\n');
        lines.splice(startIndex, endIndex - startIndex + 1, ...wrapped);
        return lines.join('\n');
    };

    /** Map nested value-code failures back to their owning statement block. */
    const addExpressionParentBoundaries = (block: Blockly.Block | null, code: string): string => {
        const source = sourceBlockMetadata(block);
        if (!source) return code;
        const emissions = _expressionEmissions.get(source.blockId) || [];
        _expressionEmissions.delete(source.blockId);
        if (emissions.length === 0) return code;

        const original = String(code || '');
        const ranges = new Map<string, { lineStart: number; lineEnd: number }>();
        for (const emission of emissions) {
            const offset = original.indexOf(emission.code);
            if (offset < 0) continue;
            const lineStart = original.slice(0, offset).split('\n').length;
            const lineEnd = lineStart + emission.code.split('\n').length - 1;
            ranges.set(`${lineStart}:${lineEnd}`, { lineStart, lineEnd });
        }

        let mapped = original;
        for (const range of Array.from(ranges.values()).sort((left, right) => (
            (right.lineEnd - right.lineStart) - (left.lineEnd - left.lineStart)
            || left.lineStart - right.lineStart
        ))) {
            mapped = wrapLineRange(mapped, range.lineStart, range.lineEnd, source);
        }
        return mapped;
    };

    /** Given a 1-indexed line number in the generated code, return the Blockly block ID. */
    function getBlockIdForLine(line: number): string | null {
        return _lineToBlockMap.get(line) || null;
    }

    /** Return the complete mapping (for scanning multiple errors). */
    function getLineToBlockMap(): ReadonlyMap<number, string> {
        return _lineToBlockMap;
    }

    /** The immutable map for the most recently generated compile sketch. */
    function getCompileSourceMap(): Readonly<CompileSourceMapV1> | null {
        return _compileSourceMap;
    }

    /** Internal: freeze the exact final sketch and derive the old line map from it. */
    function finish(loop: string): string {
        const code = emitArduinoSketch(loop, name => generatedSourceEntries(name, registryFor(name)), wrapGeneratedFragment);
        _compileSourceMap = freezeCompileSourceMap(code, { file: 'sketch.ino' });
        _lineToBlockMap = new Map(compileSourceMapToLegacyLineMap(_compileSourceMap));
        // Markers stay in compiler input as valid C++ comments. Preview stripping is
        // presentation-only and therefore cannot invalidate the frozen code hash.
        return code;
    }

    function trackBlock<T>(block: Blockly.Block | null, generate: () => T): T {
        const artifactSnapshot = snapshotSourceArtifacts();
        const expressionOwner = [..._activeGenerationBlocks]
            .reverse()
            .find(candidate => !candidate?.outputConnection);
        _activeGenerationBlocks.push(block);
        let generated: T | undefined;
        try {
            generated = generate();
            return generated;
        } finally {
            captureSourceArtifactOrigins(block, artifactSnapshot);
            if (block?.outputConnection && expressionOwner) {
                recordExpressionEmission(expressionOwner, generated);
            }
            _activeGenerationBlocks.pop();
        }
    }

    function markStatement(block: Blockly.Block, code: string): string {
        code = addExpressionParentBoundaries(block, String(code || ''));
        code = wrapGeneratedFragment(
            code,
            sourceBlockMetadata(block),
            sourceSectionForStatement(block),
            'exact',
            'b',
        );

        // Tag the first non-empty line of each statement block with a source-map marker.
        // These markers are stripped before display but used to map compile errors → blocks.
        if (code && block?.id) {
            const firstNewlineIdx = code.indexOf('\n');
            if (firstNewlineIdx > 0) {
                code = code.substring(0, firstNewlineIdx) + ` ${createBlockMarkerComment(block.id)}` + code.substring(firstNewlineIdx);
            } else if (code.trim()) {
                code = code.trimEnd() + ` ${createBlockMarkerComment(block.id)}\n`;
            }
        }
        return code;
    }

    return {
        reset: resetSourceMapGenerationState,
        trackBlock,
        markStatement,
        finish,
        getBlockIdForLine,
        getLineToBlockMap,
        getCompileSourceMap,
    };
}
