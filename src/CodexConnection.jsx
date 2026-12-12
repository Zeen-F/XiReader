import React, { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_CLI_ENGINE, cliEngineMeta } from '../shared/cli-engines.mjs';
import { api } from './api.js';

const names = {
  disconnected: '未检查',
  connecting: '连接中',
  ready: '可用',
  'auth-required': '需要登录',
  'cli-missing': 'CLI 未找到',
  error: '连接错误',
};

export default function CodexConnection({
  engine = DEFAULT_CLI_ENGINE,
  engines,
  onEngineChange,
  connection,
  onConnection,
  selection,
  onSelection,
  busy,
  compact = false,
  autoCheck = false,
}) {
  const [checkingEngine, setCheckingEngine] = useState(null);
  const autoCheckedEngines = useRef(new Set());
  const checks = useRef(new Map());
  const checking = checkingEngine === engine;
  const meta = cliEngineMeta(engine);

  useEffect(() => {
    let alive = true;
    let timer;
    const targetEngine = engine;
    const endpoint =
      targetEngine === DEFAULT_CLI_ENGINE
        ? '/codex/connection'
        : `/codex/connection?engine=${encodeURIComponent(targetEngine)}`;
    const read = async () => {
      const stamp = checks.current.get(targetEngine);
      try {
        if (stamp?.pending) return;
        const value = await api(endpoint);
        if (alive && stamp === checks.current.get(targetEngine)) {
          onConnection(targetEngine, (previous) =>
            JSON.stringify(previous) === JSON.stringify(value) ? previous : value,
          );
        }
      } catch {
        /* retry on next poll */
      } finally {
        if (alive) timer = setTimeout(read, 3000);
      }
    };
    void read();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [engine, onConnection]);

  const check = useCallback(
    async (targetEngine = engine) => {
      if (checks.current.get(targetEngine)?.pending) return;
      const stamp = { pending: true };
      checks.current.set(targetEngine, stamp);
      setCheckingEngine(targetEngine);
      const targetMeta = cliEngineMeta(targetEngine);
      onConnection(targetEngine, {
        state: 'connecting',
        message: `正在检查已有 ${targetMeta.label} CLI 与模型能力…`,
        models: [],
      });
      try {
        const body =
          targetEngine === DEFAULT_CLI_ENGINE
            ? '{}'
            : JSON.stringify({ engine: targetEngine });
        onConnection(targetEngine, await api('/codex/connection', { method: 'POST', body }));
      } catch (error) {
        onConnection(targetEngine, { state: 'error', message: error.message, models: [] });
      } finally {
        stamp.pending = false;
        setCheckingEngine((prev) => (prev === targetEngine ? null : prev));
      }
    },
    [engine, onConnection],
  );

  useEffect(() => {
    if (!autoCheck || engine === DEFAULT_CLI_ENGINE) return;
    if (connection.state !== 'disconnected') return;
    if (autoCheckedEngines.current.has(engine)) return;
    autoCheckedEngines.current.add(engine);
    void check(engine);
  }, [autoCheck, engine, connection.state, check]);

  const model = connection.models?.find((m) => m.id === selection?.model);

  if (compact && connection.state === 'ready') {
    return (
      <section
        className="codex-connection v2-conn-inline"
        aria-label={`${meta.label} 连接与模型`}
      >
        <button
          type="button"
          className="v2-conn-dot-btn"
          aria-label="重新检查连接"
          title={`${meta.label} 可用 · ${connection.message || '本地 CLI 已就绪'}（点击重新检查）`}
          disabled={checking || busy}
          onClick={() => void check(engine)}
        >
          <span className="v2-conn-dot" aria-hidden="true" />
          <span className="sr-only" role="status">
            可用
          </span>
        </button>
        <div className="codex-model-controls v2-inline-models">
          <select
            aria-label={`${meta.label} 模型`}
            title={`选择 ${meta.label} 模型`}
            value={selection?.model || ''}
            disabled={busy || checking}
            onChange={(event) => {
              const next = connection.models.find((m) => m.id === event.target.value);
              if (next) onSelection({ model: next.id, effort: next.defaultEffort ?? null });
            }}
          >
            {connection.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
          <select
            aria-label={`${meta.label} 推理强度`}
            title="选择推理强度"
            value={selection?.effort || ''}
            disabled={busy || checking || !model?.efforts.length}
            onChange={(event) =>
              onSelection({ ...selection, effort: event.target.value || null })
            }
          >
            {!selection?.effort && <option value="">默认</option>}
            {model?.efforts.map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </select>
        </div>
      </section>
    );
  }

  return (
    <section
      className={`codex-connection ${compact ? 'v2-conn-banner' : ''}`}
      aria-label={`${meta.label} 连接与模型`}
    >
      <div className="v2-conn-header">
        <strong>
          <span className={`v2-conn-dot state-${connection.state}`} aria-hidden="true" />
          {meta.label} · <span role="status">{names[connection.state] || '未知状态'}</span>
        </strong>
        {!compact && engines?.length && onEngineChange && (
          <select
            className="v2-engine-select"
            aria-label="选择 AI 引擎"
            title="切换本机 AI CLI 引擎"
            value={engine}
            disabled={busy || checking}
            onChange={(e) => onEngineChange(e.target.value)}
          >
            {engines.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        )}
        <button type="button" disabled={checking || busy} onClick={() => void check(engine)}>
          {connection.state === 'disconnected' ? `连接 ${meta.label}` : '重新检查连接'}
        </button>
      </div>
      {connection.state === 'ready' ? (
        <details className="codex-connection-detail">
          <summary>连接详情</summary>
          <p>{connection.message}</p>
        </details>
      ) : (
        <p className="codex-connection-error">{connection.message}</p>
      )}
      {connection.state === 'ready' && (
        <div className="codex-model-controls">
          <label>
            模型
            <select
              aria-label={`${meta.label} 模型`}
              value={selection?.model || ''}
              disabled={busy || checking}
              onChange={(event) => {
                const next = connection.models.find((m) => m.id === event.target.value);
                if (next) onSelection({ model: next.id, effort: next.defaultEffort ?? null });
              }}
            >
              {connection.models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            推理强度
            <select
              aria-label={`${meta.label} 推理强度`}
              value={selection?.effort || ''}
              disabled={busy || checking || !model?.efforts.length}
              onChange={(event) =>
                onSelection({ ...selection, effort: event.target.value || null })
              }
            >
              {!selection?.effort && <option value="">运行时默认</option>}
              {model?.efforts.map((e) => (
                <option key={e} value={e}>
                  {e}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {connection.state === 'auth-required' && (
        <p className="codex-connection-error">
          {engine === 'antigravity-cli'
            ? '请在终端运行 agy login 完成登录，完成后点“重新检查连接”。这里不会启动登录或接受密码。'
            : '请在终端运行已有 Codex 的登录流程，完成后点“重新检查连接”。这里不会启动登录或接受密码。'}
        </p>
      )}
    </section>
  );
}
