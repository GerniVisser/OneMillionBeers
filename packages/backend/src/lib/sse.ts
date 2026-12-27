import type { FastifyReply } from 'fastify'
import type pg from 'pg'
import type { SseEvent } from '@omb/shared'
import { countBeers, getLatestBeer } from '../db/queries.js'

type Subscriber = (event: SseEvent) => void

const subscribers = new Set<Subscriber>()

export function sendEvent(reply: FastifyReply, event: SseEvent): void {
  reply.raw.write(`data: ${JSON.stringify(event)}\n\n`)
}

/** The current total and the newest beer: sent on connect and after every new beer. */
export async function countEvent(pool: pg.Pool): Promise<SseEvent> {
  const [count, latest] = await Promise.all([countBeers(pool, 'all'), getLatestBeer(pool)])
  return { type: 'count', count, ...(latest ? { latestBeer: latest } : {}) }
}

export function subscribe(reply: FastifyReply): () => void {
  const send: Subscriber = (event) => sendEvent(reply, event)
  subscribers.add(send)
  return () => subscribers.delete(send)
}

export function broadcast(event: SseEvent): void {
  for (const sub of subscribers) {
    try {
      sub(event)
    } catch {
      // client disconnected
    }
  }
}
