/**
 * The dialog "Aus Immich" for a note or a canvas: `pick(place)` opens it and gives, once the dialog closes, what the
 * server took (in the order chosen, null for one refused), or nothing when the person cancelled. The dialog stays open
 * while the server copies the chosen files from Immich ("Übernehmen" busy), as an upload in nexlore links its file
 * once it is there. One refused is said through `onRefused` in nexlore's words (the note's notice, as for an upload:
 * too large, the storage full, no right to write).
 */
import { useCallback, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type { Uploaded } from '../api/client'
import { ImmichPicker, type ImmichAsset } from '../vendor/neximmich'
import { immichRequest, takeFromImmich, useImmich, type ImmichPlace } from './api'

export type ImmichPicking = {
  /** "Aus Immich" may be offered: the account's Immich is connected. */
  connected: boolean
  pick: (place: ImmichPlace) => Promise<(Uploaded | null)[]>
  /** The dialog while it is open, else null: put it anywhere in the page. */
  element: ReactNode
}

export function useImmichPicker(onRefused: (code: string, asset: ImmichAsset) => void): ImmichPicking {
  const { i18n } = useTranslation()
  const immich = useImmich()
  const [asking, setAsking] = useState<{ place: ImmichPlace; resolve: (done: (Uploaded | null)[]) => void } | null>(null)
  const refused = useRef(onRefused)
  refused.current = onRefused
  const pick = useCallback(
    (place: ImmichPlace) =>
      new Promise<(Uploaded | null)[]>((resolve) => {
        setAsking((before) => {
          before?.resolve([])
          return { place, resolve }
        })
      }),
    [],
  )
  const connected = immich?.state === 'connected'
  const element =
    asking && immich && connected ? (
      <ImmichPicker
        request={immichRequest}
        info={immich.picker}
        app="nexlore"
        language={i18n.language}
        onPick={async (assets, form) => {
          asking.resolve(await takeFromImmich(assets, form, asking.place, (code, asset) => refused.current(code, asset)))
        }}
        onClose={() => {
          asking.resolve([])
          setAsking(null)
        }}
      />
    ) : null
  return { connected, pick, element }
}
