import type { Client, Incoming, Member, Message, Post, Query, Room, User } from './model'
import { asset, uuid } from './model'

const names = ['小满', '林屿', '橘子', '夏禾', '阿野', '苏打', '毛球', '川川', '安安', '迟雨', '小周', '栗子']
const samples: [string, number, number[], number, number, string][] = [
  ['周末出逃计划', 0, [0, 4, 2, 1, 5, 7, 3, 6], 0, 1, ''],
  ['山野徒步社', 1, [7, 4, 1, 5, 2, 3, 11], 3, 9, '川川：周日的路线图发群里啦'],
  ['楼下咖啡馆', 2, [3, 2, 1, 0], 0, 26, '夏禾：今天有新到的埃塞豆子'],
  ['胶片冲洗室', 5, [5, 3, 1, 7, 9], 2, 67, '苏打：这一卷的颜色真好看'],
  ['耳机分你一半', 4, [10, 1, 0, 5], 0, 154, '小周：这场 Live 听了好多次'],
  ['夜猫子俱乐部', 3, [2, 1, 11, 3, 6], 0, 1500, '橘子：有人还醒着吗'],
  ['一人一本书', 8, [9, 7, 1, 4, 2], 0, 1690, '迟雨：下次读《小王子》吧'],
  ['露营研究所', 6, [4, 2, 1, 7], 0, 3690, '阿野：帐篷和天幕都收好啦'],
]

// The preview runs entirely in memory. It never shares a token, a database or a socket with real rooms.
export class Preview implements Client {
  demo = true
  key = 'preview'
  base = ''
  private people: Member[] = names.map((name, avatar) => ({
    name,
    id: avatar + 1,
    avatar,
    online: [0, 1, 2, 4, 5].includes(avatar),
  }))
  user: User = this.people[1]
  private members = new Map<number, Member[]>()
  private messages = new Map<number, Message[]>()
  private photos = new Map<number, File>()
  private items: Room[] = []
  private id = 0
  private nextRoom = 0
  constructor() {
    const now = Date.now()
    for (const [name, cover, people, unread, minutes, stub] of samples) {
      const room = this.newRoom(
        name,
        cover,
        people.map((p) => this.people[p]),
        now - 86400000 * 5,
      )
      const at = now - minutes * 60000
      if (cover === 0) {
        this.append(room, 0, '周六天气不错，要不要一起去看海？', at - 12 * 60000)
        this.append(room, 4, '', at - 10 * 60000, true)
        this.append(room, 4, '这个路口能拍到海边的小火车。', at - 10 * 60000 + 8000)
        this.append(room, 1, '好呀，我带相机和胶卷 📷', at - 7 * 60000)
        this.append(room, 2, '那我带咖啡，几点出发？', at - 3 * 60000)
        this.append(room, 1, '九点，老地方集合～', at)
      } else {
        const [author, text] = stub.split('：')
        const friend = names.indexOf(author)
        if (cover === 1) {
          this.append(room, 4, '这次想走一条轻松一点的线。', at - 30 * 60000)
          this.append(room, 7, '从水库往上，沿着溪谷走，正好可以野餐。', at - 18 * 60000)
        } else if (cover === 2) {
          this.append(room, 1, '下午去坐一会儿，有人来吗？', at - 60000)
        } else if (cover === 5) {
          this.append(room, 7, '上次扫街的照片刚洗出来。', at - 120000)
          this.append(room, 7, '', at - 60000, true)
        } else {
          this.append(room, 1, ['我来了。', '那就这么说定了。', '周末见！'][cover % 3], at - 45 * 60000)
        }
        this.append(room, friend, text, at)
      }
      room.unread = unread
    }
  }
  private newRoom(name: string, cover: number, members: Member[], createdAt = Date.now()) {
    const id = ++this.nextRoom
    const room: Room = {
      name,
      code: 'DEMO' + String(id).padStart(8, '0'),
      cover,
      id,
      ownerId: members[0].id,
      createdAt,
      memberCount: members.length,
      onlineCount: members.filter((i) => i.online).length,
      lastMessage: null,
      unread: 0,
    }
    this.members.set(id, members)
    this.messages.set(id, [])
    this.items.push(room)
    return room
  }
  private append(
    room: Room,
    author: number,
    text: string,
    createdAt: number,
    sampleImage = false,
    post?: Post,
  ) {
    const message: Message = {
      id: ++this.id,
      roomId: room.id,
      user: this.people[author],
      createdAt,
      text,
      clientId: post?.clientId || uuid(),
      image: post?.file?.info || (sampleImage ? { width: 1600, height: 800, bytes: 351754 } : null),
      replyTo: post?.replyTo || null,
    }
    if (post?.file) this.photos.set(message.id, post.file.file)
    this.messages.get(room.id)!.push(message)
    room.lastMessage = message
    return message
  }
  private find(id: number) {
    const room = this.items.find((r) => r.id === id)
    if (!room) throw new Error('房间已关闭')
    return room
  }
  async me() {
    return this.user
  }
  async profile(avatar: number) {
    this.people[1].avatar = avatar
    return { ...this.user, avatar }
  }
  async rooms() {
    return this.items.map((item) => ({ ...item }))
  }
  async info(id: number) {
    return { room: { ...this.find(id) }, members: this.members.get(id)! }
  }
  async create(name: string, cover: number) {
    return this.newRoom(name, cover, [this.people[1]])
  }
  async join(code: string) {
    const room = this.items.find((r) => r.code === code.replace(/[\s-]/g, '').toUpperCase())
    if (!room) throw new Error('这是本机预览，加入真实房间请先登录')
    return room
  }
  async rotate(id: number) {
    return this.find(id)
  }
  async leave(id: number) {
    this.items = this.items.filter((r) => r.id !== id)
    this.messages.delete(id)
    this.members.delete(id)
  }
  async read(id: number) {
    this.find(id).unread = 0
  }
  async history(id: number, query: Query = {}) {
    const { before, after, images, q, limit = 40 } = query
    const filtered = this.messages
      .get(id)!
      .filter(
        (m) =>
          (!before || m.id < before) &&
          (after === undefined || m.id > after) &&
          (!images || m.image) &&
          (!q || m.text.toLowerCase().includes(q.toLowerCase())),
      )
    return {
      messages: after === undefined ? filtered.slice(-limit) : filtered.slice(0, limit),
      more: filtered.length > limit,
    }
  }
  async post(id: number, post: Post) {
    return this.append(this.find(id), 1, post.text, Date.now(), false, post)
  }
  async photo(message: Message, large: boolean) {
    return this.photos.get(message.id) || asset(large ? 'coast.webp' : 'coast-small.webp')
  }
  connect(onEvent: (event: Incoming) => void) {
    onEvent({ type: 'ready' })
    return { disconnect() {}, retry() {}, typing() {} }
  }
  async logout() {
    this.photos.clear()
  }
}
