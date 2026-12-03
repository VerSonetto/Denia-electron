import { useEffect, useRef, useState } from 'react'
import type { DesktopPetBridge, DesktopPetState } from '../../desktopWindow'
import { t } from '../../i18n'
import { IconCheck } from '../icons'
import { SetmBtn, SetmTiles } from './setm'

const BUILTIN_PETS = [
  { id: 'inkling', nameKey: 'desktopPetName', style: 'pixel' },
  { id: 'moontide', nameKey: 'desktopPetMoontide', style: 'smooth' },
  { id: 'lantern-snail', nameKey: 'desktopPetLanternSnail', style: 'smooth' },
] as const

type PetChoice = {
  id: DesktopPetState['preset']
  name: string
  style: 'smooth' | 'pixel'
}

export function DesktopPetSettings({ pet }: { pet: DesktopPetBridge }) {
  const [state, setState] = useState<DesktopPetState | null>(null)
  const [error, setError] = useState<'desktopPetLoadError' | 'desktopPetWriteError' | null>(null)
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const revision = useRef(0)

  useEffect(() => {
    // A menu change can arrive while getState or a setter is still in flight.
    // Keep the pushed snapshot when an older request subsequently resolves.
    const initialRevision = revision.current
    setError(null)
    const unsubscribe = pet.onChange((next) => {
      revision.current++
      setState(next)
      setError(null)
    })
    void pet.getState().then((initial) => {
      if (revision.current === initialRevision) setState(initial)
    }).catch(() => {
      if (revision.current === initialRevision) setError('desktopPetLoadError')
    }).finally(() => setRefreshing(false))
    return () => {
      revision.current++
      unsubscribe()
    }
  }, [pet, attempt])

  const builtinNames = new Set(BUILTIN_PETS.map((builtin) => t(builtin.nameKey)))
  const choices: PetChoice[] = state
    ? [
        ...BUILTIN_PETS.map((builtin) => ({
          id: builtin.id,
          name: t(builtin.nameKey),
          style: builtin.style,
        })),
        ...state.userPets.map((userPet) => ({
          id: userPet.id,
          name: builtinNames.has(userPet.name)
            ? `${userPet.name} · ${t('desktopPetCustom')}`
            : userPet.name,
          style: userPet.style,
        })),
      ]
    : []
  const selected = choices.find((choice) => choice.id === state?.preset)
  const userKey = state?.userPets.map((userPet) => `${userPet.id}\u0000${userPet.name}`).join('\u0001') ?? ''
  const styleLabels = {
    pixel: t('desktopPetStylePixel'),
    smooth: t('desktopPetStyleSmooth'),
  }

  useEffect(() => {
    if (!state) return
    let live = true
    const ids: DesktopPetState['preset'][] = [
      ...BUILTIN_PETS.map((builtin) => builtin.id),
      ...state.userPets.map((userPet) => userPet.id),
    ]
    void Promise.all(ids.map(async (id) => {
      try {
        return [id, await pet.preview(id)] as const
      } catch {
        return [id, null] as const
      }
    })).then((entries) => {
      if (!live) return
      const next: Record<string, string> = {}
      for (const [id, src] of entries) if (src) next[id] = src
      setThumbs(next)
    })
    return () => {
      live = false
    }
  }, [pet, userKey, attempt, state !== null])

  async function save(write: () => Promise<DesktopPetState>) {
    const before = revision.current
    setSaving(true)
    setError(null)
    try {
      const saved = await write()
      if (revision.current === before) setState(saved)
    } catch {
      setError('desktopPetWriteError')
    } finally {
      setSaving(false)
    }
  }

  const stagePreview = selected
    ? thumbs[selected.id]
      ?? (selected.id === 'inkling' || selected.id === 'moontide'
        ? `/desktop-pet/${selected.id}.svg`
        : null)
    : null

  return (
    <section className="setm-pet" aria-labelledby="desktop-pet-title">
      <header className="setm-pet-head">
        <div className="setm-pet-head-copy">
          <div className="setm-pet-head-title">
            <h3 id="desktop-pet-title">{t('desktopPetTitle')}</h3>
            {state && (
              <span className="setm-pet-status" data-on={state.enabled || undefined}>
                {state.enabled ? t('desktopPetOn') : t('desktopPetOff')}
              </span>
            )}
          </div>
          <p>{t('desktopPetHint')}</p>
        </div>
        {state && (
          <label className="setm-pet-switch">
            <input
              type="checkbox"
              checked={state.enabled}
              disabled={saving}
              onChange={(event) => {
                const enabled = event.target.checked
                void save(() => pet.setEnabled(enabled))
              }}
            />
            <span className="setm-pet-switch-track" aria-hidden="true" />
            <span>{t('desktopPetEnabled')}</span>
          </label>
        )}
      </header>

      {!state && !error && (
        <p className="setm-pet-loading" role="status">{t('loading')}</p>
      )}
      {!state && error && (
        <div className="setm-pet-alert" role="alert">
          <span>{t(error)}</span>
          <SetmBtn variant="ghost" small onClick={() => setAttempt((n) => n + 1)}>
            {t('retry')}
          </SetmBtn>
        </div>
      )}

      {state && (
        <>
          {error && (
            <div className="setm-pet-alert" role="alert">
              <span>{t(error)}</span>
            </div>
          )}

          <div className="setm-pet-gallery">
            <div className="setm-pet-gallery-head">
              <span className="setm-field-label">{t('desktopPetCharacters')}</span>
              <SetmBtn
                variant="ghost"
                small
                disabled={saving || refreshing}
                onClick={() => {
                  setRefreshing(true)
                  setAttempt((n) => n + 1)
                }}
              >
                {t('desktopPetRefresh')}
              </SetmBtn>
            </div>
            <div className="setm-pet-grid" role="radiogroup" aria-label={t('desktopPetCharacters')}>
              {choices.map((choice) => {
                const active = choice.id === state.preset
                return (
                  <button
                    key={choice.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`setm-pet-card${active ? ' is-active' : ''}`}
                    disabled={saving}
                    onClick={() => {
                      if (!active) void save(() => pet.setPreset(choice.id))
                    }}
                  >
                    <span className="setm-pet-card-art" data-style={choice.style}>
                      {thumbs[choice.id]
                        ? <img src={thumbs[choice.id]} alt="" draggable={false} />
                        : <span className="setm-pet-card-blank" aria-hidden="true" />}
                    </span>
                    <span className="setm-pet-card-copy">
                      <span className="setm-pet-card-name">{choice.name}</span>
                      <span className="setm-pet-card-meta">{styleLabels[choice.style]}</span>
                    </span>
                    {active && (
                      <span className="setm-pet-card-check" aria-hidden="true">
                        <IconCheck size={12} />
                      </span>
                    )}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="setm-pet-stage">
            <div className="setm-pet-stage-art" data-style={selected?.style}>
              {stagePreview
                ? <img src={stagePreview} alt="" draggable={false} />
                : <span className="setm-pet-stage-blank" aria-hidden="true" />}
            </div>
            <div className="setm-pet-stage-body">
              <div className="setm-pet-stage-title">
                <h4>{selected?.name ?? t('desktopPetTitle')}</h4>
                {selected && <span className="setm-pet-tag">{styleLabels[selected.style]}</span>}
              </div>
              <p className="setm-general-hint">{t('desktopPetStageHint')}</p>
              <div className="setm-pet-row">
                <div className="setm-pet-row-copy">
                  <span className="setm-general-title">{t('desktopPetSize')}</span>
                  <p className="setm-general-hint">{t('desktopPetSizeHint')}</p>
                </div>
                <SetmTiles<DesktopPetState['scale']>
                  label={t('desktopPetSize')}
                  disabled={saving}
                  value={state.scale}
                  options={[
                    { id: 2, label: t('desktopPetSmall') },
                    { id: 3, label: t('desktopPetNormal') },
                    { id: 4, label: t('desktopPetLarge') },
                  ]}
                  onChange={(scale) => {
                    if (scale !== state.scale) void save(() => pet.setScale(scale))
                  }}
                />
              </div>
              <div className="setm-pet-row">
                <div className="setm-pet-row-copy">
                  <span className="setm-general-title">{t('desktopPetNotices')}</span>
                  <p className="setm-general-hint">{t('desktopPetNoticeHint')}</p>
                </div>
                <SetmTiles<DesktopPetState['notices']>
                  label={t('desktopPetNotices')}
                  disabled={saving}
                  value={state.notices}
                  options={[
                    { id: 'off', label: t('desktopPetQuiet') },
                    { id: 'bubble', label: t('desktopPetBubble') },
                  ]}
                  onChange={(mode) => {
                    if (mode !== state.notices) void save(() => pet.setNotices(mode))
                  }}
                />
              </div>
              <div className="setm-pet-create">
                <span className="setm-general-title">{t('desktopPetCreateTitle')}</span>
                <p className="setm-general-hint">{t('desktopPetCreateHint')}</p>
              </div>
            </div>
          </div>
        </>
      )}
    </section>
  )
}
