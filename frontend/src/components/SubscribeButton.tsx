import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { setSubscription } from '../api/endpoints.ts'
import { useAuth } from '../context/AuthContext.tsx'

interface SubscribeButtonProps {
  /** Channel handle without the leading '@'. */
  handle: string
  isSubscribed: boolean
  /** Called with the server-confirmed state so parents can sync subscriberCount. */
  onChange?: (subscribed: boolean, subscriberCount: number) => void
}

/**
 * Optimistic subscribe/unsubscribe toggle. Anonymous users are redirected to
 * /login. Renders nothing for your own channel (self-subscribe is a 400).
 */
export default function SubscribeButton({ handle, isSubscribed, onChange }: SubscribeButtonProps) {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [subscribed, setSubscribed] = useState(isSubscribed)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setSubscribed(isSubscribed)
  }, [isSubscribed])

  if (user && user.handle === handle) return null

  async function toggle() {
    if (!user) {
      navigate('/login')
      return
    }
    const next = !subscribed
    setSubscribed(next) // optimistic
    setBusy(true)
    try {
      const res = await setSubscription(handle, next)
      setSubscribed(res.subscribed)
      onChange?.(res.subscribed, res.subscriberCount)
    } catch {
      setSubscribed(!next) // revert on failure
    } finally {
      setBusy(false)
    }
  }

  return (
    <button
      type="button"
      className={subscribed ? 'subscribe-btn subscribed' : 'subscribe-btn'}
      onClick={toggle}
      disabled={busy}
    >
      {subscribed ? 'Subscribed' : 'Subscribe'}
    </button>
  )
}
