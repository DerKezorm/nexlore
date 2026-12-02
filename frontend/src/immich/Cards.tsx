/**
 * The cards of the module immich in nexlore's settings: "Immich" under Mein Konto › Verbindungen (after the other nex
 * apps) and under Server › Verbindungen (after "Andere nex-Apps"). A change of the person's card reaches the notes and
 * canvases at once ("Aus Immich" appears or goes).
 */
import { useTranslation } from 'react-i18next'

import { useAuth } from '../state/auth'
import { ImmichCard, ImmichOperatorCard } from '../vendor/neximmich'
import { immichRequest, keepImmich } from './api'

export function ImmichAccountCard() {
  const { i18n } = useTranslation()
  const { me } = useAuth()
  return <ImmichCard app="nexlore" request={immichRequest} language={i18n.language} operator={me?.role === 'operator'} onChange={keepImmich} />
}

export function ImmichServerCard() {
  const { i18n } = useTranslation()
  return <ImmichOperatorCard request={immichRequest} language={i18n.language} />
}
