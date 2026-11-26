/**
 * Settings shell. Each tab owns its state; this file only switches between them and hosts the
 * one action that spans tabs (一键自检).
 */
import { useState } from 'react'
import { Archive, Cpu, Database, Mic, ServerCog, ShieldCheck, Sun } from 'lucide-react'
import { Button, Tabs, useToast } from '../components/ui'
import DataTab from './settings/DataTab'
import ExtensionsTab from './settings/ExtensionsTab'
import GeneralTab from './settings/GeneralTab'
import ModelsTab from './settings/ModelsTab'
import RetentionTab from './settings/RetentionTab'
import VoiceTab from './settings/VoiceTab'
import { api } from '../api/client'

type Tab = 'general' | 'retention' | 'models' | 'voice' | 'data' | 'extensions'

export default function Settings() {
  const toast = useToast()
  const [tab, setTab] = useState<Tab>('general')
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">系统 · 当前 Profile</div>
          <h1 className="page-title">设置</h1>
          <p className="page-sub">这里的修改默认只作用于当前 Profile；管理员可以设置全机默认值。</p>
        </div>
        <div className="page-actions">
          <Button
            variant="outline"
            icon={<ShieldCheck size={14} />}
            onClick={async () => {
              try {
                const [health, runtime, models] = await Promise.all([api.health(), api.runtimeInfo(), api.models()])
                const issues: string[] = []
                if (!health?.ok) issues.push('Agent Host 未响应')
                if (!runtime?.asr?.configured) issues.push('ASR 未配置（当前 mock）')
                if (!runtime?.embedding?.modelFile && !runtime?.embedding?.command) issues.push('向量为哈希兜底')
                const downloading = (models.models ?? []).filter((m: any) => m.status === 'downloading').length
                if (downloading) issues.push(`${downloading} 个模型下载中`)
                toast({
                  title: issues.length ? `自检完成 · ${issues.length} 项提示` : '自检通过',
                  desc: issues.join(' · ') || `agents ${health.agents?.length ?? 0} · routes ${Object.keys(health.routes ?? {}).length || 9}`,
                  tone: issues.length ? undefined : 'ok',
                })
              } catch (err: any) {
                toast({ title: '自检失败', desc: String(err?.message ?? err).slice(0, 160) })
              }
            }}
          >
            一键自检
          </Button>
        </div>
      </div>

      <div className="settings-tabs">
        <Tabs
          value={tab}
          onChange={setTab}
          items={[
            { key: 'general', label: '通用与界面', icon: <Sun size={13} /> },
            { key: 'retention', label: '保留策略', icon: <Archive size={13} /> },
            { key: 'models', label: '本地模型', icon: <Cpu size={13} /> },
            { key: 'voice', label: '语音与录音', icon: <Mic size={13} /> },
            { key: 'data', label: '数据与备份', icon: <Database size={13} /> },
            { key: 'extensions', label: 'Skill 与 MCP', icon: <ServerCog size={13} /> },
          ]}
        />
      </div>

      {tab === 'general' && <GeneralTab />}

      {tab === 'retention' && <RetentionTab />}

      {tab === 'models' && <ModelsTab />}

      {tab === 'voice' && <VoiceTab />}

      {tab === 'data' && <DataTab />}

      {tab === 'extensions' && <ExtensionsTab />}
    </div>
  )
}
