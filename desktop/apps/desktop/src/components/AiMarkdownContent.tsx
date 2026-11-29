import React, { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import {
    parseAiMarkdown,
    type AiMarkdownBlock,
    type AiMarkdownInline,
} from '../services/ai_markdown';

interface AiMarkdownContentProps {
    text: string;
    copyLabel?: string;
    copiedLabel?: string;
}

const renderInlines = (nodes: AiMarkdownInline[], keyPrefix: string): React.ReactNode =>
    nodes.map((node, index) => {
        const key = `${keyPrefix}-${index}`;
        switch (node.type) {
            case 'text':
                return <React.Fragment key={key}>{node.value}</React.Fragment>;
            case 'break':
                return <br key={key} />;
            case 'code':
                return <code key={key} className="ck-ai-md-inline-code">{node.value}</code>;
            case 'strong':
                return <strong key={key}>{renderInlines(node.children, key)}</strong>;
            case 'em':
                return <em key={key}>{renderInlines(node.children, key)}</em>;
            case 'del':
                return <del key={key}>{renderInlines(node.children, key)}</del>;
            case 'link':
                return (
                    <a
                        key={key}
                        href={node.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ck-ai-md-link"
                    >
                        {renderInlines(node.children, key)}
                    </a>
                );
        }
    });

function AiMarkdownCodeBlock({
    lang,
    code,
    copyLabel,
    copiedLabel,
}: {
    lang: string;
    code: string;
    copyLabel: string;
    copiedLabel: string;
}) {
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
        try {
            await navigator.clipboard.writeText(code);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
        } catch {
            // Clipboard may be restricted in headless/sandboxed views.
        }
    };

    return (
        <div className="ck-ai-md-codeblock">
            <div className="ck-ai-md-codehead">
                <span>{lang || 'code'}</span>
                <button
                    type="button"
                    className="ck-ai-md-copy"
                    onClick={() => void handleCopy()}
                    aria-label={copied ? copiedLabel : copyLabel}
                >
                    {copied ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copied ? copiedLabel : copyLabel}</span>
                </button>
            </div>
            <pre><code>{code}</code></pre>
        </div>
    );
}

const renderBlocks = (
    blocks: AiMarkdownBlock[],
    keyPrefix: string,
    copyLabel: string,
    copiedLabel: string,
): React.ReactNode =>
    blocks.map((block, index) => {
        const key = `${keyPrefix}-${index}`;
        switch (block.type) {
            case 'heading': {
                const Tag = `h${Math.min(6, Math.max(1, block.level))}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
                return (
                    <Tag key={key} className={`ck-ai-md-h ck-ai-md-h${block.level}`}>
                        {renderInlines(block.children, key)}
                    </Tag>
                );
            }
            case 'paragraph':
                return <p key={key} className="ck-ai-md-p">{renderInlines(block.children, key)}</p>;
            case 'code':
                return (
                    <AiMarkdownCodeBlock
                        key={key}
                        lang={block.lang}
                        code={block.code}
                        copyLabel={copyLabel}
                        copiedLabel={copiedLabel}
                    />
                );
            case 'blockquote':
                return (
                    <blockquote key={key} className="ck-ai-md-quote">
                        {renderBlocks(block.blocks, key, copyLabel, copiedLabel)}
                    </blockquote>
                );
            case 'list': {
                const ListTag = block.ordered ? 'ol' : 'ul';
                return (
                    <ListTag
                        key={key}
                        className={`ck-ai-md-list ${block.ordered ? 'is-ordered' : 'is-unordered'}`}
                        start={block.ordered && block.start !== 1 ? block.start : undefined}
                    >
                        {block.items.map((item, itemIdx) => (
                            <li key={`${key}-li-${itemIdx}`} className={item.checked !== undefined ? 'is-task' : undefined}>
                                {item.checked !== undefined && (
                                    <input
                                        type="checkbox"
                                        checked={item.checked}
                                        readOnly
                                        tabIndex={-1}
                                        aria-hidden="true"
                                    />
                                )}
                                <span>{renderInlines(item.children, `${key}-li-${itemIdx}`)}</span>
                            </li>
                        ))}
                    </ListTag>
                );
            }
            case 'table':
                return (
                    <div key={key} className="ck-ai-md-table-wrap">
                        <table className="ck-ai-md-table">
                            <thead>
                                <tr>
                                    {block.headers.map((cell, ci) => (
                                        <th
                                            key={`${key}-th-${ci}`}
                                            style={block.alignments[ci] ? { textAlign: block.alignments[ci]! } : undefined}
                                        >
                                            {renderInlines(cell, `${key}-th-${ci}`)}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody>
                                {block.rows.map((row, ri) => (
                                    <tr key={`${key}-tr-${ri}`}>
                                        {row.map((cell, ci) => (
                                            <td
                                                key={`${key}-td-${ri}-${ci}`}
                                                style={block.alignments[ci] ? { textAlign: block.alignments[ci]! } : undefined}
                                            >
                                                {renderInlines(cell, `${key}-td-${ri}-${ci}`)}
                                            </td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                );
            case 'hr':
                return <hr key={key} className="ck-ai-md-hr" />;
        }
    });

export const AiMarkdownContent = React.memo(function AiMarkdownContent({
    text,
    copyLabel = '复制',
    copiedLabel = '已复制',
}: AiMarkdownContentProps) {
    const blocks = useMemo(() => parseAiMarkdown(text), [text]);
    if (blocks.length === 0) {
        return <div className="ck-ai-md">{text}</div>;
    }
    return <div className="ck-ai-md">{renderBlocks(blocks, 'md', copyLabel, copiedLabel)}</div>;
});
