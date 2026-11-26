/**
 * 语音 tab: ASR engine, TTS preferences, VAD, terminology and the engine benchmark.
 *
 * The tab owns its state so the settings page can keep shrinking. It also fixes a real bug:
 * `ttsSettings()` was never called by the page, so "提示计费" always came back switched on
 * after a reload even when the user had turned it off.
 */
import { useEffect, useState, type CSSProperties } from 'react'
import { Play } from 'lucide-react'
import { api } from '../../api/client'
import { Button, Callout, Chip, Field, Select, Toggle, useToast } from '../../components/ui'
import { __t, __tf } from '../../i18n'

export default function VoiceTab() {
  const toast = useToast()
  const [asrEngine, setAsrEngine] = useState<string>('local')
  const [asrRoutes, setAsrRoutes] = useState<{ providers: any[]; route: any }>({ providers: [], route: null })
  const [ttsCfg, setTtsCfg] = useState<{ warnOnFirst: boolean; engine: string; voices?: string[] }>({ warnOnFirst: true, engine: 'deepseek' })
  const [vad, setVad] = useState(55)
  const [termFix, setTermFix] = useState(true)
  const [benchDir, setBenchDir] = useState('')
  const [benchBusy, setBenchBusy] = useState(false)
  const [benchOut, setBenchOut] = useState<any>(null)
  const [recordingDefault, setRecordingDefault] = useState(false)
  const [priceTts, setPriceTts] = useState('0.0208')
  const [priceAsr, setPriceAsr] = useState('0.006')
  const [glossary, setGlossary] = useState('')
  const [glossaryTerms, setGlossaryTerms] = useState<string[]>([])

  const savePrices = async () => {
    try {
      await api.savePricing({ ttsPer1kChars: Number(priceTts) || 0, asrPerMinute: Number(priceAsr) || 0 })
      toast({ title: __t('已保存单价'), desc: __t('只影响本机估算，不是最终账单。'), tone: 'ok' })
    } catch (err: any) {
      toast({ title: __t('保存失败'), desc: String(err?.message ?? err).slice(0, 140) })
    }
  }

  useEffect(() => {
    api
      .providers()
      .then((d: any) => {
        const route = d.routes?.asr ?? null
        setAsrRoutes({ providers: d.providers ?? [], route })
        if (route && route.providerId !== 'mock') setAsrEngine(route.providerId)
      })
      .catch(() => setAsrRoutes({ providers: [], route: null }))
    // Without this the toggle always rendered "on" after a reload.
    api
      .ttsSettings()
      .then((d: any) => setTtsCfg((c) => ({ ...c, warnOnFirst: Boolean(d?.warnOnFirst), engine: String(d?.engine ?? c.engine), voices: d?.voices ?? [] })))
      .catch(() => {})
    api
      .asrGlossary()
      .then((g: any) => { setGlossary(g.glossary ?? ''); setGlossaryTerms(g.terms ?? []) })
      .catch(() => {})
    api
      .pricing()
      .then((d: any) => {
        if (d?.voice?.ttsPer1kChars != null) setPriceTts(String(d.voice.ttsPer1kChars))
        if (d?.voice?.asrPerMinute != null) setPriceAsr(String(d.voice.asrPerMinute))
      })
      .catch(() => {})
    api
      .asrBenchLast()
      .then((d: any) => { if (d?.result) setBenchOut(d.result) })
      .catch(() => {})
  }, [])

  return (
        <div className="set-grid">
          <div className="set-main">
            <div className="set-card">
              <div className="set-head">
                <h3>语音识别</h3>
                <p>默认本地运行、免费。每场面试可以在开场配置中选择云端引擎。</p>
              </div>
              <div className="set-body">
                <div className="ret-row" style={{ gridTemplateColumns: '1fr 220px' }}>
                  <div>
                    <div className="ret-name">默认引擎</div>
                    <div className="ret-desc">
                      DeepSeek ASR（`/v1/tools/asr`，自动识别语种，≤8 MiB / 120 秒），与对话共用同一个 Key。
                      不再内置本地 ASR，项目只保留这一条链路。
                    </div>
                  </div>
                  <div className="row gap-2">
                    <Chip tone={asrRoutes.providers.find((p: any) => p.id === 'deepseek')?.hasKey ? 'ok' : 'warn'}>
                      {asrRoutes.providers.find((p: any) => p.id === 'deepseek')?.hasKey ? 'DeepSeek Key 已配置' : '未配置 Key'}
                    </Chip>
                    <Select
                      value={asrEngine}
                      onChange={async (value) => {
                        setAsrEngine(value)
                        try {
                          if (value === 'off') {
                            await api.setCapabilityRoute('asr', 'mock', 'local', 'mock-asr', 'local')
                            toast({ title: '已关闭语音识别', desc: '录音仍可保存，但不会转写。', tone: 'ok' })
                          } else {
                            await api.setCapabilityRoute('asr', 'deepseek', 'deepseek', 'deepseek-asr', 'cloud')
                            toast({ title: '使用 DeepSeek ASR', desc: '与对话共用同一个 Key。', tone: 'ok' })
                          }
                        } catch (err: any) {
                          toast({ title: '切换失败', desc: String(err?.message ?? err).slice(0, 140) })
                        }
                      }}
                      options={[
                        { value: 'deepseek', label: 'DeepSeek ASR · 与对话共用 Key', meta: '云端' },
                        { value: 'off', label: '关闭语音识别', meta: '只录音' },
                      ]}
                    />
                  </div>
                </div>
                <div className="switch-row">
                  <div className="grow">
                    <div className="switch-title">语音合成前提示计费</div>
                    <div className="switch-desc">
                      面试官文字旁的「朗读」按钮会调用 DeepSeek TTS（{ttsCfg.engine === 'deepseek' ? '云端，按计费字符' : '本地兜底'}）。
                      开启后，每场面试第一次合成会先弹一次费用确认。
                    </div>
                  </div>
                  <Toggle
                    on={ttsCfg.warnOnFirst}
                    label="计费提示"
                    onChange={async (on) => {
                      setTtsCfg((c) => ({ ...c, warnOnFirst: on }))
                      try {
                        await api.saveTtsSettings(on)
                        toast({ title: on ? '已开启计费提示' : '已关闭计费提示', tone: 'ok' })
                      } catch (err: any) {
                        toast({ title: '保存失败', desc: String(err?.message ?? err).slice(0, 140) })
                      }
                    }}
                  />
                </div>
                <div className="ret-row" style={{ gridTemplateColumns: '1fr 220px' }}>
                  <div>
                    <div className="ret-name">VAD 灵敏度</div>
                    <div className="ret-desc">停顿超过阈值即断句；越长越不容易切碎，但延迟更高。</div>
                  </div>
                  <div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      className="range"
                      value={vad}
                      style={{ '--fill': `${vad}%` } as CSSProperties}
                      onChange={(e) => setVad(Number(e.target.value))}
                    />
                    <div className="row-between tiny" style={{ marginTop: 5 }}>
                      <span>灵敏</span>
                      <span>{vad}%</span>
                      <span>保守</span>
                    </div>
                  </div>
                </div>
                <div className="switch-row">
                  <div className="grow">
                    <div className="switch-title">技术术语纠错</div>
                    <div className="switch-desc">转写后用知识库术语表修正专有名词，不改变语义。</div>
                  </div>
                  <Toggle on={termFix} onChange={setTermFix} label="术语纠错" />
                </div>
                <div className="switch-row">
                  <div className="grow">
                    <div className="switch-title">默认为本场保存录音</div>
                    <div className="switch-desc">只存本机；未开启时音频在转写完成后立即丢弃。</div>
                  </div>
                  <Toggle on={recordingDefault} onChange={setRecordingDefault} label="默认录音" />
                </div>
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>{__t('语音计费单价')}</h3>
                <p>{__t('只用于估算用量面板里的成本；默认值是公开价目，不是最终账单。')}</p>
              </div>
              <div className="set-body">
                <div className="ret-row" style={{ gridTemplateColumns: '1fr 220px' }}>
                  <div>
                    <div className="ret-name">{__t('语音合成 · 每千字符（美元）')}</div>
                    <div className="ret-desc">{__t('按合成文本的计费字符数计算，汉字按 2 计。')}</div>
                  </div>
                  <input
                    className="input mono"
                    type="number"
                    step="0.0001"
                    min="0"
                    value={priceTts}
                    onChange={(e) => setPriceTts(e.target.value)}
                    onBlur={() => savePrices()}
                  />
                </div>
                <div className="ret-row" style={{ gridTemplateColumns: '1fr 220px' }}>
                  <div>
                    <div className="ret-name">{__t('语音识别 · 每分钟（美元）')}</div>
                    <div className="ret-desc">{__t('按录音时长计算，取客户端上报的秒数。')}</div>
                  </div>
                  <input
                    className="input mono"
                    type="number"
                    step="0.0001"
                    min="0"
                    value={priceAsr}
                    onChange={(e) => setPriceAsr(e.target.value)}
                    onBlur={() => savePrices()}
                  />
                </div>
                <p className="tiny" style={{ color: 'var(--ink-3)', marginTop: 8 }}>
                  {__t('这些价格只影响本机估算与预算判断，不会改变服务商的真实扣费。')}
                </p>
              </div>
            </div>

            <div className="set-card">
              <div className="set-head">
                <h3>引擎评测</h3>
                <p>使用内置技术术语句子集与本机录音对比。字错率越低越好。</p>
              </div>
              <div className="set-body">
                <table className="table">
                  <thead>
                    <tr>
                      <th>引擎</th>
                      <th>位置</th>
                      <th>字错率</th>
                      <th>术语准确率</th>
                      <th>首字延迟</th>
                    </tr>
                  </thead>
                  <tbody>
                    {benchOut?.rows?.length
                      ? benchOut.rows.map((r: any) => (
                          <tr key={r.file}>
                            <td className="cell-title">{r.engine}</td>
                            <td>云端</td>
                            <td className="mono">{(r.cer * 100).toFixed(1)}%</td>
                            <td className="mono">{(r.termAccuracy * 100).toFixed(0)}%</td>
                            <td className="mono">{r.latencyMs}ms</td>
                          </tr>
                        ))
                      : null}
                  </tbody>
                </table>
                {!benchOut?.rows?.length && (
                  <div className="tiny" style={{ padding: '10px 0' }}>
                    还没有评测结果。填入音频目录（每段音频旁放同名 .txt 参考文本）后点「运行引擎评测」，会真实调用 DeepSeek ASR 计算 CER。
                  </div>
                )}
                <Field label="术语纠错（逗号分隔，from=>to）" hint={`知识库自动识别 ${glossaryTerms.length} 个术语`}>
                  <input
                    className="input mono"
                    value={glossary}
                    onChange={(e) => setGlossary(e.target.value)}
                    placeholder="雪崩效应=>缓存雪崩, 死信箱=>死信"
                  />
                  <Button size="sm" variant="ghost" onClick={async () => {
                    try {
                      await api.saveAsrGlossary(glossary)
                      toast({ title: '术语表已保存', tone: 'ok' })
                    } catch (err: any) {
                      toast({ title: '保存失败', desc: String(err?.message ?? err).slice(0, 140) })
                    }
                  }}>保存术语表</Button>
                </Field>
                <div className="row gap-2" style={{ padding: '12px 0' }}>
                  <input
                    className="input mono"
                    style={{ flex: 1, height: 30 }}
                    placeholder="音频目录（音频旁放同名 .txt 参考文本）"
                    value={benchDir}
                    onChange={(e) => setBenchDir(e.target.value)}
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    icon={<Play size={12} />}
                    loading={benchBusy}
                    disabled={!benchDir.trim()}
                    onClick={async () => {
                      setBenchBusy(true)
                      try {
                        const out = await api.asrBench(benchDir.trim())
                        setBenchOut(out)
                        try {
                          const summary = {
                            at: new Date().toISOString(),
                            dir: benchDir.trim(),
                            cer: out.cer,
                            termAccuracy: out.termAccuracy,
                            latencyMs: out.latencyMs,
                            files: out.files,
                            rows: (out.rows ?? []).slice(0, 20),
                          }
                          await api.saveAsrBench(summary)
                        } catch {
                          /* persistence is best-effort */
                        }
                        toast({ title: '评测完成', desc: `${out.files} 个文件 · CER ${(out.cer * 100).toFixed(2)}% · 术语 ${(out.termAccuracy * 100).toFixed(0)}% · ${out.latencyMs}ms`, tone: 'ok' })
                      } catch (err: any) {
                        toast({ title: '评测失败', desc: String(err?.message ?? err).slice(0, 160) })
                      } finally {
                        setBenchBusy(false)
                      }
                    }}
                  >
                    运行引擎评测
                  </Button>
                </div>
              </div>
            </div>
          </div>

          <aside className="set-side">
            <div className="card card-pad">
              <div className="panel-head">
                <h3>录音存储</h3>
              </div>
              <div className="metric-row">
                <span className="k">格式</span>
                <span className="v">Ogg Opus · 16kHz</span>
              </div>
              <div className="metric-row">
                <span className="k">位置</span>
                <span className="v" style={{ fontSize: 9 }}>audio/&lt;session&gt;/</span>
              </div>
              <div className="metric-row">
                <span className="k">保留</span>
                <span className="v">30 天</span>
              </div>
              <div className="metric-row">
                <span className="k">当前占用</span>
                <span className="v">64 MB</span>
              </div>
              <Callout tone="warn" style={{ marginTop: 12 }}>
                录音只存本机，不会上传。若选择云端 ASR，音频片段会为转写而发送，但不会作为存档上传。
              </Callout>
            </div>
          </aside>
        </div>
  )
}
