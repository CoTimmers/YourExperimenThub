interface AvatarProps {
  /** Display name — first character becomes the initial. */
  name: string
  /** CSS color (channel/user avatarColor). Falls back to a neutral gray. */
  color?: string | null
  /** Pixel size, default 32. */
  size?: number
}

export default function Avatar({ name, color, size = 32 }: AvatarProps) {
  const initial = name.trim().charAt(0) || '?'
  return (
    <span
      className="avatar"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.45),
        background: color || '#606060',
      }}
      aria-hidden="true"
    >
      {initial}
    </span>
  )
}
