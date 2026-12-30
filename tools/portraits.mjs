// Run with node tools/portraits.mjs. The 12 portraits in the original atlas stay untouched.
import sharp from 'sharp'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const ink = '#332737',
  white = '#fffbec',
  coral = '#ff716c',
  gold = '#ffcf48'
const outline = (line, width) => `stroke="${line}" stroke-width="${width}"`
const path = (d, fill, line = ink, w = 3.4) => `<path d="${d}" fill="${fill}" ${outline(line, w)}/>`
const paint = (d, fill) => path(d, fill, 'none')
const pen = (d, line = ink, w = 3.4) => path(d, 'none', line, w)
const oval = (x, y, a, b, fill, line = 'none', w = 3.4) =>
  `<ellipse cx="${x}" cy="${y}" rx="${a}" ry="${b}" fill="${fill}" ${outline(line, w)}/>`
const dot = (x, y, r, fill = ink, line, w) => oval(x, y, r, r, fill, line, w)
const group = (transform, ...parts) => `<g transform="${transform}">${parts.join('')}</g>`
const tilt = (deg, ...parts) => group(`rotate(${deg} 64 64)`, ...parts)
const eye = (x, y, r = 5) => oval(x, y, r, r * 1.26, ink) + dot(x - r * 0.31, y - r * 0.47, r * 0.31, white)
const blush = (x, y) => oval(x, y, 7.2, 4.2, '#ff777d')
const sparkle = (x, y, r = 8, c = white) =>
  group(`translate(${x} ${y}) scale(${r / 10})`, paint('M0-11Q1-2 10 0Q1 2 0 11Q-1 2-10 0Q-1-2 0-11', c))
const shine = (d) => pen(d, white, 3.5)
const cards = []
function card(id, name, background, ...art) {
  cards.push({ id, name, background, art: art.join('') })
}

card(
  12,
  '泡泡鸭',
  '#61d6db',
  oval(65, 114, 46, 9, '#32abb9'),
  tilt(
    -9,
    path(
      'M28 77Q17 59 29 42Q38 29 55 28Q44 14 52 13Q59 12 65 21Q66 10 74 13Q80 16 73 27C109 30 120 82 94 96Q80 106 53 104Q33 102 28 77Z',
      '#ffda47',
    ),
    paint('M32 83Q49 98 86 89Q103 83 104 59Q111 101 71 103Q45 106 32 83', '#ffb331'),
    path(
      'M45 93C40 82 28 74 18 76Q14 78 21 87Q10 88 18 97Q25 106 46 106Q72 114 95 103Q108 96 105 85Q100 76 89 89',
      '#ffda47',
    ),
    pen('M91 94Q96 87 103 87', '#da8429', 3),
    shine('M34 49Q37 41 46 38'),
    blush(34, 68),
    blush(93, 68),
    eye(44, 58, 6.3),
    eye(82, 58, 6.3),
    path('M46 70Q60 56 77 67Q88 72 77 78Q69 89 54 82Q41 80 41 74Q41 71 46 70Z', '#ff8b32'),
    pen('M47 74Q60 78 75 72', '#9d4522', 2.5),
  ),
  pen('M17 108Q26 114 39 109M79 113Q89 116 103 109', white),
  dot(20, 36, 7, '#adf6f1', white, 2),
  dot(17, 34, 2, white),
  dot(105, 31, 4, white),
  sparkle(114, 50, 6),
)

card(
  13,
  '耳机熊猫',
  '#ff9a86',
  tilt(
    8,
    pen('M21 70C12 1 112 0 109 67', ink, 10),
    pen('M21 70C12 1 112 0 109 67', '#8570d7', 5),
    dot(30, 39, 18, ink),
    dot(97, 39, 18, ink),
    path('M30 131Q27 93 61 90Q100 85 101 133', ink),
    path('M18 72C20 48 30 30 61 29C93 26 108 51 109 74C110 115 11 118 18 72', white),
    paint('M21 80Q64 116 107 77Q105 104 62 104Q28 103 21 80', '#ecd4cd'),
    group('rotate(30 42 65)', oval(42, 65, 12, 16, ink)),
    group('rotate(-30 83 65)', oval(83, 65, 12, 16, ink)),
    pen('M37 65Q42 59 46 65M78 65Q82 59 87 65', white, 3),
    blush(33, 81),
    blush(93, 81),
    oval(62, 72, 6, 4, ink),
    path('M55 81Q62 85 70 81Q63 97 55 81', coral, ink, 2.7),
    path('M22 56Q8 54 8 71Q9 91 23 89Q29 81 25 60Z', '#9575ee'),
    path('M102 57Q118 52 118 74Q117 93 102 89Q96 81 102 57', '#9575ee'),
    pen('M15 65L15 77M110 64L110 78', '#c9b7ff', 4),
  ),
  sparkle(100, 23),
  sparkle(26, 100, 7),
)

card(
  14,
  '柴犬队长',
  '#b0e9bc',
  tilt(
    -10,
    path('M31 130L41 91H88L101 130', '#fdaf48'),
    path('M31 93Q59 102 93 90L84 102L62 118Z', coral),
    path(
      'M24 61Q16 11 30 16Q43 19 53 33L78 32Q97 10 103 21Q108 30 102 58Q123 91 88 100Q45 112 22 91Q9 81 24 61Z',
      '#f89940',
    ),
    paint('M27 28Q27 47 31 49L44 38Z M98 29L85 39L97 49Z', '#ffcab1'),
    paint('M19 78Q25 61 46 75Q65 54 82 75Q99 63 107 76Q111 98 68 101Q24 102 19 78', white),
    pen('M36 51L43 48M81 48L88 51', white, 5),
    eye(42, 62),
    eye(83, 62),
    path('M54 71Q63 66 71 71Q66 83 61 80Z', ink),
    path('M52 82Q63 88 74 82Q73 98 62 96Q53 96 52 82', coral),
    pen('M47 79Q54 87 63 79Q72 87 78 79'),
    blush(30, 74),
    blush(95, 74),
  ),
  sparkle(15, 51),
  sparkle(111, 86, 7),
)

card(
  15,
  '发条兔',
  '#baa5f3',
  tilt(
    8,
    pen('M95 70L106 46', ink, 6),
    dot(101, 42, 7, gold, ink, 3),
    dot(114, 48, 7, gold, ink, 3),
    path('M28 58C2 6 35 3 49 45L59 44C59 -2 99 2 79 50C115 65 104 112 60 110Q5 108 19 69Z', white),
    pen('M30 26L39 45M75 23L69 42', '#ff999d', 6),
    paint('M19 85Q38 109 87 95Q96 90 99 84Q98 108 59 109Q24 107 19 85', '#f8d8d6'),
    path('M42 107L29 99Q20 97 25 116L43 111L57 120Q63 109 57 102Z', coral),
    dot(42, 109, 5, gold, ink, 2.5),
    eye(42, 74, 6),
    pen('M72 73L82 68M72 73L82 77', ink, 4),
    blush(33, 86),
    blush(84, 84),
    pen('M54 84Q58 91 62 84Q66 91 70 84', ink, 2.8),
  ),
  sparkle(93, 22),
  sparkle(109, 84, 6),
)

card(
  16,
  '困困水豚',
  '#8bd9cc',
  tilt(
    -4,
    path('M16 108Q22 65 35 50Q51 29 83 37Q101 41 112 67L115 108Q62 120 16 108', '#bd7648'),
    path('M33 55C8 49 28 21 43 42M93 45C103 28 118 49 102 58', '#9c583c'),
    path('M44 47Q63 33 88 44', '#bd7648', '#bd7648'),
    path('M26 90Q23 69 52 66Q74 65 77 84Q80 105 52 105Q29 106 26 90', '#955237'),
    pen('M31 62L42 63M76 62L89 61', ink, 4),
    pen('M41 77L44 80M57 76L54 80M49 83V89M42 91Q49 89 56 91', ink, 3),
    blush(89, 75),
    path('M45 31Q43 18 61 17Q79 16 79 30Q80 40 62 40Q46 41 45 31', '#ff9629'),
    path('M62 18Q64 4 80 12Q74 20 62 18', '#61bc67', ink, 2.7),
    shine('M52 27L55 24'),
  ),
  paint('M0 104Q24 98 45 105T96 104T140 104V140H0', '#4cbdbf'),
  shine('M15 104Q29 101 43 106M82 107L106 103'),
  pen('M11 79Q21 74 16 64M109 37Q117 30 111 25', white),
)

card(
  17,
  '墨镜蛙',
  '#ffd971',
  tilt(
    6,
    path(
      'M24 58C13 30 39 13 59 36L70 35C90 13 114 30 106 59Q129 89 91 102Q67 112 33 101Q0 86 24 58',
      '#87d468',
    ),
    paint('M20 82Q37 68 62 75Q94 67 109 80Q107 103 64 104Q28 103 20 82', '#cff183'),
    path(
      'M14 48Q35 43 60 49L67 49Q91 43 113 48L108 54Q104 74 88 74Q70 75 68 55L60 55Q55 76 38 74Q20 72 19 54Z',
      '#29263f',
    ),
    pen('M31 54L27 60M41 54L32 66M87 54L80 63M97 54L87 66', '#8fc8ed', 3.4),
    pen('M41 84Q65 94 90 80'),
    blush(29, 82),
    blush(99, 80),
    dot(60, 73, 1.8),
    dot(69, 73, 1.8),
  ),
  sparkle(100, 47, 9),
  sparkle(23, 32, 8),
  sparkle(79, 109, 7),
)

card(
  18,
  '草莓牛奶',
  '#fbb6cc',
  tilt(
    -10,
    pen('M74 41V16L91 10', ink, 10),
    pen('M74 41V16L91 10', '#7bd2cd', 5),
    path('M26 50L41 29V22H89V31L104 52V102L88 114H26Z', '#fff5e2'),
    path('M26 50L41 29H89L88 50Z', '#ff788c'),
    path('M88 50L89 29L104 52V102L88 114Z', '#ef869c'),
    paint('M28 91Q35 84 45 92T65 91T86 93V112H28Z', '#ff92a4'),
    eye(42, 68),
    eye(72, 68),
    blush(36, 79),
    blush(78, 79),
    pen('M51 77Q57 84 63 77'),
    path('M47 99Q45 90 56 93Q70 90 65 99Q57 117 47 99Z', '#ed365e', ink, 2.5),
    pen('M52 90L56 93L61 89', '#488458', 3.7),
    shine('M40 41L63 41'),
  ),
  sparkle(108, 33, 9),
  sparkle(15, 76, 7),
)

card(
  19,
  '蛋黄吐司',
  '#91d8e6',
  tilt(
    11,
    path('M25 60C-16 21 75 5 104 28Q125 45 105 61L105 100Q105 112 91 112H38Q25 112 25 101Z', '#c46b32'),
    path('M31 58C-8 17 131 12 99 56V99Q98 105 92 105H38Q30 104 31 98Z', '#ffda8a', '#ef9b44', 3.7),
    path(
      'M36 64C28 46 49 34 65 43C89 36 99 47 94 67C107 85 85 100 71 93C60 105 26 96 36 76Z',
      white,
      '#b26a30',
      2.4,
    ),
    dot(64, 69, 21, '#ffb51b', '#e68e0d', 2.8),
    shine('M50 62L55 56'),
    eye(54, 69, 3.7),
    eye(75, 69, 3.7),
    oval(64, 76, 4, 5, ink),
    pen('M39 36L43 34M84 32L87 33M41 98L45 98', '#c47a31', 3),
  ),
  sparkle(19, 79),
  sparkle(106, 36),
)

card(
  20,
  '西瓜冲浪手',
  '#8be3e9',
  paint('M0 71Q34 103 64 79T128 74V128H0', '#24b8d5'),
  tilt(
    -14,
    oval(64, 102, 56, 11, '#ffcc42', ink, 3),
    pen('M34 105L85 105', white),
    pen('M51 82L42 97L32 97M69 81L77 97H87', ink, 5),
    path('M18 63L61 17Q64 14 68 19L107 71Q68 120 18 63', '#63c96c'),
    path('M24 60L62 18Q65 15 68 20L102 66Q68 104 24 60', white, 'none'),
    paint('M29 56L63 19Q64 18 66 20L98 61Q69 93 29 56', '#ff6266'),
    pen('M19 65L13 51L17 43M104 72L117 58L114 53', ink, 4.2),
    eye(48, 56, 4.2),
    pen('M75 53Q80 48 84 55', ink, 4),
    path('M56 61L74 62Q65 79 56 61', ink),
    oval(65, 67, 4.4, 2.5, coral),
    pen('M62 32L62 36M40 64L42 67M88 61L87 64', ink, 3.5),
  ),
  shine('M15 88Q23 84 30 88M90 112L100 108'),
  dot(104, 39, 3, white),
)

card(
  21,
  '饭团忍者',
  '#f2846d',
  tilt(
    -7,
    path('M83 54Q113 48 115 28Q103 30 94 40L110 20Q85 21 83 54', '#d93a42'),
    path('M45 29C56 11 72 12 84 29L111 77Q123 105 99 110Q64 115 28 110Q5 106 17 78Z', white),
    paint('M17 87Q30 109 89 101Q109 99 112 84Q119 110 95 109Q59 113 27 108Q12 105 17 87', '#ebd9cd'),
    path('M31 52Q64 42 96 51L106 70Q65 62 22 70Z', '#34384d'),
    path('M47 111V87Q47 82 53 82H76Q81 82 81 87V111Z', '#30444a'),
    pen('M42 57L53 60M84 56L74 60', white, 4),
    blush(35, 76),
    blush(91, 76),
    pen('M55 34L58 31M71 36L73 39M25 88L28 91M100 87L99 92', '#d5b799', 3),
  ),
  sparkle(23, 33, 10),
  sparkle(111, 83, 6),
)

card(
  22,
  '汽水小鲸',
  '#a3e9df',
  tilt(
    -7,
    path(
      'M93 76Q99 79 103 69Q90 67 89 54Q103 49 109 62Q115 48 124 52Q125 67 114 71Q109 111 58 110Q9 112 9 78Q9 44 48 40Q83 37 93 76Z',
      '#518fe4',
    ),
    paint('M11 83Q26 92 53 89Q97 85 106 84Q96 106 58 108Q16 110 11 83', white),
    path('M62 87Q70 106 86 101Q93 96 78 84', '#518fe4'),
    eye(32, 70, 6.5),
    blush(27, 82),
    pen('M41 79Q48 84 54 77'),
    shine('M24 55Q33 48 44 48'),
    path(
      'M49 36Q29 27 32 20Q39 12 49 36M54 36Q55 9 65 12Q75 17 54 36M60 36Q76 24 81 30Q85 38 60 36',
      '#3bb4e7',
      '#3b6395',
      2.6,
    ),
  ),
  dot(20, 36, 5, '#d9ffff', white, 2.5),
  dot(99, 35, 4, white),
  sparkle(92, 22, 6),
)

card(
  23,
  '披萨小子',
  '#ccb0f7',
  tilt(
    12,
    path('M20 39Q60 15 110 39L73 108Q66 121 58 108L41 77L41 84Q38 93 34 86L34 65Z', '#ffce48'),
    path('M22 44C10 51 7 35 17 29Q62 3 112 30Q122 38 114 46Q108 49 100 43Q59 26 22 44Z', '#dd8136'),
    pen('M26 32Q39 25 51 25', '#ffd18b', 4),
    dot(46, 46, 9, '#ef5752', '#ba3b3b', 2.2),
    dot(89, 54, 8, '#ef5752', '#ba3b3b', 2.2),
    dot(63, 93, 7, '#ef5752', '#ba3b3b', 2.2),
    pen('M62 49L68 43M41 71L46 76M81 76L78 79', '#52945b', 4),

    eye(50, 63, 4.8),
    eye(76, 63, 4.8),
    path('M55 71H71Q63 86 55 71', coral, ink, 3),
  ),
  sparkle(106, 80, 9),
  sparkle(20, 63, 7),
)

const petals = Array.from({ length: 10 }, (_, i) => tilt(i * 36, oval(64, 32, 14, 22, white, ink, 3)))
card(
  24,
  '太阳花',
  '#81ca9d',
  path('M62 128V92H70V128', '#3f8c58'),
  path('M64 119Q34 123 28 99Q55 93 64 119M68 123Q73 99 101 102Q93 125 68 123', '#64af4b'),
  tilt(
    -7,
    ...petals,
    dot(64, 64, 32, gold, ink),
    pen('M43 61Q48 51 54 61M75 61Q80 51 85 61', ink, 4.1),
    path('M52 69Q64 73 76 69Q73 86 64 86Q54 85 52 69', ink),
    paint('M56 79Q64 74 72 79Q64 90 56 79', coral),
    blush(43, 71),
    blush(85, 71),
  ),
  sparkle(19, 31),
  sparkle(105, 91, 6),
)

card(
  25,
  '蘑菇精灵',
  '#b6deda',
  tilt(
    -9,
    path('M17 70Q22 16 65 16Q102 16 112 67Q117 83 66 84Q13 83 17 70', '#ff6155'),
    path('M18 72Q46 57 111 68Q103 87 62 84Q17 84 18 72', '#c14843'),
    path('M39 68Q31 83 32 98C34 117 93 119 96 96Q96 82 85 66Q62 62 39 68', '#fff1ca'),
    paint('M40 69Q61 64 85 68L88 75Q58 72 37 80Z', '#f5c997'),
    eye(48, 86, 4.7),
    eye(78, 86, 4.7),
    blush(42, 94),
    blush(86, 94),
    pen('M57 93Q64 87 71 93', ink, 3),
    oval(63, 39, 14, 12, white),
    oval(31, 54, 7, 9, white),
    oval(96, 47, 8, 10, white),
    dot(43, 33, 4, white),
  ),
  sparkle(17, 81),
  sparkle(95, 22, 9),
)

card(
  26,
  '仙人掌',
  '#ffc49d',
  tilt(
    4,
    path(
      'M38 99V84Q9 83 9 56Q9 42 20 42Q29 42 29 56Q30 66 38 65V47C38 9 88 10 88 46V69Q98 69 99 57Q100 47 109 49Q125 55 113 77Q106 88 88 88V100Z',
      '#55be85',
    ),
    pen('M53 35Q42 46 49 91M76 35Q83 44 77 92M17 52L19 62M110 58Q110 71 103 74', '#9ede89', 3.8),
    pen('M34 40L41 43M29 84L31 79M85 52L92 48M97 85L100 91M58 27L54 20', '#367154', 2.8),
    eye(52, 58, 4.7),
    eye(74, 58, 4.7),
    path('M57 68H70Q68 80 61 78Q56 76 57 68', coral, ink, 2.7),
    path('M33 93H94L88 126H39Z', '#e66449'),
    path('M29 91H98V101H29Z', '#fe8c59'),
    pen('M43 107L50 113L57 107L64 113L71 107L78 113L84 108', '#ffc16a', 3),
    path(
      'M69 29C55 24 61 11 71 17C73 4 86 12 82 20C94 17 94 31 84 30C87 40 75 40 74 33C66 40 60 32 69 29',
      '#ff7193',
      ink,
      2.7,
    ),
    dot(76, 26, 4, gold),
  ),
  sparkle(27, 30),
  sparkle(100, 36, 6),
)

card(
  27,
  '桃气猫',
  '#ffebaf',
  tilt(
    -8,
    path('M65 43Q73 10 101 15Q93 43 65 43', '#76bb67'),
    pen('M67 41L86 25', '#397957', 2.6),
    path('M64 42Q65 15 39 14Q35 35 64 42', '#85cd6a'),
    path(
      'M22 58L23 32Q26 27 47 40Q57 38 65 44Q73 35 84 39Q102 25 104 33L102 57Q121 88 85 102L65 114Q60 116 43 105Q5 91 22 58',
      '#ff979f',
    ),
    paint('M20 72Q35 57 52 68Q63 54 75 67Q100 60 106 78Q105 94 81 102L64 112Q19 95 20 72', '#ffccbd'),
    paint('M28 39L30 51L39 44Z M97 39L87 45L96 51Z', '#cf5666'),
    pen('M65 45L68 52', '#e36c7c', 3),
    eye(44, 68, 5.2),
    eye(83, 68, 5.2),
    path('M59 76H68L64 80Z', ink, ink, 2),
    pen('M52 82Q60 88 64 80Q68 88 75 82', ink, 3),
    pen('M14 74L29 78M15 84L29 83M98 77L114 72M99 83L113 84', ink, 2.5),
  ),
  sparkle(17, 49, 7),
  sparkle(98, 93, 8),
)

card(
  28,
  '雨云',
  '#8e8ce9',
  tilt(
    6,
    path('M31 90C2 89 2 52 28 51C27 22 65 12 78 36C97 27 110 46 105 58C126 63 120 89 99 90Z', '#fcf7ff'),
    paint('M15 75Q29 85 45 79Q65 89 80 79Q98 88 115 73Q112 90 95 88L31 88Q20 88 15 75', '#c5d5fc'),
    pen('M38 54L48 49M73 49L83 54', ink, 3),
    eye(44, 62, 4.8),
    eye(76, 62, 4.8),
    oval(60, 74, 5, 6.2, ink),
    path('M42 66Q31 73 32 85Q40 93 46 85L47 67M73 67L74 85Q82 93 88 85Q87 74 78 66', '#6dc3fe', '#4467b4', 2.8),
    path('M60 86L48 103H59L55 121L77 98H66L73 86Z', gold),
    pen('M28 98L23 106M95 98L89 109', '#94e7ff', 5),
  ),
  sparkle(95, 25),
  sparkle(18, 42, 6),
)

card(
  29,
  '星星旅人',
  '#46518d',
  dot(65, 65, 52, '#808bda', '#d0c9ff', 3),
  tilt(
    -12,
    path(
      'M64 16Q71 14 83 44L110 49Q120 51 108 64L92 79L96 103Q96 115 83 108L63 96L40 107Q29 111 32 97L36 78L17 59Q11 49 25 48L47 44Q57 15 64 16',
      gold,
    ),
    paint('M34 104L39 89Q64 82 91 73L89 78L94 104Q84 108 63 93Z', '#ffab38'),
    shine('M59 36L63 27'),
    eye(48, 62, 5.3),
    pen('M72 64L81 58M72 64L81 67', ink, 4),
    blush(41, 74),
    blush(85, 74),
    pen('M56 71Q62 78 69 71'),
    path('M20 82Q-1 108 67 88Q107 76 119 56Q123 74 72 94Q-3 119 20 82', '#fba8d9', '#533761', 2.5),
  ),
  sparkle(21, 37, 8),
  sparkle(97, 24, 7),
  dot(111, 87, 3, white),
  dot(42, 18, 2, white),
)

card(
  30,
  '篮球少年',
  '#98c6ef',
  tilt(
    -9,
    dot(64, 62, 46, '#f48039', ink),
    pen(
      'M64 16Q53 32 54 44M64 108L66 91M23 40Q39 33 45 20M83 21Q86 34 106 42M21 77Q31 75 34 96M107 78Q90 81 90 99',
      '#984227',
      3.8,
    ),
    path('M19 39Q61 25 109 39L112 54Q61 43 16 54Z', white),
    pen('M20 46Q54 35 108 46', '#dd4045', 4),
    eye(44, 67, 5.5),
    eye(81, 67, 5.5),
    pen('M36 55L49 59M77 59L89 54', ink, 3.2),
    path('M48 78Q63 83 82 73Q73 97 57 90Q51 86 48 78', white),
    pen('M28 71L32 67M34 75L37 72M90 70L94 66M95 74L99 70', '#cd4231', 2.6),
  ),
  sparkle(22, 30),
  sparkle(105, 91),
  pen('M37 112L59 115M86 12L99 17', white, 2.8),
)

card(
  31,
  '滑板幽灵',
  '#f597b9',
  tilt(
    -10,
    dot(33, 108, 6, ink),
    dot(84, 108, 6, ink),
    dot(33, 108, 2, white),
    dot(84, 108, 2, white),
    path('M10 90Q25 97 91 96Q103 96 109 90Q119 91 110 100Q104 104 83 104H29Q13 104 10 90', '#6acf95'),
    path(
      'M21 85Q35 77 33 53C32 9 96 6 98 49Q99 66 109 72Q116 78 105 81Q94 83 88 78Q93 95 80 96Q69 97 64 84Q56 98 48 94L43 86Q25 96 21 85',
      '#fffafb',
    ),
    paint('M29 86Q46 72 43 55Q47 83 65 80Q77 94 87 82Q84 103 65 81Q53 96 44 83Z', '#dfd5f6'),
    path('M37 68Q23 67 19 56Q17 52 12 57Q7 71 28 79', '#fffafb', ink, 3.2),
    path('M34 47Q31 20 61 16Q82 15 90 33L112 34Q116 45 95 43Q58 39 34 47', '#8660d7'),
    pen('M64 19Q76 23 76 37', '#cab4ff', 2.8),
    dot(60, 16, 4, '#7958b8', ink, 2),
    eye(59, 55),
    eye(85, 56),
    blush(50, 64),
    blush(93, 64),
    oval(72, 64, 5, 6, ink),
  ),
  sparkle(23, 36),
  sparkle(103, 31, 6),
)

card(
  32,
  '网球新星',
  '#5dbaaa',
  pen('M5 89L42 125M19 8L124 113', white, 3.5),
  tilt(
    12,
    dot(64, 65, 46, '#d6ec5b', ink),
    pen('M21 53Q39 62 25 86M107 49Q90 60 105 84', white, 5.3),
    path('M19 52Q22 21 65 19Q100 18 108 45L76 42Z', '#f481a5'),
    path('M19 45Q56 28 108 43Q119 49 105 53Q69 44 23 55Q12 55 19 45', '#ffb6ce'),
    pen('M26 48Q50 40 69 41', white, 3),
    eye(48, 67, 6),
    eye(82, 67, 6),
    blush(41, 80),
    blush(89, 80),
    path('M56 78Q64 82 74 78Q75 89 66 90Q57 89 56 78', ink),
    oval(66, 86, 5, 2.7, coral),
    sparkle(77, 30, 7),
  ),
  sparkle(20, 31, 7),
  sparkle(105, 88, 8),
)

card(
  33,
  '潜水企鹅',
  '#72d1ed',
  tilt(
    -5,
    path('M21 101L22 64Q21 19 63 19Q104 19 105 68V98Q91 129 21 101', '#33374f'),
    path('M31 113Q24 53 64 57Q100 52 97 113Q62 126 31 113', white),
    path('M29 83L22 86Q10 88 10 72V26H19V70Q19 77 27 76', '#ff9566'),
    path('M9 25H20V34H9Z', gold, ink, 2.5),
    path('M21 50Q25 36 63 39Q103 36 107 50Q116 83 85 81L63 76L41 81Q12 82 21 50', gold),
    path('M29 53Q35 42 63 46Q97 41 100 56Q102 77 85 74L63 69L42 74Q24 75 29 53', '#abebf9', ink, 2.5),
    eye(45, 60, 6),
    eye(82, 60, 6),
    pen('M35 54L40 50M72 53L77 49', white, 3),
    path('M49 82Q61 70 77 82Q61 99 49 82', '#ff943b'),
    blush(40, 87),
    blush(87, 87),
  ),
  dot(105, 32, 7, '#bbf4ff', white, 2.4),
  dot(92, 17, 3, white),
  shine('M7 103Q26 96 45 105T82 104T122 104'),
)

card(
  34,
  '唱片精灵',
  '#fcaf7c',
  tilt(
    8,
    dot(62, 65, 47, '#35354e', ink),
    ...[41, 35, 29].map((r) => dot(62, 65, r, 'none', '#60607e', 1.6)),
    paint('M39 27L61 65L22 46Z M86 103L62 65L102 85Z', '#8884bd'),
    dot(62, 65, 26, '#ff718c', ink),
    pen('M45 63Q49 54 54 63M69 63Q74 54 78 63', ink, 3.7),
    path('M53 71Q62 76 71 71Q62 87 53 71', ink),
    dot(62, 66, 2.5, white),
    path(
      'M86 24L110 15V46Q110 54 101 55Q89 54 94 45Q96 42 103 42V27L93 31V53Q91 63 80 61Q70 56 78 49Q81 47 86 47Z',
      gold,
      ink,
      2.7,
    ),
  ),
  sparkle(16, 46),
  sparkle(102, 89, 10),
  sparkle(39, 19, 6),
)

card(
  35,
  '小火焰',
  '#7a79d2',
  tilt(
    5,
    path(
      'M60 113C27 113 6 89 26 49Q29 66 39 61C25 38 52 28 47 10Q82 18 82 48Q92 44 91 31C132 75 104 115 60 113',
      '#ff6949',
    ),
    path(
      'M64 110Q21 106 37 70Q46 78 52 66Q60 55 58 40Q81 49 77 68Q87 71 91 61Q109 106 64 110',
      '#ffd354',
      'none',
    ),
    eye(50, 78, 5.4),
    eye(79, 78, 5.4),
    blush(42, 89),
    blush(88, 88),
    pen('M58 88Q65 95 72 87', ink, 3.5),
    shine('M55 22Q66 28 68 35'),
    paint('M23 42Q10 36 24 22Q28 30 23 42M106 44Q102 31 112 28Q115 41 106 44', gold),
  ),
  sparkle(87, 22, 7),
  sparkle(17, 79, 7),
)

// Supersampling keeps small curved strokes legible. Subtle paper grain is seeded per portrait.
async function render({ id, art, background }) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="512" height="512" viewBox="0 0 128 128" stroke-linecap="round" stroke-linejoin="round">
    <defs>
      <linearGradient id="light" x1=".35" y1="0" x2=".67" y2="1">
        <stop stop-color="#fff4bc" stop-opacity=".27"/>
        <stop offset=".5" stop-color="#fff2d6" stop-opacity="0"/>
        <stop offset="1" stop-color="#8d396c" stop-opacity=".14"/>
      </linearGradient>
      <g id="drawing">${art}</g>
      <filter id="shade" x="-20%" y="-20%" width="140%" height="140%">
        <feGaussianBlur in="SourceAlpha" stdDeviation="1.6"/>
        <feOffset dy="3"/>
        <feColorMatrix values="0 0 0 0 .25 0 0 0 0 .12 0 0 0 0 .24 0 0 0 .21 0"/>
      </filter>
    </defs>
    <rect width="128" height="128" fill="${background}"/>
    <use xlink:href="#drawing" filter="url(#shade)"/>
    <use xlink:href="#drawing"/>
    <rect width="128" height="128" fill="url(#light)"/>
  </svg>`
  const pixels = await sharp(Buffer.from(svg)).resize(128).removeAlpha().raw().toBuffer()
  let seed = id
  for (let i = 0; i < pixels.length; i += 3) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const grain = (seed >>> 29) - 4
    for (let c = i; c < i + 3; c++) pixels[c] = Math.max(0, Math.min(255, pixels[c] + grain))
  }
  return sharp(pixels, { raw: { width: 128, height: 128, channels: 3 } })
    .webp({ quality: 91, smartSubsample: true })
    .toBuffer()
}

// Decode the exported WebPs for both previews to include compression effects.
async function circularPreview(bytes, size) {
  const mask = Buffer.from(
    `<svg width="${size}" height="${size}" viewBox="0 0 128 128"><circle cx="64" cy="64" r="64"/></svg>`,
  )
  return sharp(bytes)
    .resize(size)
    .composite([{ input: mask, blend: 'dest-in' }])
    .png()
    .toBuffer()
}

await mkdir('public/art', { recursive: true })
await mkdir('output', { recursive: true })
const sheet = []
for (const [i, card] of cards.entries()) {
  if (card.id !== 12 + i) throw new Error('Unexpected portrait ID ' + card.id)
  const filename = 'public/art/avatar-' + card.id + '.webp'
  const bytes = await render(card)

  await writeFile(filename, bytes)
  const left = (i % 6) * 164 + 18,
    top = Math.floor(i / 6) * 200 + 14
  const label = Buffer.from(
    `<svg width="50" height="40"><text x="25" y="29" fill="#4a425c" text-anchor="middle" font-family="Arial" font-size="22" font-weight="bold">${card.id}</text></svg>`,
  )
  sheet.push(
    { input: await circularPreview(bytes, 128), left, top },
    { input: await circularPreview(bytes, 40), left: left + 18, top: top + 136 },
    { input: label, left: left + 62, top: top + 136 },
  )
  console.log(card.id, card.name, bytes.length)
}
await sharp({ create: { width: 984, height: 800, channels: 3, background: '#fbf8f4' } })
  .composite(sheet)
  .png()
  .toFile('output/portraits.png')
