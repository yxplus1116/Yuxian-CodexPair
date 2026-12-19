/** 两枚相扣的圆角节点分别代表规划端与本地终端 */
export function BrandMark(): JSX.Element {
  return (
    <svg width="40" height="40" viewBox="0 0 128 128" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="12" y="15" width="70" height="68" rx="21" fill="var(--blue)" />
      <path d="m26 48 11-18 9 14m-15-3h11" stroke="white" strokeWidth="6" />
      <rect x="46" y="45" width="70" height="68" rx="21" fill="var(--green)" stroke="var(--surface)" strokeWidth="6" />
      <path d="m65 68 11 11-11 11m19 0h13" stroke="white" strokeWidth="6" />
    </svg>
  );
}
