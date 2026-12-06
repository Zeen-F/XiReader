import React, { useEffect, useState } from 'react';
import { api } from './api.js';

const names = {
  disconnected: '未检查',
  connecting: '连接中',
  ready: '可用',
  'auth-required': '需要登录',
  'cli-missing': 'CLI 未找到',
  error: '连接错误',
};

export default function CodexConnection({ connection, onConnection, selection, onSelection, busy, compact = false }) {
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    let alive = true;
    let timer;
    const read = async () => {
      try {
        const value = await api('/codex/connection');
        if (alive) onConnection(previous => (JSON.stringify(previous) === JSON.stringify(value) ? previous : value));
      } catch { /* retry on next poll */ }
      if (alive) timer = setTimeout(read, 3000);
    };
    void read();
    return () => { alive = false; clearTimeout(timer); };
  }, []);

  const check = async () => {
    if (checking) return;
    setChecking(true);
    onConnection({ state: 'connecting', message: '正在检查已有 CLI 与模型能力…', models: [] });
    try {
      onConnection(await api('/codex/connection', { method: 'POST', body: '{}' }));
    } catch (error) {
      onConnection({ state: 'error', message: error.message, models: [] });
    } finally {
      setChecking(false);
    }
  };

  const model = connection.models?.find(m => m.id === selection?.model);

  if (compact && connection.state === 'ready') {
    return (
      <section className="codex-connection v2-conn-inline" aria-label="Codex 连接与模型">
        <button
          type="button"
          className="v2-conn-dot-btn"
          aria-label="重新检查连接"
          title={`Codex 可用 · ${connection.message || '本地 CLI 已就绪'}（点击重新检查）`}
          disabled={checking || busy}
          onClick={check}
        >
          <span className="v2-conn-dot" aria-hidden="true" />
          <span className="sr-only" role="status">可用</span>
        </button>
        <div className="codex-model-controls v2-inline-models">
          <select
            aria-label="Codex 模型"
            title="选择 Codex 模型"
            value={selection?.model || ''}
            disabled={busy || checking}
            onChange={event => {
              const next = connection.models.find(m => m.id === event.target.value);
              onSelection({ model: next.id, effort: next.defaultEffort });
            }}
          >
            {connection.models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
          <select
            aria-label="Codex 推理强度"
            title="选择推理强度"
            value={selection?.effort || ''}
            disabled={busy || checking || !model?.efforts.length}
            onChange={event => onSelection({ ...selection, effort: event.target.value || null })}
          >
            {!selection?.effort && <option value="">默认</option>}
            {model?.efforts.map(e => <option key={e} value={e}>{e}</option>)}
          </select>
        </div>
      </section>
    );
  }

  return (
    <section className={`codex-connection ${compact ? 'v2-conn-banner' : ''}`} aria-label="Codex 连接与模型">
      <div className="v2-conn-header">
        <strong>
          <span className={`v2-conn-dot state-${connection.state}`} aria-hidden="true" />
          Codex · <span role="status">{names[connection.state] || '未知状态'}</span>
        </strong>
        <button type="button" disabled={checking || busy} onClick={check}>
          {connection.state === 'disconnected' ? '连接 Codex' : '重新检查连接'}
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
              aria-label="Codex 模型"
              value={selection?.model || ''}
              disabled={busy || checking}
              onChange={event => {
                const next = connection.models.find(m => m.id === event.target.value);
                onSelection({ model: next.id, effort: next.defaultEffort });
              }}
            >
              {connection.models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
            </select>
          </label>
          <label>
            推理强度
            <select
              aria-label="Codex 推理强度"
              value={selection?.effort || ''}
              disabled={busy || checking || !model?.efforts.length}
              onChange={event => onSelection({ ...selection, effort: event.target.value || null })}
            >
              {!selection?.effort && <option value="">运行时默认</option>}
              {model?.efforts.map(e => <option key={e} value={e}>{e}</option>)}
            </select>
          </label>
        </div>
      )}
      {connection.state === 'auth-required' && (
        <p className="codex-connection-error">请在终端运行已有 Codex 的登录流程，完成后点“重新检查连接”。这里不会启动登录或接受密码。</p>
      )}
    </section>
  );
}
