import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';

const source = await readFile(new URL('./ai_markdown.ts', import.meta.url), 'utf8');
const transpiled = ts.transpileModule(source, {
    compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
    },
    fileName: 'ai_markdown.ts',
    reportDiagnostics: true,
});
assert.deepEqual(
    (transpiled.diagnostics || []).filter(item => item.category === ts.DiagnosticCategory.Error),
    [],
);
const md = await import(
    `data:text/javascript;base64,${Buffer.from(transpiled.outputText).toString('base64')}`
);

test('renders CJK bold + inline code + paragraphs from real CK AI explanations', () => {
    const sample = [
        '选中的是 **「全局定义」** 积木。它的内部输入 `DO` 用来放全局声明，目前只连接了一个「声明变量」积木。',
        '',
        '这个变量名为 `variable`，类型是整型 `int`，当前生成的代码是 `int variable = 0;`。',
        '',
        '**执行顺序**：先完成全局变量初始化，再执行 `setup()`，随后反复执行 `loop()`。',
    ].join('\n');

    const blocks = md.parseAiMarkdown(sample);
    assert.equal(blocks.length, 3);
    assert.equal(blocks[0].type, 'paragraph');
    assert.equal(blocks[0].children[1].type, 'strong');
    assert.equal(blocks[0].children[1].children[0].value, '「全局定义」');
    assert.ok(blocks[0].children.some(n => n.type === 'code' && n.value === 'DO'));
    assert.ok(blocks[1].children.some(n => n.type === 'code' && n.value === 'int variable = 0;'));
    assert.equal(blocks[2].children[0].type, 'strong');
    assert.equal(blocks[2].children[0].children[0].value, '执行顺序');
});

test('parses fenced code blocks (closed and unclosed streaming), headings, lists, quotes, and tables', () => {
    const sample = [
        '### 接线说明',
        '',
        '> 注意共地（GND）',
        '',
        '| 引脚 | 说明 |',
        '| --- | :---: |',
        '| `D2` | **舵机信号** |',
        '',
        '- 第一项',
        '- [x] 已验证 `setup()`',
        '',
        '1. 初始化',
        '2. 循环',
        '',
        '```cpp',
        'int variable = 0;',
        '```',
        '',
        '```c',
        'void loop() {',
    ].join('\n');

    const blocks = md.parseAiMarkdown(sample);
    assert.equal(blocks[0].type, 'heading');
    assert.equal(blocks[0].level, 3);
    assert.equal(blocks[1].type, 'blockquote');
    assert.equal(blocks[2].type, 'table');
    assert.equal(blocks[2].headers.length, 2);
    assert.equal(blocks[2].alignments[1], 'center');
    assert.equal(blocks[2].rows[0][0][0].type, 'code');
    assert.equal(blocks[2].rows[0][1][0].type, 'strong');
    assert.equal(blocks[3].type, 'list');
    assert.equal(blocks[3].ordered, false);
    assert.equal(blocks[3].items[1].checked, true);
    assert.equal(blocks[4].type, 'list');
    assert.equal(blocks[4].ordered, true);
    assert.equal(blocks[5].type, 'code');
    assert.equal(blocks[5].lang, 'cpp');
    assert.equal(blocks[5].closed, true);
    assert.equal(blocks[6].type, 'code');
    assert.equal(blocks[6].lang, 'c');
    assert.equal(blocks[6].closed, false);
});

test('protects snake_case identifiers and rejects unsafe javascript: links', () => {
    const nodes = md.parseMarkdownInline('调用 digital_write_pin 和 [点我](javascript:alert(1)) 以及 [文档](https://ckswitch.site)');
    assert.ok(!nodes.some(n => n.type === 'em'), 'snake_case must not become italic');
    assert.ok(!nodes.some(n => n.type === 'link' && n.href.startsWith('javascript:')));
    const safeLinks = nodes.filter(n => n.type === 'link');
    assert.equal(safeLinks.length, 1);
    assert.equal(safeLinks[0].href, 'https://ckswitch.site/');
});
