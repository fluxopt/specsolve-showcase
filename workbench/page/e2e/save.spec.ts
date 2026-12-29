import { expect, test } from '@playwright/test'
import { csv } from '../src/save'

test('a label is one cell whatever is in it, and a number is written in full', () => {
  const columns = { name: 'text', value: 'number' } as const
  const rows = ['a, b', 'say "so"', 'two\nlines', ' first', null].map((name, at) => ({ name, value: at / 3 }))
  expect(csv({ columns, rows }).split('\r\n')).toEqual([
    'name,value',
    '"a, b",0',
    '"say ""so""",0.3333333333333333',
    '"two\nlines",0.6666666666666666',
    '" first",1',
    ',1.3333333333333333',
    '',
  ])
})
