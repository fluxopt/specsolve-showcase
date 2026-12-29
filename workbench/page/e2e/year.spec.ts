import { expect, test, type Page } from '@playwright/test'

/** A model of real size: 8,760 hours in ten regions. */
test.use({ baseURL: 'http://localhost:8766' })

test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => expect.soft(error.message, 'an uncaught error on the page').toBe(''))
})

const part = (page: Page) => page.getByRole('group', { name: 'Part of snapshot' })
const steps = (page: Page) => page.getByLabel('Steps of snapshot')
const drawn = (page: Page) => page.getByLabel('What is drawn of each step of snapshot')
const chosen = (page: Page) => steps(page).locator('option:checked')
/** Drag over the first chart, from one share of its width to another. */
async function drag(page: Page, from: number, to: number) {
  const box = (await page.locator('.zoom').first().boundingBox())!
  await page.mouse.move(box.x + box.width * from, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * to, box.y + box.height / 2, { steps: 4 })
  await page.mouse.up()
}

test('a year opens as a chart of its days, and says so', async ({ page }) => {
  await page.goto('/#/explore')
  await expect(page.locator('main figure')).toHaveCount(2)
  await expect(chosen(page)).toHaveText('Each day, as it fits')
  await expect(page.locator('main')).toContainText('Added up over bus (10), then the average over each day, counted by hours.')
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('a drag looks closer in finer steps, Back undoes it, and a button shows all again', async ({ page }) => {
  await page.goto('/#/explore?show=load&case=base')
  await expect(chosen(page)).toHaveText('Each day, as it fits')
  await drag(page, 0.45, 0.5)
  await expect(chosen(page), 'three weeks have room for every hour').toHaveText('All, as it fits')
  await expect(page).toHaveURL(/range.snapshot=2030-0\d-\d\d&range.snapshot=2030-0\d-\d\d&/)
  await expect(page.locator('main')).toContainText(/At snapshot 2030-0\d-\d\d to 2030-0\d-\d\d\./)
  await page.goBack()
  await expect(chosen(page)).toHaveText('Each day, as it fits')
  await page.goForward()
  await part(page).getByRole('button', { name: 'Show all of it' }).click()
  await expect(page).not.toHaveURL(/range/)
})

test('a range is typed too, and cuts the next quantity alike', async ({ page }) => {
  await page.goto('/#/explore?show=load&case=base')
  await page.getByLabel('snapshot, from').fill('2030-06-01')
  await expect(page).toHaveURL(/range.snapshot=2030-06-01&range.snapshot=2030-12-31/)
  await page.getByLabel('snapshot, to').fill('2030-06-02')
  await expect(page.locator('main')).toContainText('At snapshot 2030-06-01 to 2030-06-02.')
  await page.getByRole('region', { name: 'Decisions' }).getByRole('link', { name: /^shed/ }).click()
  await expect(page.getByRole('heading', { name: 'shed', level: 1 })).toBeVisible()
  await expect(page.locator('main')).toContainText('At snapshot 2030-06-01 to 2030-06-02.')
})

test('power added up over time is energy, and an average is still power', async ({ page }) => {
  await page.goto('/#/explore?show=p&case=base')
  const unit = page.locator('main figure svg text').filter({ hasText: /^MWh?$/ })
  await expect(unit).toHaveText('MW')
  await steps(page).selectOption('month')
  await drawn(page).selectOption('sum')
  await expect(unit).toHaveText('MWh')
  await expect(page.locator('main')).toContainText('So MW become MWh.')
  await drawn(page).selectOption('max')
  await expect(unit).toHaveText('MW')
  await expect(page.getByRole('button', { name: 'Area', exact: true }), 'peaks are at other times, so they do not stack').toHaveCount(0)
})

test('the menu says what is usual and why, and the page what makes a sum doubtful', async ({ page }) => {
  await page.goto('/#/explore?show=level&case=base')
  await steps(page).selectOption('week')
  await drawn(page).selectOption('sum')
  await expect(page.locator('.mind').first()).toHaveText('level is a stock along snapshot, so its average over snapshot is usually what is meant, and not a sum.')
  await page.locator('.chip').filter({ hasText: 'snapshot' }).click()
  await expect(page.getByRole('button', { name: 'Average usual: a stock along snapshot' })).toBeVisible()
})

test('steps too fine to draw are named, and cannot be taken before a closer look', async ({ page }) => {
  await page.goto('/#/explore?show=p&mark=line&x=snapshot&color=bus&facet=tech&at.scenario=base&case=base')
  const all = steps(page).locator('option[value="1"]')
  await expect(all).toHaveText('All 8,760, once you look closer')
  await expect(all).toBeDisabled()
  await drag(page, 0.4, 0.43)
  await expect(all, 'ten days of forty lines').toBeEnabled()
})

test('a closer look goes on a board as it is on screen', async ({ page, request }) => {
  await page.goto('/#/explore?show=load&range.snapshot=2030-06-01&range.snapshot=2030-08-31&every.snapshot=week&over.snapshot=max&mark=line&x=snapshot&color=scenario&over.bus=sum&case=base&case=dear_gas')
  await page.getByRole('button', { name: 'Add to board' }).click()
  await page.getByLabel('Title of a new board').fill('Summer')
  await page.getByRole('button', { name: 'Create' }).click()
  await expect(page.locator('main')).toContainText('Added up over bus (10), then the highest over each week. At snapshot 2030-06-01 to 2030-08-31.')
  const { tiles } = await (await request.get('/api/dashboards/summer')).json()
  expect([tiles[0].range, tiles[0].every, tiles[0].over, tiles[0].unit], 'a unit that is worked out is not written down').toEqual([
    { snapshot: ['2030-06-01', '2030-08-31'] }, { snapshot: 'week' }, { bus: 'sum', snapshot: 'max' }, '',
  ]) // prettier-ignore
  await page.getByRole('region', { name: 'Demand to be met, in MW' }).getByRole('button', { name: 'Open' }).click()
  await expect(chosen(page)).toHaveText('Each week')
  await expect(drawn(page)).toHaveValue('max')
})

test('every quantity of a year opens within the limit of what is drawn', async ({ page, request }) => {
  const { entries } = (await (await request.get('/api/entries')).json()) as { entries: { table: string }[] }
  expect(entries.length).toBeGreaterThan(10)
  await page.goto('/')
  for (const { table } of entries) {
    await page.goto(`/#/explore?show=${table}`)
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(table.split('.')[1]!)
    await expect(page.locator('main figure').first(), table).toBeVisible()
    await expect(page.getByRole('alert'), table).toHaveCount(0)
  }
})
