// NFR-04、PERM-02：只用登入者的權杖查寄信結果。寄信出口是唯一會寫這張表的地方。
export async function readDeliveryLog({ url, anonKey, token, refId, fetcher = fetch }) {
  const endpoint = new URL('/rest/v1/mail_logs', url)
  endpoint.search = new URLSearchParams({ ref_id: `eq.${refId}`, status: 'in.(sending,sent)', select: 'id,status,sent_on', limit: 1 })
  const result = await fetcher(endpoint, { headers: { apikey: anonKey, Authorization: `Bearer ${token}` } })
  if (!result.ok) throw new Error('讀不到寄信紀錄')
  const [log] = await result.json()
  return log ?? null
}
