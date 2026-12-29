import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

/** A board is shaped with the pointer or the keyboard, and what it has become is in its file. */
test.use({ viewport: { width: 1280, height: 1100 } })
test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => expect.soft(error.message, 'an uncaught error on the page').toBe(''))
})

const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const grip = (page: Page, name: string) => page.getByRole('button', { name: `Move ${name}`, exact: true })
const unsaved = (page: Page) => page.getByText('Your changes are not in')
const names = (page: Page) => page.locator('.tile').evaluateAll((all) => all.map((one) => one.getAttribute('aria-label')))
const save = async (page: Page) => {
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(unsaved(page)).toHaveCount(0)
}
const more = async (page: Page, name: string, what: string) => {
  await region(page, name).hover()
  await page.getByRole('button', { name: `More for ${name}`, exact: true }).click()
  await page.locator('.pop').getByRole('button', { name: what }).click()
}
/** Where a tile is, in whole pixels. */
const box = async (page: Page, name: string) => {
  const { x, y, width, height } = (await region(page, name).first().boundingBox())!
  return [x, y, width, height].map(Math.round)
}
async function drag(page: Page, [x, y]: [number, number], [across, down]: [number, number]) {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + across / 2, y + down / 2, { steps: 4 })
  await page.mouse.move(x + across, y + down, { steps: 4 })
  await page.mouse.up()
}

const LINE = { show: 'emissions', mark: 'line', x: 'year', color: 'scenario' }
/** A board of its own for one test, of two charts beside each other and one under them. */
async function board(page: Page, request: APIRequestContext, name: string, tiles: object[] = ['One', 'Two', 'Three'].map((title) => ({ ...LINE, title }))) {
  const body = { digest: null, title: name, filters: { scenario: 'many' }, tiles: tiles.map((tile) => ({ tile })) }
  expect((await request.put(`/api/dashboards/${name}`, { data: body })).ok()).toBe(true)
  await page.goto(`/#/boards/${name}?case=base&case=carbon_cap`)
  await expect(page.locator('.tile').first()).toBeVisible()
  await page.waitForLoadState('networkidle')
}
const filed = async (request: APIRequestContext, name: string) => {
  const { tiles } = (await (await request.get(`/api/dashboards/${name}`)).json()) as { tiles: { title: string; text: string | null; place: object }[] }
  return tiles
}

test('a menu opens under its button, whatever it is in', async ({ page, request }) => {
  await board(page, request, 'menu')
  await region(page, 'Three').hover()
  const button = page.getByRole('button', { name: 'More for Three', exact: true })
  await button.click()
  const [at, pop] = [(await button.boundingBox())!, (await page.locator('.pop').boundingBox())!]
  expect(pop.y - (at.y + at.height), 'right below it').toBeCloseTo(5, 0)
  expect(pop.x).toBeLessThanOrEqual(at.x)
  expect(pop.x + pop.width).toBeGreaterThanOrEqual(at.x + at.width)
})

test('a tile is dragged by its head, and the file has it where it was dropped', async ({ page, request }) => {
  await board(page, request, 'dragged')
  const [one, two, three] = [await box(page, 'One'), await box(page, 'Two'), await box(page, 'Three')]
  expect(one[1], 'the first two are beside each other').toBe(two[1])
  await drag(page, [three[0]! + 200, three[1]! + 24], [0, one[1]! - three[1]!])
  await expect.poll(() => box(page, 'Three')).toEqual(one)
  expect(await names(page), 'it alone is another place in the file').toEqual(['Three', 'One', 'Two'])
  await save(page)
  expect((await filed(request, 'dragged')).map(({ title }) => title)).toEqual(['Three', 'One', 'Two'])
  await page.reload()
  await expect.poll(() => box(page, 'Three')).toEqual(one)
  expect([await box(page, 'Two'), await box(page, 'One')], 'and the others are where they were pushed').toEqual([two, three])
})

test('a title is typed into, and does not drag its tile', async ({ page, request }) => {
  await board(page, request, 'typed')
  const before = await box(page, 'One')
  await drag(page, [before[0]! + 30, before[1]! + 24], [300, 300])
  await page.mouse.click(before[0]! + 200, before[1]! + 24)
  await grip(page, 'One').press('Alt+ArrowDown')
  expect(await box(page, 'One')).toEqual(before)
  await expect(unsaved(page)).toHaveCount(0)
})

test('a tile is resized by its corner, its chart with it, until it is told to fit its content again', async ({ page, request }) => {
  await board(page, request, 'resized')
  const [x, y, width, height] = await box(page, 'Three')
  const chart = async () => (await region(page, 'Three').locator('figure svg').first().boundingBox())!
  const before = await chart()
  await region(page, 'Three').hover()
  await drag(page, [x! + width! - 8, y! + height! - 8], [160, 100])
  await expect.poll(() => box(page, 'Three')).toEqual([x, y, 651, height! + 100])
  const after = await chart()
  expect([after.width > before.width + 100, Math.round(after.height - before.height)], 'the chart takes all of it').toEqual([true, 100])
  await save(page)
  expect((await filed(request, 'resized'))[2]!.place).toEqual({ left: null, width: 8, height: 23 })
  await more(page, 'Three', 'As high as its content')
  await expect.poll(async () => (await box(page, 'Three'))[3]).toBe(height)
  await save(page)
  expect((await filed(request, 'resized'))[2]!.place).toEqual({ left: null, width: 8, height: null })
})

test('a text that is made narrower gets higher by itself', async ({ page, request }) => {
  await board(page, request, 'narrower', [{ text: 'It binds in 2045 alone. '.repeat(12) }, { ...LINE, title: 'One' }])
  const text = page.locator('.tile').first()
  const [x, y, width, height] = Object.values((await text.boundingBox())!) as [number, number, number, number]
  await text.hover()
  await drag(page, [x + width - 17, y + height - 8], [-500, 0])
  await expect.poll(async () => (await text.boundingBox())!.height).toBeGreaterThan(height + 15)
  await save(page)
  expect((await filed(request, 'narrower'))[0]!.place).toEqual({ left: null, width: 6, height: null })
})

test('the numbers of a chart are looked at in the room it has', async ({ page, request }) => {
  await board(page, request, 'room', [{ ...LINE, title: 'One' }, { ...LINE, title: 'Low', place: { height: 4 } }, { title: 'Hours', show: 'p', mark: 'area', x: 'hour', color: 'generator', facet: 'scenario', at: { year: 2045, day: 'winter' } }])
  const before = await box(page, 'Hours')
  await region(page, 'Hours').hover()
  await region(page, 'Hours').getByRole('button', { name: 'Table' }).click()
  await expect(region(page, 'Hours').getByRole('table')).toHaveCount(2)
  expect(await box(page, 'Hours')).toEqual(before)
  expect((await region(page, 'Low').locator('figure svg').first().boundingBox())!.height, 'a chart is not drawn flatter than it can be read').toBe(110)
})

test('the keyboard moves and resizes a tile, says where it is, and stays on it', async ({ page, request }) => {
  await board(page, request, 'keys')
  const said = page.getByRole('status')
  await grip(page, 'Three').press('ArrowUp')
  await expect(said.filter({ hasText: 'columns' })).toHaveText('columns 1 to 6, rows 1 to 18')
  await expect(grip(page, 'Three'), 'although the tile is another place in the page').toBeFocused()
  expect((await names(page))[0]).toBe('Three')
  await page.keyboard.press('ArrowDown')
  await expect(said.filter({ hasText: 'columns' })).toHaveText('columns 1 to 6, rows 19 to 36')
  await expect(grip(page, 'Three')).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('ArrowLeft')
  await expect(said.filter({ hasText: 'further' })).toHaveText('It cannot go further there.')
  await page.keyboard.press('Shift+ArrowLeft')
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('ArrowRight')
  await expect(said.filter({ hasText: 'columns' })).toHaveText('columns 2 to 6, rows 1 to 19')
  await save(page)
  expect((await filed(request, 'keys'))[0]).toMatchObject({ title: 'Three', place: { left: 1, width: 5, height: 19 } })
})

test('a tile that the keyboard moves stays on screen', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 560 })
  await board(page, request, 'follows', ['One', 'Two', 'Three', 'Four', 'Five'].map((title) => ({ ...LINE, title, place: { left: 0 } })))
  await grip(page, 'One').focus()
  for (const _ of 'abcd') await page.keyboard.press('ArrowDown')
  await expect.poll(async () => (await names(page)).at(-1)).toBe('One')
  await expect(region(page, 'One'), 'all of it').toBeInViewport({ ratio: 1 })
  await expect(grip(page, 'One')).toBeFocused()
})

test('every step is taken back and done again, down to what the file says', async ({ page, request }) => {
  await board(page, request, 'steps')
  await expect(page.getByRole('button', { name: 'Undo' }), 'there is nothing to take back').toHaveCount(0)
  await page.getByLabel('Title of One').press('End')
  await page.keyboard.type(', two, three')
  await grip(page, 'Three').press('ArrowUp')
  await more(page, 'Two', 'Remove')
  expect(await names(page)).toEqual(['Three', 'One, two, three'])
  await page.keyboard.press('Control+z')
  await expect.poll(() => names(page)).toEqual(['Three', 'One, two, three', 'Two'])
  await page.keyboard.press('Control+z')
  await expect.poll(() => names(page)).toEqual(['One, two, three', 'Two', 'Three'])
  await page.keyboard.press('Control+z')
  await expect.poll(() => names(page), 'the letters of a title are one step').toEqual(['One', 'Two', 'Three'])
  await expect(unsaved(page), 'it is what the file says').toHaveCount(0)
  const asks = () => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))
  expect(await asks(), 'nothing is lost when the page is closed').toBe(false)
  await page.keyboard.press('Control+Shift+z')
  await expect.poll(() => names(page)).toEqual(['One, two, three', 'Two', 'Three'])
  expect(await asks()).toBe(true)
  await page.getByRole('button', { name: 'Redo' }).click()
  await page.getByRole('button', { name: 'Redo' }).click()
  await expect.poll(() => names(page)).toEqual(['Three', 'One, two, three'])
  await expect(page.getByRole('button', { name: 'Redo' })).toBeDisabled()
  await page.getByRole('button', { name: 'Undo' }).click()
  await page.getByLabel('Title of Two').press('End')
  await page.keyboard.type('nd')
  await expect(page.getByRole('button', { name: 'Redo' }), 'another way is taken').toBeDisabled()
  await save(page)
  await expect(page.getByRole('button', { name: 'Undo' }), 'a saved board starts anew').toHaveCount(0)
})

test('in a field, taking back is of the letters', async ({ page, request }) => {
  await board(page, request, 'letters')
  await more(page, 'Three', 'Remove')
  await page.getByLabel('Title of One').press('End')
  await page.keyboard.type('s')
  await page.keyboard.press('Control+z')
  await expect.poll(() => names(page)).toEqual(['One', 'Two'])
  await page.keyboard.press('Control+z')
  expect(await names(page), 'and of nothing beyond them').toEqual(['One', 'Two'])
})

test('a text is written in Markdown, and runs nothing', async ({ page, request }) => {
  await board(page, request, 'words')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('button', { name: 'Text', exact: true }).click()
  const typed = '# Why\nThe cap **binds** at $`x^2`$, see [the review](#/review), [a page](https://example.com/a) and [not this](javascript:window.hit=1).\n\n<img src=x onerror="window.hit=1"> ![a](x) [q](https://example.com/"onmouseover="window.hit=1)'
  await expect(page.getByLabel('Text, in Markdown'), 'it can be typed at once').toBeFocused()
  await page.keyboard.insertText(typed)
  await page.keyboard.press('Escape')
  const text = region(page, 'Why')
  await expect(text.getByRole('heading', { level: 2 })).toHaveText('Why')
  await expect(text.locator('.katex')).toHaveCount(1)
  await expect(text.getByRole('link')).toHaveText(['the review', 'a page', 'q'])
  await expect(text.getByRole('link', { name: 'a page' })).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(text).toContainText('and not this.')
  await expect(text).toContainText('<img src=x onerror="window.hit=1"> a')
  await expect(text.locator('img, [onmouseover]')).toHaveCount(0)
  expect(await page.evaluate(() => 'hit' in window), 'what is written is no code').toBe(false)
  await save(page)
  expect((await filed(request, 'words'))[3]).toMatchObject({ title: '', text: typed })
  await text.hover()
  await text.getByRole('button', { name: 'Edit' }).click()
  await page.getByLabel('Text, in Markdown').fill('Shorter')
  await page.getByLabel('Title of the board').click()
  await expect(region(page, 'Shorter')).toHaveText('⠿Edit⋯Shorter')
})

test('a text with nothing in it is not kept', async ({ page, request }) => {
  await board(page, request, 'nothing')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('button', { name: 'Text', exact: true }).click()
  await expect(page.locator('.tile')).toHaveCount(4)
  await expect(unsaved(page)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.tile')).toHaveCount(3)
  await expect(unsaved(page), 'there was no change').toHaveCount(0)
})

test('a summary is added, a tile is doubled and described, and all of it is saved', async ({ page, request }) => {
  await board(page, request, 'added')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByRole('button', { name: 'Key figures' }).click()
  await expect(region(page, 'Key figures').first().getByRole('rowheader')).toHaveCount(2)
  await more(page, 'One', 'Duplicate')
  await expect(region(page, 'One (copy)').locator('figure svg').first(), 'it is drawn before it is saved').toBeVisible()
  await more(page, 'One (copy)', 'Describe')
  await page.keyboard.type('Beside the other')
  await page.getByLabel('Description of the board').fill('Two of the same')
  await save(page)
  await page.reload()
  await expect(page.getByLabel('Description of One (copy)')).toHaveValue('Beside the other')
  await expect(page.getByLabel('Description of the board')).toHaveValue('Two of the same')
  expect(await names(page)).toEqual(['One', 'One (copy)', 'Two', 'Three', 'Key figures'])
  await expect(region(page, 'One (copy)').locator('figure svg').first()).toBeVisible()
})

test('a chart that is changed in the explorer stays where it is, and what is not saved yet stays too', async ({ page, request }) => {
  await board(page, request, 'updated', [{ ...LINE, title: 'One', place: { left: 3, width: 7, height: 21 } }, { ...LINE, title: 'Two' }])
  await page.getByLabel('Title of Two').fill('Second')
  await page.getByLabel('Title of One').fill('First')
  await region(page, 'First').hover()
  await region(page, 'First').getByRole('button', { name: 'Open' }).click()
  await page.getByRole('button', { name: 'Bars', exact: true }).click()
  await page.getByRole('button', { name: 'Update “One”' }).click()
  await expect(page).toHaveURL(/boards\/updated/)
  expect((await filed(request, 'updated'))[0]).toMatchObject({ mark: 'grouped', place: { left: 3, width: 7, height: 21 } })
  await expect.poll(() => names(page)).toEqual(['First', 'Second'])
  await page.keyboard.press('Control+z')
  await expect.poll(() => names(page)).toEqual(['One', 'Second'])
  await page.keyboard.press('Control+z')
  await expect.poll(() => names(page)).toEqual(['One', 'Two'])
  await expect(region(page, 'One').locator('.legend .dot').first(), 'the step back is of the title, not of the bars').not.toHaveClass(/line/)
  await expect(unsaved(page)).toHaveCount(0)
})

for (const width of [1280, 1000, 390])
  for (const [port, name] of [[8765, 'overview'], [8765, 'dispatch'], [8765, 'pathway'], [8766, 'overview'], [8766, 'year']] as const)
    test(`every tile of ${name} on ${port} is as high as its content at ${width} pixels`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 })
      await page.goto(`http://localhost:${port}/#/boards/${name}`)
      await expect(page.locator('.tile').first()).toBeVisible()
      await expect(page.getByText('Comparing every number')).toHaveCount(0, { timeout: 30_000 })
      await page.waitForLoadState('networkidle')
      const cut = () => page.locator('.tile .body').evaluateAll((all) => all.filter((one) => one.scrollHeight > one.clientHeight + 1).map((one) => one.parentElement!.getAttribute('aria-label')))
      await expect.poll(cut, 'no tile scrolls').toEqual([])
      const spare = await page.locator('.tile').evaluateAll((all) =>
        all.map((one) => [one.getAttribute('aria-label'), one.getBoundingClientRect().bottom - Math.max(...[...one.querySelectorAll('.inside > *')].map((part) => part.getBoundingClientRect().bottom))] as const),
      )
      expect(spare.filter(([, below]) => below > 42), 'and none is higher than it has to be').toEqual([])
    })

test('a phone has the tiles under each other in the order of the file, and nothing to drag', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await board(page, request, 'phone', [{ ...LINE, title: 'One', place: { left: 6 } }, { ...LINE, title: 'Two', place: { left: 0 } }, { ...LINE, title: 'Three', facet: 'scenario', color: null }])
  const all = [await box(page, 'One'), await box(page, 'Two'), await box(page, 'Three')]
  expect(all.map(([x, , width]) => [x, width]), 'each as wide as the page').toEqual([[16, 358], [16, 358], [16, 358]])
  expect(all.map(([, y]) => y).toSorted((a, b) => a! - b!)).toEqual(all.map(([, y]) => y))
  await expect(page.locator('.grip')).toHaveCount(0)
  const panels = await region(page, 'Three').locator('figure').evaluateAll((some) => some.map((one) => one.getBoundingClientRect().x))
  expect(new Set(panels).size, 'the panels too are under each other').toBe(1)
})
