/**
 * The operator's rights in a space it does not manage (Settings › Server › Accounts › All spaces): it sees the members
 * and their rights, never what is inside, changes or takes out a member and puts an account in by its username; every
 * member and the account concerned are told under "New". Sharing a space one manages is the dialog "Share" of the
 * shared module teilen (`SpaceShareDialog`), the same in every nex app; invitations of new people are the operator's
 * under Accounts (decision 6 of the plan "Teilen – Modul").
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { showModalOnce } from '../lib/dialog'

import { authApi, type Members, type Role } from '../api/client'
import { useStore } from '../state/store'
import { Button, Feedback, Input, Select } from './dialogParts'
import { useAction } from './settings/useAction'
import { Person } from './Person'
import { Symbol } from './Symbol'

const ROLES: Role[] = ['read', 'edit', 'manage']

export function MembersDialog({ space, onClose }: { space: string; onClose: () => void }) {
  const { t } = useTranslation()
  const dialog = useRef<HTMLDialogElement>(null)
  const [data, setData] = useState<Members | null>(null)
  const [person, setPerson] = useState('')
  const [personRole, setPersonRole] = useState<Role>('read')
  const { busy, problem, run } = useAction()
  const { reload } = useStore()

  const load = useCallback(() => run(async () => setData(await authApi.members(space))), [run, space])

  useEffect(() => {
    showModalOnce(dialog.current)
    void load()
  }, [load])

  const roleOptions = ROLES.map((role) => ({ value: role, label: t(`roles.${role}`) }))

  return (
    <dialog
      ref={dialog}
      aria-labelledby="members-title"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      className="m-auto w-[min(36rem,calc(100vw-2rem))] rounded-2xl border border-ink-700 bg-ink-900 p-0 text-mist-200 shadow-2xl backdrop:bg-scrim"
    >
      <div className="max-h-[85vh] overflow-y-auto p-5">
        <div className="flex items-start justify-between gap-3">
          <h2 id="members-title" className="text-base font-semibold text-mist-100">
            {t('members.title', { space })}
          </h2>
          <button type="button" onClick={() => { void reload(); onClose() }} aria-label={t('common.close')} className="rounded-full p-1 text-mist-500 hover:bg-ink-850">
            <Symbol name="close" />
          </button>
        </div>
        <p className="mt-1 text-xs text-mist-500">{t('members.resetOnly')}</p>

        <ul className="mt-4 divide-y divide-ink-700 rounded-xl border border-ink-700">
          {data?.members.map((member) => (
            <li key={member.name} className="flex flex-wrap items-center gap-3 px-4 py-2.5 text-sm">
              <span className="min-w-0 flex-1 truncate font-medium">
                <Person name={member.name} login />
              </span>
              <label className="sr-only" htmlFor={`role-${member.name}`}>
                {t('members.roleOf', { name: member.name })}
              </label>
              <select
                id={`role-${member.name}`}
                value={member.role}
                disabled={busy}
                onChange={(event) => {
                  const role = event.target.value as Role
                  void run(async () => {
                    await authApi.setMember(space, member.name, role)
                    await load()
                  })
                }}
                className="rounded-md border border-ink-700 bg-ink-850 px-2 py-1 text-xs"
              >
                {roleOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <Button
                small
                danger
                busy={busy}
                label={t('members.remove', { name: member.name })}
                onClick={() => void run(async () => {
                  await authApi.removeMember(space, member.name)
                  await load()
                })}
              >
                {t('members.removeShort')}
              </Button>
            </li>
          ))}
          {data && data.members.length === 0 && <li className="px-4 py-3 text-sm text-mist-500">{t('members.none')}</li>}
        </ul>

        <form
          className="mt-4 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            const name = person.trim()
            if (!name) return
            void run(async () => {
              await authApi.setMember(space, name, personRole)
              setPerson('')
              await load()
            })
          }}
        >
          <Input label={t('account.username')} value={person} onChange={setPerson} className="min-w-40 flex-1" />
          <Select label={t('members.role')} value={personRole} options={roleOptions} onChange={setPersonRole} />
          <Button type="submit" busy={busy}>
            {t('members.add')}
          </Button>
        </form>
        <Feedback problem={problem} />
      </div>
    </dialog>
  )
}
