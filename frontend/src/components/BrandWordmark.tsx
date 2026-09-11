interface BrandWordmarkProps {
  large?: boolean
  decorative?: boolean
}

export default function BrandWordmark({ large = false, decorative = false }: BrandWordmarkProps) {
  return (
    <span
      className={large ? 'brand-wordmark brand-wordmark--large' : 'brand-wordmark'}
      role={decorative ? undefined : 'img'}
      aria-label={decorative ? undefined : 'YourExperimentHub'}
      aria-hidden={decorative || undefined}
    >
      <span className="brand-wordmark__you">You</span>
      <span className="brand-wordmark__middle">rExperiment</span>
      <span className="brand-wordmark__hub">Hub</span>
    </span>
  )
}
