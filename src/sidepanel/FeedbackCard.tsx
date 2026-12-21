/**
 * Settings entry for feedback; the dialog itself holds all state.
 *
 * @module sidepanel/FeedbackCard
 */

import { useState } from 'react'
import { PRIMARY_BUTTON } from '../ui/button-styles'
import InfoHint from './components/InfoHint'
import FeedbackDialog from './FeedbackDialog'
import { useT } from './i18n'

export default function FeedbackCard(): React.ReactElement {
  const t = useT()
  const [dialogOpen, setDialogOpen] = useState(false)

  return (
    <div className="mb-2.5 rounded-[10px] border border-border bg-panel p-3">
      <div className="mb-2.5 flex items-center gap-1.5">
        <span className="font-semibold">{t.feedbackTitle}</span>
        <InfoHint topic={t.feedbackTitle}>{t.feedbackIntro}</InfoHint>
      </div>
      <button className={PRIMARY_BUTTON} onClick={() => setDialogOpen(true)} type="button">
        {t.feedbackOpen}
      </button>
      {dialogOpen && <FeedbackDialog onClose={() => setDialogOpen(false)} />}
    </div>
  )
}
