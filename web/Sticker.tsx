import { useEffect, useRef, useState } from 'react'
import { useBackground } from './visibility'
import { useLocale } from './i18n'
import { Dialog, useObjectURL } from './ui'
import type { Client } from './model'
import labels from './emoji/birds.json'
import './stickers.css'

export const birdIds = Array.from({ length: 24 }, (_, i) => 'bird-' + String(i + 1).padStart(2, '0'))
export function birdName(id: string, locale: keyof typeof labels) {
  return labels[locale][birdIds.indexOf(id)] || ''
}

const ink = '#181818',
  paper = '#fff'
function Heart({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <path
      transform={`translate(${x} ${y}) scale(${s})`}
      fill="#ff7485"
      d="M0 10C-4 6 -14 -1 -9 -7Q-5 -12 0 -6Q6 -12 10 -6C14 0 4 8 0 10Z"
    />
  )
}
function Sparkle({ x, y, s = 1 }: { x: number; y: number; s?: number }) {
  return (
    <path
      transform={`translate(${x} ${y}) scale(${s})`}
      d="M0 -9Q1 -1 7 0Q1 1 0 9Q-1 1 -7 0Q-1 -1 0 -9Z"
      fill="#ffda65"
    />
  )
}
function Face({ n }: { n: number }) {
  const happy = [1, 7, 10, 11, 12, 16, 20, 21, 23, 24].includes(n)
  const ordinary = (
    <>
      <ellipse cx="48" cy="53" rx="2.8" ry="4.2" fill={ink} />
      <ellipse cx="78" cy="53" rx="2.8" ry="4.2" fill={ink} />
    </>
  )
  return (
    <g strokeWidth="3.5">
      {n === 6 ? (
        <path d="M47 52q7 0 3 -5q-7 -6 -10 4q0 10 12 5M77 52q7 0 3 -5q-7 -6 -10 4q0 10 12 5" />
      ) : n === 18 ? (
        <g fill={paper}>
          <circle cx="45" cy="51" r="8" />
          <circle cx="80" cy="51" r="8" />
          <path d="M45 51h.5M80 51h.5" />
        </g>
      ) : n === 5 || n === 9 || n === 17 ? (
        <path d="M40 51q7 7 14 0M71 51q7 7 14 0" />
      ) : n === 8 ? (
        <>
          <path d="M41 52q6 -8 12 0" />
          <circle cx="78" cy="52" r="2.7" fill={ink} />
        </>
      ) : happy ? (
        <path d={n === 10 ? 'M40 47l12 7l-12 2M84 47l-12 7l12 2' : 'M40 54q6 -11 13 0M71 54q7 -11 13 0'} />
      ) : (
        ordinary
      )}
      {n === 2 && <path d="M41 47h14M71 47h14" />}
      {n === 3 && <path d="M71 40q8 -5 14 -1" />}
      {[1, 7, 12, 16, 23, 24].includes(n) && (
        <path strokeWidth="2.3" stroke="#ff8b83" d="M34 59l-2 5m7 -5l-2 5m49 -5l-2 5m7 -5l-2 5" />
      )}
      {[1, 11, 13, 16, 18].includes(n) ? (
        <path fill="#ffad43" d="M53 61Q62 52 72 61Q67 77 61 73Q56 72 53 61Z" />
      ) : (
        <path fill="#ffc454" d="M51 61Q53 58 58 58Q63 53 68 58Q74 58 74 61Q72 67 63 66Q54 67 51 61Z" />
      )}
    </g>
  )
}

function Prop({ n }: { n: number }) {
  switch (n) {
    case 1:
      return (
        <>
          <Sparkle x={17} y={35} />
          <Sparkle x={111} y={53} s={0.7} />
          <path d="M85 18l4 -9M94 24l10 -7" />
        </>
      )
    case 2:
      return <path d="M88 19h.1M99 19h.1M110 19h.1" strokeWidth="6" />
    case 3:
      return <path strokeWidth="5" d="M91 17q0 -12 13 -10q13 3 3 13l-6 5v4m0 9h.1" />
    case 4:
      return (
        <g transform="rotate(-18 66 89)" fill="#68c9eb">
          <path d="M34 86Q52 57 84 83L99 76L96 99L84 93Q52 112 34 86Z" />
          <path d="M52 75q8 11 0 22M67 82l7 6l-7 5M44 86h1" />
        </g>
      )
    case 5:
      return (
        <>
          <path fill="#ffe478" d="M95 7Q109 24 119 15Q112 41 94 30Q84 19 95 7Z" />
          <path d="M11 41h11L11 53h11M8 19h16L8 34h16" />
          <path fill="#9cafff" d="M19 81Q63 69 109 83L112 111Q62 115 15 109Z" />
          <path d="M40 85l-4 20M69 83l-4 22M96 86l-4 20" stroke={paper} strokeWidth="7" />
        </>
      )
    case 6:
      return (
        <>
          <path d="M18 47Q9 36 31 29M17 74C-19 112 123 82 118 58Q118 51 105 52M108 44l-8 9l11 4M87 105q26 -5 30 -17" />
          <Sparkle x={17} y={83} s={0.65} />
        </>
      )
    case 7:
      return (
        <>
          <Heart x={62} y={87} s={1.6} />
          <Heart x={19} y={33} s={0.75} />
          <Heart x={101} y={20} s={0.55} />
        </>
      )
    case 8:
      return (
        <>
          <path fill="#38b593" d="M83 28q8 -19 26 -17q15 2 11 16q-4 11 -18 10l-10 5l2 -9Z" />
          <path stroke={paper} d="M97 24l5 5l9 -11" />
        </>
      )
    case 9:
      return (
        <>
          <path fill="#7bd4ff" d="M41 54q-8 45 -18 53l17 1q10 -30 11 -52M75 55q2 33 12 53h17q-17 -23 -20 -55" />
          <path stroke={paper} strokeWidth="2" d="M45 63l-5 23M80 62l3 18" />
        </>
      )
    case 10:
      return (
        <path d="M91 12q1 10 -8 10M103 12q-1 10 9 10M83 31q9 0 8 9M112 31q-10 0 -9 9M12 56q-6 -6 2 -11q-6 -8 4 -8" />
      )
    case 11:
      return (
        <>
          <path d="M7 69h21M14 82h12M7 96h31M20 36l15 5" />
          <path fill="#ff735f" d="M23 50Q56 29 93 41L91 35Q63 20 25 43L5 35L20 48L8 57Z" />
        </>
      )
    case 12:
      return (
        <>
          <path fill={paper} d="M43 95Q52 68 61 74L63 96Q74 66 80 84L82 98" />
          <Sparkle x={98} y={29} />
          <Sparkle x={18} y={61} s={0.55} />
        </>
      )
    case 13:
      return (
        <g fill={paper}>
          <path d="M28 84q33 -19 65 0M35 79q5 -10 13 -1M53 75q5 -10 12 -1M71 76q5 -10 12 2M25 85h72Q91 108 71 108H51Q32 107 25 85ZM76 83l31 -27M81 84l34 -19" />
          <path d="M52 90v12M67 90v12" />
        </g>
      )
    case 14:
      return (
        <g fill={paper}>
          <path d="M77 78q22 -6 15 10q-4 7 -16 4M43 76h37l-3 23q-13 9 -31 0Z" />
          <ellipse fill={ink} cx="61.5" cy="76" rx="18.5" ry="4" />
          <path d="M92 59q10 -8 2 -17q-4 -8 4 -11" />
        </g>
      )
    case 15:
      return (
        <>
          <path fill="#b9d3ff" d="M8 79H120V112H8Z" />
          <path
            fill={paper}
            d="M27 81q0 -17 17 -11q13 5 4 14q-14 8 -21 -3ZM78 81q0 -17 17 -11q13 5 4 14q-14 8 -21 -3Z"
          />
        </>
      )
    case 16:
      return (
        <>
          <path fill="#ff8d76" d="M31 38L42 6L66 27Z" />
          <path d="M38 21l12 -5M34 29l22 -7" />
          <circle fill={ink} cx="41" cy="6" r="4" />
          <Sparkle x={99} y={23} />
          <path d="M9 36l4 8M109 57l7 -5M78 15l5 -6" />
        </>
      )
    case 17:
      return (
        <>
          <path fill="#ff8771" d="M23 72Q60 80 100 71L99 87L88 89L101 106L81 111L72 92Q38 93 23 87Z" />
          <path d="M30 75v11M48 76v13M67 76v13M86 75v12M101 12v22M91 17l20 12M91 29l20 -12M13 42l3 5l-5 8l4 5" />
        </>
      )
    case 18:
      return <path strokeWidth="6" d="M99 8l-2 17M95 34v.1M115 13l-6 15M106 37v.1" />
    case 19:
      return (
        <>
          <path fill="#ffce55" d="M7 37Q41 -3 83 10Q108 16 120 43Q98 36 87 43Q63 34 43 40Q24 34 7 37Z" />
          <path d="M65 9V4M65 9Q34 18 43 40M65 9Q87 15 87 43M105 41v55q1 8 -8 5M12 45l-4 11M114 56l-3 10M15 85l-4 8" />
        </>
      )
    case 20:
      return (
        <>
          <path d="M21 58Q27 8 62 10Q98 8 104 59" />
          <g fill={ink}>
            <rect x="14" y="48" width="16" height="30" rx="7" />
            <rect x="95" y="48" width="16" height="30" rx="7" />
            <ellipse cx="12" cy="31" rx="5" ry="3" />
          </g>
          <path d="M17 31V11l10 5M108 27V10l9 5" />
          <ellipse cx="104" cy="27" rx="4" ry="3" fill={ink} />
        </>
      )
    case 21:
      return (
        <>
          <path fill="#ffce55" d="M8 35L18 13L28 34L16 29L23 51ZM97 36L110 11L118 36L109 32L109 54Z" />
          <Sparkle x={65} y={12} s={0.55} />
        </>
      )
    case 22:
      return (
        <g fill={paper}>
          <path d="M7 84h17M13 95h19M5 105h27M36 99h49q16 0 18 -13L107 51h-12" />
          <circle cx="46" cy="104" r="10" />
          <circle cx="101" cy="104" r="10" />
          <path d="M43 104h6M98 104h6" />
        </g>
      )
    case 23:
      return (
        <>
          <path
            fill={paper}
            d="M28 86Q18 62 46 56Q64 52 50 76Q38 91 28 86ZM98 86Q108 62 80 56Q62 52 76 76Q88 91 98 86Z"
          />
          <Heart x={105} y={27} s={0.55} />
        </>
      )
    case 24:
      return (
        <>
          <path fill={paper} d="M40 79Q3 49 6 79Q12 96 42 91M85 79Q122 49 119 79Q113 96 83 91" />
          <Heart x={61} y={86} s={0.75} />
          <Heart x={23} y={28} s={0.5} />
        </>
      )
    default:
      return null
  }
}

export function BirdArt({ id }: { id: string }) {
  const n = birdIds.indexOf(id) + 1
  if (!n) return null
  const tilt = [3, 4, 6, 8, 11, 22].includes(n) ? (n === 3 ? -16 : 11) : n === 5 ? -8 : 0
  const raised = [1, 8, 11, 16, 21].includes(n)
  return (
    <svg
      data-bird={id}
      viewBox="0 0 126 120"
      xmlns="http://www.w3.org/2000/svg"
      fill="none"
      stroke={ink}
      strokeWidth="4.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <g transform={`rotate(${tilt} 63 66)`}>
        <path d="M43 98L39 109L28 110M78 98L83 109L94 110" strokeWidth="5.8" />
        <path
          fill={paper}
          d="M25 60Q26 31 53 27Q40 13 53 16L64 21Q67 8 72 25Q97 28 100 61Q120 102 69 104Q13 108 22 73Z"
        />
        <path fill="#eee9e1" d="M27 82Q49 111 97 86Q92 100 67 101Q34 103 27 82Z" stroke="none" />
        {raised ? (
          <path fill={paper} d="M28 63Q3 39 6 60Q10 78 31 83M96 67Q118 42 118 61Q118 76 96 83" />
        ) : (
          <path fill={paper} d="M26 64Q7 74 18 88Q28 96 43 80M97 64Q117 77 106 88Q96 96 82 80" />
        )}
        <Face n={n} />
      </g>
      <Prop n={n} />
    </svg>
  )
}

export function BirdSticker({ id }: { id: string }) {
  const locale = useLocale()
  const [open, setOpen] = useState(false)
  const title = birdName(id, locale)
  return (
    <>
      <button
        type="button"
        className="bird-sticker"
        aria-label={title}
        title={title}
        onClick={() => setOpen(true)}
      >
        <BirdArt id={id} />
      </button>
      {open && (
        <Dialog title={title} className="bird-lightbox" close={() => setOpen(false)}>
          <BirdArt id={id} />
        </Dialog>
      )}
    </>
  )
}

export async function birdFile(svg: SVGSVGElement) {
  const src = URL.createObjectURL(
    new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' }),
  )
  try {
    const image = new Image()
    image.src = src
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 504
    canvas.height = 480
    canvas.getContext('2d')!.drawImage(image, 0, 0, 504, 480)
    const file = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('图片转换失败'))), 'image/png'),
    )
    return new File([file], (svg.dataset.bird || 'sticker') + '.png', { type: file.type })
  } finally {
    URL.revokeObjectURL(src)
  }
}

export function StickerThumb({ client, id, full = false }: { client: Client; id: number; full?: boolean }) {
  const hidden = useBackground()
  const el = useRef<HTMLSpanElement>(null)
  const [blob, setBlob] = useState<Blob>()
  const [failed, fail] = useState(false)
  const src = useObjectURL(blob)
  useEffect(() => {
    let shown = false,
      rev = 0
    function load() {
      const version = ++rev
      if (hidden || !shown) {
        setBlob(undefined)
        return
      }
      fail(false)
      client
        .sticker(id, full)
        .then((value) => {
          if (version === rev) setBlob(value)
        })
        .catch(() => {
          if (version === rev) fail(true)
        })
    }
    const observer = new IntersectionObserver(([entry]) => {
      shown = entry.isIntersecting
      load()
    })
    observer.observe(el.current!)

    return () => {
      ++rev
      observer.disconnect()
    }
  }, [client, id, full, hidden])
  return (
    <span className="sticker-thumb" ref={el}>
      {src ? <img src={src} alt="" draggable={false} /> : failed ? '…' : null}
    </span>
  )
}
