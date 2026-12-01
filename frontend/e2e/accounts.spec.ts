/**
 * Accounts and rights through the interface, against the real backend: signing in and out, an invitation into a
 * space that brings a new account, a reader who cannot edit, and a public page that shows only what is shared.
 * Each test works in a space of its own, so the operator's spaces from the disk stay the operator's.
 */
import { type Browser, type Page } from '@playwright/test'
import { expect, test } from './fixtures'

import { accountLink, signOut } from './account'
import { OPERATOR } from './global-setup'

test.skip(!!process.env.E2E_BASE_URL, 'makes accounts; not against a running instance')

const SIGNED_OUT = { cookies: [], origins: [] }

async function stranger(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ storageState: SIGNED_OUT, locale: 'en-US' })
  return context.newPage()
}

/** A space of the operator's with one note, made through the API of the signed-in page. */
async function space(page: Page, name: string, note: string, content: string) {
  await page.goto('/settings?tab=spaces')
  const headers = { 'X-Nexlore-Client': 'tab-e2espaces' }
  expect((await page.request.post('/api/spaces', { data: { name }, headers })).status()).toBe(201)
  expect((await page.request.post('/api/notes', { data: { folder: name, title: note, content }, headers })).status()).toBe(201)
}

/** An invitation link into a space (the route stays for the operator's tools; the dialog "Share" of 1.20.0 invites
 * nobody new, decision 6 of the plan "Teilen – Modul"). */
async function inviteLink(page: Page, spaceName: string, role: 'Read' | 'Write'): Promise<string> {
  const headers = { 'X-Nexlore-Client': 'tab-e2einvite' }
  const made = await page.request.post(`/api/spaces/${encodeURIComponent(spaceName)}/invites`, { data: { role: role === 'Read' ? 'read' : 'edit', days: 1 }, headers })
  expect(made.status()).toBe(201)
  return (await made.json()).link as string
}

async function accept(browser: Browser, link: string, name: string): Promise<Page> {
  const page = await stranger(browser)
  await page.goto(new URL(link).pathname)
  await expect(page.getByRole('heading', { name: 'You are invited' })).toBeVisible()
  // Display name and username the same: the username follows the display name (the shared account module), and the
  // sidebar names the account by its display name.
  await page.getByLabel('Display name').fill(name)
  await expect(page.getByLabel('Username')).toHaveValue(name)
  await page.getByLabel('Password', { exact: true }).fill('a long enough password')
  await page.getByLabel('Repeat password').fill('a long enough password')
  await page.getByRole('button', { name: 'Create account' }).click()
  await expect(accountLink(page, name)).toBeVisible()
  return page
}

test('without a session the app sends to the sign-in and back', async ({ browser }) => {
  const page = await stranger(browser)
  await page.goto('/files')
  await expect(page).toHaveURL(/\/login\?next=%2Ffiles$/)
  await page.getByLabel('Username or email').fill(OPERATOR.name)
  await page.getByLabel('Password', { exact: true }).fill('a wrong password here')
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('Username, email or password is wrong.')
  await page.getByLabel('Password', { exact: true }).fill(OPERATOR.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(/\/files$/)
  // The setup is done: its page leads to the app.
  await page.goto('/setup')
  await expect(page).toHaveURL(/\/$/)
  await signOut(page)
  await expect(page).toHaveURL(/\/login$/)
  await page.goto('/')
  await expect(page).toHaveURL(/\/login$/)
})

test('an invitation brings a new account into exactly one space', async ({ page, browser }) => {
  await space(page, 'Team', 'Agenda', '# Agenda\n\nPlan the harvest festival.\n')
  const link = await inviteLink(page, 'Team', 'Write')
  const dora = await accept(browser, link, 'dora')
  await dora.goto('/settings?tab=spaces')
  const spaces = dora.locator('#spaces li')
  await expect(spaces).toHaveCount(1)
  await expect(spaces.first()).toContainText('Team')
  await expect(spaces.first()).toContainText('Edit')
  // Nothing of the operator's other spaces, not even in the search.
  await dora.keyboard.press('Control+k')
  await dora.getByPlaceholder('Search notes …').fill('quinceapple')
  // Only the offer to make such a note in the own space, no hit from the others.
  await expect(dora.getByRole('dialog', { name: 'Search' }).getByRole('button', { name: /^(?!Close$)/ })).toHaveText([/Make the note “quinceapple”/, 'All hits on the search page'])
  // The link is used up.
  const late = await stranger(browser)
  await late.goto(new URL(link).pathname)
  await expect(late.getByRole('heading', { name: 'This invitation is not valid' })).toBeVisible()
})

test('a reader reads and cannot change anything', async ({ page, browser }) => {
  await space(page, 'Library', 'Catalogue', '# Catalogue\n\nOld maps and a sea chart.\n\n- [ ] Mend the sea chart\n')
  const link = await inviteLink(page, 'Library', 'Read')
  const reader = await accept(browser, link, 'rea')
  await reader.goto('/note/Library/Catalogue.md')
  await expect(reader.getByText('Old maps and a sea chart.')).toBeVisible()
  await expect(reader.getByRole('button', { name: 'Edit', exact: true })).toBeDisabled()
  // "More" holds nothing that changes the note for a reader: no rename, no move, no trash.
  await reader.locator('summary[aria-label="More"]').click()
  const menu = reader.getByTestId('note-menu')
  await expect(menu.getByRole('button', { name: 'Copy wiki link' })).toBeVisible()
  await expect(menu.getByRole('button', { name: /Rename|Move|trash/ })).toHaveCount(0)
  // The server refuses as well, whatever the page shows.
  const refused = await reader.request.put('/api/note', {
    data: { path: 'Library/Catalogue.md', content: 'mine', base_hash: '0'.repeat(64) },
    headers: { 'X-Nexlore-Client': 'tab-e2ereader' },
  })
  expect(refused.status()).toBe(403)
  // A task of the space shows, and its box says before any click that it cannot be ticked (P5.21).
  await reader.goto('/tasks')
  const box = reader.getByTestId('task-row').filter({ hasText: 'Mend the sea chart' }).getByRole('button')
  await expect(box).toBeDisabled()
  await expect(box).toHaveAccessibleName('Read only: you may not tick off tasks in this space.')
})

test('a public page shows the shared folder and nothing beyond it', async ({ page, browser }) => {
  await space(page, 'Garden', 'Roses', '# Roses\n\nPrune in March. %%my own reminder%%\n\nSee [[Tulips]] and [[Secret]].\n')
  const headers = { 'X-Nexlore-Client': 'tab-e2espaces' }
  await page.request.post('/api/folders', { data: { parent: 'Garden', name: 'Beds' }, headers })
  await page.request.post('/api/move', { data: { source: 'Garden/Roses.md', destination: 'Garden/Beds/Roses.md' }, headers })
  await page.request.post('/api/notes', { data: { folder: 'Garden/Beds', title: 'Tulips', content: '# Tulips\n\nBack to [[Roses]].\n' }, headers })
  await page.request.post('/api/notes', { data: { folder: 'Garden', title: 'Secret', content: '# Secret\n\nnot for the web\n' }, headers })

  // Closed until the operator opens it. The note first: before it is there, no button is always true.
  await page.goto('/note/Garden/Beds/Roses.md')
  await expect(page.getByText('Prune in March.')).toBeVisible()
  await page.locator('summary[aria-label="More"]').click()
  await expect(page.getByTestId('note-menu').getByRole('button', { name: 'Rename' })).toBeVisible()
  await expect(page.getByTestId('note-menu').getByRole('button', { name: 'Share' })).toHaveCount(0)
  await page.goto('/settings?tab=server&sub=shares')
  // The switch shows at once and saves after; the reload would cut the save off (seen in the CI).
  const allowed = page.waitForResponse((answer) => answer.url().endsWith('/api/settings') && answer.request().method() === 'PUT')
  await page.locator('#shares').getByLabel('Allow public pages').check()
  await expect(page.locator('#shares').getByLabel('Allow public pages')).toBeChecked()
  expect((await allowed).ok()).toBe(true)
  await page.reload()

  await page.goto('/note/Garden/Beds/Roses.md')
  await page.locator('summary[aria-label="More"]').click()
  await page.getByTestId('note-menu').getByRole('button', { name: 'Share' }).click()
  const dialog = page.getByRole('dialog', { name: 'Public page' })
  await dialog.getByLabel('The folder Garden/Beds').check()
  await dialog.getByRole('button', { name: 'Create public link' }).click()
  const link = await dialog.getByRole('textbox', { name: 'Copy' }).inputValue()

  const visitor = await stranger(browser)
  await visitor.goto(new URL(link).pathname)
  const article = visitor.locator('article')
  await expect(article).toContainText('Prune in March.')
  await expect(article).not.toContainText('reminder')
  // A note of the share is a link, one outside it plain text.
  await expect(article.getByRole('link', { name: 'Tulips' })).toBeVisible()
  await expect(article.getByRole('link', { name: 'Secret' })).toHaveCount(0)
  await expect(article).toContainText('Secret')
  await article.getByRole('link', { name: 'Tulips' }).click()
  await expect(article).toContainText('Back to')
  await expect(visitor.getByRole('navigation', { name: 'Contents' }).getByRole('link')).toHaveCount(2)

  // Withdrawn, the page is gone.
  // Read again only once the server took it back: before, the reload could come first (seen in the CI).
  const withdrawn = page.waitForResponse((response) => response.request().method() === 'DELETE' && response.url().includes('/api/shares/'))
  await dialog.getByRole('button', { name: 'Withdraw' }).click()
  expect((await withdrawn).ok()).toBe(true)
  await visitor.reload()
  await expect(visitor.getByRole('heading', { name: 'This page does not exist' })).toBeVisible()
})

test('the sign-in page opens without a single console error', async ({ browser }) => {
  const page = await stranger(browser)
  const problems: string[] = []
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()))
  page.on('pageerror', (error) => problems.push(error.message))
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible()
  expect(problems).toEqual([])
})

test('the own account is in areas of the settings, and a profile picture goes up, shows at the foot of the sidebar and goes again', async ({ page }) => {
  // One red pixel (a PNG): the server draws a square of it anew.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')
  await page.goto('/account')
  await expect(page).toHaveURL(/\/settings\/profile$/)
  const nav = page.getByTestId('settings-nav')
  await expect(nav.getByRole('link', { name: 'Profile' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('button', { name: 'Change password' })).toHaveCount(0)
  await nav.getByRole('link', { name: 'Security' }).click()
  await expect(page).toHaveURL(/\/settings\/security$/)
  await expect(page.getByTestId('second-factor')).toBeVisible()
  await expect(page.getByTestId('password-row')).toContainText('Last changed on')
  await nav.getByRole('link', { name: 'Profile' }).click()

  const menu = accountLink(page, OPERATOR.name)
  await expect(menu.getByTestId('avatar-letter')).toHaveText(OPERATOR.name.slice(0, 1).toUpperCase())
  await page.getByLabel('Upload a profile picture').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: png })
  await expect(page.getByText('Picture saved.')).toBeVisible()
  const shown = menu.getByTestId('avatar')
  await expect(shown).toBeVisible()
  await expect.poll(() => shown.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth)).toBe(256)
  // Not a picture: said so, the old one stays.
  await page.getByLabel('Upload a profile picture').setInputFiles({ name: 'me.png', mimeType: 'image/png', buffer: Buffer.from('<svg/>') })
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(shown).toBeVisible()
  await page.getByRole('button', { name: 'Remove the picture' }).click()
  await expect(page.getByText('Picture removed.')).toBeVisible()
  await expect(menu.getByTestId('avatar-letter')).toBeVisible()
  // The old anchors lead to their area.
  await page.goto('/account#mcp')
  await expect(page).toHaveURL(/\/settings\/connections#mcp$/)
  // Two entries are called Connections since E67 (My account and Server); this is the account's.
  await expect(nav.getByTestId('settings-nav-connections')).toHaveAttribute('aria-current', 'page')
})

test('a reader sees what changed since the last visit, proposes a change, and the writer takes it over', async ({ page, browser }) => {
  await space(page, 'Newsroom', 'Board', '# Board\n\nFirst line.\n')
  const reader = await accept(browser, await inviteLink(page, 'Newsroom', 'Read'), 'nora')
  await reader.goto('/note/Newsroom/Board.md')
  await expect(reader.locator('article')).toContainText('First line.')
  // The writer changes it; for the reader it is new, with a dot in the sidebar and a banner on the note.
  const headers = { 'X-Nexlore-Client': 'tab-e2enewsroom' }
  const before = await (await page.request.get('/api/note', { params: { path: 'Newsroom/Board.md' } })).json()
  expect((await page.request.put('/api/note', { data: { path: 'Newsroom/Board.md', content: '# Board\n\nSecond line.\n', base_hash: before.hash }, headers })).status()).toBe(200)
  await reader.goto('/note')
  const news = reader.getByTestId('sidebar-news')
  await expect(news).toContainText('New since your last visit · 1')
  await news.getByRole('button', { name: /New since your last visit/ }).click()
  await expect(reader.getByTestId('sidebar-tree').locator('button[data-new]')).toHaveText(['Board'])
  await news.getByRole('button', { name: 'Board' }).click()
  await expect(reader.getByRole('note').filter({ hasText: `Changed by ${OPERATOR.name} since your last visit` })).toBeVisible()
  await expect(reader.getByTestId('sidebar-news')).toHaveCount(0)
  await reader.getByRole('button', { name: 'Show the difference' }).click()
  const compare = reader.getByTestId('compare-dialog')
  await expect(compare).toContainText('First line.')
  await expect(compare).toContainText('Second line.')
  await compare.getByRole('button', { name: 'Close' }).click()
  // A reader proposes; the note stays as it is.
  await reader.getByRole('button', { name: 'Propose' }).click()
  const propose = reader.getByTestId('propose-dialog')
  await propose.getByLabel('The note as you propose it').fill('# Board\n\nSecond line.\n\nA third one, from nora.\n')
  await propose.getByLabel('Message to the writers').fill('One line more')
  await propose.getByRole('button', { name: 'Send the proposal' }).click()
  await expect(reader.getByText('Your proposal for this note waits for an answer.')).toBeVisible()
  // The writer sees it on the note, compares and takes it over.
  await page.goto('/note/Newsroom/Board.md')
  await expect(page.getByText('nora proposes a change: “One line more”')).toBeVisible()
  await page.getByRole('note').getByRole('button', { name: 'Compare' }).click()
  await page.getByTestId('compare-dialog').getByRole('button', { name: 'Take over' }).click()
  await expect(page.getByText('Proposal taken over.')).toBeVisible()
  await expect(page.locator('article')).toContainText('A third one, from nora.')
  // The reader learns what became of it, in the sidebar (there is no account menu any more).
  await reader.goto('/note')
  await expect(reader.getByTestId('menu-proposals')).toContainText(`Taken over by ${OPERATOR.name}`)
})

test('a member taken out of a space sees the open note go instead of asking in vain', async ({ page, browser }) => {
  await space(page, 'Dunes', 'Sand', '# Sand\n\nFine grains.\n')
  const link = await inviteLink(page, 'Dunes', 'Read')
  const reader = await accept(browser, link, 'dune')
  await reader.goto('/note/Dunes/Sand.md')
  await expect(reader.getByText('Fine grains.')).toBeVisible()
  const headers = { 'X-Nexlore-Client': 'tab-e2edunes' }
  expect((await page.request.delete('/api/spaces/Dunes/members/dune', { headers })).status()).toBe(204)
  await expect(reader.getByText('This note does not exist.')).toBeVisible({ timeout: 15_000 })
  await expect(reader.getByTestId('sidebar-tree').getByText('Dunes', { exact: true })).toHaveCount(0)
})

test('sharing a space: a tap shares it at once, the person finds it under New and may leave it again', async ({ page, browser }) => {
  await space(page, 'Orchard', 'Apples', '# Apples\n\nBoskoop and Cox.\n')
  await space(page, 'Meadow', 'Grass', '# Grass\n\nTall.\n')
  const person = await accept(browser, await inviteLink(page, 'Meadow', 'Read'), 'pia')
  await page.goto('/settings/spaces')
  await page.locator('#spaces li', { hasText: 'Orchard' }).getByRole('button', { name: 'Share' }).click()
  const dialog = page.getByTestId('share-dialog')
  await expect(dialog.getByRole('heading', { name: 'Share “Orchard”' })).toBeVisible()
  // Nobody new is invited here; the operator finds the accounts behind the link.
  await expect(dialog.getByTestId('share-invite')).toContainText('Settings › Server › Accounts')
  await expect(dialog.getByTestId('share-invite-link')).toBeVisible()
  await dialog.getByTestId('share-level-edit').click()
  await dialog.getByRole('button', { name: 'Add pia' }).click()
  await expect(dialog.getByRole('button', { name: 'pia has access' })).toBeVisible()
  await expect(dialog.getByTestId('share-row').filter({ hasText: 'pia' })).toHaveCount(1)
  await dialog.getByTestId('share-done').click()
  await expect(dialog).toHaveCount(0)
  await person.goto('/')
  await expect(person.getByTestId('sidebar-tree').getByText('Orchard', { exact: true })).toBeVisible()
  const news = person.getByTestId('sidebar-news')
  await news.getByRole('button', { name: /New since your last visit/ }).click()
  await expect(news.locator('[data-notice="shared"]')).toContainText('shared “Orchard” with you (Edit)')
  await news.getByTestId('notice-leave').click()
  await expect(person.getByTestId('sidebar-tree').getByText('Orchard', { exact: true })).toHaveCount(0)
})

test('the operator never sets a password: a link lets the person set a new one, and signing in works with it', async ({ page, browser }) => {
  // An account of its own, through an invitation into nexlore (the form of 1.16.0: the username stands for the display name).
  const headers = { 'X-Nexlore-Client': 'tab-e2ereset0' }
  const invite = await page.request.post('/api/invites', { data: { days: 1 }, headers })
  const token = new URL((await invite.json()).link).pathname.split('/').pop()!
  const outside = await stranger(browser)
  expect((await outside.request.post(`/api/invite/${token}`, { data: { name: 'resa', password: 'the first password of resa' }, headers })).ok()).toBe(true)
  await page.goto('/settings/accounts')
  const row = page.getByTestId('account-resa')
  await row.getByTestId('account-manage').click()
  const manage = page.getByTestId('manage-dialog')
  // No button sets a password; the link is the way, with the operator's own password.
  await expect(manage.getByRole('button', { name: /Set password|New password/ })).toHaveCount(0)
  await manage.getByRole('button', { name: 'Link for a new password' }).click()
  const dialog = page.getByTestId('reset-link-dialog')
  await dialog.getByLabel('Current password').fill(OPERATOR.password)
  await dialog.getByRole('button', { name: 'Create link' }).click()
  const link = await dialog.getByTestId('reset-link').getByRole('textbox').inputValue()
  expect(link).toContain('/reset/')
  // The person opens it, sets a new password, and signs in with it.
  const person = await stranger(browser)
  await person.goto(new URL(link).pathname)
  // "New password" where it replaces one (konten 1.1.2); "Password" stays for setup and invitation.
  await person.getByLabel('New password', { exact: true }).fill('the new password of resa')
  await person.getByLabel('Repeat password').fill('the new password of resa')
  await person.getByRole('button', { name: 'Set the password' }).click()
  await expect(person.getByRole('heading', { name: 'Password set' })).toBeVisible()
  await person.goto('/login')
  await person.getByLabel('Username or email').fill('resa')
  await person.getByLabel('Password', { exact: true }).fill('the new password of resa')
  await person.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(person).toHaveURL(/\/$/)
  // A script of 1.16.0 that sets a password hears that this way is gone.
  const id = (await (await person.request.get('/api/auth/me')).json()).id
  const gone = await page.request.put(`/api/accounts/${id}/password`, { data: { password: 'a password set by hand', current_password: OPERATOR.password }, headers })
  expect(gone.status()).toBe(410)
})
