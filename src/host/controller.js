import { randomUUID } from 'node:crypto';
import { LIMIT, PROVIDER, boundaryText, captureBackground, userMessage } from './background.js';
import { continuationContent, currentSelection, prepareContent, storeUpload, validateSelection } from './input.js';

function service(ctx, key) {
  return typeof ctx.get === 'function' ? ctx.get(key) : ctx[key];
}

function currentDirectory(ctx, session) {
  const directory = service(ctx, 'workingDirectory');
  if (typeof directory?.get === 'function') {
    return directory.get(session);
  }
  // TODO(dsh-0.2): 后续版本移除旧版会话头的工作目录回退。
  return session.header.cwd;
}

function skillLocation(ctx, session, cwd) {
  const host = service(ctx, 'workingDirectory')?.host?.(session);
  if (!host) {
    return { cwd };
  }
  const hostIsOnlyMachine = service(ctx, 'execHostPolicy')?.canSwitchHosts?.(session) === false;
  return { cwd: host.cwd, host: host.id, hostIsOnlyMachine };
}

function visibleSkill(location, skill) {
  if (!skill.invocation.userInvocable) {
    return false;
  }
  const base = skill.resourceBase;
  return !location.hostIsOnlyMachine || base === undefined || base.kind === 'url' || (base.kind === 'directory' && base.host === location.host);
}

function modelCatalog(ctx) {
  const models = service(ctx, 'modelController');
  if (typeof models?.catalog === 'function') {
    return models.catalog();
  }
  // TODO(dsh-0.2): 后续版本移除旧版会话控制器的模型目录入口。
  const sessions = service(ctx, 'sessionController');
  if (typeof sessions?.modelCatalog === 'function') {
    return sessions.modelCatalog();
  }
  throw new Error('宿主模型目录服务不可用。');
}

// TODO(dsh-0.2): 后续版本移除种子协议检测。内置提供方尚未注册时才借助旧版目录入口判断。
function usesHistorySeed(ctx) {
  for (const name of ['spawn', 'fork']) {
    const provider = ctx.subagents?.getProvider?.(name);
    if (provider?.continuable === true) {
      return false;
    }
    if (typeof provider?.prepareContinuable === 'function') {
      return true;
    }
  }
  return typeof service(ctx, 'sessionController')?.modelCatalog === 'function';
}

export class SidechatController {
  constructor(ctx) {
    this.ctx = ctx;
    this.usesSeed = usesHistorySeed(ctx);
    this.disposed = false;
    this.bootId = randomUUID();
    this.records = new Map();
    this.closed = new Set();
    this.agentDisposers = new Map();
  }

  list(parentId) {
    return { bootId: this.bootId, limit: LIMIT, records: [...this.records.values()].filter((record) => record.parentId === parentId).map((record) => this.describe(record)) };
  }

  describe(record) {
    const child = this.ctx.agents.get(record.id);
    return {
      id: record.id,
      parentId: record.parentId,
      childId: record.started ? record.id : null,
      title: record.title,
      status: record.status,
      cutoffSeq: record.cutoffSeq,
      historyBoundarySeq: record.historyBoundarySeq,
      cutoffTime: record.cutoffTime,
      createdAt: record.createdAt,
      running: child?.status === 'running',
      model: currentSelection(record, child)?.model ?? null,
      selection: currentSelection(record, child),
      permission: child === undefined ? record.permission : this.currentPermission(child.session),
      error: record.error ?? null,
    };
  }

  requireRecord(parent, id) {
    const record = this.records.get(id);
    if (record === undefined || record.parentId !== parent.id || record.status === 'closing') {
      throw new Error('侧边聊天已结束或不属于当前主会话。');
    }
    return record;
  }

  currentPermission(session) {
    if (this.ctx.sandboxPolicy.overrideOf(session) === 'workspace-write' && this.ctx.approval.overrideOf(session) === 'never') {
      return 'default';
    }
    return this.ctx.permissionPresets.current(session);
  }

  applyPermission(session, permission) {
    if (permission === 'default') {
      // “默认”是侧聊专用组合，不写入宿主的预设名称。
      session.append('sandbox/mode', { mode: 'workspace-write' });
      session.append('approval/policy', { policy: 'never' });
    } else {
      this.ctx.permissionPresets.set(session, permission);
    }
  }

  async create(parent, signal) {
    const selection = parent.model.current();
    const agentOptions = { ...parent.options, ...selection };
    const cwd = currentDirectory(this.ctx, parent.session);
    const background = await captureBackground(parent, this.usesSeed);
    signal?.throwIfAborted();
    if (this.disposed) {
      throw new Error('侧聊服务已关闭。');
    }
    // 读取后再计数，确保并发创建不会超过上限。
    const count = this.list(parent.id).records.length;
    if (count >= LIMIT) {
      throw new Error('当前主会话最多打开 3 个侧聊，请先关闭不用的侧聊。');
    }
    const number = count + 1;
    if (selection !== undefined && selection.reasoningEffort === undefined) {
      delete agentOptions.reasoningEffort;
    }
    const record = {
      ...background,
      id: `sidechat-${randomUUID()}`,
      parentId: parent.id,
      title: `侧边聊天 ${number}`,
      createdAt: Date.now(),
      status: 'ready',
      started: false,
      agentOptions,
      selection: selection === undefined ? undefined : { ...selection },
      permission: 'default',
      uploads: new Map(),
      requests: new Map(),
      submitting: null,
      selecting: false,
      cwd,
      controller: new AbortController(),
      activation: null,
      starting: null,
      closing: null,
    };
    this.records.set(record.id, record);
    return { ...this.list(parent.id), record: this.describe(record) };
  }

  requireChild(record) {
    const child = this.ctx.agents.get(record.id);
    if (record.started && child === undefined) {
      throw new Error('侧聊运行实例已释放，请结束此标签并新建侧聊。');
    }
    return child;
  }

  async catalog(parent, input, signal) {
    const record = this.requireRecord(parent, input.id);
    const child = this.requireChild(record);
    const scope = child ?? parent;
    const location = skillLocation(this.ctx, scope.session, child === undefined ? record.cwd : currentDirectory(this.ctx, child.session));
    const [models, skills] = await Promise.all([
      modelCatalog(this.ctx),
      this.ctx.skills.list({ scope, ...location, signal }),
    ]);
    const permissions = this.ctx.permissionPresets.catalog();
    return { ...this.list(parent.id), record: this.describe(record), catalog: { models, permissions: { ...permissions, options: [{ value: 'default', name: '默认' }, ...permissions.options] }, skills: skills.filter((skill) => visibleSkill(location, skill)), selection: currentSelection(record, child) ?? models.default } };
  }

  async upload(parent, input, signal) {
    const record = this.requireRecord(parent, input.id);
    const lifetime = signal === undefined ? record.controller.signal : AbortSignal.any([record.controller.signal, signal]);
    const attachment = await storeUpload(this.ctx, record, input, lifetime);
    return { ...this.list(parent.id), record: this.describe(record), attachment };
  }

  async applySelection(record, selection, signal) {
    const selected = await validateSelection(this.ctx, selection, signal);
    signal?.throwIfAborted();
    const child = this.requireChild(record);
    if (record.status === 'closing') {
      throw new Error('侧边聊天已结束。');
    }
    record.selection = selected;
    record.agentOptions = { ...record.agentOptions, provider: selected.provider, model: selected.model };
    delete record.agentOptions.reasoningEffort;
    if (selected.reasoningEffort !== undefined) {
      record.agentOptions.reasoningEffort = selected.reasoningEffort;
    }
    if (child !== undefined) {
      child.model.select(selected);
    }
  }

  async selectModel(parent, input, signal) {
    const record = this.requireRecord(parent, input.id);
    if (record.submitting !== null || record.selecting) {
      throw new Error('侧聊正在提交消息或切换模型，请稍候。');
    }
    record.selecting = true;
    try {
      await this.applySelection(record, input.selection, signal);
      return { ...this.list(parent.id), record: this.describe(record) };
    } finally {
      record.selecting = false;
    }
  }

  selectPermission(parent, input, signal) {
    const record = this.requireRecord(parent, input.id);
    if (record.submitting !== null || record.selecting) {
      throw new Error('侧聊正在提交消息或切换设置，请稍候。');
    }
    record.selecting = true;
    try {
      if (input.permission !== 'default') {
        this.ctx.permissionPresets.resolve(input.permission);
      }
      signal?.throwIfAborted();
      const child = this.requireChild(record);
      if (child !== undefined) {
        this.applyPermission(child.session, input.permission);
      }
      record.permission = input.permission;
      return { ...this.list(parent.id), record: this.describe(record) };
    } finally {
      record.selecting = false;
    }
  }

  send(parent, input, signal) {
    const record = this.requireRecord(parent, input.id);
    const selection = input.selection;
    const fingerprint = JSON.stringify([input.text ?? '', input.attachments ?? [], selection === undefined ? null : [selection.provider, selection.model, selection.reasoningEffort ?? null], input.delivery ?? 'queue', input.clientTimeZone ?? null]);
    const previous = input.requestId === undefined ? undefined : record.requests.get(input.requestId);
    if (previous !== undefined) {
      if (previous.fingerprint !== fingerprint) {
        throw new Error('同一请求标识不能用于不同的侧聊消息。');
      }
      return previous.promise.then(() => ({ ...this.list(parent.id), record: this.describe(record) }));
    }
    if (!(input.text ?? '').trim() && (input.attachments ?? []).length === 0) {
      throw new Error('请先输入侧聊问题或添加附件。');
    }
    if (record.submitting !== null || record.selecting) {
      throw new Error('侧聊正在提交消息或切换模型，请稍候。');
    }
    const lifetime = signal === undefined ? record.controller.signal : AbortSignal.any([record.controller.signal, signal]);
    record.submitting = this.sendInput(parent, record, input, lifetime).finally(() => { record.submitting = null; });
    if (input.requestId !== undefined) {
      const pending = { fingerprint, promise: record.submitting };
      record.requests.set(input.requestId, pending);
      void pending.promise.catch(() => { record.requests.delete(input.requestId); });
    }
    return record.submitting;
  }

  async sendInput(parent, record, input, signal) {
    record.error = null;
    try {
      if (input.selection !== undefined) {
        await this.applySelection(record, input.selection, signal);
      }
      const { content, images } = await prepareContent(this.ctx, record, input, signal);
      if (record.started) {
        this.requireChild(record);
        // 用户续聊交给托管接口，保留 source.kind=user、树内授权与图片接纳语义。
        const parts = await continuationContent(this.ctx, content, signal);
        signal.throwIfAborted();
        await this.ctx.subagents.prompt({ childSessionId: record.id, requestId: input.requestId ?? randomUUID(), delivery: input.delivery ?? 'queue', content: parts, ...(input.clientTimeZone === undefined ? {} : { clientTimeZone: input.clientTimeZone }) }, signal);
      } else {
        const selection = record.selection ?? (await modelCatalog(this.ctx)).default;
        if (record.selection === undefined) {
          await this.applySelection(record, selection, signal);
        }
        if (images.length > 0) {
          const info = await this.ctx.llm.resolveModelInfo(selection.provider, selection.model, signal);
          if (info.inputModalities !== undefined && !info.inputModalities.includes('image')) {
            throw new Error('所选模型不支持图片，请切换支持图片的模型。');
          }
        }
        signal.throwIfAborted();
        record.status = 'starting';
        record.starting = this.ctx.subagents.startActivation({ provider: PROVIDER, childId: record.id, label: record.title, parent, cwd: record.cwd, agentOptions: record.agentOptions, maxDepth: this.ctx.subagents.resolveMaxDepth(), signal: record.controller.signal, delivery: 'caller', prompt: content });
        const activation = await record.starting;
        record.activation = activation;
        record.started = true;
        if (record.status === 'closing') {
          throw new Error('侧边聊天已结束。');
        }
        record.status = 'open';
        void activation.result.then(() => {
          if (record.status !== 'closing' && this.records.has(record.id)) {
            record.error = '侧聊运行实例已释放，请结束此标签并新建侧聊。';
          }
        }, (error) => { record.error = error.message; });
      }
      for (const id of input.attachments ?? []) {
        record.uploads.delete(id);
      }
      return { ...this.list(parent.id), record: this.describe(record) };
    } catch (error) {
      if (record.status !== 'closing') {
        record.status = record.started ? 'open' : 'ready';
        record.error = error.message;
      }
      throw error;
    } finally {
      record.starting = null;
    }
  }

  attachAgent(agent) {
    if (this.closed.has(agent.id)) {
      throw new Error('该侧边聊天已经结束，不能重新启动。');
    }
    const record = this.records.get(agent.id);
    if (record === undefined) {
      return;
    }
    if (record.background !== undefined) {
      // 非唤醒消息会在首问前被同一步取走，避免独立执行一次背景。
      agent.inject(record.background);
    } else {
      // TODO(dsh-0.2): 后续版本移除旧版种子重放的主会话待办清理。
      agent.inbox.clear();
    }
    this.applyPermission(agent.session, record.permission);
    const { provider, model, reasoningEffort } = record.agentOptions;
    if (provider !== undefined && model !== undefined) {
      agent.model.select({ provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) });
    }
    const disposers = [];
    disposers.push(agent.ctx.systemPrompt.section({ name: 'sidechat:boundary', order: 10000, text: boundaryText(record.parentId) }));
    disposers.push(agent.ctx.on('agent/status', ({ status }) => {
      if (status !== 'idle' || record.status === 'closing' || this.closed.has(record.id)) {
        return;
      }
      // 在驱动真正进入 idle 后放入不唤醒的上下文，保留 caller 投递的 Activation。
      // 不能在 turn/end 放入，否则驱动会把它作为新轮次自动执行。
      agent.inject(userMessage('Wait for the next explicit user question in this side conversation.', { kind: 'sidechat-lease', form: 'context', summary: '等待下一条侧聊问题' }));
    }));
    const previous = this.agentDisposers.get(agent.id);
    if (previous !== undefined) {
      previous();
    }
    const dispose = () => {
      for (const disposer of disposers.reverse()) {
        disposer();
      }
    };
    this.agentDisposers.set(agent.id, dispose);
  }

  async endRecord(record) {
    if (record.closing !== null) {
      return record.closing;
    }
    record.status = 'closing';
    this.closed.add(record.id);
    record.controller.abort();
    record.closing = (async () => {
      if (record.submitting !== null) {
        await record.submitting.catch(() => undefined);
      }
      if (record.starting !== null) {
        await record.starting.catch(() => undefined);
      }
      const child = this.ctx.agents.get(record.id);
      if (child !== undefined) {
        child.cancel({ kind: 'user' });
        child.inbox.clear();
      }
      if (record.activation !== null) {
        await record.activation.dispose();
      }
      this.agentDisposers.get(record.id)?.();
      this.agentDisposers.delete(record.id);
      record.uploads.clear();
      record.requests.clear();
      this.records.delete(record.id);
    })();
    try {
      await record.closing;
    } catch (error) {
      record.closing = null;
      record.error = `结束失败：${error.message}`;
      throw error;
    }
  }

  async end(parent, id) {
    const record = this.records.get(id);
    if (record === undefined) {
      return this.list(parent.id);
    }
    if (record.parentId !== parent.id) {
      throw new Error('侧边聊天不属于当前主会话。');
    }
    await this.endRecord(record);
    return this.list(parent.id);
  }

  stop(parent, id) {
    const record = this.requireRecord(parent, id);
    if (record.status === 'starting') {
      // 启动完成后才能中断；等待实际处理，避免提前返回停止成功。
      return record.starting.then(() => {
        if (record.status !== 'closing') {
          this.ctx.subagents.interrupt(record.id, { kind: 'user' });
        }
        return this.list(parent.id);
      });
    }
    if (record.started) {
      this.ctx.subagents.interrupt(record.id, { kind: 'user' });
    }
    return this.list(parent.id);
  }

  async execute(parent, input, signal) {
    signal?.throwIfAborted();
    switch (input.action) {
      case 'list': {
        return this.list(parent.id);
      }
      case 'create': {
        return this.create(parent, signal);
      }
      case 'send': {
        return this.send(parent, input, signal);
      }
      case 'catalog': {
        return this.catalog(parent, input, signal);
      }
      case 'upload': {
        return this.upload(parent, input, signal);
      }
      case 'selectModel': {
        return this.selectModel(parent, input, signal);
      }
      case 'selectPermission': {
        return this.selectPermission(parent, input, signal);
      }
      case 'end': {
        return this.end(parent, input.id);
      }
      case 'stop': {
        return this.stop(parent, input.id);
      }
      default: {
        throw new Error('未知侧聊操作。');
      }
    }
  }

  async dispose() {
    this.disposed = true;
    await Promise.all([...this.records.values()].map((record) => this.endRecord(record)));
  }
}
