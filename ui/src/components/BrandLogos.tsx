import { memo, useId } from "react";

/** 官方图形的轮廓与透明度遮罩共用同一路径 */
const arch = "M85.973 89.344c5.25 3.937 13.125 1.312 5.907-5.906-21.657-21-17.063-78.75-43.97-78.75-26.905 0-22.312 57.75-43.968 78.75-7.875 7.874.656 9.843 5.906 5.906C30.192 75.563 28.88 51.28 47.911 51.28c19.031 0 17.719 24.282 38.062 38.063Z";

/** 原图各渐变层的滤镜边界和高斯模糊半径，坐标系为 96 x 96 */
const filters = [
  ["c", -12.133, -45.923, 77.726, 68.909, 4.377],
  ["d", 17.408, -52.101, 152.412, 151.102, 21.159],
  ["e", -85.014, -40.729, 160.467, 143.078, 17.987],
  ["f", -85.014, -40.729, 160.467, 143.078, 17.987],
  ["g", -74.079, -39.502, 143.529, 143.384, 17.987],
  ["h", 4.594, 35.084, 131.384, 133.554, 17.093],
  ["i", -23.316, -84.096, 140.966, 138.215, 15.491],
  ["j", -46.111, -1.033, 176.759, 182.283, 13.834],
  ["k", 41.834, 3.041, 98.322, 94.246, 12.379],
  ["l", 23.605, -48.077, 131.289, 117.57, 10.456],
  ["m", -31.984, -34.006, 86.956, 102.461, 12.941],
] as const;

/** 每个实例独立命名，避免列表排序或弹窗卸载破坏其他标志的滤镜引用 */
export const AntigravityLogo = memo(function AntigravityLogo(): JSX.Element {
  const uid = useId().replace(/:/g, "");
  const reference = (key: string): string => `url(#${uid}-${key})`;
  return <svg className="brand-logo antigravity-logo" viewBox="0 0 96 96" fill="none" aria-hidden="true">
    <g clipPath={reference("a")}>
      <path d={arch} fill="#3186FF" />
      <mask id={`${uid}-b`} style={{ maskType: "alpha" }} maskUnits="userSpaceOnUse" x="0" y="4" width="95" height="88">
        <path d={arch} fill="#000" />
      </mask>
      <g mask={reference("b")}>
        <g filter={reference("c")}>
          <ellipse cx="25.636" cy="30.161" rx="25.636" ry="30.161" transform="rotate(96.476 44.769 9.835)" fill="#FFE432" />
        </g>
        <g filter={reference("d")}>
          <ellipse cx="93.614" cy="23.451" rx="33.188" ry="33.918" transform="rotate(76.924 93.614 23.45)" fill="#FC413D" />
        </g>
        <g filter={reference("e")}>
          <ellipse cx="-4.781" cy="30.81" rx="34.686" ry="44.934" transform="rotate(74.126 -4.78 30.81)" fill="#00B95C" />
        </g>
        <g filter={reference("f")}>
          <ellipse cx="-4.781" cy="30.81" rx="34.686" ry="44.934" transform="rotate(74.126 -4.78 30.81)" fill="#00B95C" />
        </g>
        <g filter={reference("g")}>
          <ellipse cx="-2.314" cy="32.19" rx="33.998" ry="37.428" transform="rotate(45.606 -2.314 32.19)" fill="#00B95C" />
        </g>
        <g filter={reference("h")}>
          <ellipse cx="70.286" cy="101.861" rx="32.645" ry="31.436" transform="rotate(76.924 70.286 101.861)" fill="#3186FF" />
        </g>
        <g filter={reference("i")}>
          <ellipse cx="37.762" cy="39.83" rx="37.762" ry="39.83" transform="rotate(114.176 60.204 15.464)" fill="#FBBC04" />
        </g>
        <g filter={reference("j")}>
          <path d="M-12.05 152.344c-20.676-8.117 14.66-74.901 23.447-97.284 8.787-22.383 32.672-33.948 53.35-25.83 20.677 8.117 45.185 52.825 36.398 75.208C92.358 126.8 8.6 160.461-12.049 152.344Z" fill="#3186FF" />
        </g>
        <g filter={reference("k")}>
          <path d="M113.238 69.22c-5.536 6.462-19.982 3.167-32.266-7.358-12.285-10.525-17.756-24.295-12.22-30.756 5.536-6.46 19.982-3.166 32.266 7.359 12.284 10.525 17.755 24.295 12.22 30.756Z" fill="#749BFF" />
        </g>
        <g filter={reference("l")}>
          <ellipse cx="89.249" cy="10.708" rx="49.771" ry="30.939" transform="rotate(34.076 89.25 10.708)" fill="#FC413D" />
        </g>
        <g filter={reference("m")}>
          <ellipse cx="11.494" cy="17.224" rx="26.671" ry="15.51" transform="rotate(112.516 11.494 17.224)" fill="#FFEE48" />
        </g>
      </g>
    </g>
    <defs>
      {filters.map(([key, x, y, width, height, radius]) => (
        <filter key={key} id={`${uid}-${key}`} x={x} y={y} width={width} height={height}
          filterUnits="userSpaceOnUse" colorInterpolationFilters="sRGB">
          <feFlood floodOpacity="0" result="BackgroundImageFix" />
          <feBlend in="SourceGraphic" in2="BackgroundImageFix" result="shape" />
          <feGaussianBlur stdDeviation={radius} result="effect1_foregroundBlur_6153_71" />
        </filter>
      ))}
      <clipPath id={`${uid}-a`}><path fill="#fff" d="M0 0h96v96H0z" /></clipPath>
    </defs>
  </svg>;
});

/** 官方 Codex 单色轮廓随主题继承前景色 */
export function CodexLogo(): JSX.Element {
  return <svg className="brand-logo codex-logo" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path fill="currentColor" d="M20 12C20 7.58172 16.4183 4 12 4C7.58172 4 4 7.58172 4 12C4 16.4183 7.58172 20 12 20C16.4183 20 20 16.4183 20 12ZM16 13.5C16.5523 13.5 17 13.9477 17 14.5C17 15.0523 16.5523 15.5 16 15.5H13C12.4477 15.5 12 15.0523 12 14.5C12 13.9477 12.4477 13.5 13 13.5H16ZM7.98535 8.64258C8.42937 8.37617 8.99745 8.49427 9.30078 8.90039L9.35742 8.98535L10.8574 11.4854L10.9199 11.6074C11.0269 11.858 11.0269 12.142 10.9199 12.3926L10.8574 12.5146L9.35742 15.0146C9.07324 15.4881 8.45888 15.6415 7.98535 15.3574C7.51188 15.0732 7.35846 14.4589 7.64258 13.9854L8.83301 12L7.64258 10.0146L7.59473 9.92383C7.37931 9.46516 7.54152 8.90898 7.98535 8.64258ZM22 12C22 17.5228 17.5228 22 12 22C6.47715 22 2 17.5228 2 12C2 6.47715 6.47715 2 12 2C17.5228 2 22 6.47715 22 12Z" />
  </svg>;
}
