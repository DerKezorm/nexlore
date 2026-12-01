/**
 * "Share" of a space (1.20.0): the dialog of the shared module teilen (`vendor/nexteilen`), the same in every nex app,
 * on its routes under `/api/sharing` with nexlore's client. Every account of the server with picture and name, the
 * right before tapping (read, edit, manage), "Has access" with every manager; the last manager stays. New people are
 * the operator's to invite (Settings › Server › Accounts). The space list hears of every change (`onChange`).
 */
import { useTranslation } from 'react-i18next'

import { api } from '../api/client'
import { NexuiLanguage } from '../vendor/nexui'
import { ShareDialog } from '../vendor/nexteilen/ShareDialog'
import type { ShareRequest } from '../vendor/nexteilen/teilen'

/** nexlore's client in the form the module asks for (its `ApiError` carries the module's code). */
const shareRequest: ShareRequest = (path, init) => api(path, init ?? {})

export function SpaceShareDialog({ spaceId, name, onChange, onClose }: { spaceId: number; name: string; onChange?: () => void; onClose: () => void }) {
  // The module's words in the page's language, not only in the one `<html lang>` names.
  const { i18n } = useTranslation()
  return (
    <NexuiLanguage language={i18n.language}>
      <ShareDialog kind="space" id={spaceId} name={name} request={shareRequest} accountsHref="/settings/accounts" onChange={onChange} onClose={onClose} />
    </NexuiLanguage>
  )
}
