import artwork from "../../src-tauri/icons/source.svg?no-inline";

export default function BrandMark({ size }: { size: 24 | 48 }) {
  const grid = size === 24 ? 24 : 33;
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      className="brand-mark"
      data-swarm="box"
      width={size}
      height={size}
      viewBox={`0 0 ${grid} ${grid}`}
    >
      <use href={`${artwork}#switchback-${grid}`} />
    </svg>
  );
}
