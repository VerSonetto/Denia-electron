import type { TrajectoryQuote } from '../trajectory'
import type { KnowledgeSelection, PastedImage, PendingAttachment } from '../types'
import { t } from '../i18n'
import { isGenericImageName } from '../userImages'
import { Books, Quotes } from '@phosphor-icons/react'
import { IconClose, IconFile } from './icons'

/** 输入框上方的附件区:轨迹引用、粘贴图片与路径附件。 */
export function ComposerAttachments({
  quotes,
  images,
  attachments,
  knowledge,
  onEditQuote,
  onRemoveQuote,
  onRemoveImage,
  onRemoveAttachment,
  onRemoveKnowledge,
}: {
  quotes: TrajectoryQuote[]
  images: PastedImage[]
  attachments: PendingAttachment[]
  knowledge: KnowledgeSelection[]
  onEditQuote?: (quote: TrajectoryQuote) => void
  onRemoveQuote: (id: string) => void
  onRemoveImage: (index: number) => void
  onRemoveAttachment: (index: number) => void
  onRemoveKnowledge: (id: string) => void
}) {
  if (quotes.length === 0 && images.length === 0 && attachments.length === 0 && knowledge.length === 0) return null
  return (
    <div className="composer-attachments">
      {knowledge.map((base) => (
        <span className="att-chip knowledge-chip" key={`knowledge-${base.id}`}>
          <Books size={13} />
          <span className="att-name" title={base.name}>{base.name}</span>
          <button
            type="button"
            className="att-remove"
            aria-label={`${t('removeAttachment')}: ${base.name}`}
            title={t('removeAttachment')}
            onClick={(event) => {
              event.stopPropagation()
              onRemoveKnowledge(base.id)
            }}
          >
            <IconClose size={10} />
          </button>
        </span>
      ))}
      {quotes.map((quote) => (
        <span className="att-chip traj-quote-chip" key={quote.id}>
          <button type="button" className="quote-chip-preview" disabled={!onEditQuote}
            title={t('contextQuoteEdit')} aria-label={`${t('contextQuoteEdit')}: ${quote.title}`}
            onClick={() => onEditQuote?.(quote)}>
            <Quotes size={13} />
            <span className="att-name">{quote.title}</span>
          </button>
          <button
            type="button"
            className="att-remove"
            aria-label={`${t('removeAttachment')}: ${quote.title}`}
            title={t('removeAttachment')}
            onClick={(event) => {
              event.stopPropagation()
              onRemoveQuote(quote.id)
            }}
          >
            <IconClose size={10} />
          </button>
        </span>
      ))}
      {images.map((image, index) => (
        <div className="composer-image-thumb" key={`img-${index}`}>
          <img src={image.preview} alt="" />
          {!isGenericImageName(image.name) && (
            <span className="composer-image-label" title={image.name}>
              {image.name}
            </span>
          )}
          <button
            type="button"
            className="composer-image-remove"
            title={t('removeAttachment')}
            onClick={(event) => {
              event.stopPropagation()
              onRemoveImage(index)
            }}
          >
            <IconClose size={10} />
          </button>
        </div>
      ))}
      {attachments.map((attachment, index) => (
        <span className="att-chip" key={`att-${index}`}>
          <IconFile size={12} />
          <span className="att-name" title={attachment.path}>{attachment.name}</span>
          <button
            type="button"
            className="att-remove"
            title={t('removeAttachment')}
            onClick={(event) => {
              event.stopPropagation()
              onRemoveAttachment(index)
            }}
          >
            <IconClose size={10} />
          </button>
        </span>
      ))}
    </div>
  )
}
