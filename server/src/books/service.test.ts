import { answerFromCandidates, answerQuestion, createBook, retrieveFragments } from './service'
import { config } from '../config'
import { chat, chatJson, embedQuery } from '../llm/ollama'
import { searchVectors } from '../search/vectors'

jest.mock('../llm/ollama')
jest.mock('../search/vectors')

const TEXT = [
  'Глава I',
  'Доктор Старцев получил место земского врача в Дялиже.',
  'Он приехал к Туркиным и познакомился с Котик.',
  'Глава II',
  'Котик отказала Старцеву, потому что хотела быть артисткой.',
].join('\n')

const initialRerankEnabled = config.rerankEnabled

beforeEach(() => {
  jest.clearAllMocks()
  config.rerankEnabled = true
  jest.mocked(embedQuery).mockResolvedValue([1, 0])
  jest.mocked(searchVectors).mockResolvedValue(['f0', 'f1', 'f2'])
})

afterEach(() => {
  config.rerankEnabled = initialRerankEnabled
})

test('createBook пробрасывает maxChars и overlapParagraphs в chunkParagraphs', () => {
  const sample = ['Глава I', 'Первая короткая строка.', 'Вторая короткая строка.', 'Третья короткая строка.'].join('\n')
  const book = createBook('test.txt', Buffer.from(sample), 55, 1)

  expect(book.fragments.map((fragment) => fragment.text)).toEqual([
    'Первая короткая строка.\nВторая короткая строка.',
    'Вторая короткая строка.\nТретья короткая строка.',
  ])
})

test('retrieveFragments в режиме bm25 ищет только по индексу без векторов и rerank', async () => {
  const book = createBook('test.txt', Buffer.from(TEXT), 60)
  const results = await retrieveFragments(book, 'артисткой', 'bm25')

  expect(embedQuery).not.toHaveBeenCalled()
  expect(searchVectors).not.toHaveBeenCalled()
  expect(chatJson).not.toHaveBeenCalled()
  expect(results.map((item) => item.fragment.id)).toEqual(['f2'])
  expect(results[0].relevance).toBe(1)
})

test('retrieveFragments в режиме vector использует embedQuery и searchVectors без rerank', async () => {
  const book = createBook('test.txt', Buffer.from(TEXT), 60)

  jest.mocked(searchVectors).mockResolvedValue(['f2', 'f0'])

  const results = await retrieveFragments(book, 'Кто отказал?', 'vector')

  expect(embedQuery).toHaveBeenCalledWith('Кто отказал?')
  expect(searchVectors).toHaveBeenCalledWith(book.id, [1, 0], config.contextLimit)
  expect(chatJson).not.toHaveBeenCalled()
  expect(results.map((item) => item.fragment.id)).toEqual(['f2', 'f0'])
  expect(results.map((item) => item.relevance)).toEqual([1, 0.5])
})

test('retrieveFragments в режиме hybrid объединяет векторный и BM25 поиск без rerank', async () => {
  const book = createBook('test.txt', Buffer.from(TEXT), 60)

  jest.mocked(searchVectors).mockResolvedValue(['f1', 'f0'])

  const results = await retrieveFragments(book, 'земского врача', 'hybrid')

  expect(searchVectors).toHaveBeenCalledWith(book.id, [1, 0], 25)
  expect(chatJson).not.toHaveBeenCalled()
  expect(results.map((item) => item.fragment.id)).toEqual(['f0', 'f1'])
})

test('retrieveFragments в режиме hybrid-rerank переранжирует кандидатов через chatJson', async () => {
  const book = createBook('test.txt', Buffer.from(TEXT), 60)

  jest.mocked(searchVectors).mockResolvedValue(['f0', 'f1', 'f2'])
  jest.mocked(chatJson).mockResolvedValue({ relevant: [3, 1] })

  const results = await retrieveFragments(book, 'Где работает герой?', 'hybrid-rerank')

  expect(chatJson).toHaveBeenCalledTimes(1)
  expect(results.map((item) => item.fragment.id)).toEqual(['f2', 'f0', 'f1'])
  expect(results[0].relevance).toBe(1)
})

test('retrieveFragments выбирает режим по умолчанию согласно config.rerankEnabled', async () => {
  const book = createBook('test.txt', Buffer.from(TEXT), 60)

  config.rerankEnabled = false
  await retrieveFragments(book, 'Старцев')
  expect(chatJson).not.toHaveBeenCalled()

  config.rerankEnabled = true
  jest.mocked(chatJson).mockResolvedValue({ relevant: [2, 1] })
  await retrieveFragments(book, 'Старцев')
  expect(chatJson).toHaveBeenCalledTimes(1)
})

test('retrieveFragments в режиме hybrid-rerank добавляет соседние фрагменты той же главы в пул реранкера', async () => {
  const dialog = [
    'Глава I',
    'Старцев попросил руки Екатерины Ивановны.',
    'Быть вашей женой я не могу, я хочу быть артисткой.',
    'Старцев не ожидал отказа и ушёл из клуба.',
    'Глава II',
    'Прошло четыре года.',
  ].join('\n')
  const book = createBook('dialog.txt', Buffer.from(dialog), 55)

  jest.mocked(searchVectors).mockResolvedValue(['f2'])
  jest.mocked(chatJson).mockResolvedValue({ relevant: [3, 1] })

  const results = await retrieveFragments(book, 'Почему отказала Старцеву?', 'hybrid-rerank')

  expect(results[0].fragment.id).toBe('f1')
  expect(results.some((item) => item.fragment.id === 'f3')).toBe(false)
  expect(jest.mocked(chatJson).mock.calls[0][0][1].content).not.toContain('Прошло четыре года.')
})

test('answerQuestion передаёт явно выбранный режим поиска и обрабатывает пустой набор кандидатов', async () => {
  const book = createBook('test.txt', Buffer.from(TEXT), 60)

  jest.mocked(chat).mockResolvedValue('Она хотела быть артисткой [1].')

  const found = await answerQuestion(book, 'артисткой', 'bm25')

  expect(found.text).toBe('Она хотела быть артисткой [1].')
  expect(found.sources[0].fragmentId).toBe('f2')
  expect(await answerFromCandidates('Вопрос?', [])).toEqual({ text: 'В книге не нашлось ответа.', sources: [] })
})
