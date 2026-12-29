import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

/** A year of hours by the parts of its days: what is usual at noon, on a Sunday, or in an evening of winter. */
test.use({ baseURL: 'http://localhost:8766' })
test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => expect.soft(error.message, 'an uncaught error on the page').toBe(''))
})

type Row = Record<string, string | number>
const rowsOf = async (request: APIRequestContext, tile: object): Promise<Row[]> =>
  (await (await request.post('/api/tile', { data: { tile: { title: 't', mark: 'table', ...tile } } })).json()).rows
const well = (page: Page, name: string) => page.getByRole('group', { name, exact: true })
const PRICE = '/#/explore?show=dual.balance&case=base'

test('hours run down and days across, and the pointer says the price of one hour of one day', async ({ page, request }) => {
  await page.goto(PRICE)
  await page.getByRole('button', { name: 'Hour by day', exact: true }).click()
  await expect(page.locator('main')).toContainText('The average over bus (10) and each hour of each day')
  await expect(well(page, 'Down')).toContainText('hour of the day')
  await expect(page.getByLabel('Steps of snapshot')).toHaveValue('')
  await expect(page.getByLabel('Steps of snapshot').locator('option'), 'none less than a day').toHaveText([/^Each day, as it fits/, 'Each day', 'Each week', 'Each month', 'Each quarter', 'Weekday'])
  const rows = await rowsOf(request, { show: 'dual.balance', mark: 'cells', x: 'snapshot', y: 'snapshot.hour', every: { snapshot: 'day' }, over: { bus: 'mean' }, at: { scenario: 'base' } })
  expect(rows, '365 days of 24 hours').toHaveLength(8760)
  const plot = page.locator('main figure')
  const box = (await plot.boundingBox())!
  const tip = page.getByRole('status', { name: /, \d\d:00/ })
  for (const [right, down] of [[0.3, 0.2], [0.6, 0.5], [0.9, 0.8]] as const) {
    await page.mouse.move(box.x + box.width * right, box.y + box.height * down)
    await expect(tip).toBeVisible()
    await page.waitForTimeout(150)
    const [, day, hour, price] = /(\d{4}-\d\d-\d\d), (\d\d):00\D+([\d.]+)/.exec((await tip.getAttribute('aria-label'))!)!
    const row = rows.find((one) => String(one.snapshot).startsWith(day!) && one['snapshot.hour'] === Number(hour))!
    expect(Number(price), `${day} at ${hour}`).toBeCloseTo(row.value as number, 1)
  }
  const wide = await plot.locator('svg rect').evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).filter((one) => one.height > 5).map(({ left, right }) => ({ left, right })))
  const plain = (Math.max(...wide.map((one) => one.right)) - Math.min(...wide.map((one) => one.left))) * 24
  expect(wide.reduce((sum, one) => sum + one.right - one.left, 0) / plain, 'thin cells have no gap between them').toBeCloseTo(1, 2)
  await page.getByLabel('Steps of snapshot').selectOption({ label: 'Each week' })
  await expect(page.locator('main')).toContainText('each hour of each week')
  await expect(page.getByLabel('Steps of snapshot').locator('option').first(), 'the way back says where it leads').toHaveText('Each day, as it fits')
})

test('an average day is a line of 24 hours, that no drag looks closer at', async ({ page, request }) => {
  await page.goto('/#/explore?show=load&case=base')
  await page.getByLabel('Steps of snapshot').selectOption({ label: 'Hour of the day' })
  await expect(page.locator('main')).toContainText('each hour of the day')
  await expect(page.locator('main figure svg text').filter({ hasText: /^12:00$/ })).toHaveCount(1)
  await expect(page.getByText('or drag over the chart')).toHaveCount(0)
  await expect(page.locator('.zoom')).toHaveCount(0)
  const rows = await rowsOf(request, { show: 'load', mark: 'line', x: 'snapshot.hour', over: { bus: 'sum' }, at: { scenario: 'base' } })
  expect(rows.map((row) => row['snapshot.hour'])).toEqual(Array.from({ length: 24 }, (_, at) => at))
  await page.getByLabel('Steps of snapshot').selectOption({ label: 'Weekday' })
  await expect(page.locator('main figure svg text').filter({ hasText: /^(Mon|Sun)$/ }), 'from Monday to Sunday').toHaveText(['Mon', 'Sun'])
})

test('a chart of hours and days is on a board, has its numbers as a table, and opens in the explorer', async ({ page }) => {
  await page.goto('/#/boards/year?case=base&case=dear_gas')
  const region = page.getByRole('region', { name: 'Price, hour by week', exact: true })
  await region.scrollIntoViewIfNeeded()
  await expect(region.locator('figure'), 'a panel each scenario').toHaveCount(2)
  await expect(region.locator('figure').first().locator('svg text').filter({ hasText: /^(\d{4}|[A-Z][a-z]{2})$/ }), 'the months of the one year there is').toHaveText(['2030', 'Apr', 'Jul', 'Oct'])
  await region.getByRole('button', { name: 'Table', exact: true }).click()
  await expect(region.locator('tbody th').nth(14)).toHaveText('14:00')
  await region.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page).toHaveURL(/mark=days&x=snapshot&facet=scenario/)
  await expect(page.getByRole('button', { name: 'Hour by day', exact: true })).toHaveAttribute('aria-pressed', 'true')
})
