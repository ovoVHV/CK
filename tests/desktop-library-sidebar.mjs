import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { connectDesktop } from './desktop-client.mjs';

// Run via Start-Preview.ps1 against an isolated CKData outside HOME, using a
// saved project and the block types that should be available in its sidebar.
// CK_SIDEBAR_FIXTURE points to a JSON file with project, board, minBlocks and
// categories: [{ name, types: [...] }]. Optional drag is a block in the last
// category. deniedFiles are existing paths relative to this test's sysroot.
const config = JSON.parse(fs.readFileSync(process.env.CK_V9_ENGINE_CONFIG, 'utf8'));
const fixture = JSON.parse(fs.readFileSync(process.env.CK_SIDEBAR_FIXTURE, 'utf8'));
const out = config.paths.evidenceRoot;
const c = await connectDesktop();
const ev = c.evaluate, json = JSON.stringify, sleep = n => new Promise(r => setTimeout(r, n));
const workspace = 'window.CK_NATIVE_REGRESSION?.getCurrent()?.workspace';
const button = 'document.querySelector(\'[data-ck-role="build-compile-action"]\')';
const categories = "[...document.querySelectorAll('.blocklyToolboxCategory')]";
const names = categories + '.filter(el=>el.getBoundingClientRect().height>0).map(el=>el.innerText.trim()).filter(Boolean)';
const flyout = workspace + '?.getFlyout()?.getWorkspace()?.getTopBlocks(false)';
const report = { categories: {}, board: fixture.board };
async function wait(expression, label, timeout = 15000) {
  for (let start = Date.now(); Date.now() - start < timeout; ) {
    const result = await ev(expression);
    if (result) return result;
    await sleep(150);
  }
  throw Error(label + ': ' + json(await ev(names)));
}
async function clickCategory(name) {
  const target = categories + '.find(el=>el.innerText.trim()===' + json(name) + ')';
  await wait(target + '?.getBoundingClientRect().height', 'Missing: ' + name);
  await ev(target + '.scrollIntoView({block:"nearest"})');
  await sleep(150);
  const point = await ev('(()=>{const r=' + target + '.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2};})()');
  await c.input('Input.dispatchMouseEvent', { type:'mousePressed', ...point, button:'left', buttons:1, clickCount:1 });
  await c.input('Input.dispatchMouseEvent', { type:'mouseReleased', ...point, button:'left', buttons:0, clickCount:1 });
  await sleep(400);
}
async function openGroup() {
  await wait(names + '.includes("扩展库")', 'No extension group');
  if (!await ev(names + '.includes(' + json(fixture.categories[0].name) + ')')) await clickCategory('扩展库');
}
async function verifyCategory({ name, types }) {
  await clickCategory(name);
  const actual = await wait(flyout + '?.map(b=>b.type)', 'No flyout');
  report.categories[name] = actual.length;
  assert.deepEqual([...actual].sort(), [...types].sort(), name);
  console.log(name, actual.length);
}

async function dragBlock(type) {
  const point = await ev('(()=>{const b=' + flyout + '.find(b=>b.type===' + json(type) + ');const r=b.getSvgRoot().getBoundingClientRect();return {x:r.left+16,y:r.top+14,destX:innerWidth*0.71,destY:innerHeight*0.55}})()');
  const { x, y, destX, destY } = point;
  const send = opts => c.input('Input.dispatchMouseEvent', opts);
  const count = workspace + '.getAllBlocks(false).filter(b=>b.type===' + json(type) + ').length';
  const before = await ev(count);
  await send({type:'mouseMoved', x, y});
  await send({type:'mousePressed', x, y, button:'left', buttons:1, clickCount:1});
  for (let i=1; i<=14; i++) {
    await send({type:'mouseMoved', x:x+(destX-x)*i/14, y:y+(destY-y)*i/14, button:'left', buttons:1});
    await sleep(32);
  }
  await send({type:'mouseReleased', x:destX, y:destY, button:'left', buttons:0, clickCount:1});
  await wait(count + '===' + (before+1), 'Drag failed: ' + type, 4000);
  report.dragged = type;
  await ev(workspace + '.undo(false)');
  await wait(count + '===' + before, 'Undo failed', 4000);
}
async function compile() {
  await ev(`(()=>{const orig=window.fetch.bind(window); window.fetch=async(u,opt)=>{
    const response=await orig(u,opt);
    if(String(u).includes('compile_sketch')) window.sidebarBuild={ board:JSON.parse(opt.body).fqbn, status:response.headers.get('Tauri-Response'), result:await response.clone().text() };
    return response;
  };return true})()`);
  await wait(button + '?.disabled===false', 'Compile disabled');
  await ev(button + '.click()');
  const result = await wait('window.sidebarBuild', 'Compile timed out', 150000);
  assert.equal(result.status, 'ok', result.result.slice(-600));
  assert.ok(result.board.startsWith(fixture.board));
  report.compiled = result.board;
  await wait(button + '?.disabled===false', 'Compile did not unlock');
}

try {
  const payload = { requestId:randomUUID(), path:fixture.project, source:'sidebar-regression' };
  const ready = 'document.querySelector(\'[data-ck-role="workspace-project-identity"]\')?.title.endsWith(' + json(path.basename(fixture.project)) + ')&&!document.querySelector(\'[data-ck-role="project-load-progress"]\')';
  for (let i=0; i<10 && !await ev(ready); i++) {
    await ev('window.__TAURI_INTERNALS__.invoke("plugin:event|emit",{event:"ck-project-open-requested",payload:' + json(payload) + '})');
    await sleep(800);
  }
  await wait(ready, 'Project did not open');
  await wait(workspace + '?.getAllBlocks(false).length>=' + fixture.minBlocks, 'Workspace blocks did not load', 25000);
  await sleep(450);
  report.workspaceBlocks = await ev(workspace + '?.getAllBlocks(false).length');
  console.log('Workspace', report.workspaceBlocks, await ev(names));
  assert.ok(report.workspaceBlocks >= fixture.minBlocks);
  await openGroup();
  for (const entry of fixture.categories) await verifyCategory(entry);
  for (const category of fixture.excluded || []) assert.ok(!await ev(names + '.includes(' + json(category) + ')'));
  for (const relative of fixture.deniedFiles || []) {
    const file = path.join(config.paths.sysroot, relative);
    assert.ok(fs.existsSync(file), 'Missing access control fixture: ' + relative);
    const status = await ev('window.__TAURI_INTERNALS__.invoke("plugin:fs|read_text_file",{path:' + json(file) + '}).then(()=>"readable",e=>String(e))');
    assert.match(status, /forbidden path/, 'Unexpected file access: ' + relative);
  }
  fs.writeFileSync(path.join(out, 'sidebar.png'), await c.screenshot());
  if (fixture.drag) await dragBlock(fixture.drag);
  if (fixture.compile) await compile();
  console.log(json(report));
  fs.writeFileSync(path.join(out, 'sidebar.json'), json(report));
} catch (e) {
  fs.writeFileSync(path.join(out, 'failure.png'), await c.screenshot());
  console.log(await ev('document.body.innerText.slice(-480)'));
  throw e;
} finally {
  c.close();
}
