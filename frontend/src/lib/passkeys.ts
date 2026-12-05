/**
 * Signing in with a passkey. The browser's side (WebAuthn) is the shared account module's (konten 1.4.0,
 * `vendor/nexkonten/webauthn`); adding one lives in the module's `PasskeysBox`.
 */
import { passkeysApi, type Me } from '../api/client'
import { getPasskey, passkeysSupported, PasskeyStop } from '../vendor/nexkonten/webauthn'

export { passkeysSupported }

/** Signs in with a passkey (also in place of the code after the password). Closing the browser's dialog throws
 * ``Error('passkey_cancelled')``, as before. */
export async function signInWithPasskey(): Promise<Me> {
  const { token, options } = await passkeysApi.beginSignIn()
  let credential: Record<string, unknown>
  try {
    credential = await getPasskey(options)
  } catch (error) {
    if (error instanceof PasskeyStop) throw new Error('passkey_cancelled', { cause: error })
    throw error
  }
  return passkeysApi.finishSignIn(token, credential)
}
