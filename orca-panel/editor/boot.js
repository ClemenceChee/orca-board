// Mounts the board page into the .orcaboard editor frame. This reads shared/static/index.html from the
// plugin folder (frames may fetch their own plugin's files): the board page, copied byte for byte from
// orca_board/static/ by dev/sync_plugin.py. It moves the page's head and body into this document and
// runs its scripts in order. Relative script sources resolve against the board page's own address, so
// vendor/d3.min.js is shared/static/vendor/d3.min.js, the same bytes the server serves at /vendor/d3.min.js.
'use strict'

const BOARD_PAGE = '../shared/static/index.html'

function runScript(doc, from, pageUrl) {
  return new Promise((resolve, reject) => {
    const script = doc.createElement('script')
    const src = from.getAttribute('src')
    if (src) {
      script.src = new URL(src, pageUrl).href
      script.async = false
      script.onload = () => resolve()
      script.onerror = () => reject(new Error('cannot load ' + src))
    } else {
      script.textContent = from.textContent
    }
    doc.body.appendChild(script)
    if (!src) resolve()
  })
}

async function mountBoard(win, pageUrl) {
  const res = await win.fetch(pageUrl)
  if (!res.ok) throw new Error('cannot read the board page (' + res.status + ')')
  const parsed = new win.DOMParser().parseFromString(await res.text(), 'text/html')
  const doc = win.document
  const lang = parsed.documentElement.getAttribute('lang')
  if (lang) doc.documentElement.setAttribute('lang', lang)
  for (const node of [...parsed.head.childNodes]) {
    if (node.nodeName === 'TITLE') continue
    doc.head.appendChild(doc.importNode(node, true))
  }
  for (const node of [...doc.body.childNodes]) node.remove()
  const scripts = []
  for (const node of [...parsed.body.childNodes]) {
    if (node.nodeName === 'SCRIPT') scripts.push(node)
    else doc.body.appendChild(doc.importNode(node, true))
  }
  for (const script of scripts) await runScript(doc, script, pageUrl)
}

if (typeof window !== 'undefined' && window.document) {
  mountBoard(window, new URL(BOARD_PAGE, window.location.href).href).catch((err) => {
    console.error('Podwatch:', err)
    const p = document.createElement('p')
    p.textContent = 'Podwatch could not start: ' + err.message
    document.body.appendChild(p)
  })
}

if (typeof module !== 'undefined') module.exports = { BOARD_PAGE, mountBoard }
