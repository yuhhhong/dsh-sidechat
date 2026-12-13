import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
const helpers = source.slice(source.indexOf('    function historyBoundary('), source.indexOf('    class Manager'));
const { historyBoundary, isNewNode, activityCatalogSnapshot } = new Function(`${helpers}\nreturn { historyBoundary, isNewNode, activityCatalogSnapshot };`)();
const registration = source.slice(source.indexOf('    const catalogFilters ='), source.indexOf('    function mirrorNativeSession('));
const React = {
  useMemo: (factory) => factory(),
  useCallback: (callback) => callback,
  useEffect: (effect) => effect(),
  useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
};
const loadRegistration = (mirror) => new Function('React', 'h', 'visibleCatalog', 'catalogSnapshot', 'activityCatalogSnapshot', 'mirrorNativeSession', `
  const catalogActionsSlot = 'conversation.session.header.actions';
  const catalogLineageSlot = 'conversation.session.header.lineage';
  const catalogFooterSlot = 'conversation.session.header.actions.subagent.footer';
  const catalogSlot = name => 'dshSidechat.catalog.' + name;
  ${registration}
  return { registerCatalogFilter, watchCatalogFilter, registerCatalogCompatibility };
`)(React, (component, props) => ({ component, props }), (_entries) => _entries, (snapshot) => snapshot, activityCatalogSnapshot, mirror);

function catalogFixture() {
  const closed = new Set(['sidechat-ended']);
  const parents = { parent: { closed } };
  const projections = { parent: { values: { subagentCatalog: [{ id: 'ordinary' }, { id: 'sidechat-open' }, { id: 'sidechat-ended' }] } } };
  const subagents = [{ id: 'ordinary' }, { id: 'sidechat-open' }, { id: 'sidechat-ended' }, { id: 'sidechat-unknown' }];
  const jobs = [{ id: 'sidechat-ended' }];
  const snapshot = new Map([['parent', new Map([['subagents', subagents], ['background-jobs', jobs]])]]);
  return { parents, projections, subagents, jobs, snapshot };
}

function registryFixture(entries) {
  const added = [];
  const injected = [];
  const mirrored = [];
  const released = [];
  const subscribers = new Map();
  const ctx = {
    slots: {
      entries: (name) => entries[name] ?? [],
      subscribe(name, listener) {
        subscribers.set(name, listener);
        return () => { subscribers.delete(name); };
      },
      inject(name, effect) {
        injected.push(name);
        return effect();
      },
      register(options, component) {
        added.push({ options, component });
        return () => { released.push(options.name); };
      },
    },
  };
  const api = loadRegistration((_ctx, roots) => { mirrored.push(roots); return () => { released.push('mirror'); }; });
  return { ...api, ctx, added, injected, mirrored, released, subscribers };
}

test('现代侧聊历史不借用父会话序号，旧版仍保留 seed 边界', () => {
  assert.equal(historyBoundary({ cutoffSeq: 800, historyBoundarySeq: -1 }), -1);
  assert.equal(historyBoundary({ cutoffSeq: 800 }), 801);
  assert.equal(isNewNode({ anchorSeq: 6, data: { source: { kind: 'agent-message' } } }, -1), true);
  assert.equal(isNewNode({ anchorSeq: 6, data: { source: { kind: 'sidechat-background' } } }, -1), false);
  assert.equal(isNewNode({ anchorSeq: 7, data: { source: { kind: 'sidechat-lease' } } }, -1), false);
  assert.equal(isNewNode({ anchorSeq: 800, data: {} }, 801), false);
  assert.equal(isNewNode({ anchorSeq: 802, data: {} }, 801), true);
});

test('新版活动投影只移除已确认关闭的侧聊，不修改原生状态或其他活动', () => {
  const { snapshot, parents, projections, subagents, jobs } = catalogFixture();
  const projected = activityCatalogSnapshot(snapshot, parents, projections);
  assert.deepEqual(projected.get('parent').get('subagents').map((item) => item.id), ['ordinary', 'sidechat-open', 'sidechat-unknown']);
  assert.equal(projected.get('parent').get('background-jobs'), jobs);
  assert.equal(snapshot.get('parent').get('subagents'), subagents);
  assert.equal(subagents.length, 4);
  assert.equal(activityCatalogSnapshot(snapshot, {}, projections), snapshot);
});

test('新版活动投影隐藏已关闭分支的后代，并在目录循环时终止', () => {
  const { snapshot, parents, projections } = catalogFixture();
  projections['sidechat-ended'] = { values: { subagentCatalog: [{ id: 'descendant' }] } };
  projections.descendant = { values: { subagentCatalog: [{ id: 'sidechat-ended' }] } };
  snapshot.get('parent').get('subagents').push({ id: 'descendant' });
  assert.equal(activityCatalogSnapshot(snapshot, parents, projections).get('parent').get('subagents').some((item) => item.id === 'descendant'), false);
});

test('新版只包装原生会话面板，缺失旧标题栏条目时不注册或报错', () => {
  const children = { 'conversation.session.panel.activity.item.actions': { kind: 'keyed', scope: 'session' } };
  const native = { options: { priority: 0 }, children, inject: () => ({ hooks: {} }), component() {} };
  const state = registryFixture({ 'conversation.chat.aside': [native], 'conversation.session.header.actions': [{ options: { id: 'agent-preset' } }] });
  state.registerCatalogCompatibility(state.ctx, {});
  assert.equal(state.added.length, 1);
  assert.equal(state.added[0].options.name, 'conversation.chat.aside');
  assert.equal(state.added[0].options.priority, -1);
  assert.equal(state.added[0].options.inject, native.inject);
  assert.deepEqual(state.added[0].options.children, { 'dshSidechat.catalog.conversation.session.panel.activity.item.actions': children['conversation.session.panel.activity.item.actions'] });
  assert.ok(state.mirrored.some((roots) => roots.includes('conversation.session.panel.activity.item.actions')));
});

test('旧版继续包装标题栏目录及面包屑，其他 aside 不会被误认成活动面板', () => {
  const action = { options: { id: 'subagent-catalog', priority: 5 }, children: { 'conversation.session.header.actions.subagent.footer': { kind: 'list', scope: 'session' } }, store: {}, component() {} };
  const lineage = { options: {}, component() {} };
  const state = registryFixture({ 'conversation.chat.aside': [{ options: {}, component() {} }], 'conversation.session.header.actions': [action], 'conversation.session.header.lineage': [lineage] });
  state.registerCatalogCompatibility(state.ctx, {});
  assert.deepEqual(state.added.map((entry) => entry.options.name), ['conversation.session.header.actions', 'conversation.session.header.lineage']);
  assert.equal(state.added[0].options.priority, 4);
  assert.equal(state.added[0].options.store, action.store);
  assert.ok(state.added[0].options.children['dshSidechat.catalog.conversation.session.header.actions.subagent.footer']);
});

test('原生面板迟到、移除与重新注册时更新包装，忽略自己的注册通知', () => {
  const name = 'conversation.chat.aside';
  const entries = { [name]: [] };
  const state = registryFixture(entries);
  const stop = state.watchCatalogFilter(state.ctx, {}, name, undefined, 'activity');
  assert.equal(state.added.length, 0);
  const native = { options: {}, children: { 'conversation.session.panel.activity.item.actions': {} }, component() {} };
  entries[name].push(native);
  state.subscribers.get(name)();
  assert.equal(state.added.length, 1);
  entries[name].unshift(state.added[0]);
  state.subscribers.get(name)();
  assert.equal(state.added.length, 1);
  entries[name].splice(entries[name].indexOf(native), 1);
  state.subscribers.get(name)();
  assert.deepEqual(state.released, ['mirror', name]);
  entries[name].push(native);
  state.subscribers.get(name)();
  assert.equal(state.added.length, 2);
  stop();
  assert.equal(state.subscribers.has(name), false);
  assert.deepEqual(state.released, ['mirror', name, 'mirror', name]);
});

test('面板包装向原生组件提供过滤后活动钩子，卸载时释放私有子槽位', () => {
  const fixture = catalogFixture();
  fixture.projections.unrelated = { values: { subagentCatalog: [{ id: 'sidechat-other' }] } };
  const name = 'conversation.chat.aside';
  const native = { options: {}, children: { 'conversation.session.panel.activity.item.actions': {} }, component() {} };
  const state = registryFixture({ [name]: [native] });
  const observed = [];
  const manager = { catalog: { subscribe() {}, getSnapshot: () => fixture.parents }, ensureCatalog: (id) => observed.push(id) };
  const dispose = state.registerCatalogFilter(state.ctx, manager, name, undefined, 'activity');
  const rendered = state.added[0].component({ sessionId: 'parent', useSessions: (select) => select({ projectionsBySession: fixture.projections }), useActivityItems: (select) => select(fixture.snapshot) });
  assert.equal(rendered.component, native.component);
  const first = rendered.props.useActivityItems((snapshot) => snapshot);
  assert.equal(rendered.props.useActivityItems((snapshot) => snapshot), first);
  assert.deepEqual(first.get('parent').get('subagents').map((item) => item.id), ['ordinary', 'sidechat-open', 'sidechat-unknown']);
  assert.ok(observed.includes('parent'));
  assert.equal(observed.includes('unrelated'), false);
  assert.equal(observed.includes('sidechat-ended'), false);
  dispose();
  assert.deepEqual(state.released, ['mirror', name]);
});

test('侧聊展示引用请求 conversation facet，并在资源关闭时释放引用', async () => {
  const resource = source.slice(source.indexOf('    function resourceProvider('), source.indexOf('    // 引用在编辑器中占一个字符'));
  const target = { parentId: 'parent', id: 'sidechat-open', bootId: 'boot' };
  const resourceProvider = new Function('parseAddress', 'KIND', 'errorText', `${resource}\nreturn resourceProvider;`)(() => target, 'sidechat', (error) => error.message);
  const calls = [];
  let releases = 0;
  const reference = { ready: Promise.resolve(), release() { releases += 1; } };
  const ctx = { sessions: { retain(address, options) { calls.push({ address, options }); return reference; } } };
  const model = { snapshot: { bootId: 'boot', records: [{ id: 'sidechat-open', childId: 'child' }] }, subscribe: () => () => {} };
  const manager = { parent: () => model, ensure() {} };
  const signal = new AbortController().signal;
  const stream = resourceProvider(ctx, manager).open('address', { signal });
  assert.equal((await stream.next()).value.value.phase, 'opening');
  assert.equal((await stream.next()).value.value.reference, reference);
  assert.deepEqual(calls[0].address, { parentSessionId: 'parent', childSessionId: 'child', mode: 'continuable' });
  assert.deepEqual(calls[0].options.facets, { conversation: true });
  assert.equal(calls[0].options.signal, signal);
  await stream.return();
  assert.equal(releases, 1);
});
