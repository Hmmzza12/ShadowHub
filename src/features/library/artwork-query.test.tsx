import {
  QueryClient,
  QueryClientProvider,
  QueryObserver,
} from '@tanstack/react-query'
import { act, render } from '@testing-library/react'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest'
import { metadataIpc } from '@/lib/metadata-ipc'
import { artworkQuery, pictureIs, watchConnection } from './artwork-query'
import { CachedArtwork } from './cached-artwork'
import { warmPictures } from './cover-cache'

/** Pictures that never arrive must not hold up the ones that do. */
let test = 0
const url = (name: string | number) => `https://pictures.test/${test}/${name}`
const bytes = () => new ArrayBuffer(8)
const never = () => new Promise<ArrayBuffer>(() => undefined)
const online = (value: boolean) =>
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(value)
const pass = (ms: number) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

let client: QueryClient
let stop: MockInstance<typeof metadataIpc.stopPreviews>
beforeEach(() => {
  test += 1
  vi.useFakeTimers()
  client = new QueryClient()
  stop = vi.spyOn(metadataIpc, 'stopPreviews').mockResolvedValue()
  vi.spyOn(metadataIpc, 'connectionBack').mockResolvedValue()
})
afterEach(async () => {
  // Whatever a test left running gives its place back.
  await client.cancelQueries()
  client.clear()
  await vi.advanceTimersByTimeAsync(60_000)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

/** Asks for a picture the way a tile does; the answer leaves. */
const tile = (id: string | null, preview?: string) =>
  new QueryObserver(client, artworkQuery(id, preview)).subscribe(() => {})
const has = (key: string) => client.getQueryData(['artwork', key]) !== undefined

describe('the picture queue', () => {
  it('never makes a library cover wait for stuck Store pictures', async () => {
    vi.spyOn(metadataIpc, 'preview').mockImplementation(never)
    vi.spyOn(metadataIpc, 'image').mockResolvedValue(bytes())
    for (let n = 0; n < 24; n++) tile(null, url(n))
    tile('cover')
    await pass(1)
    expect(has('cover')).toBe(true)
    expect(metadataIpc.preview).toHaveBeenCalledTimes(4)
  })

  it('gives a stuck picture’s place to the next one, and tries it once more behind the others', async () => {
    const asked = vi
      .spyOn(metadataIpc, 'preview')
      .mockImplementation((one) =>
        one.includes('stuck') ? never() : Promise.resolve(bytes()),
      )
    for (const n of [1, 2, 3, 4]) tile(null, url(`stuck-${n}`))
    tile(null, url('good'))
    await pass(21_000)
    expect(has(url('good'))).toBe(false)
    await pass(1_500)
    expect(has(url('good'))).toBe(true)
    // Two tries each, and no more.
    await pass(120_000)
    expect(
      asked.mock.calls.filter(([one]) => one.includes('stuck')),
    ).toHaveLength(8)
  })

  it('a second try waits behind every first one, wherever it is on the page', async () => {
    const order: string[] = []
    vi.spyOn(metadataIpc, 'preview').mockImplementation((one) => {
      order.push(one)
      if (one.includes('slow')) return Promise.reject('picture_timeout')
      return new Promise((done) => setTimeout(() => done(bytes()), 2_000))
    })
    pictureIs('on screen', url('slow'))
    tile(null, url('slow'))
    for (let n = 0; n < 12; n++) tile(null, url(n))
    await pass(10_000)
    expect(order.at(-1)).toBe(url('slow'))
    expect(order).toHaveLength(14)
  })

  it('frees the places of a page that was left, and stops its downloads', async () => {
    vi.spyOn(metadataIpc, 'preview').mockImplementation((one) =>
      one.includes('stuck') ? never() : Promise.resolve(bytes()),
    )
    const tiles = [1, 2].map((n) => tile(null, url(`stuck-${n}`)))
    const release = warmPictures(
      client,
      [1, 2, 3, 4, 5].map((n) => url(`stuck-${n}`)),
    )
    await pass(10)
    tile(null, url('good'))
    await pass(10)
    expect(has(url('good'))).toBe(false)
    release()
    tiles.forEach((leave) => leave())
    await pass(10)
    expect(has(url('good'))).toBe(true)
    // Every download that began was stopped, except the one that arrived.
    const stopped = stop.mock.calls.flatMap(([urls]) => urls)
    const began = vi
      .mocked(metadataIpc.preview)
      .mock.calls.map(([one]) => one)
      .filter((one) => one !== url('good'))
    expect(stopped.sort()).toEqual(began.sort())
  })

  it('keeps fetching what the next list wants too', async () => {
    const asked = vi.spyOn(metadataIpc, 'preview').mockImplementation(never)
    const first = warmPictures(client, [url('both')])
    await pass(10)
    first()
    warmPictures(client, [url('both')])
    await pass(10)
    expect(stop).not.toHaveBeenCalled()
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it('fetches what is on screen before what is further down', async () => {
    const order: string[] = []
    const finish: (() => void)[] = []
    vi.spyOn(metadataIpc, 'preview').mockImplementation((one) => {
      order.push(one.split('/').at(-1)!)
      return new Promise((done) => finish.push(() => done(bytes())))
    })
    const list = ['a', 'b', 'c', 'd', 'ahead', 'near', 'seen']
    for (const name of list) tile(null, url(name))
    const leave = [
      pictureIs('near', url('near')),
      pictureIs('on screen', url('seen')),
    ]
    await pass(1)
    while (finish.length) {
      finish.shift()!()
      await pass(1)
    }
    expect(order).toEqual(['a', 'b', 'c', 'd', 'seen', 'near', 'ahead'])
    leave.forEach((one) => one())
  })
})

describe('a picture that failed', () => {
  const show = () =>
    render(
      <QueryClientProvider client={client}>
        <CachedArtwork
          preview={url('one')}
          alt=""
          skeleton
          fallback={<b>No picture</b>}
        />
      </QueryClientProvider>,
    )

  it('keeps the calm block, and is asked for again after a while and when the page opens again', async () => {
    const asked = vi
      .spyOn(metadataIpc, 'preview')
      .mockRejectedValue('picture_timeout')
    const page = show()
    await pass(5_000)
    expect(asked).toHaveBeenCalledTimes(2)
    expect(page.container.querySelector('.artwork-skeleton')).not.toBeNull()
    expect(page.queryByText('No picture')).toBeNull()
    page.unmount()
    show()
    await pass(5_000)
    expect(asked).toHaveBeenCalledTimes(4)
    asked.mockResolvedValue(bytes())
    await pass(60_000)
    expect(document.querySelector('img')).not.toBeNull()
  })

  it('has its own tile when the server says there is none, without trying twice', async () => {
    const asked = vi
      .spyOn(metadataIpc, 'preview')
      .mockRejectedValue('picture_missing')
    const page = show()
    await pass(100_000)
    expect(page.getByText('No picture')).toBeInTheDocument()
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it('with no connection only looks on this PC, without retries, and starts again when it is back', async () => {
    const line = online(false)
    const asked = vi.spyOn(metadataIpc, 'preview').mockResolvedValue(bytes())
    const known = vi
      .spyOn(metadataIpc, 'knownPreview')
      .mockRejectedValue('picture_offline')
    const leave = watchConnection(client)
    const page = show()
    await pass(5_000)
    expect(known).toHaveBeenCalledTimes(1)
    expect(asked).not.toHaveBeenCalled()
    expect(page.container.querySelector('.artwork-skeleton')).not.toBeNull()
    line.mockReturnValue(true)
    window.dispatchEvent(new Event('online'))
    await pass(10)
    expect(metadataIpc.connectionBack).toHaveBeenCalledTimes(1)
    expect(asked).toHaveBeenCalledTimes(1)
    expect(page.container.querySelector('img')).not.toBeNull()
    leave()
  })
})
