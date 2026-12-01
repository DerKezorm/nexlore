/**
 * The map through the interface, against the real backend and the prepared vault: the atlas of one space (chooser,
 * islands, legend, search, card, keys, the pointer and fingers), the local graph on the note page.
 */
import { type Page } from '@playwright/test'
import { expect, test } from './fixtures'

function collectProblems(page: Page): string[] {
  const problems: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text())
  })
  page.on('pageerror', (error) => problems.push(error.message))
  return problems
}

test.skip(!!process.env.E2E_BASE_URL, 'needs the prepared vault')

/** The map starts on `space` with the folders, whatever the test before chose (once per test, not on every load). */
function startOn(space: string) {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript((name) => {
      if (!sessionStorage.getItem('e2e-map-set')) {
        localStorage.setItem('nexlore.graph.cloud', 'folders')
        localStorage.setItem('nexlore.map.space', name)
        sessionStorage.setItem('e2e-map-set', '1')
      }
    }, space)
  })
}

// The tab beside the note is kept with the account, and the tests share one: back after each.
test.afterEach(async ({ page }) => {
  await page.request.put('/api/me/appearance', { data: { panel: true, panel_tab: 'links' }, headers: { 'X-Nexlore-Client': 'tab-e2e-panel' } })
})

const canvasOf = (page: Page) => page.getByTestId('graph-canvas')

/** The names on the map take no pointer themselves (the map finds what lies under it): clicked where they stand. */
async function clickName(page: Page, name: string) {
  const box = (await page.getByTestId('atlas-note').filter({ hasText: new RegExp(`^${name}$`) }).boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
}
const zoom = async (page: Page) => Number(await canvasOf(page).getAttribute('data-zoom'))

/** Fitted and at rest: the zoom set and no longer changing. */
async function settled(page: Page): Promise<number> {
  const canvas = canvasOf(page)
  await expect(canvas).toHaveAttribute('data-zoom', /\d/)
  let last = -1
  await expect
    .poll(async () => {
      const now = await zoom(page)
      const same = now === last
      last = now
      return same
    }, { intervals: [200] })
    .toBe(true)
  return last
}

test.describe('in the space Work', () => {
  startOn('Work')

  test('one space fitted, chosen on top and kept after a reload, with its folders as islands', async ({ page }) => {
    const problems = collectProblems(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await expect(canvasOf(page)).toHaveAttribute('data-space', 'Work')
    const chips = page.getByTestId('atlas-chip')
    await expect(chips.filter({ hasText: 'Work' })).toHaveAttribute('aria-pressed', 'true')
    // Only spaces with notes, each with its number.
    await expect(chips.filter({ hasText: 'Home' })).toContainText(/Home\s*\d+/)
    await expect(page.getByTestId('atlas-pill').filter({ hasText: 'Ideas' })).toBeVisible()
    const legend = page.getByTestId('atlas-legend')
    await expect(legend.getByText('Folders in the space')).toBeVisible()
    await expect(legend.getByTestId('atlas-island').filter({ hasText: 'Ideas' })).toBeVisible()
    // Every note named, none over another.
    const boxes = await page.getByTestId('atlas-names').locator('button, span[data-testid]').evaluateAll((list) =>
      list.map((element) => element.getBoundingClientRect()).map((r) => [r.left, r.top, r.right, r.bottom]),
    )
    for (const [k, a] of boxes.entries()) {
      for (const b of boxes.slice(k + 1)) expect(a[2] <= b[0] + 0.5 || b[2] <= a[0] + 0.5 || a[3] <= b[1] + 0.5 || b[3] <= a[1] + 0.5).toBe(true)
    }
    await chips.filter({ hasText: 'Home' }).click()
    await expect(canvasOf(page)).toHaveAttribute('data-space', 'Home')
    await page.reload()
    await expect(canvasOf(page)).toHaveAttribute('data-space', 'Home')
    await expect(page.getByTestId('atlas-chip').filter({ hasText: 'Home' })).toHaveAttribute('aria-pressed', 'true')
    expect(problems).toEqual([])
  })

  test('a click on a note lights it and its neighbours and shows its card, a second one opens it', async ({ page }) => {
    const problems = collectProblems(page)
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await settled(page)
    const plan = page.getByTestId('atlas-note').filter({ hasText: /^Plan$/ })
    await clickName(page, 'Plan')
    const card = page.getByTestId('graph-card')
    await expect(card.getByRole('heading', { name: 'Plan' })).toBeVisible()
    await expect(card.getByText('1 backlink')).toBeVisible()
    // Plan and Garden lit, the rest of Work faint.
    await expect(canvasOf(page)).toHaveAttribute('data-lit', '2')
    await expect(plan).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('Escape')
    await expect(card).toHaveCount(0)
    // A second click opens it; the card may lie over the name now, so the second one comes from the keyboard.
    await clickName(page, 'Plan')
    await expect(plan).toHaveAttribute('aria-pressed', 'true')
    await plan.focus()
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/\/note\/Work\/Plan\.md$/)
    expect(problems).toEqual([])
  })

  test('the pointer over a note lights it and its neighbours', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await settled(page)
    await expect(canvasOf(page)).toHaveAttribute('data-lit', '')
    const box = (await page.getByTestId('atlas-note').filter({ hasText: /^Garden$/ }).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await expect(canvasOf(page)).toHaveAttribute('data-lit', '2')
    await page.mouse.move(5, 300)
    await expect(canvasOf(page)).toHaveAttribute('data-lit', '')
  })

  test('the keys change the space, zoom, move and show the whole space', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const fitted = await settled(page)
    await canvasOf(page).focus()
    await page.keyboard.press('+')
    await expect.poll(() => zoom(page)).toBeGreaterThan(fitted * 1.4)
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('0')
    await expect.poll(() => zoom(page)).toBeCloseTo(fitted, 3)
    const spaces = await page.getByTestId('atlas-chip').evaluateAll((list) => list.map((chip) => chip.getAttribute('data-space')))
    const at = spaces.indexOf('Work')
    await page.keyboard.press(']')
    await expect(canvasOf(page)).toHaveAttribute('data-space', spaces[(at + 1) % spaces.length]!)
    await page.keyboard.press('[')
    await expect(canvasOf(page)).toHaveAttribute('data-space', 'Work')
  })

  test('the search finds a note of another space and flies there, in its space', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    await settled(page)
    await page.getByTestId('atlas-search').locator('visible=true').fill('Shopp')
    await page.getByTestId('atlas-results').getByRole('button', { name: /Shopping/ }).click()
    await expect(canvasOf(page)).toHaveAttribute('data-space', 'Home')
    await expect(page.getByTestId('graph-card').getByRole('heading', { name: 'Shopping' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('atlas-chip').filter({ hasText: 'Home' })).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(async () => Number(await canvasOf(page).getAttribute('data-closeness'))).toBeGreaterThan(3)
  })

  test('a note chosen in the sidebar before its space has come is shown once it has', async ({ page }) => {
    // A slow server (seen on a CI machine): the sidebar is there, the space is not yet.
    await page.route('**/api/graph/atlas?*', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 2500))
      await route.continue()
    })
    await page.goto('/')
    await (await treeNote(page, 'Shopping')).click()
    await expect(page.getByTestId('graph-card').getByRole('heading', { name: 'Shopping' })).toBeVisible({ timeout: 15_000 })
    await expect(canvasOf(page)).toHaveAttribute('data-space', 'Home')
  })

  test('a search hit of the header lands on the map with ?focus', async ({ page }) => {
    await page.goto('/?focus=' + encodeURIComponent('Work/Ideas/Garden.md'))
    await expect(page.getByTestId('graph-card').getByRole('heading', { name: 'Garden' })).toBeVisible({ timeout: 15_000 })
    await expect(page).toHaveURL(/\/$/)
  })

  test('a click on an island in the legend flies there; the whole space comes back', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const fitted = await settled(page)
    await page.getByTestId('atlas-legend').getByTestId('atlas-island').filter({ hasText: 'Ideas' }).click()
    // Work is small: fitted it stands close already, and no flight goes nearer than twelve times.
    await expect.poll(() => zoom(page)).toBeGreaterThan(fitted * 1.2)
    await page.getByTestId('atlas-fit').click()
    await expect.poll(() => zoom(page)).toBeCloseTo(fitted, 3)
  })

  test('the glow of the map is switched off in the settings, for the own account', async ({ page }) => {
    const canvas = canvasOf(page)
    await page.goto('/')
    await expect(canvas).toHaveAttribute('data-glow', '1.00')
    await page.goto('/settings?tab=looks')
    await page.getByRole('checkbox', { name: /Glow on the map/ }).uncheck()
    await expect.poll(async () => (await (await page.request.get('/api/auth/me')).json()).appearance.graph_glow).toBe(false)
    try {
      await page.goto('/')
      await expect(canvas).toHaveAttribute('data-glow', '0.00')
    } finally {
      await page.request.put('/api/me/appearance', { data: { graph_glow: true }, headers: { 'X-Nexlore-Client': 'tab-e2e-glow' } })
    }
  })

  test('tags and topics are islands too; the operator may have the topics worked out again', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const clouds = page.getByRole('radiogroup', { name: 'Group by' })
    await clouds.getByRole('radio', { name: 'Tags' }).click()
    await expect(page.getByTestId('atlas-pill').filter({ hasText: '#project' })).toBeVisible()
    await expect(page.getByTestId('atlas-legend').getByText('Tags in the space')).toBeVisible()
    await page.reload()
    await expect(page.getByRole('radiogroup', { name: 'Group by' }).getByRole('radio', { name: 'Tags' })).toHaveAttribute('aria-checked', 'true')
    await page.getByRole('radiogroup', { name: 'Group by' }).getByRole('radio', { name: 'Topics' }).click()
    const again = page.getByRole('button', { name: 'Work out again' })
    await expect(again).toBeVisible()
    const asked = page.waitForResponse((response) => response.url().includes('/api/graph/topics') && response.request().method() === 'POST')
    await again.click()
    expect((await asked).status()).toBe(202)
    await expect(page.getByText(/Topics worked out/)).toBeVisible({ timeout: 20_000 })
    await page.getByRole('radiogroup', { name: 'Group by' }).getByRole('radio', { name: 'Folders' }).click()
  })
})

test.describe('in the space Zone', () => {
  startOn('Zone')

  test('the legend names the spaces this one links to, and a click goes there', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/')
    const other = page.getByTestId('atlas-legend').getByTestId('atlas-elsewhere').filter({ hasText: 'Zoo' })
    await expect(other).toContainText(/\d+ links?/)
    await other.click()
    await expect(canvasOf(page)).toHaveAttribute('data-space', 'Zoo')
  })
})

test.describe('on a phone', () => {
  startOn('Work')

  test('the space is chosen from a list, the search opens on its button, nothing is wider than the screen', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await page.goto('/')
    await expect(canvasOf(page)).toHaveAttribute('data-space', 'Work')
    await page.getByTestId('atlas-menu').click()
    const menu = page.getByRole('menu')
    await menu.getByRole('menuitemradio', { name: /Home/ }).click()
    await expect(canvasOf(page)).toHaveAttribute('data-space', 'Home')
    await page.getByRole('button', { name: 'Search the map' }).click()
    await expect(page.getByTestId('atlas-search').locator('visible=true')).toBeFocused()
    await page.getByRole('button', { name: 'Cancel' }).click()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
    await page.goto('/note/Work/Plan.md')
    // Beside the note is a sheet from below on a phone, opened from the header of the note.
    await expect(page.getByTestId('note-panel')).toHaveCount(0)
    await page.getByRole('button', { name: 'Column beside the note' }).click()
    await expect(page.getByTestId('note-panel')).toHaveAttribute('data-place', 'bottom')
    await page.getByTestId('note-panel').getByRole('tab', { name: 'Graph' }).click()
    await expect(page.getByTestId('local-graph')).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('note-panel')).toHaveCount(0)
  })

  test('two fingers zoom the map, one finger moves it', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await page.goto('/')
    const canvas = canvasOf(page)
    const before = await settled(page)
    const box = (await canvas.boundingBox())!
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2
    // Two touch pointers, moving apart to four times their distance.
    await canvas.evaluate((element, [x, y]) => {
      const send = (type: string, id: number, px: number, py: number) =>
        element.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', clientX: px, clientY: py, bubbles: true, isPrimary: id === 1 }))
      send('pointerdown', 1, x - 20, y)
      send('pointerdown', 2, x + 20, y)
      for (let step = 1; step <= 10; step++) {
        send('pointermove', 1, x - 20 - step * 6, y)
        send('pointermove', 2, x + 20 + step * 6, y)
      }
      send('pointerup', 1, x - 80, y)
      send('pointerup', 2, x + 80, y)
    }, [cx, cy])
    await expect.poll(() => zoom(page)).toBeGreaterThan(before * 3.5)
    const zoomed = await zoom(page)
    expect(zoomed).toBeLessThan(before * 4.5)
    // One finger moves the map and does not zoom.
    await canvas.evaluate((element, [x, y]) => {
      const send = (type: string, px: number) =>
        element.dispatchEvent(new PointerEvent(type, { pointerId: 3, pointerType: 'touch', clientX: px, clientY: y, bubbles: true, isPrimary: true }))
      send('pointerdown', x)
      for (let step = 1; step <= 10; step++) send('pointermove', x + step * 10)
      send('pointerup', x + 100)
    }, [cx, cy])
    await page.waitForTimeout(200)
    expect(await zoom(page)).toBeCloseTo(zoomed, 5)
  })
})

/** The tree draws only what is in view: other tests add spaces, so a note may first have to be scrolled to, as by hand. */
async function treeNote(page: Page, name: string) {
  const tree = page.getByTestId('sidebar-tree')
  const button = tree.getByRole('button', { name, exact: true })
  await expect(tree.getByRole('listitem').first()).toBeVisible()
  // Down to the end of the tree, however many spaces the tests before made (a fixed number of steps ran out when a
  // test before left more spaces behind, 29.11.2026); stops once the tree scrolls no further.
  for (let step = 0; step < 1000 && !(await button.isVisible()); step++) {
    const moved = await tree.evaluate((element) => {
      const before = element.scrollTop
      element.scrollBy(0, element.clientHeight / 2)
      return element.scrollTop !== before
    })
    await page.waitForTimeout(50)
    if (!moved && !(await button.isVisible())) break
  }
  return button
}

test('the note page shows the neighbourhood, one to three links deep, and leads to the big graph', async ({ page }) => {
  const problems = collectProblems(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/note/Work/Plan.md')
  // The tab is kept with the account, sent after the click; the reload below must not cut that off.
  const kept = page.waitForResponse((answer) => answer.url().endsWith('/api/me/appearance') && answer.request().postData()?.includes('"panel_tab":"graph"') === true)
  await page.getByTestId('note-panel').getByRole('tab', { name: 'Graph' }).click()
  const local = page.getByTestId('local-graph')
  await expect(local.getByRole('img', { name: 'Neighbourhood of the note' })).toBeVisible()
  const depths = local.getByRole('radiogroup', { name: 'How many links away' })
  await expect(depths.getByRole('radio', { name: 'Depth 1' })).toHaveAttribute('aria-checked', 'true')
  const deeper = page.waitForResponse((response) => response.url().includes('/api/graph/local') && response.url().includes('depth=2'))
  await depths.getByRole('radio', { name: 'Depth 2' }).click()
  const answer = await (await deeper).json()
  // Plan links to Garden, and Garden back: two notes, one link between them.
  expect(answer.nodes.map((node: [number, string]) => node[1]).sort()).toEqual(['Work/Ideas/Garden.md', 'Work/Plan.md'])
  await expect(depths.getByRole('radio', { name: 'Depth 2' })).toHaveAttribute('aria-checked', 'true')
  // Kept per browser, and the tab with the account.
  expect((await kept).ok()).toBe(true)
  await page.reload()
  await expect(page.getByTestId('note-panel').getByRole('tab', { name: 'Graph' })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByTestId('local-graph').getByRole('radio', { name: 'Depth 2' })).toHaveAttribute('aria-checked', 'true')
  await page.getByTestId('local-graph').getByRole('button', { name: 'Show in the big graph' }).click()
  await expect(page.getByTestId('graph-card').getByRole('heading', { name: 'Plan' })).toBeVisible()
  expect(problems).toEqual([])
})

test('a note without links says so in its local graph', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/note/Work/Scratch.md')
  await page.getByTestId('note-panel').getByRole('tab', { name: 'Graph' }).click()
  await expect(page.getByTestId('local-graph').getByText('No links yet.')).toBeVisible()
})

test('a folder with more notes than a page loads the rest in the sidebar as it scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/note/Many/Flat/Note 000.md')
  const tree = page.getByTestId('sidebar-tree')
  await expect(tree.getByRole('button', { name: 'Note 000', exact: true })).toBeVisible()
  // The last note lies beyond the first page of 500: it appears once the list is scrolled that far. Step by step:
  // the spaces after this one (sorted by name) fill the end of the list.
  for (let round = 0; round < 120; round++) {
    if (await tree.getByRole('button', { name: 'Note 619', exact: true }).isVisible()) break
    await tree.evaluate((element) => element.scrollBy(0, element.clientHeight / 2))
    await page.waitForTimeout(100)
  }
  await expect(tree.getByRole('button', { name: 'Note 619', exact: true })).toBeVisible()
})
