import { Fragment, useEffect, useRef, useState } from 'react'
import type { Inbox, Incoming, Message, Member, User } from './model'
import { errorText } from './model'
import { LinkText } from './links'
import { Avatar } from './ui'
import type { Rooms } from './useRooms'
import './timeline-extras.css'

export function TaggedText({
  message: m,
  me,
  view,
}: {
  message: Message
  me: number
  view: (id: number) => void
}) {
  let last = 0
  if (!m.mentions?.length) return <LinkText text={m.text} />
  const spans = m.mentions.map((tag) => {
    const prefix = m.text.slice(last, tag.start)
    last = tag.end
    return (
      <Fragment key={tag.start}>
        <LinkText text={prefix} />
        <button
          className={'mention-link' + (tag.userId === me ? ' tagged-me' : '')}
          onClick={() => view(tag.userId)}
        >
          {m.text.slice(tag.start, tag.end)}
        </button>
      </Fragment>
    )
  })
  return (
    <>
      {spans}
      <LinkText text={m.text.slice(last)} />
    </>
  )
}

export function useTags(chat: Rooms) {
  const { client, active, listeners, notice, revision, status } = chat
  const id = active!.id
  const [mention, setMention] = useState<User>()
  const [profile, setProfile] = useState<Member>()
  const [inbox, setInbox] = useState<Inbox>({ count: 0, ids: [] })
  const epoch = useRef(0)
  const serial = useRef(0)
  useEffect(() => {
    setProfile(undefined)
    setMention(undefined)
    setInbox({ count: 0, ids: [] })
    if (!client.imV2 || status !== 'up') return
    const sync = () => {
      const n = ++serial.current
      void client
        .mentions(id)
        .then((data) => {
          if (serial.current === n) setInbox(data)
        })
        .catch(() => {})
    }
    let timer = 0
    function onEvent(e: Incoming) {
      if (e.type === 'mentions' && e.roomId === id) {
        serial.current++
        setInbox(e)
      }
      if (
        (e.type === 'recall' && e.message.roomId === id) ||
        (e.type === 'message' &&
          e.message.roomId === id &&
          e.message.user.id !== client.user.id &&
          e.message.mentions?.some((t) => t.userId === client.user.id))
      ) {
        clearTimeout(timer)
        timer = window.setTimeout(sync, 100)
      }
    }
    sync()
    listeners.current.add(onEvent)
    return () => {
      clearTimeout(timer)
      serial.current++
      epoch.current++
      listeners.current.delete(onEvent)
    }
  }, [id, client, listeners, revision, status, chat.handshake])
  async function view(userId: number) {
    if (chat.directoryIssue) return notice(chat.directoryIssue)
    const n = ++epoch.current
    try {
      const user = await client.lookup(id, userId)
      if (n !== epoch.current) return
      if (user) setProfile(user)
      else notice('该用户目前不可见')
    } catch (e) {
      if (n === epoch.current) {
        chat.directoryError(e)
        notice(errorText(e))
      }
    }
  }
  function tag(user: User) {
    setMention({ ...user })
    setProfile(undefined)
  }
  async function read(mid: number) {
    const n = ++serial.current
    try {
      const data = await client.mentions(id, mid)
      if (serial.current === n) setInbox(data)
    } catch (e) {
      if (serial.current === n) notice(errorText(e))
    }
  }
  const card = profile && (
    <aside className="tag-card" aria-label="成员资料">
      <span
        draggable={profile.id !== client.user.id}
        className="mention-avatar-source"
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-ducky-user', String(profile.id))
          e.dataTransfer.effectAllowed = 'copy'
        }}
      >
        <Avatar user={profile} size={40} />
      </span>
      <div>
        <b>{profile.name}</b>
        <small>{profile.online ? '在线' : '离线'}</small>
      </div>
      {profile.id !== client.user.id && <button onClick={() => tag(profile)}>@ 提及</button>}
      <button onClick={() => setProfile(undefined)} aria-label="关闭成员资料">
        ×
      </button>
    </aside>
  )
  return { mention, setMention, tag, view, card, inbox, read }
}
