import { expect, test, type Page } from '@playwright/test'

test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => expect.soft(error.message, 'an uncaught error on the page').toBe(''))
})

/** Long enough for every number of every case to be compared while other tests solve. */
const slow = { timeout: 30_000 }
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const tab = (page: Page, name: string) => page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name, exact: true })
const tick = (page: Page, name: string) => page.getByRole('button', { name: `Compare ${name}`, exact: true })
const three = '/#/boards/overview?case=base&case=carbon_cap&case=cheap_solar'

interface Move {
  tile: { show: string }
  at: Record<string, string>
  after: number
}

test('the page opens on what each case costs, and why', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible()
  await expect(tick(page, 'carbon_cap'), 'every case is there, up to eight').toHaveAttribute('aria-pressed', 'true')
  await expect(region(page, 'Key figures').getByRole('row', { name: /^base the reference assumptions/ })).toBeVisible()
  await expect(region(page, 'Key figures').getByRole('row', { name: /^carbon_cap a CO2 cap/ })).toContainText('+1.3%')
  await expect(region(page, 'What the cost is made of').locator('figure')).toBeVisible()
  const cap = region(page, 'carbon_cap beside base')
  await expect(cap).toContainText('co2 policy none → tightening', slow)
  await expect(cap.getByRole('heading')).toContainText('cost +1.3%')
  await expect(region(page, 'Prices').first()).toContainText('carbon')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('what a case moves most opens as the chart that has that very number', async ({ page, request }) => {
  const { others } = await (await request.get('/api/differences?case=base&case=carbon_cap')).json()
  const [move] = others.carbon_cap.quantities as [Move]
  const name = move.tile.show.split('.')[1]!
  await page.goto('/#/boards/overview?case=base&case=carbon_cap')
  await region(page, 'carbon_cap beside base').getByRole('link', { name, exact: true }).click(slow)
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible()
  await page.getByRole('button', { name: 'Table', exact: true }).click()
  const whole = Math.round(move.after).toLocaleString('en')
  await expect(page.locator('main table').first(), `${name} ${Object.values(move.at)}`).toContainText(whole)
})

test('all that differs is in the review of the two', async ({ page }) => {
  await page.goto(three)
  await region(page, 'cheap_solar beside base').getByRole('link', { name: 'All that differs' }).click(slow)
  await expect(page.getByRole('combobox', { name: 'From' })).toHaveValue('base')
  await expect(page.getByRole('combobox', { name: 'To' })).toHaveValue('cheap_solar')
  await expect(region(page, 'What is asked')).toContainText('solar_cost', slow)
  await expect(region(page, 'Prices')).toContainText('balance')
})

test('one case has nothing beside it, and a button brings all back', async ({ page }) => {
  await page.goto(three)
  await expect(region(page, 'carbon_cap beside base')).toBeVisible(slow)
  await page.getByRole('button', { name: 'Tick one case' }).click()
  await expect(region(page, 'What makes the difference')).toHaveText(/Tick another case on the left/)
  await expect(region(page, 'Key figures').getByRole('rowheader')).toHaveCount(1)
  await page.getByRole('button', { name: 'Tick every case' }).click()
  await expect(region(page, 'cheap_solar beside base')).toBeVisible(slow)
})

test('what the reader ticks goes along to the other pages, and what the page ticked does not', async ({ page }) => {
  await page.goto('/')
  await expect(tick(page, 'cheap_solar')).toHaveAttribute('aria-pressed', 'true')
  await tab(page, 'Explore').click()
  await expect(tick(page, 'carbon_cap')).toHaveAttribute('aria-pressed', 'true')
  await expect(tick(page, 'cheap_solar'), 'a chart starts with two').toHaveAttribute('aria-pressed', 'false')
  await tab(page, 'Boards').click()
  await expect(tick(page, 'cheap_solar')).toHaveAttribute('aria-pressed', 'true')
  await tick(page, 'base').click()
  await tab(page, 'Explore').click()
  await expect(tick(page, 'base')).toHaveAttribute('aria-pressed', 'false')
  await expect(tick(page, 'cheap_solar')).toHaveAttribute('aria-pressed', 'true')
})

test('the model and the queries are behind a menu', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'More pages' }).click()
  await page.getByRole('link', { name: 'Model', exact: true }).click()
  await expect(page).toHaveURL(/#\/model/)
  await expect(page.getByRole('button', { name: 'More pages' }), 'it says where the reader is').toContainText('Model')
  await page.getByRole('button', { name: 'More pages' }).click()
  await expect(page.getByRole('link', { name: 'Model', exact: true }), 'the keyboard is in the menu').toBeFocused()
  await page.getByRole('link', { name: 'SQL', exact: true }).click()
  await expect(page).toHaveURL(/#\/sql/)
  await expect(page.locator('.pop')).toHaveCount(0)
})

test('a comparison that fails is a problem of its own tile', async ({ page }) => {
  await page.route('**/api/differences?*', (route) => route.fulfill({ status: 422, json: { problems: ['The query was stopped after 20 seconds'] } }))
  await page.goto(three)
  await expect(region(page, 'What makes the difference').getByRole('alert')).toHaveText('The query was stopped after 20 seconds')
  await expect(region(page, 'Emissions').locator('figure')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(1)
})

test('a project with no answers says how to get them', async ({ page }) => {
  await page.route('**/api/runs', (route) => route.fulfill({ json: [] }))
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Nothing is solved yet')
})

test('a project without an overview has one, which is a file once it is changed', async ({ page, request }) => {
  const year = 'http://localhost:8766'
  const read = async () => (await request.get(`${year}/api/dashboards/overview`)).json()
  expect((await read()).digest, 'there is no file yet').toBeNull()
  await page.goto(`${year}/`)
  await expect(region(page, 'dear_gas beside base').getByRole('row', { name: /^spend gas/ })).toContainText('+50.0%', slow)
  await page.getByRole('textbox', { name: 'Title of the board' }).fill('Our year')
  await region(page, 'Key figures').first().hover()
  await page.getByRole('button', { name: 'Move Key figures later' }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Your changes are not in')).toHaveCount(0)
  const { title, digest, filters, tiles } = await read()
  expect([title, typeof digest]).toEqual(['Our year', 'string'])
  expect(tiles.map((tile: { summary: string }) => tile.summary)).toEqual(['differences', 'figures'])
  expect(filters, 'the new file is cut by the same').toMatchObject([{ column: 'scenario', pick: 'many' }])
})
