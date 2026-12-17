import client from './client.js'

export async function getEvent(options = {}) {
  const { data } = await client.get('/api/admin/event', options)
  return data
}

export async function startEvent(name, totalQuantity) {
  const { data } = await client.post('/api/admin/event/start', { name, totalQuantity })
  return data
}

export async function endEvent() {
  const { data } = await client.post('/api/admin/event/end')
  return data
}
