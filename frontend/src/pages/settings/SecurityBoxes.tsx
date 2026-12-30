/**
 * "Sign-in and security": the boxes come from the shared account module (konten 1.5.0, `SecurityBoxes`, E70): the
 * second factor with its recovery codes, the passkeys, "Signed-in devices", and after a password set through a link
 * "These devices still have access". Here only what nexlore hands in: its calls (`securityCalls`), its account, its
 * error words, the way to a fresh sign-in at a provider for an account without a password, and loading the account
 * again after a change.
 */
import { useTranslation } from 'react-i18next'

import { securityCalls, type Me } from '../../api/client'
import { problemText } from '../../lib/errors'
import { signInAgain } from '../../lib/providers'
import { useAuth } from '../../state/auth'
import {
  PasskeysBox as ModulePasskeysBox,
  RemainingAccess as ModuleRemainingAccess,
  SecondFactorBoxes,
  SecondFactorOffNotice as ModuleSecondFactorOffNotice,
  SessionsBox as ModuleSessionsBox,
  type SecurityAccount,
} from '../../vendor/nexkonten/SecurityBoxes'
import { areaPath } from './areas'

/** A success worth a sentence that is not the usual "saved" (thrown to end an action early). */
// eslint-disable-next-line react-refresh/only-export-components
export class Notice extends Error {}

/** What the module's boxes need to know of the own account. */
// eslint-disable-next-line react-refresh/only-export-components
export function securityAccount(me: Me): SecurityAccount {
  return {
    app: 'nexlore',
    name: me.name,
    withPassword: me.sign_in === 'password',
    totp: me.two_factor,
    factorState: me.factor_state,
    recoveryLeft: me.two_factor_recovery_left,
    passkeys: me.passkeys ?? 0,
    passkeysCanAdd: me.passkeys_can_add !== false,
    operator: me.role === 'operator',
  }
}

/**
 * The second factor (authenticator app) and the recovery codes. Also on the page an account sees while the operator
 * requires a second factor it has not set up yet (`SecondFactorFirst`, beside `PasskeysBox`): the module loads the
 * account again only after the new codes were put away ("I have them"), so the page shows them before it leaves.
 */
export function SecondFactor({ me }: { me: Me }) {
  const { t, i18n } = useTranslation()
  const { refresh } = useAuth()
  return <SecondFactorBoxes t={t} problem={problemText} language={i18n.language} account={securityAccount(me)} calls={securityCalls} onChanged={refresh} signInAgain={(error) => signInAgain(error, t)} />
}

/** The own passkeys: list, add (one window: name and password, then the browser), remove. Also on the page that
 * requires a second factor (`SecondFactorFirst`): the first passkey is one, its codes shown before the page leaves. */
export function PasskeysBox({ me }: { me: Me }) {
  const { t, i18n } = useTranslation()
  const { refresh } = useAuth()
  return <ModulePasskeysBox t={t} problem={problemText} language={i18n.language} account={securityAccount(me)} calls={securityCalls} onChanged={refresh} signInHref={areaPath('sign-in')} signInAgain={(error) => signInAgain(error, t)} />
}

/** "Signed-in devices": this browser marked, each signed out alone with when and from where, "Sign out everywhere else"
 * (the module asks once more). */
export function SessionsBox({ onEverywhere, busy = false }: { onEverywhere: () => Promise<unknown>; busy?: boolean }) {
  const { t, i18n } = useTranslation()
  return <ModuleSessionsBox t={t} problem={problemText} language={i18n.language} calls={securityCalls} onEverywhere={onEverywhere} busy={busy} />
}

/** After a password set through a link: what still has access, "Disconnect all", or put the list away. With nothing
 * left, the line that the operator made the link only where he did (`byOperator`); else nothing. */
export function RemainingAccess({ onDone, byOperator = false }: { onDone: () => void; byOperator?: boolean }) {
  const { t } = useTranslation()
  return <ModuleRemainingAccess t={t} problem={problemText} calls={securityCalls} onDone={onDone} byOperator={byOperator} />
}

/** The emergency switch is down (``NEXLORE_SECOND_FACTOR_OFF``): said plainly, as long as the server says so. */
export function SecondFactorOffNotice({ on }: { on?: boolean }) {
  const { t } = useTranslation()
  return <ModuleSecondFactorOffNotice t={t} on={on} />
}
