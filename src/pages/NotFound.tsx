import { Compass, Home, ArrowLeft } from 'lucide-react'
import { navigate } from '../state'
import { Button } from '../components/ui'
import { __t, __tf } from '../i18n'

/** Rendered for any hash route the app does not know. */
export default function NotFound({ route }: { route: string }) {
  return (
    <div className="page" style={{ display: 'grid', placeItems: 'center', minHeight: '60vh' }}>
      <div className="card card-pad" style={{ maxWidth: 460, textAlign: 'center' }}>
        <div className="row gap-2" style={{ justifyContent: 'center', color: 'var(--brass)', marginBottom: 10 }}>
          <Compass size={16} />
          <span className="tiny mono">404</span>
        </div>
        <h2 className="page-title" style={{ fontSize: 22, marginBottom: 6 }}>
          {__t('这个页面不存在')}
        </h2>
        <p className="tiny" style={{ color: 'var(--ink-3)', marginBottom: 14 }}>
          {__tf('地址里的 #{route} 没有对应的页面。可能是链接过期，或者这一版还没有这个功能。', { route })}
        </p>
        <div className="row gap-2" style={{ justifyContent: 'center' }}>
          <Button variant="primary" icon={<Home size={13} />} onClick={() => navigate('dashboard')}>
            {__t('返回总览')}
          </Button>
          <Button variant="ghost" icon={<ArrowLeft size={13} />} onClick={() => window.history.back()}>
            {__t('上一页')}
          </Button>
        </div>
      </div>
    </div>
  )
}
