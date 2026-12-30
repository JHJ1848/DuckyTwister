import { useSyncExternalStore } from 'react'
import { host } from './WindowChrome'
export type Tray = {
  autoStart: boolean
  startHidden: boolean
  restoreBounds: boolean
  closeMode: 'tray' | 'exit' | 'ask'
  bossKey: boolean
  hidden: boolean
  focused: boolean
  privacy: boolean
}
let tray: Tray = {
  autoStart: false,
  startHidden: false,
  restoreBounds: true,
  closeMode: 'tray',
  bossKey: false,
  hidden: false,
  focused: true,
  privacy: false,
}
const watchers = new Set<() => void>()
function publish() {
  document.documentElement.toggleAttribute('data-background', background())
  for (const handler of watchers) handler()
}
export function background() {
  return document.hidden || tray.hidden
}
export function reading() {
  return !background() && (!host || tray.focused) && !document.querySelector('dialog[open]')
}
export const trayState = () => tray
export const sendTray = (action: string, data: object = {}) =>
  host?.postMessage('ducky:tray:' + JSON.stringify({ action, ...data }))
host?.addEventListener('message', (event) => {
  const data = (event as MessageEvent).data
  if (data?.type !== 'ducky:tray') return
  if (data.action === 'state') {
    const wasHidden = tray.hidden
    tray = { ...tray, ...data }
    if (!wasHidden && tray.hidden) window.dispatchEvent(new Event('duckytwister-pause'))
    publish()
  } else if (data.action === 'prepareExit') {
    // Composer commits text synchronously on each change.
    sendTray('readyToExit')
  } else window.dispatchEvent(new CustomEvent('tray-action', { detail: data }))
})
document.addEventListener('visibilitychange', publish)
document.addEventListener('close', publish, true)
document.addEventListener('toggle', publish, true)
const subscribe = (f: () => void) => {
  watchers.add(f)
  return () => {
    watchers.delete(f)
  }
}
export function useBackground() {
  return useSyncExternalStore(subscribe, background)
}
export function useTray() {
  return useSyncExternalStore(subscribe, trayState)
}
export function useReading() {
  return useSyncExternalStore(subscribe, reading)
}
sendTray('get')
