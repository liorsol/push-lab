// IndexedDB shared by the page and the service worker
function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('push-lab', 1)
    req.onupgradeneeded = () => {
      req.result.createObjectStore('received', { autoIncrement: true })
      req.result.createObjectStore('kv')
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// run() returns a request; resolves with its result once the transaction commits
async function tx(store, mode, run) {
  const db = await open()
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(store, mode)
      const req = run(t.objectStore(store))
      t.oncomplete = () => resolve(req?.result)
      t.onabort = () => reject(t.error)
    })
  } finally {
    db.close()
  }
}

export const kvGet = (key) => tx('kv', 'readonly', (s) => s.get(key))

export const kvSet = (key, value) => tx('kv', 'readwrite', (s) => s.put(value, key))

export const addReceived = (entry) =>
  tx('received', 'readwrite', (s) => {
    s.add(entry)
    const keys = s.getAllKeys()
    keys.onsuccess = () => keys.result.slice(0, -20).forEach((k) => s.delete(k))
  })

// newest first
export const listReceived = async () => (await tx('received', 'readonly', (s) => s.getAll())).reverse()
