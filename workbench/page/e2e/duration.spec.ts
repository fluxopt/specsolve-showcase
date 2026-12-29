import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

/** A duration curve: every number of a year from the highest, over how long there is one as high. */
test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => expect.soft(error.message, 'an uncaught error on the page').toBe(''))
})

type Row = Record<string, string | number>
const rowsOf = async (request: APIRequestContext, tile: object): Promise<Row[]> =>
  (await (await request.post('/api/tile', { data: { tile: { title: 't', mark: 'table', ...tile } } })).json()).rows
const well = (page: Page, name: string) => page.getByRole('group', { name, exact: true })
const put = async (page: Page, from: string, dim: string, to: string) => {
  await well(page, from).getByRole('button', { name: dim, exact: true }).click()
  await page.locator('.pop').getByRole('button', { name: to, exact: true }).click()
}
const PRICE = '/#/explore?show=dual.balance&case=base&case=carbon_cap'

test('the typical days are sorted into a year, and the pointer says what holds for how long', async ({ page, request }) => {
  await page.goto(PRICE)
  await page.getByRole('button', { name: 'Duration curve', exact: true }).click()
  await expect(page.locator('main')).toContainText('Sorted from the highest, over hour (24) and day (3, counted by weight). At year 2045.')
  await expect(well(page, 'Sorted over').getByRole('button')).toHaveText(['hour', 'day'])
  await expect(page.locator('main figure svg text').filter({ hasText: /^h$/ }), 'what the hours of the days come to').toHaveCount(1)

  const at = { year: 2045 }
  const prices = await rowsOf(request, { show: 'dual.balance', x: 'hour', color: 'day', facet: 'scenario', at: { ...at, scenario: ['base', 'carbon_cap'] } })
  const weights = Object.fromEntries((await rowsOf(request, { show: 'weight', x: 'day', at: { scenario: 'base' } })).map((row) => [row.day, row.value as number]))
  expect(prices, 'two scenarios of three days').toHaveLength(144)
  const lasts = (scenario: string, than: (price: number) => boolean) =>
    prices.filter((row) => row.scenario === scenario && than(row.value as number)).reduce((sum, row) => sum + weights[row.day!]!, 0)

  const curve = { show: 'dual.balance', mark: 'line', duration: ['hour', 'day'], color: 'scenario', at: { ...at, scenario: ['base', 'carbon_cap'] } }
  const ends = (await rowsOf(request, curve)).map((row) => row.duration as number)
  const box = (await page.locator('main figure svg path[stroke-width="2"]').first().boundingBox())!
  const tip = page.getByRole('status', { name: /^for / })
  const seen = new Set<number>()
  for (const under of [-200, 60, 600, 1050, 1150, 1300, 1400, 1600, 5000, 8700, 8785]) {
    await page.mouse.move(box.x + (box.width * under) / 8760, box.y + box.height / 2)
    await expect(tip).toBeVisible()
    await page.waitForTimeout(100)
    const said = (await tip.getAttribute('aria-label') ?? (await tip.innerText())).replaceAll(',', '')
    const hours = Number(/^for (\d+) h at least/.exec(said)![1])
    seen.add(hours)
    expect(hours, `the next step after ${under} h, of either curve`).toBe(Math.min(...ends.filter((end) => end >= Math.min(under, 8760))))
    const listed = [...said.matchAll(/: ([\d.]+)/g)].map((one) => Number(one[1]))
    expect(listed, 'as the curves are above each other').toEqual(listed.toSorted((a, b) => b - a))
    for (const scenario of ['base', 'carbon_cap']) {
      const price = Number(new RegExp(`${scenario}:?\\s+([\\d.]+)`).exec(said)![1])
      expect(lasts(scenario, (one) => one >= price - 0.005), `${scenario} is at least ${price} for ${hours} h`).toBeGreaterThanOrEqual(hours)
      expect(lasts(scenario, (one) => one > price + 0.005), `and no more than that for so long`).toBeLessThan(hours)
    }
  }
  expect(seen.size, 'the pointer was at more than one step').toBeGreaterThan(2)
  expect(Math.max(...seen), 'and one was right of the curves').toBe(8760)
})

test('a curve starts at no time at all, on the axis, and ends with the year', async ({ page }) => {
  await page.goto(PRICE)
  await page.getByRole('button', { name: 'Duration curve', exact: true }).click()
  const line = page.locator('main figure svg path[stroke-width="2"]').first()
  await expect(line, 'level, then down: never a slope between two hours').toHaveAttribute('d', /^M[\d.]+,[\d.]+(V[\d.]+H[\d.]+)+$/)
  const d = (await line.getAttribute('d'))!
  const [from, to] = [Number(/^M([\d.]+)/.exec(d)![1]), Number(/H([\d.]+)$/.exec(d)![1])]
  const zero = page.locator('main figure svg text').filter({ hasText: /^0$/ })
  expect(await zero.count(), 'of both axes').toBe(2)
  const plot = (await page.locator('main figure svg').first().boundingBox())!.width
  expect(to - from, 'it runs over all of the plot').toBeGreaterThan(plot * 0.85)
})

test('a dimension is taken out of what is sorted, and put back', async ({ page }) => {
  await page.goto(`${PRICE}&mark=duration&x=hour&sorted=day&color=scenario&at.year=2045`)
  await put(page, 'Sorted over', 'day', 'A panel each')
  await expect(page.locator('main figure')).toHaveCount(3)
  await expect(page).toHaveURL(/facet=day/)
  await put(page, 'Panels', 'day', 'Sorted')
  await expect(page.locator('main figure')).toHaveCount(1)
  await expect(page).toHaveURL(/sorted=day/)
})

test('a drag over a curve does nothing, because its hours are not beside each other', async ({ page }) => {
  await page.goto(`${PRICE}&mark=duration&x=hour&sorted=day&color=scenario&at.year=2045`)
  await expect(page.locator('main figure')).toHaveCount(1)
  await expect(page.locator('main .zoom')).toHaveCount(0)
})

test('a curve goes to a board, comes back to the explorer, and its numbers are three columns', async ({ page, request }) => {
  const tile = { title: 'Sorted price', show: 'dual.balance', mark: 'line', duration: ['hour', 'day'], color: 'scenario', at: { year: 2045 } }
  const body = { digest: null, title: 'Sorted', filters: { scenario: 'many' }, tiles: [{ tile }] }
  expect((await request.put('/api/dashboards/sorted', { data: body })).ok()).toBe(true)
  const [{ duration, x }] = (await (await request.get('/api/dashboards/sorted')).json()).tiles
  expect([duration, x]).toEqual([['hour', 'day'], null])
  await page.goto('/#/boards/sorted?case=base&case=carbon_cap')
  const region = page.getByRole('region', { name: 'Sorted price', exact: true })
  await expect(region.locator('figure svg path[stroke-width="2"]')).toHaveCount(2)
  await region.getByRole('button', { name: 'Table', exact: true }).click()
  await expect(region.locator('thead th')).toHaveText(['scenario', 'duration', 'value'])
  await region.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page).toHaveURL(/mark=duration&x=hour&color=scenario&sorted=day/)
  await expect(page.getByRole('button', { name: 'Duration curve', exact: true })).toHaveAttribute('aria-pressed', 'true')
})

test.describe('of a year', () => {
  test.use({ baseURL: 'http://localhost:8766' })
  test('8,760 hours of every scenario are one curve each, that is there at once', async ({ page, request }) => {
    await page.goto('/#/boards/year')
    const region = page.getByRole('region', { name: 'Price, from the highest hour', exact: true })
    await region.scrollIntoViewIfNeeded()
    await expect(region.locator('figure svg path[stroke-width="2"]').first()).toBeVisible()
    const { rows, lasting } = await (await request.post('/api/tile', { data: { tile: { title: 't', show: 'load', mark: 'line', duration: ['snapshot'], over: { bus: 'sum' }, at: { scenario: 'base' } } } })).json()
    expect([rows.at(-1).duration, lasting]).toEqual([8760, 'h'])
    expect(rows.length, 'as many points as a chart has pixels for').toBeLessThan(802)
  })
})
