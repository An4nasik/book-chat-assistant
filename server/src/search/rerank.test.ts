import { rerankCandidates } from './rerank'
import { chatJson } from '../llm/ollama'

import type { CandidateFragment } from './rerank'

jest.mock('../llm/ollama')

function makeCandidate(id: string, relevance: number, text = `Текст ${id}`): CandidateFragment {
  return {
    fragment: { id, index: Number(id.slice(1)), chapter: 'I', text },
    relevance,
  }
}

beforeEach(() => jest.clearAllMocks())

test('переупорядочивает кандидатов по ответу модели и дозаполняет до limit', async () => {
  const candidates = [
    makeCandidate('f0', 1, 'а'.repeat(600)),
    makeCandidate('f1', 0.8),
    makeCandidate('f2', 0.6),
    makeCandidate('f3', 0.4),
  ]

  jest.mocked(chatJson).mockResolvedValue({ relevant: [3, 1] })

  const result = await rerankCandidates('Кто врач?', candidates, 3)

  expect(result.map((item) => item.fragment.id)).toEqual(['f2', 'f0', 'f1'])
  expect(result.map((item) => item.relevance)).toEqual([1, 0.92, 0.4])
  expect(jest.mocked(chatJson).mock.calls[0][0][1].content).toContain(`[1] (I)\n${'а'.repeat(420)}\n\n[2]`)
})

test('список из 0 или 1 кандидата возвращается без вызова chatJson', async () => {
  const single = [makeCandidate('f0', 1)]

  expect(await rerankCandidates('Вопрос?', [], 5)).toEqual([])
  expect(await rerankCandidates('Вопрос?', single, 5)).toEqual(single)
  expect(chatJson).not.toHaveBeenCalled()
})

test('отфильтровывает дубли, нецелые числа и номера вне диапазона', async () => {
  const candidates = [makeCandidate('f0', 1), makeCandidate('f1', 0.8)]

  jest.mocked(chatJson).mockResolvedValue({ relevant: [2, 2, 0, -1, 9, 1.5, '2', 1] })

  const result = await rerankCandidates('Вопрос?', candidates, 2)

  expect(result.map((item) => item.fragment.id)).toEqual(['f1', 'f0'])
  expect(result.map((item) => item.relevance)).toEqual([1, 0.92])
})

test('при ошибке chatJson или пустом relevant откатывается к исходному порядку RRF', async () => {
  const candidates = [makeCandidate('f0', 1), makeCandidate('f1', 0.8), makeCandidate('f2', 0.6)]

  jest.mocked(chatJson).mockRejectedValueOnce(new Error('Ollama недоступна'))
  expect(await rerankCandidates('Вопрос?', candidates, 2)).toEqual(candidates.slice(0, 2))

  jest.mocked(chatJson).mockResolvedValueOnce({ relevant: [] })
  expect(await rerankCandidates('Вопрос?', candidates, 2)).toEqual(candidates.slice(0, 2))

  jest.mocked(chatJson).mockResolvedValueOnce({ relevant: [99] })
  expect(await rerankCandidates('Вопрос?', candidates, 2)).toEqual(candidates.slice(0, 2))
})
