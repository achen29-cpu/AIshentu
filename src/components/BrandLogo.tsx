export function BrandShield({ size = 36 }: { size?: number }) {
  return <img width={size} height={size} src={import.meta.env.BASE_URL + 'favicon.svg'} alt="" />;
}

export function BrandWordmark() {
  return <span className="wordmark">AdCheck</span>;
}
