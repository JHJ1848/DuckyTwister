import { useEffect, useRef, useState } from 'react'
import { Camera, Check, ChevronDown, Minus, Plus, Upload } from 'lucide-react'
import type { Gender, Profile, User } from './model'
import { portrait } from './model'
import { Avatar, Spinner } from './ui'

export type Details = Omit<Profile, 'gender'> & { gender: Gender | '' }
export function initialDetails(user?: User): Details {
  return {
    name: user && !user.name.includes('@') ? user.name : '',
    gender: user?.gender || '',
    avatar: user?.avatar ?? 12,
  }
}
export function validDetails(data: Details): Profile {
  const name = data.name.normalize('NFKC').trim()
  if ([...name].length < 2 || [...name].length > 20 || name.includes('@'))
    throw Error('昵称需为 2 至 20 个字符，不能包含 @')
  if (!data.gender) throw Error('请选择性别，也可以选「不愿透露」')
  return { ...data, name, gender: data.gender }
}
export function PrivacyNotice() {
  return (
    <details className="privacy-note">
      <summary>隐私说明</summary>
      <div>
        <p>邮箱用于验证账号、登录和找回密码。广场成员能看到你的昵称和头像。性别仅自己可见。</p>
        <p>
          你发送的文字和图片会出现在聊天室中，并保存在服务端。服务没有端到端加密，服务管理者可以读取这些内容。退出登录只结束本机登录，不会删除账号或已发送内容。
        </p>
        <p>
          注销账号会删除个人资料、邮箱关联、消息文字和图片及登录会话。历史引用保留匿名撤回标记。其他人保存的副本和已有备份不会随之删除。
        </p>
      </div>
    </details>
  )
}
const options = [
  ['male', '男'],
  ['female', '女'],
  ['private', '不愿透露'],
] as const
const names = [
  '泡泡鸭',
  '耳机熊猫',
  '柴犬队长',
  '发条兔',
  '困困水豚',
  '墨镜蛙',
  '草莓牛奶',
  '蛋黄吐司',
  '西瓜冲浪手',
  '饭团忍者',
  '汽水小鲸',
  '披萨小子',
  '太阳花',
  '蘑菇精灵',
  '仙人掌',
  '桃气猫',
  '雨云',
  '星星旅人',
  '篮球少年',
  '滑板幽灵',
  '网球新星',
  '潜水企鹅',
  '唱片精灵',
  '小火焰',
]
type Props = { value: Details; change: (v: Details) => void; user?: User; editing: (open: boolean) => void }
export function ProfileFields({ value, change, user, editing }: Props) {
  const [expanded, setExpanded] = useState(false)
  const [photo, select] = useState<HTMLImageElement>()
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const custom = value.avatarData || (value.avatarData === undefined && user?.avatarVersion)
  useEffect(() => {
    editing(!!photo || busy)
  }, [photo, busy, editing])
  useEffect(() => {
    if (photo || expanded) panel.current?.scrollIntoView({ block: 'nearest' })
  }, [photo, expanded])
  async function upload(input: File) {
    setProblem('')
    if (
      !/^image\/(png|jpeg|webp|avif|heic|heif)$/i.test(input.type) ||
      !input.size ||
      input.size > 16 * 1024 ** 2
    )
      return setProblem('请选择不超过 16 MB 的 JPG、PNG、WebP、AVIF 或 HEIC 照片')
    const url = URL.createObjectURL(input)
    setBusy(true)
    try {
      const img = new Image()
      img.src = url
      await img.decode()
      if (img.naturalHeight * img.naturalWidth > 48_000_000) throw Error()
      select(img)
    } catch {
      setProblem('无法处理这张照片，请换一张尺寸较小的图片')
    } finally {
      setBusy(false)
      URL.revokeObjectURL(url)
    }
  }
  return (
    <>
      <div className="edit-face" ref={panel}>
        <div className="face-line">
          <button
            type="button"
            className="face-edit"
            disabled={busy}
            aria-label="选择头像"
            aria-expanded={expanded}
            onClick={() => {
              select(undefined)
              setExpanded(!expanded)
            }}
          >
            {custom && !value.avatarData && user ? (
              <Avatar user={user} size={58} />
            ) : (
              <img
                className="avatar"
                alt=""
                width={58}
                height={58}
                src={value.avatarData || portrait(value.avatar)}
              />
            )}
            <span>
              <Camera size={13} />
            </span>
          </button>
          <button
            type="button"
            className="text-btn"
            disabled={busy}
            aria-expanded={expanded}
            onClick={() => {
              select(undefined)
              setExpanded(!expanded)
            }}
          >
            {expanded ? '收起头像' : '换个头像'}
            <ChevronDown size={15} />
          </button>
          <input
            type="file"
            aria-label="上传头像"
            hidden
            ref={file}
            accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif"
            onChange={(e) => {
              const img = e.target.files?.[0]
              e.target.value = ''
              if (img) void upload(img)
            }}
          />
          <button
            type="button"
            className="text-btn add-face"
            disabled={busy}
            onClick={() => file.current?.click()}
          >
            {busy ? <Spinner /> : <Upload size={15} />}从相册选
          </button>
        </div>
        {problem && (
          <span role="alert" className="error">
            {problem}
          </span>
        )}
        {photo ? (
          <Crop
            img={photo}
            close={() => select(undefined)}
            save={(avatarData) => {
              change({ ...value, avatarData })
              select(undefined)
              setExpanded(false)
            }}
          />
        ) : (
          expanded && (
            <div className="picker faces" aria-label="内置头像">
              {Array.from({ length: 36 }, (_, i) => (i + 12) % 36).map((n) => {
                const on = !custom && n === value.avatar
                const title = names[n - 12] || '人物 ' + (n + 1)
                return (
                  <button
                    type="button"
                    key={n}
                    className={on ? 'chosen' : ''}
                    aria-pressed={on}
                    aria-label={'头像 · ' + title}
                    title={title}
                    onClick={() => {
                      change({ ...value, avatar: n, avatarData: '' })
                      setExpanded(false)
                      setProblem('')
                    }}
                  >
                    <img src={portrait(n)} alt="" />
                    {on && <Check size={14} />}
                  </button>
                )
              })}
            </div>
          )
        )}
      </div>
      <label className="field">
        公开昵称
        <input
          name="username"
          autoComplete="nickname"
          placeholder="2 至 20 个字符"
          required
          maxLength={40}
          value={value.name}
          onChange={(e) => change({ ...value, name: e.target.value })}
        />
      </label>
      <fieldset className="gender">
        <legend>
          性别 <small>仅自己可见</small>
        </legend>
        <div>
          {options.map(([v, title]) => (
            <label key={v}>
              <input
                name="gender"
                type="radio"
                required
                value={v}
                checked={value.gender === v}
                onChange={() => change({ ...value, gender: v })}
              />
              <span>
                {value.gender === v && <Check size={14} />}
                {title}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    </>
  )
}
type Point = { x: number; y: number }
function Crop({
  img,
  save,
  close,
}: {
  img: HTMLImageElement
  save: (data: string) => void
  close: () => void
}) {
  const [zoom, scale] = useState(1)
  const [pos, move] = useState<Point>({ x: 0, y: 0 })
  const [error, fail] = useState('')
  const preview = useRef<HTMLCanvasElement>(null)
  const pointer = useRef<(Point & { id: number }) | null>(null)
  const span = Math.min(img.naturalWidth, img.naturalHeight) / zoom
  const limit = (n: number, max: number) => Math.min(max, Math.max(-max, n))
  const x = limit(pos.x, (img.naturalWidth - span) / 2)
  const y = limit(pos.y, (img.naturalHeight - span) / 2)
  useEffect(() => {
    const ctx = preview.current?.getContext('2d')
    if (!ctx) return fail('无法裁剪图片')
    ctx.imageSmoothingQuality = 'high'
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, 320, 320)
    ctx.drawImage(
      img,
      (img.naturalWidth - span) / 2 - x,
      (img.naturalHeight - span) / 2 - y,
      span,
      span,
      0,
      0,
      320,
      320,
    )
  }, [img, x, y, span])
  return (
    <div className="crop">
      <canvas
        ref={preview}
        width="320"
        height="320"
        aria-label="拖动或用方向键调整头像位置"
        tabIndex={0}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          pointer.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
        }}
        onPointerMove={(e) => {
          const prev = pointer.current
          if (!prev || prev.id !== e.pointerId) return
          const z = span / e.currentTarget.clientWidth
          const dx = (e.clientX - prev.x) * z,
            dy = (e.clientY - prev.y) * z
          pointer.current = { id: e.pointerId, x: e.clientX, y: e.clientY }
          move((p) => ({
            x: limit(p.x + dx, (img.naturalWidth - span) / 2),
            y: limit(p.y + dy, (img.naturalHeight - span) / 2),
          }))
        }}
        onLostPointerCapture={() => (pointer.current = null)}
        onKeyDown={(e) => {
          if (!e.key.startsWith('Arrow')) return
          e.preventDefault()
          const d = span / 30
          move({
            x: x + (e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0),
            y: y + (e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0),
          })
        }}
      />
      <small>拖动照片调整位置</small>
      <label>
        <Minus size={16} />
        <input
          type="range"
          aria-label="头像缩放"
          min="1"
          max="4"
          step=".01"
          value={zoom}
          onChange={(e) => {
            move({ x, y })
            scale(Number(e.target.value))
          }}
        />
        <Plus size={16} />
      </label>
      <div>
        <button type="button" className="text-btn" onClick={close}>
          取消
        </button>
        <button
          type="button"
          className="primary"
          disabled={!!error}
          onClick={() => {
            const out = preview.current?.toDataURL('image/jpeg', 0.88)
            if (!out?.startsWith('data:image/jpeg;base64,')) return fail('图片处理失败，请重新选择')
            save(out)
          }}
        >
          使用此头像
        </button>
      </div>
      {error && <span className="error">{error}</span>}
    </div>
  )
}
