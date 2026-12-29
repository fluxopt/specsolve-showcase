import { expect, test, type Page } from '@playwright/test'

/** What breaks stays small, and the page mends itself. */
const tab = (page: Page, name: string) => page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name, exact: true })
const away = (page: Page) => page.getByRole('status').filter({ hasText: 'This page asks again until it is back.' })

test('an answer that cannot be drawn takes the chart alone', async ({ page }) => {
  await page.route('**/api/tile', (route) => route.fulfill({ json: { title: 't', mark: 'area', rows: null } }))
  await page.goto('/#/explore?show=p&case=base')
  await expect(page.getByRole('alert')).toContainText('This chart could not be drawn. The rest of the page still works.')
  await expect(page.getByRole('heading', { name: 'p', level: 1 })).toBeVisible()
  await page.unroute('**/api/tile')
  await page.getByRole('button', { name: 'Line', exact: true }).click()
  await expect(page.locator('main figure').first(), 'the next answer is a new try').toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('one tile of a board stops, and the others are drawn', async ({ page }) => {
  await page.route('**/api/dashboards/pathway?*', async (route) => {
    const board = await (await route.fetch()).json()
    board.tiles[1].columns = null
    await route.fulfill({ json: board })
  })
  await page.goto('/#/boards/pathway')
  await expect(page.getByRole('region', { name: 'Emissions', exact: true }).getByRole('alert')).toContainText('This tile could not be drawn.')
  await expect(page.getByRole('region', { name: 'Standing capacity' }).locator('figure').first()).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(1)
})

test('while the server is away the page says so, keeps what it has, and reads on once it is back', async ({ page }) => {
  await page.goto('/#/explore?show=p&case=base')
  await expect(page.locator('main figure').first()).toBeVisible()
  await page.route('**/api/**', (route) => route.abort())
  await page.getByRole('region', { name: 'Results' }).getByRole('link', { name: /^emissions/ }).click()
  await expect(away(page)).toBeVisible()
  await expect(page.getByRole('alert'), 'nothing is broken, it only waits').toHaveCount(0)
  await expect(page.getByRole('heading', { name: 'emissions', level: 1 })).toBeVisible()
  await expect(page.locator('main figure'), 'the chart of p does not stand under the name of emissions').toHaveCount(0)
  await tab(page, 'Boards').click()
  await page.unroute('**/api/**')
  await expect(page.locator('main figure').first()).toBeVisible()
  await expect(away(page)).toHaveCount(0)
  await tab(page, 'Explore').click()
  await expect(page.getByRole('heading', { name: 'emissions', level: 1 })).toBeVisible()
  await expect(page.locator('main figure').first()).toBeVisible()
})

test('a page that is opened while the server restarts waits for it', async ({ page }) => {
  await page.route('**/api/**', (route) => route.fulfill({ status: 503, body: 'restarting' }))
  await page.goto('/#/explore?show=p&case=base')
  await expect(away(page)).toBeVisible()
  await page.waitForTimeout(5_000)
  await expect(page.getByRole('alert'), 'it waits longer than three tries take').toHaveCount(0)
  await page.unroute('**/api/**')
  await expect(page.locator('main figure').first()).toBeVisible()
})

test('what changed while the server was away is read once it is back', async ({ page }) => {
  await page.goto('/#/explore?show=p&case=base')
  await expect(page.locator('main figure').first()).toBeVisible()
  await page.route('**/api/**', (route) => route.abort())
  await page.getByRole('region', { name: 'Results' }).getByRole('link', { name: /^emissions/ }).click()
  await expect(away(page)).toBeVisible()
  await page.unroute('**/api/**')
  await page.route('**/api/project', async (route) => {
    const project = await (await route.fetch()).json()
    await route.fulfill({ json: { ...project, name: 'another project' } })
  })
  await expect(page.getByRole('banner')).toContainText('another project')
})

test('a change that did not reach the server says so, and is still there to save', async ({ page }) => {
  await page.goto('/#/boards/dispatch')
  await page.getByRole('textbox', { name: 'Title of the board' }).fill('Running')
  await page.route('**/api/**', (route) => route.abort())
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('The server does not answer. Try again once it is back.')
  await expect(page.getByRole('textbox', { name: 'Title of the board' })).toHaveValue('Running')
  await page.unroute('**/api/**')
  await expect(away(page)).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Title of the board' })).toHaveValue('Running')
})

test('maths is shown as it is written where the typesetting does not load', async ({ page }) => {
  await page.route('**/assets/Math-*.js', (route) => route.abort())
  await page.goto('/#/explore?show=emissions&case=base')
  await expect(page.getByRole('complementary', { name: 'Details' }).locator('pre').first()).toContainText('\\sum')
})
