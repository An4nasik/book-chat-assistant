import { EVAL_QUESTIONS } from './dataset'
import { computeRetrievalMetrics, findFirstGoldRank, hasFullGoldCoverage } from './metrics'

import type { Fragment } from '../types'

function fragment(id: string, text: string): Fragment {
  return { id, index: 0, chapter: 'I', text }
}

test('findFirstGoldRank находит первый совпавший фрагмент без учёта регистра и ё/е', () => {
  const fragments = [
    fragment('f0', 'Ничего подходящего нет.'),
    fragment('f1', 'Подпись гласила: «Влюбленный антропос».'),
    fragment('f2', 'Повторное упоминание.'),
  ]

  expect(findFirstGoldRank(fragments, ['влюблённый антропос'])).toBe(2)
})

test('findFirstGoldRank возвращает null при отсутствии совпадений или пустых эталонах', () => {
  const fragments = [fragment('f0', 'Текст главы.')]

  expect(findFirstGoldRank(fragments, ['другая фраза'])).toBeNull()
  expect(findFirstGoldRank(fragments, [])).toBeNull()
})

test('hasFullGoldCoverage проверяет покрытие всех подстрок по набору фрагментов', () => {
  const fragments = [
    fragment('f0', 'Он шёл пешком, не спеша.'),
    fragment('f1', 'Потом ехал на тройке с бубенчиками.'),
  ]

  expect(hasFullGoldCoverage(fragments, ['шёл пешком, не спеша', 'на тройке с бубенчиками'])).toBe(true)
  expect(hasFullGoldCoverage([fragments[0]], ['шёл пешком, не спеша', 'на тройке с бубенчиками'])).toBe(false)
  expect(hasFullGoldCoverage(fragments, [])).toBe(false)
})

test('computeRetrievalMetrics вычисляет Hit@k и MRR с округлением до 4 знаков', () => {
  expect(computeRetrievalMetrics([1, 3, 5, 8, null])).toEqual({
    count: 5,
    hitAt1: 0.2,
    hitAt3: 0.4,
    hitAt5: 0.6,
    hitAt8: 0.8,
    mrr: 0.3317,
  })
})

test('computeRetrievalMetrics возвращает нули для пустого списка', () => {
  expect(computeRetrievalMetrics([])).toEqual({
    count: 0,
    hitAt1: 0,
    hitAt3: 0,
    hitAt5: 0,
    hitAt8: 0,
    mrr: 0,
  })
})

test('контрольный датасет содержит 24 вопроса с уникальными идентификаторами', () => {
  const ids = new Set(EVAL_QUESTIONS.map((item) => item.id))
  const answerable = EVAL_QUESTIONS.filter((item) => item.goldSnippets.length > 0)

  expect(EVAL_QUESTIONS).toHaveLength(24)
  expect(ids.size).toBe(24)
  expect(answerable).toHaveLength(20)
})
