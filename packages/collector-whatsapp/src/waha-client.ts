import { config } from './config.js'
import { UNNAMED_GROUP } from './group-name.js'

export type SessionStatus = 'STOPPED' | 'STARTING' | 'SCAN_QR_CODE' | 'WORKING' | 'FAILED'

function wahaGet(path: string, timeoutMs = 10_000): Promise<Response> {
  return fetch(`${config.WAHA_BASE_URL}/api/${path}`, {
    headers: { 'x-api-key': config.WAHA_API_KEY },
    signal: AbortSignal.timeout(timeoutMs),
  })
}

const groupsPath = (session: string) => `${encodeURIComponent(session)}/groups`

// Every session WAHA knows, paired in its dashboard; the collector keeps no list.
export async function listSessions(): Promise<Array<{ name: string; status: SessionStatus }>> {
  const res = await wahaGet('sessions')
  if (!res.ok) throw new Error(`WAHA listSessions returned ${res.status}`)
  const sessions = (await res.json()) as Array<{ name: string; status: SessionStatus }>
  return sessions.map(({ name, status }) => ({ name, status }))
}

export async function getGroupPictureUrl(session: string, groupId: string): Promise<string | null> {
  try {
    const res = await wahaGet(`${groupsPath(session)}/${groupId}/picture`)
    if (!res.ok) return null
    const data = (await res.json()) as { url?: string | null }
    return data.url ?? null
  } catch {
    return null
  }
}

export async function getGroupInviteCode(session: string, groupId: string): Promise<string | null> {
  try {
    const res = await wahaGet(`${groupsPath(session)}/${groupId}/invite-code`)
    if (!res.ok) return null
    return (await res.text()).trim() || null
  } catch {
    return null
  }
}

/**
 * WAHA sometimes returns a raw WhatsApp id (10+ leading digits) or a piece of JSON in
 * place of the group's name.
 */
function isGarbageSubject(value: string): boolean {
  return /^\d{10,}/.test(value) || /["{}\[\]]/.test(value)
}

type WahaGroup = { id: string; subject?: string }

export async function listAllGroups(
  session: string,
): Promise<Array<{ id: string; subject: string }>> {
  try {
    const res = await wahaGet(groupsPath(session), 15_000)
    if (!res.ok) return []
    // NOWEB returns a map keyed by group id, other WAHA engines an array. Object.values reads both.
    const groups = Object.values((await res.json()) as WahaGroup[] | Record<string, WahaGroup>)
    return groups.map((g) => {
      const subject = g.subject?.trim()
      return { id: g.id, subject: subject && !isGarbageSubject(subject) ? subject : UNNAMED_GROUP }
    })
  } catch {
    return []
  }
}

/** Each member's LID paired with their phone JID (`<digits>@c.us`), when WAHA knows it. */
export async function getGroupParticipants(
  session: string,
  groupId: string,
): Promise<Array<{ id: string; pn: string | null }>> {
  const res = await wahaGet(`${groupsPath(session)}/${groupId}/participants/v2`, 15_000)
  if (!res.ok) throw new Error(`WAHA getGroupParticipants returned ${res.status}`)
  const data = (await res.json()) as Array<{ id: string; pn?: string | null }>
  return data.map(({ id, pn }) => ({ id, pn: pn ?? null }))
}
