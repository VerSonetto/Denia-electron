import { useEffect, useRef, useState } from 'react'
import type { DesktopNotificationsBridge } from '../../desktopWindow'
import { t } from '../../i18n'
import { SetmTiles } from './setm'

export function NotificationSoundSettings({ notifications }: { notifications: DesktopNotificationsBridge }) {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const revision = useRef(0)

  useEffect(() => {
    const initialRevision = revision.current
    const unsubscribe = notifications.onChange((state) => {
      revision.current++
      setEnabled(state.enabled)
      setError(false)
    })
    void notifications.get().then((state) => {
      if (revision.current === initialRevision) setEnabled(state.enabled)
    }).catch(() => {
      if (revision.current === initialRevision) setError(true)
    })
    return () => {
      revision.current++
      unsubscribe()
    }
  }, [notifications])

  async function change(next: boolean): Promise<void> {
    if (next === enabled || saving) return
    const previous = enabled
    setEnabled(next)
    setSaving(true)
    setError(false)
    try {
      const state = await notifications.set(next)
      setEnabled(state.enabled)
    } catch {
      setEnabled(previous)
      setError(true)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="setm-general-row">
      <div className="setm-general-copy">
        <div className="setm-general-title">{t('notificationSoundTitle')}</div>
        <p className="setm-general-hint">{t('notificationSoundHint')}</p>
        {error && <p className="setm-general-hint" role="alert">{t('notificationSoundError')}</p>}
      </div>
      <div className="setm-general-control">
        <SetmTiles<'off' | 'on'>
          label={t('notificationSoundTitle')}
          disabled={saving || enabled === null}
          value={enabled ? 'on' : 'off'}
          options={[
            { id: 'off', label: t('notificationSoundOff') },
            { id: 'on', label: t('notificationSoundOn') },
          ]}
          onChange={(next) => void change(next === 'on')}
        />
      </div>
    </div>
  )
}
