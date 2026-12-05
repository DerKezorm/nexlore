/**
 * The operator requires a second factor and this account has none yet. The server answers everything else with 403,
 * so nothing else is offered: setting it up (the authenticator app, or a passkey: konten 1.4.0, E70, the same page in
 * every nex app), or signing out. The first factor brings recovery codes; the boxes load the account again only after
 * "I have them", so the page shows them before it gives way to the app.
 */
import { useTranslation } from 'react-i18next'

import { AuthFrame } from '../../components/AuthFrame'
import { useAuth } from '../../state/auth'
import { TextLink } from '../../vendor/nexui'
import { PasskeysBox, SecondFactor } from './SecurityBoxes'

export function SecondFactorFirst() {
  const { t } = useTranslation()
  const { me, signOut } = useAuth()
  return (
    <AuthFrame title={t('twofactor.requiredTitle')} text={t('twofactor.requiredText')}>
      {me && <SecondFactor me={me} />}
      {me && <PasskeysBox me={me} />}
      <div className="text-center">
        <TextLink onClick={() => void signOut()}>{t('me.signOut')}</TextLink>
      </div>
    </AuthFrame>
  )
}
