import { expect, test, type Page } from '@playwright/test'

/** One project whose model these tests change in turn. Each leaves it as it was. */
test.use({ baseURL: 'http://localhost:8767' })
test.describe.configure({ mode: 'serial' })

const text = (page: Page) => page.getByRole('textbox', { name: 'The model, in YAML' })
const kept = (page: Page) => page.locator('main').getByRole('status')
const save = (page: Page) => kept(page).getByRole('button', { name: 'Save' })
const file = async (page: Page) => ((await (await page.request.get('/api/model')).json()) as { text: string; digest: string }).text
const marked = (page: Page) => page.locator('.cm-content :is(.cm-lintRange-error, .cm-ms-unknown)')

async function edit(page: Page) {
  await page.goto('/#/model?as=edit')
  await expect(text(page)).toContainText('typical days, each standing for many real ones')
}
/** Put *typed* in place of *from*, found as a reader would, on the line that has *line*. */
async function retype(page: Page, line: string, from: string, typed: string) {
  await text(page).press('Control+f')
  const find = page.locator('.cm-search input[name=search]')
  await find.pressSequentially(from)
  await find.press('Enter')
  await find.press('Escape')
  await expect(page.locator('.cm-activeLine').first()).toContainText(line)
  await page.keyboard.type(typed)
}

for (const as of ['yaml', 'edit'])
  test(`nothing in the model is marked as ${as}`, async ({ page }) => {
    await page.goto(`/#/model?as=${as}`)
    await expect(text(page)).toContainText('version: 0')
    for (const end of ['Control+Home', 'Control+End']) {
      await text(page).press(end)
      await expect(page.locator('.cm-ms-set').first(), 'the names have their colours').toBeVisible()
      await page.waitForTimeout(500)
      await expect(marked(page)).toHaveCount(0)
    }
  })

test('a change of the model is saved, and every scenario has to be solved again', async ({ page }) => {
  await edit(page)
  const before = await file(page)
  await expect(kept(page), 'nothing has changed yet').toHaveCount(0)
  await retype(page, 'expression: p <=', 'p <= total * avail', 'p <= 0.9 * total * avail')
  await expect(kept(page)).toContainText('Your changes are not in model.yaml yet')
  expect(await file(page), 'the file is as it was until it is saved').toBe(before)
  await page.keyboard.press('Control+s')
  await expect(kept(page)).toHaveCount(0)
  expect(await file(page)).toBe(before.replace('p <= total * avail', 'p <= 0.9 * total * avail'))
  await expect(page.locator('main .notice')).toContainText('base changed since it was solved')
  await page.getByRole('link', { name: '1 file changed' }).click()
  await expect(page.locator('main')).toContainText('p <= 0.9 * total * avail')
  await page.goBack()
  await text(page).press('Control+End')
  await retype(page, 'expression: p <=', 'p <= 0.9 * total * avail', 'p <= total * avail')
  await save(page).click()
  await expect(kept(page)).toHaveCount(0)
  expect(await file(page)).toBe(before)
})

test('what mathspec refuses is marked on its line, and the file stays', async ({ page }) => {
  page.removeAllListeners('console')
  await edit(page)
  const before = await file(page)
  await retype(page, 'expression: total ==', 'existing + build', 'existing + p')
  await save(page).click()
  await expect(kept(page).getByRole('alert')).toContainText("model.yaml: Constraint 'accumulate'")
  await expect(page.locator('.cm-lintRange-error')).toContainText('total == existing + p')
  await expect(text(page), 'what was typed stays').toContainText('total == existing + p')
  expect(await file(page)).toBe(before)
  await page.locator('.cm-lintRange-error').first().click()
  await page.keyboard.type(' ')
  await expect(kept(page).getByRole('alert'), 'another text has not been refused yet').toHaveCount(0)
  await kept(page).getByRole('button', { name: 'Discard' }).click()
  await expect(kept(page)).toHaveCount(0)
  await expect(text(page)).toContainText('total == existing + build')
})

test('what was typed outlives a look at another tab, and a change of the file by somebody else', async ({ page }) => {
  await edit(page)
  const before = await file(page)
  await retype(page, 'expression: p <=', 'p <= total * avail', 'p <= 0.8 * total * avail')
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Explore' }).click()
  await expect(text(page)).toHaveCount(0)
  const read = page.waitForResponse('**/api/model')
  await page.goBack()
  await expect(kept(page)).toContainText('are not in model.yaml yet')
  await read
  const theirs = `${before}# somebody else\n`
  const digest = async () => ((await (await page.request.get('/api/model')).json()) as { digest: string }).digest
  expect((await page.request.put('/api/model', { data: { digest: await digest(), text: theirs } })).ok()).toBe(true)
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
  await expect(kept(page)).toContainText('no longer fit model.yaml, which has changed in the meantime')
  await expect(save(page), 'theirs is not written over').toHaveCount(0)
  await kept(page).getByRole('button', { name: 'Discard' }).click()
  await text(page).press('Control+End')
  await expect(text(page)).toContainText('# somebody else')
  await expect(kept(page), 'the file as it is now is no change').toHaveCount(0)
  expect((await page.request.put('/api/model', { data: { digest: await digest(), text: before } })).ok()).toBe(true)
})

test('closing the page asks first, while something typed is in no file', async ({ page }) => {
  await edit(page)
  await retype(page, 'expression: p <=', 'p <= total * avail', 'p <= 0.8 * total * avail')
  await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: 'Explore' }).click()
  await expect(text(page), 'on another tab too').toHaveCount(0)
  const asked = page.waitForEvent('dialog')
  await page.close({ runBeforeUnload: true })
  const dialog = await asked
  expect(dialog.type()).toBe('beforeunload')
  await dialog.accept()
})

test('nothing can be typed while a save is under way, because it would be lost', async ({ page }) => {
  let go = () => {}
  const held = new Promise<void>((done) => (go = done))
  await page.route('**/api/model', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue()
    await held
    await route.fulfill({ status: 422, json: { problems: ['model.yaml: no'] } })
  })
  page.removeAllListeners('console')
  await edit(page)
  await retype(page, 'expression: p <=', 'p <= total * avail', 'p <= 0.8 * total * avail')
  await page.keyboard.press('Control+s')
  await expect(text(page)).toHaveAttribute('aria-readonly', 'true')
  await page.keyboard.type(' * 2')
  go()
  await expect(kept(page).getByRole('alert')).toHaveText('model.yaml: no')
  await expect(text(page)).not.toContainText('avail * 2')
  await page.keyboard.type(' * 3')
  await expect(text(page), 'the reader goes on where they were').toContainText('avail * 3')
})

test('a model that was broken elsewhere is marked where it is broken', async ({ page }) => {
  await page.route('**/api/check', (route) => route.fulfill({ json: [{ problem: "model.yaml: Constraint 'carbon': no such name", scenarios: [] }] }))
  await page.goto('/#/model?as=edit')
  await expect(page.locator('.cm-lintRange-error'), 'the editor goes there').toContainText('emissions <= cap')
  await expect(kept(page), 'nothing was typed').toHaveCount(0)
})
