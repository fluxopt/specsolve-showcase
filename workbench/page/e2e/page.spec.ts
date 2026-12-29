import { expect, test, type Page } from '@playwright/test'

/** Every test fails on an error the page logs, whatever else it looks at. */
test.beforeEach(({ page }) => {
  page.on('pageerror', (error) => expect.soft(error.message, 'an uncaught error on the page').toBe(''))
  page.on('console', (message) => {
    if (message.type() === 'error') expect.soft(message.text(), 'an error in the console').toBe('')
  })
})

const card = (page: Page, name: string) => page.getByRole('region', { name, exact: true })

test('a lever is moved, solved, and compared, and the dashboard has it', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('spinbutton', { name: 'solar_cost' }).fill('0.75')
  await page.getByRole('button', { name: 'Solve', exact: true }).click()
  const solved = page.getByRole('listitem').filter({ hasText: 'base solar_cost=0.75' })
  await expect(solved).toContainText('optimal', { timeout: 30_000 })
  await solved.getByRole('link', { name: 'Compare' }).click()
  await expect(page.getByText(/base solar_cost=0.75 is [\d,]+ lower than base/)).toBeVisible()
  await expect(page.getByText('invest: 4 rows differ')).toBeVisible()
  await page.getByRole('link', { name: 'Pathway' }).click()
  await expect(page.getByRole('button', { name: 'base solar_cost=0.75' })).toHaveAttribute('aria-pressed', 'true')
})

test('an infeasible scenario says which constraints exclude a solution', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('start from').selectOption('impossible')
  await page.getByRole('combobox', { name: 'demand_outlook' }).selectOption('high')
  await page.getByRole('button', { name: 'Solve', exact: true }).click()
  const solved = page.getByRole('listitem').filter({ hasText: 'impossible demand_outlook=high' })
  await expect(solved).toContainText('infeasible', { timeout: 30_000 })
  await solved.getByText('What excludes a solution').click()
  await expect(solved).toContainText('no_power')
})

test('a filter keeps the colours, and is in the address', async ({ page }) => {
  await page.goto('/#/dashboards/pathway')
  const drawn = (series: number) => card(page, 'Emissions').locator(`svg path[stroke="var(--series-${series})"]`)
  await expect(drawn(1), 'base is the first scenario, so it has the first colour').toHaveCount(1)
  await expect(drawn(2), 'carbon_cap is the second').toHaveCount(1)
  await page.getByRole('button', { name: 'base', exact: true }).click()
  await expect(page).toHaveURL(/scenario=carbon_cap/)
  await page.reload()
  await expect(page.getByRole('button', { name: 'base', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await expect(drawn(2), 'carbon_cap keeps its colour once base is gone').toHaveCount(1)
  await expect(drawn(1)).toHaveCount(0)
})

test('a tooltip names each series once', async ({ page }) => {
  await page.goto('/#/dashboards/pathway?scenario=base&scenario=carbon_cap')
  const plot = card(page, 'Emissions').locator('svg').first()
  await expect(plot).toBeVisible()
  const box = (await plot.boundingBox())!
  await page.mouse.move(box.x + box.width * 0.66, box.y + box.height / 2)
  await expect(page.getByText(/\d tonnes a year$/), 'two scenarios, though their lines run on top of each other').toHaveCount(2)
})

test('a chart has its numbers behind it', async ({ page }) => {
  await page.goto('/#/dashboards/dispatch?scenario=carbon_cap&year=2045')
  const output = card(page, 'Output')
  await expect(output.locator('figure')).toHaveCount(3)
  await output.getByRole('button', { name: 'table' }).click()
  await expect(output.getByRole('columnheader', { name: 'mw' })).toBeVisible()
  await output.getByRole('button', { name: 'Show all 216 rows' }).click()
  await expect(output.getByRole('row')).toHaveCount(217)
})

test('the model is math, text, and the queries behind its data', async ({ page }) => {
  await page.goto('/#/model?scenario=impossible')
  await expect(page.locator('.katex').first()).toBeVisible()
  await expect(page.getByText('no_power')).toBeVisible()
  await page.getByRole('button', { name: 'data' }).click()
  await page.getByRole('button', { name: /^load/ }).click()
  await expect(page.getByText('from raw.load_shape')).toBeVisible()
  await expect(page.getByRole('heading', { name: '288 rows' })).toBeVisible()
})

test('a query becomes a chart and the files that keep it', async ({ page }) => {
  await page.goto('/#/sql')
  await page.getByLabel('Query').fill('select scenario, year, sum(value) as mw from scenarios join total using (run) group by all order by scenario desc, mw desc')
  await page.getByRole('button', { name: 'Run' }).click()
  await page.getByLabel('draw as').selectOption('line')
  await page.getByLabel('x', { exact: true }).selectOption('year')
  await page.getByLabel('y', { exact: true }).selectOption('mw')
  await expect(page.getByRole('alert')).toContainText('several rows for year 2030')
  await page.getByLabel('color', { exact: true }).selectOption('scenario')
  const base = page.locator('figure svg path[stroke="var(--series-1)"]')
  await expect(base, 'base has the colour it has on a dashboard').toHaveCount(1)
  const across = [...(await base.getAttribute('d'))!.matchAll(/[ML]([\d.]+)/g)].map((point) => Number(point[1]))
  expect(across, 'a line runs from left to right, whatever the order of the rows').toEqual([...across].sort((a, b) => a - b))
  expect(across, 'one point a period').toHaveLength(4)
  await page.getByText('Keep it on a dashboard').click()
  await expect(page.getByText('color: scenario')).toBeVisible()
})

test('a query that is refused says why', async ({ page }) => {
  await page.goto('/#/sql')
  await page.getByLabel('Query').fill('drop table scenarios')
  // The refusal is an answer, which the browser logs as an error of its own.
  page.removeAllListeners('console')
  await page.getByRole('button', { name: 'Run' }).click()
  await expect(page.getByRole('alert')).toContainText('Write one SELECT')
})
