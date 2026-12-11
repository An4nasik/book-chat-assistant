import { fuseRanks } from './hybrid'

test('фрагмент из обоих списков выше, вектор важнее BM25', () => {
  const ranked = fuseRanks(['a', 'b', 'c'], ['c', 'd'])

  expect(ranked.map((item) => item.id)).toEqual(['c', 'a', 'b', 'd'])
  expect(ranked[0].relevance).toBeCloseTo((1 / 23 + 0.9 / 21) / (1.9 / 21))
})

test('первое место в обоих списках даёт релевантность 1, лимит соблюдается', () => {
  const ranked = fuseRanks(['x', 'y', 'z'], ['x'], 2)

  expect(ranked).toHaveLength(2)
  expect(ranked[0]).toEqual({ id: 'x', score: 1.9 / 21, relevance: 1 })
})
