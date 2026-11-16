export default function Brand() {
  return (
    <>
      <svg className="brand-mark" viewBox="0 0 42 42" fill="none" aria-hidden="true">
        <path d="m11 4 7 7m13-7-7 7" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
        <rect x="3" y="11" width="36" height="27" rx="8" fill="currentColor" />
        <path d="m13 20 2 6m14-6-2 6m-9 4 3 2 3-2" stroke="var(--surface)" strokeWidth="2.5" strokeLinecap="round" />
        <circle className="brand-dot" cx="36" cy="11" r="3" />
      </svg>
      <span className="brand-word">
        bili<b>archive</b>
      </span>
    </>
  );
}
