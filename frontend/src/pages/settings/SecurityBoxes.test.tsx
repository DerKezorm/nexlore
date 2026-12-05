/**
 * nexlore's adapter to the module's security boxes (konten 1.4.0): what `me` tells them of the own account, the
 * passkeys among it (a second factor with recovery codes of its own, the same in every nex app).
 */
import { describe, expect, it } from 'vitest'

import type { Me } from '../../api/client'
import { securityAccount } from './SecurityBoxes'

const ME = {
  id: 1, name: 'anna', display_name: 'Anna', role: 'member', sign_in: 'password', two_factor: false,
  two_factor_recovery_left: 0, factor_state: 'none', passkeys_can_add: true,
} as unknown as Me

describe('securityAccount', () => {
  it('counts the passkeys of me and the codes of a passkey alone', () => {
    const seen = securityAccount({ ...ME, passkeys: 2, two_factor_recovery_left: 9 })
    expect(seen).toMatchObject({ app: 'nexlore', name: 'anna', withPassword: true, totp: false, passkeys: 2, recoveryLeft: 9 })
  })

  it('reads no passkeys from a server that does not name them yet', () => {
    expect(securityAccount(ME).passkeys).toBe(0)
  })

  it('knows an account without a password, which sets up no app here', () => {
    expect(securityAccount({ ...ME, sign_in: 'oidc', passkeys: 0 }).withPassword).toBe(false)
  })
})
