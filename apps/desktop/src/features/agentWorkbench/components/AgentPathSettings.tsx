/** 展示本机代理安装检测结果，并提供路径配置入口。 */

import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { FolderSearch, RefreshCw, X } from 'lucide-react';
import type { AgentInfo } from '@personal-hub/contracts';
import { agentWorkbenchRepository } from '../agentWorkbenchRepository';
import { useAgentWorkbenchStore } from '../agentWorkbenchStore';
import './AgentPathSettings.css';

type Props = { open: boolean; onClose: () => void };

type AgentEnvironment = {
  agents: AgentInfo[];
  collectorPath: string | null;
  nodePath: string | null;
};

export function AgentPathSettings({ open, onClose }: Props) {
  const [environment, setEnvironment] = useState<AgentEnvironment | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [notice, setNotice] = useState('');

  const applyAgents = (agents: AgentInfo[]) => {
    useAgentWorkbenchStore.setState({ agents });
    setDrafts(Object.fromEntries(agents.map(agent => {
      const path = agent.executablePath ?? '';
      return [agent.id, /\.exe$/i.test(path) ? path : ''];
    })));
  };

  const [prevOpen, setPrevOpen] = useState(false);
  if (prevOpen !== open) {
    setPrevOpen(open);
    if (open) {
      setChecking(true);
      setNotice('');
    }
  }

  const check = useCallback(async () => {
    setChecking(true);
    setNotice('');
    try {
      const result = await invoke<AgentEnvironment>('agent_workbench_get_environment');
      setEnvironment(result);
      applyAgents(result.agents);
    } catch (error) {
      setNotice(String(error));
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void invoke<AgentEnvironment>('agent_workbench_get_environment')
      .then((result) => {
        if (cancelled) return;
        setEnvironment(result);
        applyAgents(result.agents);
      })
      .catch((error) => {
        if (!cancelled) setNotice(String(error));
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open) return null;

  const save = async (id: string, path: string | null) => {
    setSaving(id);
    setNotice('');
    try {
      const agents = await invoke<AgentInfo[]>('agent_workbench_set_agent_path', { agentId: id, path: path || null });
      setEnvironment(current => current ? { ...current, agents } : null);
      applyAgents(agents);
      setNotice(path ? '已保存路径' : '已恢复自动探测');
    } catch (e) {
      setNotice(String(e));
    } finally {
      setSaving(null);
    }
  };

  return (
    <div className="agent-paths-backdrop" role="dialog" aria-modal="true" aria-label="Agent 路径设置" onClick={onClose}>
      <section className="agent-paths-panel" onClick={(e) => e.stopPropagation()}>
        <header>
          <div>
            <strong>Agent 环境</strong>
            <small>检测本机程序和采集器。登录状态请在对应客户端确认。</small>
          </div>
          <button type="button" onClick={onClose} aria-label="关闭"><X size={16} /></button>
        </header>
        <div className="agent-environment-status">
          <button type="button" onClick={() => void check()} disabled={checking || !!saving}>
            <RefreshCw size={13} className={checking ? 'agent-paths-spin' : ''} />
            {checking ? '正在探测…' : '重新探测'}
          </button>
          {environment && (
            <dl>
              <dt>Token 采集器</dt><dd title={environment.collectorPath ?? ''}>{environment.collectorPath ? '已就绪' : '未找到内置采集器'}</dd>
              <dt>Node.js</dt><dd title={environment.nodePath ?? ''}>{environment.nodePath ? '已检测到程序' : '额外连接器需要 Node.js 22 或更新版本'}</dd>
            </dl>
          )}
        </div>
        {notice && <p className="agent-paths-notice" role="status">{notice}</p>}
        <ul>
          {(environment?.agents ?? [])
            .map((agent) => {
              const found = Boolean(agent.executablePath);
              return (
                <li key={agent.id}>
                  <div className="agent-paths-meta">
                    <strong>{agent.name}</strong>
                    <small className={found ? 'is-found' : 'is-missing'}>
                      {found ? agent.executablePath : '未检测到本地程序'}
                    </small>
                  </div>
                  <div className="agent-paths-controls">
                    {agent.canLaunchApp && (
                      <button type="button" disabled={checking || !!saving}
                        onClick={() => void agentWorkbenchRepository.launchApp(agent.id).then(setNotice, err => setNotice(String(err)))}>
                        打开
                      </button>
                    )}
                    <input
                      value={drafts[agent.id] ?? ''}
                      aria-label={agent.name + '程序的完整路径'}
                      placeholder={agent.id === 'codex' || agent.id === 'codebuddy' ? 'CLI 可执行文件的完整路径' : '桌面程序的完整路径'}
                      onChange={(e) => setDrafts((prev) => ({ ...prev, [agent.id]: e.target.value }))}
                    />
                    <button
                      type="button"
                      onClick={() => void save(agent.id, drafts[agent.id] ?? '')}
                      disabled={checking || !!saving || !drafts[agent.id]?.trim()}
                    >
                      {saving === agent.id ? <RefreshCw size={13} className="agent-paths-spin" /> : <FolderSearch size={13} />}
                      保存
                    </button>
                    <button type="button" onClick={() => void save(agent.id, null)} disabled={checking || !!saving}>
                      自动
                    </button>
                  </div>
                </li>
              );
            })}
        </ul>
      </section>
    </div>
  );
}
