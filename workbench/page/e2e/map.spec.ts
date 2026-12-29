import { expect, test, type Locator, type Page } from '@playwright/test'

/** What has a place is drawn there: a circle as large as its number, a pie of its parts, or a shade for a price. */
test.use({ baseURL: 'http://localhost:8766' })
test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => expect.soft(error.message, 'an uncaught error on the page').toBe(''))
})

type Row = Record<string, string | number>
interface Answer {
  rows: Row[]
  places: Record<string, [number, number]>
  labels: Record<string, string[]>
}
const well = (page: Page, name: string) => page.getByRole('group', { name, exact: true })
const map = (page: Page) => page.locator('main figure.map')
const spots = (figure: Locator) => figure.locator('g.spot')
const middles = (figure: Locator) =>
  spots(figure).evaluateAll((all) => all.map((one) => one.getBoundingClientRect()).map(({ x, y, width, height }) => ({ x: x + width / 2, y: y + height / 2, across: width })))

/** The tile that the page asks for, with the answer changed by *change*. */
async function answered(page: Page, change: (answer: Answer) => void) {
  await page.route('**/api/tile', async (route) => {
    const response = await route.fetch()
    const answer = await response.json()
    if (answer.places) change(answer)
    await route.fulfill({ response, json: answer })
  })
}
const OUTPUT = '/#/explore?show=p&mark=map&x=bus&over.snapshot=sum&over.tech=sum&case=base'
const PIES = '/#/explore?show=p&mark=map&x=bus&color=tech&over.snapshot=sum&case=base'

test('a click puts a year of output on the map: a pie a region, as large as its number, and nobody else is asked', async ({ page }) => {
  const outside: string[] = []
  page.on('request', (request) => /^(data|blob):|^http:\/\/localhost:8766\//.test(request.url()) || outside.push(request.url()))
  await page.goto('/#/explore?show=p&case=base&case=dear_gas')
  const asked = page.waitForResponse((response) => response.url().endsWith('/api/tile') && response.request().postData()!.includes('"map"'))
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  const { rows }: Answer = await (await asked).json()
  await expect(well(page, 'Places')).toContainText('bus')
  await expect(well(page, 'Slices')).toContainText('tech')
  await expect(well(page, 'Put together'), 'the whole year, and not one hour of it').toContainText('snapshot')
  await expect(page.locator('main')).toContainText('Added up over snapshot (8760, counted by hours). So MW become MWh.')
  await expect(map(page), 'a panel each scenario').toHaveCount(2)
  const first = map(page).first()
  await expect(spots(first)).toHaveCount(10)

  const total = (bus: string) => rows.filter((row) => row.scenario === 'base' && row.bus === bus).reduce((sum, row) => sum + (row.value as number), 0)
  const regions = [...new Set(rows.map((row) => row.bus as string))].sort((a, b) => total(b) - total(a))
  await expect(first.locator('svg text'), 'each has its name beside it, the largest first').toHaveText(regions)
  const found: Record<string, { x: number; y: number; across: number }> = {}
  for (const one of await middles(first)) {
    await page.mouse.move(one.x, one.y)
    await expect(page.getByRole('status')).toContainText('together')
    await page.waitForTimeout(150)
    const said = (await page.getByRole('status').getAttribute('aria-label'))!
    const [, bus, together] = /^(\w+).*together\D+([\d,]+)/s.exec(said)!
    expect(Number(together!.replaceAll(',', '')), `what ${bus} says`).toBeCloseTo(total(bus!), 0)
    found[bus!] = one
  }
  const { Oker, Alster, Eider, Isar, Lahn, Dahme } = found
  expect((Alster!.across - 1) ** 2 / (Oker!.across - 1) ** 2, 'the area is the number').toBeCloseTo(total('Alster') / total('Oker'), 1)
  expect(Eider!.y, 'north is up').toBeLessThan(Isar!.y)
  expect(Lahn!.x, 'and west on the left').toBeLessThan(Dahme!.x)
  const circles = Object.entries(found).map(([bus, { x, y, across }]) => ({ of: bus, left: x - across / 2, right: x + across / 2, top: y - across / 2, bottom: y + across / 2 }))
  const names = await first.locator('svg text').evaluateAll((all) => all.map((one) => ({ of: one.textContent, box: one.getBoundingClientRect() })).map(({ of, box: { left, right, top, bottom } }) => ({ of, left, right, top, bottom })))
  const over = (a: (typeof names)[0], b: (typeof names)[0]) => a.left + 2 < b.right && b.left + 2 < a.right && a.top + 2 < b.bottom && b.top + 2 < a.bottom
  const covered = names.flatMap((name, at) => [...circles, ...names.slice(at + 1)].filter((one) => over(name, one)).map((one) => `${name.of} over ${one.of}`))
  expect(covered, 'no name lies on a circle or on another name').toEqual([])
  expect(outside, 'the borders come with the page').toEqual([])
})

test('a price has a shade and no size, between the lowest and the highest there are', async ({ page }) => {
  await page.goto('/#/explore?show=dual.balance&case=base&case=dear_gas')
  await page.getByRole('button', { name: 'Map', exact: true }).click()
  await expect(well(page, 'Panels'), 'cases are no parts of a whole').toContainText('scenario')
  await expect(page.locator('main')).toContainText('The average over snapshot (8760, counted by hours).')
  await expect(page.locator('main .scale')).toHaveText(/^4\d\.\d\d6\d\.\d\d EUR\/MWh$/)
  await expect(spots(map(page).first())).toHaveCount(10)
  const across = (await middles(map(page).first())).map((one) => Math.round(one.across))
  expect(new Set(across).size, 'all of one size').toBe(1)
  const shades = await map(page).evaluateAll((all) => all.map((figure) => getComputedStyle(figure.querySelector('g.spot circle')!).fill))
  expect(shades[0]).not.toBe(shades[1])
})

test('a number below zero has a colour of its own, and a zero is a dot', async ({ page }) => {
  await answered(page, ({ rows }) => rows.forEach((row) => (row.value = row.bus === 'Isar' ? -400 : row.bus === 'Oker' ? 0 : 100)))
  await page.goto(OUTPUT)
  await expect(page.locator('main .sizes')).toHaveText(/^20 MWh200 MWhabove zerobelow zero$/)
  await expect(spots(map(page))).toHaveCount(10)
  const across = (await middles(map(page))).map((one) => one.across)
  expect((across[1]! - 1.5) / (across[0]! - 1.5), 'a quarter of the number is half as wide').toBeCloseTo(0.5, 1)
  expect(across.at(-1), 'a zero is still there').toBeLessThan(10)
  expect(across.at(-1), 'and large enough to be seen').toBeGreaterThan(5)
  const fills = await spots(map(page)).locator('circle').evaluateAll((all) => all.map((one) => getComputedStyle(one).fill))
  expect([fills[0] === fills[1], fills[1] === fills[2]], 'one below zero, and the others above').toEqual([false, true])
  await expect(page.getByText('below zero, which no part'), 'a circle can be below zero').toHaveCount(0)
})

test('a pie leaves out what is below zero, and says so', async ({ page }) => {
  await answered(page, ({ rows }) => rows.forEach((row) => (row.value = row.tech === 'gas' ? -50 : 100)))
  await page.goto(PIES)
  await expect(page.getByText('10 numbers are below zero, which no part of a pie can be. The table has them.')).toBeVisible()
  await expect(spots(map(page)).first().locator('path')).toHaveCount(3)
  const [largest] = await middles(map(page))
  await page.mouse.move(largest!.x, largest!.y)
  await expect(page.getByRole('status')).toContainText('300 MWh')
})

test('a label without a place is named, and is in the table', async ({ page }) => {
  await answered(page, ({ places }) => (delete places.Isar, delete places.Oker))
  await page.goto(OUTPUT)
  await expect(page.getByText('Isar and Oker have no place in places/bus.sql, and are in the table alone.')).toBeVisible()
  await expect(spots(map(page))).toHaveCount(8)
  await page.getByRole('button', { name: 'Table', exact: true }).first().click()
  await expect(page.locator('main table').first()).toContainText('Isar')
})

test('where no label has a place, there is no map to look at', async ({ page }) => {
  await answered(page, (answer) => (answer.places = { Ems: [7, 53] }))
  await page.goto(OUTPUT)
  await expect(page.getByText('No bus of this selection has a place in places/bus.sql. The table has the numbers.')).toBeVisible()
  await expect(map(page)).toHaveCount(0)
})

test('a filter leaves the map where it is', async ({ page }) => {
  await page.goto(OUTPUT)
  await expect(spots(map(page))).toHaveCount(10)
  const relative = async () => {
    const box = (await map(page).locator('svg').first().boundingBox())!
    return (await middles(map(page))).map((one) => ({ x: one.x - box.x, y: one.y - box.y }))
  }
  const before = await relative()
  await page.goto(`${OUTPUT}&keep.bus=Isar`)
  await expect(spots(map(page))).toHaveCount(1)
  const [isar] = await relative()
  expect(before.some((one) => Math.hypot(one.x - isar!.x, one.y - isar!.y) < 0.5), 'the region is where it was').toBe(true)
})

test.describe('places anywhere', () => {
  const PLACES: Record<string, Record<string, [number, number]>> = {
    'a single one': { Isar: [11.8, 48.4] },
    'both sides of the date line': { Isar: [179, -17], Oker: [-179, -18] },
    'all over the world': { Isar: [11.8, 48.4], Oker: [151, -34], Lahn: [-58, -34], Havel: [-122, 37] },
    'on opposite sides of the globe': { Isar: [0, 0], Oker: [180, 0] },
    'at both poles': { Isar: [0, 90], Oker: [0, -90] },
  }
  for (const [name, places] of Object.entries(PLACES))
    test(name, async ({ page }) => {
      await answered(page, (answer) => (answer.places = places))
      await page.goto(OUTPUT)
      await expect(spots(map(page))).toHaveCount(Object.keys(places).length)
      const box = (await map(page).locator('svg').first().boundingBox())!
      const at = await middles(map(page))
      for (const { x, y } of at) {
        expect(x > box.x && x < box.x + box.width, 'inside from side to side').toBe(true)
        expect(y > box.y && y < box.y + box.height, 'and from top to bottom').toBe(true)
      }
      const largest = await map(page).locator('svg text').first().textContent()
      const [isar, oker] = largest === 'Isar' ? at : at.toReversed()
      if (name.startsWith('both sides')) expect(isar!.x, 'Fiji is east of 179 and west of -179').toBeLessThan(oker!.x)
    })
})

test('a map is on a board, has its numbers as a table, and opens in the explorer', async ({ page }) => {
  await page.goto('/#/boards/year?case=base&case=dear_gas')
  const region = page.getByRole('region', { name: 'Where the energy comes from', exact: true })
  await region.scrollIntoViewIfNeeded()
  await expect(region.locator('figure.map')).toHaveCount(2)
  await expect(spots(region.locator('figure.map').first())).toHaveCount(10)
  await region.getByRole('button', { name: 'Table', exact: true }).click()
  await expect(region.locator('table').first()).toContainText('Alster')
  await region.getByRole('button', { name: 'Open', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Map', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(well(page, 'Slices')).toContainText('tech')
  await expect(map(page)).toHaveCount(2)
})

test('the land fits a window that gets smaller', async ({ page }) => {
  await page.goto(OUTPUT)
  const land = map(page).locator('svg path').first()
  await expect(land).toBeVisible()
  const wide = (await land.boundingBox())!.width
  await page.setViewportSize({ width: 500, height: 800 })
  await expect.poll(async () => (await land.boundingBox())!.width, { message: 'the land is drawn again' }).toBeLessThan(wide - 100)
  const box = (await map(page).locator('svg').first().boundingBox())!
  for (const { x } of await middles(map(page))) expect(x < box.x + box.width, 'and every place is still on the map').toBe(true)
})

test('the keyboard goes from place to place, the largest first', async ({ page }) => {
  await page.goto(OUTPUT)
  await expect(spots(map(page))).toHaveCount(10)
  await map(page).locator('[tabindex="0"]').first().focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.getByRole('status')).toContainText('MWh')
})

test('a query is drawn on the map by the name of its column', async ({ page }) => {
  await page.goto('/#/sql')
  await page.getByRole('textbox').first().fill('select bus, sum(value) as mw from p join scenarios using (run) where scenario = \'base\' group by bus')
  await page.getByRole('button', { name: 'Run' }).click()
  await page.getByLabel('draw as').selectOption('map')
  await page.getByLabel('x', { exact: true }).selectOption('bus')
  await page.getByLabel('y', { exact: true }).selectOption('mw')
  await expect(spots(map(page))).toHaveCount(10)
  await page.getByLabel('x', { exact: true }).selectOption('mw')
  await expect(page.getByText('places/mw.sql does not exist, so nothing says where each mw is')).toBeVisible()
  await expect(page.getByLabel('draw as'), 'the way back is still there').toBeVisible()
})
