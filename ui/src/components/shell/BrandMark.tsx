/** 两枚相扣的圆角节点分别代表规划端与本地终端 */
export function BrandMark(): JSX.Element {
  return (
    <svg width="40" height="40" viewBox="0 0 128 128" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="12" y="15" width="70" height="68" rx="21" fill="var(--blue)" />
      <path d="M24.5 26.5 L31.2 34.2 L38 26.5 M31.2 34.2 V41.5 M44 26.5 L55.5 41.5 M55.5 26.5 L44 41.5" stroke="white" strokeWidth="5" />
      <rect x="46" y="45" width="70" height="68" rx="21" fill="var(--green)" stroke="var(--surface)" strokeWidth="6" />
      <path d="m65 68 11 11-11 11m19 0h13" stroke="white" strokeWidth="6" />
    </svg>
  );
}
