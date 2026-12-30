/**
 * The way to a fresh sign-in under a refused change of the profile, for an account without a password: a small button
 * per provider, there and back to this page (`signInAgain`). The notice stands above the form, out of sight on a phone
 * where "Save" was pressed: it comes into view. The boxes of Security show theirs inside their dialogs (konten 1.5.0).
 */
import { useEffect, useRef } from 'react'

import type { FreshSignIn } from '../../vendor/nexkonten/SecurityBoxes'
import { Button, Buttons } from '../../vendor/nexui'

export function SignInAgain({ ways }: { ways: FreshSignIn[] }) {
  const place = useRef<HTMLDivElement>(null)
  const some = ways.length > 0
  useEffect(() => {
    // Not every environment has it (jsdom).
    if (some) place.current?.scrollIntoView?.({ block: 'center' })
  }, [some])
  if (!some) return null
  return (
    <div ref={place} className="mt-2" data-testid="sign-in-again">
      <Buttons>
        {ways.map((way) => (
          <Button key={way.key} kind="secondary" icon="LogIn" size="sm" onClick={way.go}>
            {way.label}
          </Button>
        ))}
      </Buttons>
    </div>
  )
}
